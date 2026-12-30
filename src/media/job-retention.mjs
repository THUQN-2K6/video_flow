import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanJob, directoryBytes, jobDirectory, jobsDirectory } from './media.mjs';
import { canUseDurationMode, durationModes, historyLifetime, hour, modesFor, outputLifetime,
  workingFilesLifetime, workspaceBudget } from './media-policy.mjs';

export const filesExpired = (job, now = Date.now()) =>
  job.files_purged_at != null || (job.files_expires_at != null && job.files_expires_at <= now);

export function createJobRetention(db, { uploadDirectory, busy, onPurge, policies }) {
  const effectiveHours = `coalesce(NEW.retention_hours_override,
    (SELECT retention_hours FROM role_policies WHERE role = NEW.role),
    CASE NEW.role WHEN 'owner' THEN 168 WHEN 'admin' THEN 24 ELSE 2 END)`;
  const roleDeadline = `(output_ready_at + (${effectiveHours}) * ${hour})`;
  db.exec(`
    BEGIN;
    CREATE INDEX IF NOT EXISTS jobs_expiring_files ON jobs (files_expires_at) WHERE files_purged_at IS NULL;
    CREATE INDEX IF NOT EXISTS jobs_expiring_history ON jobs (history_expires_at);
    DROP TRIGGER IF EXISTS jobs_retention_on_role_change;
    CREATE TRIGGER jobs_retention_on_role_change
    AFTER UPDATE OF role, retention_hours_override ON users
    WHEN OLD.role <> NEW.role OR OLD.retention_hours_override IS NOT NEW.retention_hours_override
    BEGIN
      UPDATE jobs SET files_expires_at = ${roleDeadline},
        history_expires_at = max(coalesce(history_expires_at, output_ready_at + ${historyLifetime}), ${roleDeadline})
      WHERE user_id = NEW.id AND status = 'done' AND output_ready_at IS NOT NULL AND files_purged_at IS NULL
        AND files_expires_at > unixepoch('subsec') * 1000;
    END;
    COMMIT;
  `);
  const get = db.prepare('SELECT id FROM jobs WHERE id = ?');
  const saveLegacy = db.prepare(`
    UPDATE jobs SET duration_mode = ?, media_bytes = ?, files_expires_at = ?, history_expires_at = ?,
      files_purged_at = ?, output_ready_at = ?
    WHERE id = ?
  `);
  const migrateOutputDeadline = db.prepare(`
    UPDATE jobs SET output_ready_at = ?, files_expires_at = ?,
      history_expires_at = max(coalesce(history_expires_at, ?), ?)
    WHERE id = ? AND status = 'done' AND output_ready_at IS NULL AND files_purged_at IS NULL
      AND (files_expires_at IS NULL OR files_expires_at > ?)
  `);
  const restoreUsage = db.prepare(`
    UPDATE jobs SET media_bytes = ? WHERE id = ? AND media_bytes = ? AND status = ?
  `);
  const expired = db.prepare(`
    SELECT * FROM jobs WHERE status IN ('done', 'failed', 'review', 'cancelled') AND (
      (files_purged_at IS NULL AND files_expires_at <= ?) OR history_expires_at <= ?
    ) ORDER BY id LIMIT 200
  `);
  const markPurged = db.prepare(`
    UPDATE jobs SET files_purged_at = ?, media_bytes = 0, retry_available = 0,
      status = CASE WHEN status = 'review' THEN 'failed' ELSE status END,
      stage = CASE WHEN status = 'review' THEN 'failed' ELSE stage END,
      error = CASE WHEN status = 'review' THEN 'Bản duyệt đã hết hạn lưu.' ELSE error END
    WHERE id = ?
  `);
  const removeHistory = db.prepare(`
    DELETE FROM jobs WHERE id = ? AND history_expires_at <= ? AND files_purged_at IS NOT NULL
      AND status IN ('done', 'failed', 'cancelled')
  `);
  const forgetTitle = db.prepare("UPDATE file_downloads SET title = 'Video đã hết hạn lưu' WHERE job_id = ?");
  const removeOldDownloads = db.prepare('DELETE FROM file_downloads WHERE created_at <= ?');

  async function cleanUploads(cutoff) {
    for (const entry of await readdir(uploadDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9]{32}$/.test(entry.name)) continue;
      const file = join(uploadDirectory, entry.name);
      try {
        if (cutoff === undefined || (await stat(file)).mtimeMs <= cutoff) await rm(file, { force: true });
      } catch (error) { if (error.code !== 'ENOENT') console.error('Dọn tệp tải lên:', error.message); }
    }
  }

  async function recoverFiles() {
    const now = Date.now();
    await cleanUploads();
    const fileSizes = new Map();
    for (const entry of await readdir(jobsDirectory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(entry.name)) continue;
      if (!get.get(entry.name)) {
        await cleanJob(entry.name, false).catch(console.error);
        continue;
      }
      const root = jobDirectory(entry.name);
      for (const file of await readdir(root, { withFileTypes: true })) {
        if (file.isFile() && /^download-[a-f0-9-]{36}\.(mp4|ass)$/.test(file.name)) await rm(join(root, file.name), { force: true });
      }
      fileSizes.set(entry.name, await directoryBytes(root));
    }
    const rows = db.prepare(`
      SELECT j.*, u.role, u.duration_modes_override, u.retention_hours_override FROM jobs j JOIN users u ON u.id = j.user_id
    `).all();
    for (const job of rows) {
      const accountLifetime = policies ? policies.lifetimeForAccount(job) : outputLifetime(job.role);
      const mediaBytes = fileSizes.get(job.id) ?? 0;
      const active = ['queued', 'running', 'review', 'cancelling'].includes(job.status);
      if (job.duration_mode !== null) {
        const bytes = active ? Math.max(mediaBytes, job.media_bytes) : mediaBytes;
        if (bytes !== job.media_bytes) restoreUsage.run(bytes, job.id, job.media_bytes, job.status);
        const current = Date.now();
        if (job.status === 'done' && job.output_ready_at === null && mediaBytes && !filesExpired(job, current)) {
          const outputReadyAt = job.files_expires_at === null ? job.updated_at
            : job.files_expires_at - workingFilesLifetime(job.duration, job.duration_mode);
          const deadline = outputReadyAt + accountLifetime;
          migrateOutputDeadline.run(outputReadyAt, deadline, outputReadyAt + historyLifetime, deadline, job.id, current);
        }
        continue;
      }
      let selected;
      try { selected = JSON.parse(await readFile(join(jobDirectory(job.id), 'options.json'), 'utf8')).durationMode; }
      catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
      const modes = policies ? policies.modesForAccount(job) : modesFor(job.role);
      const allowed = policies ? policies.canUseAccountMode(job, selected) : canUseDurationMode(job.role, selected);
      const mode = allowed ? selected
        : selected ? Object.keys(modes).at(-1) : (Object.keys(modes)[0] ?? 'standard');
      const resolvedMode = policies ? policies.resolveJobMode({ duration_mode: mode }) : (durationModes[mode] ?? durationModes.standard);
      const bytes = active ? Math.max(mediaBytes, workspaceBudget(resolvedMode)) : mediaBytes;
      const terminal = !['queued', 'running', 'cancelling', 'deleting'].includes(job.status);
      const keepFiles = !filesExpired(job, now) && (job.status === 'done' || job.status === 'review' || job.retry_available);
      const outputReadyAt = keepFiles && job.status === 'done' ? now : null;
      const lifetime = outputReadyAt === null ? workingFilesLifetime(job.duration, mode) : accountLifetime;
      const filesUntil = terminal ? now + (keepFiles ? lifetime : 0) : null;
      const historyUntil = terminal ? Math.max(job.updated_at + historyLifetime, filesUntil ?? now) : null;
      saveLegacy.run(mode, bytes, filesUntil, historyUntil,
        job.files_purged_at ?? (terminal && !mediaBytes ? now : null), outputReadyAt, job.id);
    }
  }

  const purging = new Map();
  function purge(job) {
    if (purging.has(job.id)) return purging.get(job.id);
    if (busy(job.id)) return Promise.resolve(false);
    const work = cleanJob(job.id, false).then(() => {
      markPurged.run(Date.now(), job.id);
      onPurge(job.id);
      return true;
    }).finally(() => purging.delete(job.id));
    purging.set(job.id, work);
    return work;
  }

  let sweeping;
  function sweep() {
    if (sweeping) return sweeping;
    const now = Date.now();
    sweeping = (async () => {
      for (const job of expired.all(now, now)) {
        try {
          if (job.files_purged_at == null && !await purge(job)) continue;
          if (job.history_expires_at != null && job.history_expires_at <= now) {
            forgetTitle.run(job.id);
            removeHistory.run(job.id, now);
          }
        } catch (error) { console.error('Dọn tệp video:', error.message); }
      }
      removeOldDownloads.run(now - historyLifetime);
      await cleanUploads(now - hour);
    })().finally(() => { sweeping = undefined; });
    return sweeping;
  }

  return { recoverFiles, purge, sweep, isPurging: (id) => purging.has(id) };
}
