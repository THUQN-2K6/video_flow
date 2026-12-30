import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

test('admin account lifecycle, job management, and filtered audit export', { timeout: 15_000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'vidflow-admin-test-'));
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const env = { ...process.env, VIDFLOW_PORT: String(port), VIDFLOW_DATA_DIR: folder,
    VIDFLOW_TRUST_LOCAL_PROXY: '1',
    VIDFLOW_MODEL_DIR: join(folder, 'models'), VIDFLOW_SMTP_HOST: '127.0.0.1',
    VIDFLOW_SMTP_FROM: '', VIDFLOW_SMTP_USER: '', VIDFLOW_SMTP_PASSWORD: '' };

  const originalDb = new DatabaseSync(join(folder, 'studio.sqlite'));
  originalDb.exec(`CREATE TABLE users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL
  )`);
  const legacyId = randomUUID();
  originalDb.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(legacyId, 'Người dùng cũ', 'legacy@example.test', 'unused', 'unused', 'user', Date.now());
  originalDb.close();

  const child = spawn(process.execPath, ['server.mjs'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let db;
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { log += text; });
  t.after(async () => {
    db?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function api(path, cookie, method = 'GET', body, headers = {}) {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method, headers: { ...headers, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, data: response.status === 204 ? null : await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';', 1)[0], attachment: response.headers.get('content-disposition') };
  }

  for (let i = 0; i < 80; i++) {
    assert.equal(child.exitCode, null, log);
    try { if ((await api('/session')).status === 200) break; } catch { /* Wait for startup. */ }
    await wait(40);
  }
  const password = 'vidflow-admin-test-password';
  const ownerEmail = 'owner@example.test';
  const owner = await api('/register', null, 'POST', { name: 'Chủ thử nghiệm', email: ownerEmail, password });
  assert.equal(owner.status, 201);
  execFileSync(process.execPath, ['scripts/set-owner.mjs', ownerEmail], { env, windowsHide: true });
  assert.equal((await api(`/admin/users/${legacyId}`, owner.cookie)).data.user.state, 'active');
  assert.equal((await api(`/admin/users/${legacyId}`, owner.cookie)).data.user.country, null);

  const create = (name, email, cookie = owner.cookie) => api('/admin/users', cookie, 'POST', { name, email, password });
  const login = (email, ip) => api('/login', null, 'POST', { email, password }, ip && { 'X-Forwarded-For': ip });
  const firstEmail = 'an@example.test';
  const secondEmail = 'joan@example.test';
  const name = 'Nguyễn Văn An';
  const first = await create(name, firstEmail);
  const second = await create(name, secondEmail);
  assert.equal(first.status, 201);
  assert.equal(first.cookie, undefined);
  assert.equal(second.status, 201);
  assert.equal((await create('Email trùng', firstEmail)).status, 409);
  const firstId = first.data.user.id;
  const secondId = second.data.user.id;
  const firstPath = `/admin/users/${firstId}`;
  const secondPath = `/admin/users/${secondId}`;
  const firstSession = await login(firstEmail, '8.8.8.8');
  const otherSession = await login(secondEmail);
  const origin = `http://127.0.0.1:${port}`;
  const navigation = (path, cookie) => fetch(`${origin}${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  assert.doesNotMatch(await (await navigation('/')).text(), /id="admin-link"|href="\/admin/);
  assert.equal((await api('/session')).data.user, null);
  assert.equal('adminPath' in (await api('/session', firstSession.cookie)).data.user, false);
  assert.equal('adminPath' in (await api('/jobs', firstSession.cookie)).data, false);
  for (const path of ['/admin', '/admin/limits', '/admin/storage', '/admin/login', '/admin.js', '/admin.css', '/admin-routes.mjs']) {
    for (const cookie of [undefined, firstSession.cookie]) {
      const response = await navigation(path, cookie);
      assert.equal(response.status, 404, path);
      assert.doesNotMatch(await response.text(), /admin-layout|Quản trị/);
    }
  }
  assert.equal((await api('/admin/users', firstSession.cookie)).status, 403);
  assert.equal((await api('/admin/downloads', firstSession.cookie)).status, 403);
  assert.equal((await api('/admin/downloads')).status, 401);
  assert.equal((await api(`${secondPath}/role`, owner.cookie, 'PATCH', { role: 'admin' })).status, 200);
  for (const cookie of [owner.cookie, otherSession.cookie]) {
    assert.equal((await api('/session', cookie)).data.user.adminPath, '/admin');
    assert.equal((await api('/jobs', cookie)).data.adminPath, '/admin');
    for (const path of ['/admin', '/admin/limits', '/admin.js', '/admin.css', '/admin-routes.mjs']) {
      assert.equal((await navigation(path, cookie)).status, 200, path);
    }
  }
  assert.equal((await create('Tạo trái quyền', 'third@example.test', otherSession.cookie)).status, 403);
  assert.equal((await api(firstPath, otherSession.cookie, 'PATCH', { name: 'Sửa trái quyền' })).status, 403);
  assert.equal((await api(`${firstPath}/role`, otherSession.cookie, 'PATCH', { role: 'admin' })).status, 403);
  assert.equal((await api(firstPath, owner.cookie, 'PATCH', { name: '  Đỗ Ngọc   An  ' })).data.user.name, 'Đỗ Ngọc An');
  const unaccented = await api('/admin/users?q=do%20ngoc&role=user&state=active', otherSession.cookie);
  assert.deepEqual(unaccented.data.users.map(({ id }) => id), [firstId]);
  assert.equal(unaccented.data.users[0].country, 'US');
  assert.ok(unaccented.data.users[0].countrySeenAt);
  assert.deepEqual(unaccented.data.countries, ['US']);

  const countrySeenAt = unaccented.data.users[0].countrySeenAt;
  const usIp = { 'X-Forwarded-For': '::ffff:8.8.8.8' };
  const singaporeIp = { 'X-Forwarded-For': '2404:6800:4003:c00::65' };
  assert.equal((await api('/jobs', firstSession.cookie, 'GET', null, usIp)).status, 200);
  assert.equal((await api(firstPath, owner.cookie)).data.user.countrySeenAt, countrySeenAt);
  const movedSession = await api('/session', firstSession.cookie, 'GET', null, singaporeIp);
  assert.equal(movedSession.data.user.id, firstId);
  assert.equal('country_code' in movedSession.data.user, false);
  const movedAccount = await api('/admin/users?country=SG', owner.cookie);
  assert.deepEqual(movedAccount.data.users.map(({ id, country }) => [id, country]), [[firstId, 'SG']]);
  assert.equal((await api('/jobs', firstSession.cookie, 'GET', null, usIp)).status, 200);
  assert.equal((await api(firstPath, owner.cookie)).data.user.country, 'US');

  const countryPath = `${firstPath}/country`;
  assert.equal((await api(countryPath, otherSession.cookie, 'PATCH', { country: 'VN' })).status, 403);
  assert.equal((await api(countryPath, owner.cookie, 'PATCH', { country: 'ZZ' })).status, 400);
  assert.ok((await api(firstPath, owner.cookie)).data.countryChoices.includes('VN'));
  assert.equal((await api(countryPath, owner.cookie, 'PATCH', { country: 'VN' })).data.user.countryOverride, 'VN');
  await api('/session', firstSession.cookie, 'GET', null, singaporeIp);
  assert.equal((await api(firstPath, otherSession.cookie)).data.user.country, 'VN');
  assert.deepEqual((await api('/admin/users?country=VN', otherSession.cookie)).data.users.map(({ id }) => id), [firstId]);
  assert.deepEqual((await api('/admin', otherSession.cookie)).data.countries, [{ country: 'VN', accounts: 1 }]);
  assert.equal((await api(countryPath, owner.cookie, 'PATCH', { country: '' })).data.user.country, 'SG');
  await api('/session', firstSession.cookie, 'GET', null, usIp);

  const secondFirstSession = await login(firstEmail);
  const revoked = await api(`${firstPath}/revoke-sessions`, owner.cookie, 'POST');
  assert.equal(revoked.data.sessionsRevoked, 2);
  assert.equal((await api('/session', firstSession.cookie)).data.user, null);
  assert.equal((await api('/session', secondFirstSession.cookie)).data.user, null);
  const renewed = await login(firstEmail);
  assert.equal(renewed.status, 200);
  const token = 'a'.repeat(64);
  db = new DatabaseSync(join(folder, 'studio.sqlite'));
  db.prepare('INSERT INTO password_resets VALUES (?, ?, ?, ?)').run(firstId, token, Date.now(), Date.now() + 60_000);
  const locked = await api(`${firstPath}/state`, owner.cookie, 'PATCH', { state: 'locked' });
  assert.equal(locked.data.user.state, 'locked');
  assert.equal(db.prepare('SELECT count(*) AS total FROM password_resets WHERE user_id = ?').get(firstId).total, 0);
  assert.equal((await api('/session', renewed.cookie)).data.user, null);
  assert.equal((await login(firstEmail)).status, 403);
  assert.equal((await api(`${firstPath}/role`, owner.cookie, 'PATCH', { role: 'admin' })).status, 409);
  assert.equal((await api(`/admin/users/${owner.data.user.id}`, owner.cookie, 'DELETE')).status, 403);

  const seedJob = async (userId, title, status) => {
    const id = randomUUID();
    db.prepare(`INSERT INTO jobs (id, user_id, title, source_type, source_language, quality, audio_mode, status, stage, created_at, updated_at)
      VALUES (?, ?, ?, 'upload', 'auto', 720, 'replace', ?, ?, ?, ?)`).run(id, userId, title, status, status, Date.now(), Date.now());
    const jobDir = join(folder, 'jobs', id);
    await mkdir(jobDir);
    await writeFile(join(jobDir, 'fixture.txt'), 'synthetic file');
    return { id, path: `/admin/jobs/${id}`, jobDir };
  };
  const finished = await seedJob(firstId, 'Video đã xong', 'done');
  const queued = await seedJob(firstId, 'Video đang chờ', 'queued');
  const unrelated = await seedJob(secondId, 'Video tài khoản khác', 'done');
  db.prepare('UPDATE jobs SET output_voice = ? WHERE id = ?').run('vi/vi_VN/vais1000/medium', finished.id);
  const filtered = await api(`/admin/jobs?userId=${firstId}`, otherSession.cookie);
  assert.deepEqual(new Set(filtered.data.jobs.map(({ id }) => id)), new Set([finished.id, queued.id]));
  assert.equal(filtered.data.account.id, firstId);
  assert.equal(filtered.data.jobs.find(({ id }) => id === finished.id).outputVoice, 'vi/vi_VN/vais1000/medium');
  assert.equal((await api(finished.path, otherSession.cookie, 'PATCH', { title: '  Tiêu đề mới  ' })).data.job.title, 'Tiêu đề mới');
  assert.equal(db.prepare('SELECT custom_title FROM jobs WHERE id = ?').get(finished.id).custom_title, 1);
  assert.equal((await api(`${finished.path}/cancel`, otherSession.cookie, 'POST')).status, 409);
  assert.equal((await api(queued.path, owner.cookie, 'DELETE')).status, 409);
  assert.equal((await api(`${queued.path}/cancel`, otherSession.cookie, 'POST')).data.job.status, 'cancelled');
  await assert.rejects(access(queued.jobDir), { code: 'ENOENT' });
  assert.equal((await api(finished.path, otherSession.cookie, 'DELETE')).status, 403);
  assert.equal((await api(firstPath, owner.cookie, 'DELETE')).status, 204);
  assert.equal((await api(firstPath, owner.cookie)).data.user.state, 'archived');
  assert.ok(db.prepare('SELECT id FROM jobs WHERE id = ?').get(finished.id));
  assert.equal((await create('Email của hồ sơ lưu trữ', firstEmail)).status, 409);
  assert.equal((await api(`${firstPath}/state`, owner.cookie, 'PATCH', { state: 'active' })).status, 200);
  const restored = await login(firstEmail);
  assert.equal(restored.status, 200);
  assert.equal((await api(`/jobs/${finished.id}`, restored.cookie)).data.job.title, 'Tiêu đề mới');
  assert.equal((await api(`/jobs/${unrelated.id}`, restored.cookie)).status, 404);
  const downloadBase = `http://127.0.0.1:${port}/api/jobs/${finished.id}/files`;
  const headers = { Cookie: restored.cookie, 'X-Forwarded-For': '2404:6800:4003:c00::65' };
  await writeFile(join(finished.jobDir, 'vietnamese.srt'), '1\n00:00:00,000 --> 00:00:01,000\nTest\n');
  await writeFile(join(finished.jobDir, 'vietnamese.vtt'), 'WEBVTT\n');
  const head = await fetch(`${downloadBase}/srt`, { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  for (const [type, status, extra] of [['srt', 206, { Range: 'bytes=0-3' }], ['captions', 200], ['trace', 404]]) {
    const response = await fetch(`${downloadBase}/${type}`, { headers: { ...headers, ...extra } });
    assert.equal(response.status, status);
    await response.arrayBuffer();
  }
  assert.deepEqual((await api('/admin', otherSession.cookie)).data.downloads, { total: 0, accounts: 0 });
  const response = await fetch(`${downloadBase}/srt`, { headers });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Test/);
  const recent = await api(`/admin/downloads?country=SG&format=srt&q=tieu%20de&userId=${firstId}`, otherSession.cookie);
  assert.equal(recent.data.pagination.total, 1);
  assert.deepEqual(recent.data.countries, ['SG']);
  assert.equal(recent.data.downloads[0].jobId, finished.id);
  assert.equal(recent.data.downloads[0].language, 'vi');
  assert.equal(recent.data.downloads[0].country, 'SG');
  assert.equal('ip' in recent.data.downloads[0], false);
  assert.equal((await api('/admin/downloads?country=unknown', otherSession.cookie)).data.pagination.total, 0);
  assert.equal((await api('/admin/downloads?country=SG&from=1&to=2', otherSession.cookie)).data.pagination.total, 0);
  assert.equal((await api('/admin/downloads?country=XX', otherSession.cookie)).status, 400);
  assert.equal((await api('/admin/users?country=SG', otherSession.cookie)).data.users[0].country, 'SG');
  await writeFile(join(finished.jobDir, 'vietnamese-clean.mp4'), Buffer.from('synthetic video'));
  assert.equal((await api(`/jobs/${finished.id}/download/mp4-clean`, restored.cookie)).data.preparing, false);
  for (const type of ['preview', 'mp4-clean']) {
    const mp4 = await fetch(`${downloadBase}/${type}`, { headers: { Cookie: restored.cookie } });
    assert.equal(mp4.status, 200);
    await mp4.arrayBuffer();
  }
  const local = await api('/admin/downloads?country=unknown', otherSession.cookie);
  assert.deepEqual(local.data.downloads.map(({ format }) => format), ['mp4-clean']);
  const overview = await api('/admin', otherSession.cookie);
  assert.deepEqual(overview.data.downloads, { total: 2, accounts: 1 });
  assert.equal(overview.data.knownCountries, 1);
  assert.deepEqual(overview.data.countries, [{ country: 'SG', accounts: 1 }]);

  const storage = '/admin/storage';
  const storedResult = `${storage}/jobs/${finished.id}/files`;
  assert.equal((await fetch(`${origin}${storage}`, { headers: { Cookie: otherSession.cookie } })).status, 200);
  assert.equal((await api(storage)).status, 401);
  assert.equal((await api(storage, restored.cookie)).status, 403);
  assert.equal((await api(storedResult, restored.cookie, 'DELETE')).status, 403);
  const stored = await api(storage, otherSession.cookie);
  assert.ok(stored.data.usage.dataBytes > stored.data.usage.jobBytes);
  assert.ok(stored.data.jobs.find(({ id }) => id === finished.id).files.some(({ name }) => name === 'vietnamese-clean.mp4'));
  const resultPreview = await fetch(`${origin}/api${storedResult}/vietnamese-clean.mp4`, {
    headers: { Cookie: otherSession.cookie, Range: 'bytes=0-3' },
  });
  assert.equal(resultPreview.status, 206);
  assert.equal(await resultPreview.text(), 'synt');
  assert.equal((await api(`${storedResult}/fixture.txt`, otherSession.cookie)).status, 404);

  await mkdir(join(folder, 'qa'));
  await mkdir(join(folder, 'models'));
  await writeFile(join(folder, 'qa', 'Bản thử.mp4'), 'test export');
  await writeFile(join(folder, 'qa', 'notes.txt'), 'private notes');
  await writeFile(join(folder, 'models', 'protected.mp4'), 'protected file');
  await symlink(join(folder, 'models'), join(folder, 'qa', 'model-link'), 'junction');
  const browse = await api(`${storage}/browse?path=qa`, owner.cookie);
  assert.deepEqual(browse.data.entries.map(({ name }) => name), ['Bản thử.mp4']);
  const storageFile = (path) => `${storage}/file?${new URLSearchParams({ path })}`;
  for (const path of ['../outside.mp4', 'models/protected.mp4', 'qa/model-link/protected.mp4',
    `jobs/${finished.id}/vietnamese-clean.mp4`, 'qa/notes.txt', 'studio.sqlite']) {
    assert.equal((await api(storageFile(path), owner.cookie, 'DELETE')).status, 404);
  }
  const auxiliary = storageFile('qa/Bản thử.mp4');
  const exportedVideo = await fetch(`${origin}/api${auxiliary}&download=1`, { headers: { Cookie: otherSession.cookie } });
  assert.equal(exportedVideo.status, 200);
  assert.match(exportedVideo.headers.get('content-disposition'), /^attachment/);
  assert.equal(await exportedVideo.text(), 'test export');
  assert.equal((await api(auxiliary, otherSession.cookie, 'DELETE')).status, 204);
  await assert.rejects(access(join(folder, 'qa', 'Bản thử.mp4')), { code: 'ENOENT' });
  await access(join(folder, 'models', 'protected.mp4'));
  assert.equal((await api(storedResult, otherSession.cookie, 'DELETE')).status, 204);
  const preserved = await api(`/jobs/${finished.id}`, restored.cookie);
  assert.equal(preserved.data.job.title, 'Tiêu đề mới');
  assert.equal(preserved.data.job.filesAvailable, false);
  await assert.rejects(access(finished.jobDir), { code: 'ENOENT' });
  for (const action of ['purge_job_files', 'delete_storage_file']) {
    const log = await api(`/admin/audit?action=${action}`, owner.cookie);
    assert.ok(log.data.entries.some((entry) => entry.actor === secondEmail && entry.outcome === 'success'));
  }

  assert.equal((await api(finished.path, owner.cookie, 'DELETE')).status, 204);
  await assert.rejects(access(finished.jobDir), { code: 'ENOENT' });
  assert.equal((await api(`/jobs/${finished.id}`, restored.cookie)).status, 404);
  assert.equal((await api('/admin/downloads', otherSession.cookie)).data.downloads[0].title, 'Tiêu đề mới');

  const auditPath = `/admin/audit?outcome=failure&q=${firstId}`;
  const failed = await api(auditPath, otherSession.cookie);
  assert.ok(failed.data.entries.some(({ action, statusCode }) => action === 'grant_admin' && statusCode === 403));
  const exported = await api('/admin/audit/export?action=delete_job', owner.cookie);
  assert.match(exported.attachment, /vidflow-nhat-ky-quan-tri\.json/);
  assert.ok(exported.data.entries.some(({ targetId, outcome }) => targetId === finished.id && outcome === 'success'));
  assert.ok(exported.data.entries.some(({ targetId, outcome }) => targetId === finished.id && outcome === 'failure'));
  assert.ok(exported.data.entries.every(({ action }) => action === 'delete_job'));
  assert.equal((await api('/admin/audit/export', restored.cookie)).status, 403);
});
