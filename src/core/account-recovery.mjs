import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import nodemailer from 'nodemailer';

const resetMinutes = 20;
const resendDelay = 60_000;
const resetMessage = 'Nếu email đã được đăng ký, bạn sẽ nhận được liên kết đặt lại mật khẩu. Hãy kiểm tra cả thư rác.';
const invalidLink = 'Liên kết đặt lại mật khẩu không hợp lệ, đã hết hạn hoặc đã dùng. Hãy yêu cầu liên kết mới.';

function resetMailer(readEmail, origin) {
  const file = new URL('../../.env', import.meta.url);
  const env = existsSync(file) ? parseEnv(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
  const setting = (key) => (process.env[`VIDFLOW_SMTP_${key}`] ?? env[`VIDFLOW_SMTP_${key}`] ?? '').trim();
  const host = setting('HOST') || 'smtp.gmail.com';
  const port = Number(setting('PORT') || (host === 'smtp.gmail.com' ? 465 : 587));
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const user = setting('USER');
  const pass = setting('PASSWORD');
  const from = readEmail(setting('FROM') || user);
  if (!from || !Number.isInteger(port) || port < 1 || port > 65535 ||
    Boolean(user) !== Boolean(pass) || (!loopback && !user)) return null;

  const secure = port === 465;
  const transport = nodemailer.createTransport({
    host, port, secure, requireTLS: !secure && (!loopback || Boolean(user)),
    auth: user ? { user, pass: host === 'smtp.gmail.com' ? pass.replace(/\s/g, '') : pass } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
  });
  return async (email, token) => {
    const link = new URL(`/#reset-password=${token}`, origin);
    await transport.sendMail({
      from: { name: 'VidFlow Studio', address: from },
      to: { address: email, name: '' },
      subject: 'Đặt lại mật khẩu VidFlow Studio',
      text: `Mở liên kết trên máy đang chạy VidFlow Studio để đặt lại mật khẩu:\n\n${link}\n\n` +
        `Liên kết dùng một lần và có hiệu lực trong ${resetMinutes} phút. ` +
        'Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua thư này.',
    });
  };
}

export function setupAccountRecovery({ db, RequestError, readEmail, newPassword, fingerprint, origin }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS password_resets (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE, requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
  `);
  const sendMail = resetMailer(readEmail, origin);
  const findAccount = db.prepare("SELECT id, email FROM users WHERE email = ? AND account_state = 'active'");
  const issueToken = db.prepare(`
    INSERT INTO password_resets (user_id, token_hash, requested_at, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash,
      requested_at = excluded.requested_at, expires_at = excluded.expires_at
    WHERE password_resets.requested_at <= ?
  `);
  const removeToken = db.prepare('DELETE FROM password_resets WHERE token_hash = ?');
  const validToken = `token_hash = ? AND expires_at > ?
    AND EXISTS (SELECT 1 FROM users WHERE id = password_resets.user_id AND account_state = 'active')`;
  const findToken = db.prepare(`SELECT 1 FROM password_resets WHERE ${validToken}`);
  const consumeToken = db.prepare(`DELETE FROM password_resets WHERE ${validToken} RETURNING user_id`);
  const replacePassword = db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?');
  const revokeSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');

  async function deliver(email) {
    const account = findAccount.get(email);
    if (!account) return;
    const token = randomBytes(32).toString('hex');
    const hash = fingerprint(token);
    const now = Date.now();
    if (!issueToken.run(account.id, hash, now, now + resetMinutes * 60_000, now - resendDelay).changes) return;
    try {
      await sendMail(account.email, token);
    } catch (error) {
      removeToken.run(hash);
      throw error;
    }
  }

  function requestLink(email) {
    if (!sendMail) throw new RequestError(503, 'Gửi email đặt lại mật khẩu chưa được cấu hình. Hãy liên hệ quản trị viên.');
    // A request for an unknown email has the same HTTP response as a known one.
    setImmediate(() => void deliver(email).catch((error) => console.error('Password reset email:', error.code || 'FAILED')));
    return resetMessage;
  }

  async function reset(token, password) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new RequestError(400, invalidLink);
    const tokenHash = fingerprint(token);
    if (!findToken.get(tokenHash, Date.now())) throw new RequestError(400, invalidLink);
    const { salt, hash } = await newPassword(password);

    db.exec('BEGIN IMMEDIATE');
    try {
      const record = consumeToken.get(tokenHash, Date.now());
      if (!record) throw new RequestError(400, invalidLink);
      replacePassword.run(salt, hash, record.user_id);
      revokeSessions.run(record.user_id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { requestLink, reset };
}
