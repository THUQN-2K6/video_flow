import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { hour } from '../media-policy.mjs';

test('video access, upload reservations, expiry, and restart cleanup', { timeout: 25_000 }, async (t) => {
  const temporary = resolve(tmpdir());
  const folder = await mkdtemp(join(temporary, 'vidflow-retention-'));
  const media = join(folder, 'media');
  const models = join(folder, 'models');
  const database = join(folder, 'studio.sqlite');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;
  await mkdir(models);
  await writeFile(join(models, 'ready'), '');
  let child;
  let db;
  let logs = '';
  let upload;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  t.after(async () => {
    upload?.destroy();
    db?.close();
    await stop();
    assert.equal(dirname(resolve(folder)), temporary);
    assert.match(basename(folder), /^vidflow-retention-/);
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function until(check) {
    for (let index = 0; index < 120; index++) {
      if (await check()) return;
      assert.equal(child.exitCode, null, logs);
      await wait(40);
    }
    assert.fail(`Quá thời gian chờ kiểm thử VidFlow.\n${logs}`);
  }

  function api(path, account, options) {
    return fetch(`${origin}/api${path}`, {
      ...options, headers: { ...(account && { Cookie: account.cookie }), ...options?.headers },
    });
  }

  async function start() {
    child = spawn(process.execPath, ['server.mjs'], {
      env: {
        ...process.env, VIDFLOW_PORT: String(port), VIDFLOW_DATA_DIR: folder, VIDFLOW_MEDIA_DIR: media,
        VIDFLOW_MODEL_DIR: models, VIDFLOW_PYTHON: process.execPath, VIDFLOW_MEDIA_BUDGET_MB: '2048',
        VIDFLOW_DISK_RESERVE_MB: '0', VIDFLOW_MAX_MB: '300', VIDFLOW_MAX_MINUTES: '30', VIDFLOW_MAX_LONG_MB: '1024',
        VIDFLOW_SMTP_HOST: '127.0.0.1', VIDFLOW_SMTP_FROM: '', VIDFLOW_SMTP_USER: '', VIDFLOW_SMTP_PASSWORD: '',
      },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { logs += text; });
    await until(async () => {
      try { return (await api('/session')).ok; }
      catch { return false; }
    });
  }

  await start();
  db = new DatabaseSync(database);
  db.exec('PRAGMA busy_timeout = 5000');
  function account(role, name) {
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(token).digest('hex');
    db.prepare('INSERT INTO users (id, name, email, salt, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, `${name}@example.test`, 'test', 'test', role, Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash, id, Date.now() + hour);
    return { id, cookie: `vidflow=${token}` };
  }
  const regular = account('user', 'regular');
  const other = account('user', 'other');
  const admin = account('admin', 'admin');
  const owner = account('owner', 'owner');
  for (const [member, expected] of [[regular, ['standard']], [admin, ['standard', 'two-hours', 'unlimited']],
    [owner, ['standard', 'two-hours', 'unlimited']]]) {
    const session = await (await api('/session', member)).json();
    assert.deepEqual(Object.keys(session.limits.durationModes), expected);
    if (member !== regular) assert.equal(session.limits.durationModes.unlimited.minutes, null);
  }
  const submitLink = (member, durationMode = 'standard') => api('/jobs', member, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceType: 'link', url: 'https://www.youtube.com/watch?v=abcdefghijk', durationMode }),
  });
  await until(async () => (await submitLink(regular, 'one-hour')).status === 403);
  assert.equal((await submitLink(admin, 'two-hours')).status, 507);
  assert.equal((await submitLink(admin, 'unlimited')).status, 507);
  assert.equal((await submitLink(regular, 'two-hours')).status, 403);
  assert.equal((await submitLink(regular, 'unlimited')).status, 403);
  assert.equal((await submitLink(owner, 'unlimited')).status, 507);

  const uploads = join(media, 'uploads');
  const boundary = 'vidflow-test-asset';
  upload = request(`${origin}/api/jobs`, {
    method: 'POST', headers: {
      Cookie: regular.cookie, 'X-VidFlow-Duration-Mode': 'standard',
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
  });
  upload.on('error', () => {});
  upload.write(`--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="test.mp4"\r\n`
    + 'Content-Type: video/mp4\r\n\r\nvideo fixture bytes');
  await until(async () => (await readdir(uploads)).length === 1);
  assert.equal((await submitLink(regular)).status, 429);
  upload.destroy();
  await until(async () => (await readdir(uploads)).length === 0);

  async function result({
    expiresAt, historyUntil, duration = 120, mode = 'standard', bytes = 12, updatedAt = Date.now(), status = 'done',
    user = regular, readyAt = status === 'done' && mode !== null ? updatedAt : null,
  }) {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO jobs (id, user_id, title, source_type, source_url, source_language, quality, audio_mode,
        status, stage, duration, created_at, updated_at, duration_mode, media_bytes, files_expires_at, history_expires_at,
        output_ready_at)
      VALUES (?, ?, 'Video thử nghiệm', 'youtube', 'https://www.youtube.com/watch?v=abcdefghijk', 'auto', 720, 'replace',
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, user.id, status, status, duration, updatedAt, updatedAt, mode, bytes, expiresAt ?? null, historyUntil ?? null, readyAt);
    const root = join(media, 'jobs', id);
    await mkdir(root);
    const mp4 = join(root, 'vietnamese-clean.mp4');
    await writeFile(mp4, 'clip fixture');
    return { id, path: `/jobs/${id}`, mp4, root };
  }

  const present = await result({ expiresAt: Date.now() + hour, bytes: 2048 * 1024 * 1024 });
  assert.equal((await submitLink(other)).status, 507);
  assert.equal((await api(`${present.path}/files/mp4`, other)).status, 404);
  assert.equal((await api(`${present.path}/files`, other, { method: 'DELETE' })).status, 404);
  const range = await api(`${present.path}/files/mp4`, regular, { headers: { Range: 'bytes=0-3' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'clip');
  const removed = await api(`${present.path}/files`, regular, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).job.filesAvailable, false);
  assert.equal((await api(`${present.path}/files/mp4`, regular)).status, 410);
  await until(() => access(present.root).then(() => false, (error) => error.code === 'ENOENT'));
  assert.equal(db.prepare('SELECT media_bytes FROM jobs WHERE id = ?').get(present.id).media_bytes, 0);
  const { jobs } = await (await api('/jobs', regular)).json();
  assert.deepEqual(jobs.map(({ id, status }) => [id, status]), [[present.id, 'done']]);
  assert.equal(jobs[0].sourceUrl, 'https://www.youtube.com/watch?v=abcdefghijk');

  const review = await result({ user: other, status: 'review', expiresAt: Date.now() + hour });
  const reviewedRows = [{ start: 0, end: 2, text: 'Xin chào.' }, { start: 3, end: 4, text: 'Cảm ơn.' }];
  await writeFile(join(review.root, 'draft.json'), JSON.stringify({
    rows: reviewedRows, sourceCues: [], duration: 10, quality: { speechReview: [{ start: 2, end: 5 }] },
  }));
  const approve = (gapAction) => api(`${review.path}/approve`, other, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: reviewedRows, gapAction }),
  });
  assert.equal((await approve()).status, 409);
  await assert.rejects(access(join(review.root, 'approved.json')), { code: 'ENOENT' });
  assert.equal((await approve('keep-source')).status, 202);
  const approval = JSON.parse(await readFile(join(review.root, 'approved.json'), 'utf8'));
  assert.equal(approval.gapAction, 'keep-source');
  assert.deepEqual(approval.unresolvedSpeech, [{ start: 2, end: 3 }, { start: 4, end: 5 }]);

  const expiredOutput = await result({ expiresAt: Date.now() - 1, historyUntil: Date.now() + hour });
  assert.equal((await api(`${expiredOutput.path}/files/mp4`, regular)).status, 410);
  assert.equal((await api(expiredOutput.path, regular)).status, 200);
  const expiredHistory = await result({ expiresAt: Date.now() - 1, historyUntil: Date.now() - 1 });
  assert.equal((await api(expiredHistory.path, regular)).status, 404);
  const expiredReview = await result({ expiresAt: Date.now() - 1, historyUntil: Date.now() + hour, status: 'review' });
  assert.equal((await api(`${expiredReview.path}/draft`, regular)).status, 410);
  const legacy = await result({ duration: 2100, mode: null, updatedAt: Date.now() - 24 * hour });
  const finishedAt = Date.now() - hour;
  const oldPolicy = [];
  for (const [member, hours] of [[regular, 2], [admin, 24], [owner, 168]]) {
    const clip = await result({ user: member, readyAt: null, expiresAt: finishedAt + 3 * hour, updatedAt: Date.now() });
    oldPolicy.push({ member, hours, clip });
  }
  const interruptedRender = await result({ expiresAt: Date.now() + hour, bytes: 1 });
  const variant = join(interruptedRender.root, 'vietnamese-captioned.mp4');
  const unfinished = join(interruptedRender.root, `download-${randomUUID()}.mp4`);
  await writeFile(variant, 'captioned clip fixture');
  await writeFile(unfinished, 'partial clip fixture');
  const restartAt = Date.now();
  await stop();
  await start();
  await until(() => !db.prepare('SELECT id FROM jobs WHERE id = ?').get(expiredHistory.id));
  await assert.rejects(access(expiredOutput.root), { code: 'ENOENT' });
  await assert.rejects(access(expiredHistory.root), { code: 'ENOENT' });
  await until(() => db.prepare('SELECT status FROM jobs WHERE id = ?').get(expiredReview.id).status === 'failed');
  await assert.rejects(access(expiredReview.root), { code: 'ENOENT' });
  await assert.rejects(access(unfinished), { code: 'ENOENT' });
  assert.equal(db.prepare('SELECT media_bytes FROM jobs WHERE id = ?').get(interruptedRender.id).media_bytes,
    Buffer.byteLength('clip fixturecaptioned clip fixture'));
  const restored = (await (await api(legacy.path, regular)).json()).job;
  assert.equal(restored.filesAvailable, true);
  assert.ok(restored.filesExpiresAt >= restartAt + 2 * hour && restored.filesExpiresAt <= Date.now() + 2 * hour);
  for (const { member, hours, clip } of oldPolicy) {
    assert.equal((await (await api(clip.path, member)).json()).job.filesExpiresAt, finishedAt + hours * hour);
  }

  async function changeRole(role) {
    const response = await api(`/admin/users/${regular.id}/role`, owner, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }),
    });
    assert.equal(response.status, 200);
  }
  const ordinaryClip = oldPolicy[0].clip;
  await changeRole('admin');
  assert.equal((await (await api(ordinaryClip.path, regular)).json()).job.filesExpiresAt, finishedAt + 24 * hour);
  assert.equal((await api(`${present.path}/files/mp4`, regular)).status, 410);
  const earlierAdminOutput = await result({ readyAt: finishedAt - 2 * hour, expiresAt: finishedAt + 22 * hour });
  await changeRole('user');
  assert.equal((await (await api(ordinaryClip.path, regular)).json()).job.filesExpiresAt, finishedAt + 2 * hour);
  assert.equal((await api(`${earlierAdminOutput.path}/files/mp4`, regular)).status, 410);
  await changeRole('admin');
  assert.equal((await api(`${earlierAdminOutput.path}/files/mp4`, regular)).status, 410);
});
