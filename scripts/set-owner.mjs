import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { auditMutation, ensureAdminAudit } from '../src/admin/admin-audit.mjs';

const email = process.argv[2]?.trim().toLowerCase();
const path = resolve(process.env.VIDFLOW_DATA_DIR || '.data', 'studio.sqlite');

if (!email || process.argv.length !== 3) {
  console.error('Cách dùng: npm run set-owner -- email@example.com');
  process.exitCode = 1;
} else if (!existsSync(path)) {
  console.error('Hãy khởi động VidFlow và tạo tài khoản trước.');
  process.exitCode = 1;
} else {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    ensureAdminAudit(db);
    const hasState = db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'account_state'").get();
    const account = db.prepare(`SELECT id${hasState ? ', account_state' : ''} FROM users WHERE email = ?`).get(email);
    if (!account) throw new Error('Tài khoản chưa tồn tại.');
    const event = { action: 'set_owner', targetType: 'user', targetId: account.id };
    auditMutation(db, event, () => {
      const owner = db.prepare("SELECT id FROM users WHERE role = 'owner'").get();
      if (owner?.id === account.id) return;
      if (owner) throw Object.assign(new Error('VidFlow đã có Chủ admin khác.'), { status: 409 });
      if (hasState && account.account_state !== 'active') throw Object.assign(new Error('Hãy mở khóa tài khoản trước.'), { status: 409 });
      return db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(account.id);
    });
    console.log(`Chủ admin: ${email}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
