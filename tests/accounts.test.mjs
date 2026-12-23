import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

function captureSmtp(messages) {
  return createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 localhost ESMTP\r\n');
    let buffer = '';
    let body = null;
    let recipient;
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (body && line === '.') {
          messages.push({ recipient, text: body.join('\r\n').replace(/=\r\n/g, '').replace(/=3D/g, '=') });
          body = null;
          socket.write('250 Accepted\r\n');
        } else if (body) body.push(line);
        else if (line.startsWith('EHLO ')) socket.write('250 localhost\r\n');
        else if (line.startsWith('MAIL FROM:')) socket.write('250 OK\r\n');
        else if (line.startsWith('RCPT TO:')) {
          recipient = line.slice('RCPT TO:'.length);
          socket.write('250 OK\r\n');
        } else if (line === 'DATA') {
          body = [];
          socket.write('354 End with a dot\r\n');
        } else if (line === 'QUIT') socket.end('221 Bye\r\n');
        else socket.write('500 Unexpected command\r\n');
      }
    });
  });
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function until(fn) {
  for (let i = 0; i < 100; i++) {
    const result = await fn();
    if (result) return result;
    await wait(30);
  }
  assert.fail('Timed out waiting for VidFlow or the local mail capture');
}

test('account registration and password recovery with temporary SQLite and local SMTP', { timeout: 15_000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'vidflow-accounts-'));
  const messages = [];
  const smtp = captureSmtp(messages);
  const smtpPort = await listen(smtp);
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    windowsHide: true,
    env: { ...process.env, VIDFLOW_PORT: String(port), VIDFLOW_DATA_DIR: folder, VIDFLOW_TRUST_LOCAL_PROXY: '0',
      VIDFLOW_SMTP_HOST: '127.0.0.1', VIDFLOW_SMTP_PORT: String(smtpPort),
      VIDFLOW_SMTP_FROM: 'studio@example.test', VIDFLOW_SMTP_USER: '', VIDFLOW_SMTP_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOutput = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { serverOutput += text; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    await new Promise((resolve) => smtp.close(resolve));
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function api(path, body, cookie) {
    const response = await fetch(`${origin}/api/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
      body: body && JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json();
    return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
  }

  await until(async () => {
    assert.equal(child.exitCode, null, serverOutput);
    try { return (await api('session')).status === 200; } catch { return false; }
  });
  const email = 'vidflow.account@gmail.com';
  const name = 'Nguyễn Văn An';
  const password = 'old-password-for-test';
  const created = await api('register', { email, name, password });
  assert.equal(created.status, 201);
  for (const duplicate of [
    { email: 'VIDFLOW.ACCOUNT@gmail.com', name: 'Người Khác' },
    { email: 'vidflowaccount+studio@googlemail.com', name: 'Người Khác' },
  ]) {
    const response = await api('register', { ...duplicate, password });
    assert.equal(response.status, 409);
    assert.match(response.data.error, /Email này đã được đăng ký/);
  }
  const otherEmail = 'vidflow.account2@gmail.com';
  const sameName = await api('register', { email: otherEmail, name, password });
  assert.equal(sameName.status, 201);
  assert.equal(sameName.data.user.name, name);
  assert.notEqual(sameName.data.user.id, created.data.user.id);

  const race = await Promise.all(['duplicate.address@gmail.com', 'duplicateaddress+tag@googlemail.com'].map((email, index) => api('register', {
    email, name: `Tài khoản đồng thời ${index + 1}`, password,
  })));
  assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);

  const sameNameSession = await api('login', { email: otherEmail, password });
  assert.equal(sameNameSession.status, 200);
  const secondSession = await api('login', { email, password });
  assert.equal(secondSession.status, 200);
  const known = await api('forgot-password', { email });
  const unknown = await api('forgot-password', { email: 'unknown@example.test' });
  assert.deepEqual(known, unknown);
  assert.equal(known.status, 202);
  assert.equal((await api('forgot-password', { email })).status, 202);
  const message = await until(() => messages[0]);
  assert.equal(message.recipient, `<${email}>`);
  const token = message.text.match(new RegExp(`${origin}/#reset-password=([a-f0-9]{64})`))?.[1];
  assert.ok(token);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const db = new DatabaseSync(join(folder, 'studio.sqlite'));
  try {
    const session = await fetch(`${origin}/api/session`, {
      headers: { Cookie: created.cookie, 'X-Forwarded-For': '8.8.8.8' },
    });
    assert.equal((await session.json()).user.id, created.data.user.id);
    assert.equal(db.prepare('SELECT country_code FROM users WHERE id = ?').get(created.data.user.id).country_code, null);
    const entry = db.prepare('SELECT token_hash, expires_at, requested_at FROM password_resets').get();
    assert.equal(entry.token_hash, tokenHash);
    assert.equal(entry.expires_at - entry.requested_at, 20 * 60_000);
    db.prepare('UPDATE password_resets SET expires_at = ?').run(Date.now() - 1);
    assert.equal((await api('reset-password', { token, password: 'new-password-for-test' })).status, 400);
    db.prepare('UPDATE password_resets SET expires_at = ?').run(Date.now() + 60_000);
  } finally { db.close(); }
  assert.equal(messages.length, 1);
  const newPassword = 'new-password-for-test';
  const resets = await Promise.all([
    api('reset-password', { token, password: newPassword }),
    api('reset-password', { token, password: newPassword }),
  ]);
  assert.deepEqual(resets.map(({ status }) => status).sort(), [204, 400]);
  assert.equal((await api('session', null, created.cookie)).data.user, null);
  assert.equal((await api('session', null, secondSession.cookie)).data.user, null);
  assert.equal((await api('session', null, sameNameSession.cookie)).data.user.email, otherEmail);
  assert.equal((await api('login', { email, password })).status, 401);
  assert.equal((await api('login', { email, password: newPassword })).status, 200);
});
