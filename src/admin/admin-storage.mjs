import { lstat, readdir, statfs, unlink } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { recordAdminAudit } from './admin-audit.mjs';
import { filesExpired } from '../media/job-retention.mjs';
import { data, downloadFiles, jobDirectory, jobsDirectory, mediaRoot, modelDirectory } from '../media/media.mjs';

const jobId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const jobOutputs = new Set(['vietnamese.mp4', ...Object.values(downloadFiles), 'vietnamese.srt', 'vietnamese.vtt', 'trace.json']);
const mediaExtensions = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.wav', '.mp3', '.m4a', '.ogg', '.flac', '.srt', '.vtt', '.ass']);

function isInside(root, path) {
  const difference = relative(root, path);
  return !isAbsolute(difference) && difference !== '..' && !difference.startsWith(`..${sep}`);
}

function safeName(name) {
  return !!name && !name.startsWith('.') && !/[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

function isMedia(name) {
  return mediaExtensions.has(extname(name).toLowerCase());
}

async function fileInfo(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
}

async function readDirectory(path) {
  try { return await readdir(path, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

async function treeBytes(path) {
  let bytes = 0;
  for (const entry of await readDirectory(path)) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) bytes += await treeBytes(child);
    else if (entry.isFile()) bytes += (await fileInfo(child))?.size ?? 0;
  }
  return bytes;
}

function sendFile(req, res, next, path, name) {
  if (req.query.download === '1' || ['.srt', '.vtt', '.ass', '.json'].includes(extname(name).toLowerCase())) res.attachment(name);
  res.sendFile(path, { acceptRanges: true }, (error) => { if (error) next(error); });
}

export function registerAdminStorage(router, { db, RequestError, listPage, uploadDirectory,
  expireJobFiles, requireOutput, startFileStream }) {
  const protectedRoots = [jobsDirectory, uploadDirectory, modelDirectory, join(data, 'models')];
  const protectedPath = (path) => protectedRoots.some((root) => isInside(root, path));
  const missing = () => new RequestError(404, 'Không tìm thấy tệp hoặc thư mục.');
  const getJob = db.prepare('SELECT * FROM jobs WHERE id = ?');
  const storageJobs = db.prepare(`
    SELECT j.id, j.title, j.status, j.files_expires_at, j.files_purged_at, u.name
    FROM jobs j JOIN users u ON u.id = j.user_id
    ORDER BY j.updated_at DESC, j.id DESC
  `);

  function findJob(id) {
    const job = jobId.test(id) && getJob.get(id);
    if (!job) throw new RequestError(404, 'Không tìm thấy tác vụ.');
    return job;
  }

  async function browsePath(value) {
    if (value === undefined || value === '') return { path: data, key: '', info: null };
    if (typeof value !== 'string' || value.length > 1024) throw missing();
    const parts = value.split('/');
    if (!parts.every(safeName)) throw missing();
    let path = data;
    let info;
    for (const part of parts) {
      path = join(path, part);
      if (protectedPath(path)) throw missing();
      info = await fileInfo(path);
      if (!info || info.isSymbolicLink()) throw missing();
    }
    return { path, key: value, info };
  }

  async function auxiliaryFile(value) {
    const entry = await browsePath(value);
    if (!entry.info?.isFile() || !isMedia(entry.key)) throw missing();
    return entry;
  }

  let measuring;
  function capacity() {
    measuring ??= Promise.all([treeBytes(data), treeBytes(jobsDirectory), statfs(mediaRoot)])
      .then(([dataBytes, jobBytes, disk]) => ({ dataBytes, jobBytes, freeBytes: disk.bavail * disk.bsize }))
      .finally(() => { measuring = undefined; });
    return measuring;
  }

  router.get('/storage', async (req, res) => {
    const [usage, entries] = await Promise.all([capacity(), readDirectory(jobsDirectory)]);
    const ids = new Set(entries.filter((entry) => entry.isDirectory() && jobId.test(entry.name)).map((entry) => entry.name));
    const jobs = storageJobs.all().filter((job) => ids.has(job.id));
    const pagination = listPage(req.query.page, jobs.length);
    const start = (pagination.page - 1) * pagination.pageSize;
    const now = Date.now();
    const rows = await Promise.all(jobs.slice(start, start + pagination.pageSize).map(async (job) => {
      const root = jobDirectory(job.id);
      const canOpen = job.status === 'done' && !filesExpired(job, now);
      const files = [];
      let bytes = 0;
      for (const entry of await readDirectory(root)) {
        if (!entry.isFile()) continue;
        const info = await fileInfo(join(root, entry.name));
        if (!info?.isFile()) continue;
        bytes += info.size;
        if (canOpen && jobOutputs.has(entry.name)) files.push({ name: entry.name, bytes: info.size });
      }
      return { id: job.id, title: job.title, name: job.name, status: job.status, expiresAt: job.files_expires_at,
        files, bytes, canRemove: job.status === 'done' && job.files_purged_at == null && bytes > 0 };
    }));
    res.json({ usage, jobs: rows, pagination });
  });

  router.get('/storage/jobs/:id/files/:name', async (req, res, next) => {
    const { id, name } = req.params;
    if (!jobOutputs.has(name)) throw missing();
    requireOutput(findJob(id));
    const root = jobDirectory(id);
    const path = join(root, name);
    if (!(await fileInfo(root))?.isDirectory() || !(await fileInfo(path))?.isFile()) throw missing();
    req.job = findJob(id);
    requireOutput(req.job);
    startFileStream(req, res);
    sendFile(req, res, next, path, name);
  });

  router.delete('/storage/jobs/:id/files', async (req, res) => {
    const job = findJob(req.params.id);
    const event = { actor: req.user, action: 'purge_job_files', targetType: 'job', targetId: job.id };
    try { await expireJobFiles(job); }
    catch (error) {
      recordAdminAudit(db, event, 'failure', error.status ?? 500);
      throw error;
    }
    recordAdminAudit(db, event, 'success', 204);
    res.status(204).end();
  });

  router.get('/storage/browse', async (req, res) => {
    const { path, key, info } = await browsePath(req.query.path);
    if (info && !info.isDirectory()) throw missing();
    const entries = (await readDirectory(path)).filter((entry) => safeName(entry.name)
      && (entry.isDirectory() || (entry.isFile() && (!key || isMedia(entry.name)))));
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'vi'));
    const pagination = listPage(req.query.page, entries.length);
    const start = (pagination.page - 1) * pagination.pageSize;
    const rows = await Promise.all(entries.slice(start, start + pagination.pageSize).map(async (entry) => {
      const child = join(path, entry.name);
      const directory = entry.isDirectory();
      const locked = protectedPath(child);
      const info = await fileInfo(child);
      if (!info || info.isSymbolicLink()) return null;
      return { name: entry.name, path: key ? `${key}/${entry.name}` : entry.name, directory,
        bytes: directory ? await treeBytes(child) : info.size, modifiedAt: info.mtimeMs,
        browsable: directory && !locked, canOpen: !directory && !locked && isMedia(entry.name) };
    }));
    res.json({ path: key, entries: rows.filter(Boolean), pagination });
  });

  router.get('/storage/file', async (req, res, next) => {
    const { path, key } = await auxiliaryFile(req.query.path);
    sendFile(req, res, next, path, key.split('/').at(-1));
  });

  router.delete('/storage/file', async (req, res) => {
    const { path, key } = await auxiliaryFile(req.query.path);
    const event = { actor: req.user, action: 'delete_storage_file', targetType: 'storage', targetId: key };
    try { await unlink(path); }
    catch (error) {
      const status = error.code === 'ENOENT' ? 404 : ['EBUSY', 'EPERM'].includes(error.code) ? 409 : 500;
      recordAdminAudit(db, event, 'failure', status);
      if (status === 404) throw missing();
      if (status === 409) throw new RequestError(status, 'Tệp đang được sử dụng hoặc bị khóa.');
      throw error;
    }
    recordAdminAudit(db, event, 'success', 204);
    res.status(204).end();
  });
}
