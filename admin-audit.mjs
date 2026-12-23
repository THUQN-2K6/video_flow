export function ensureAdminAudit(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_audit (
      id INTEGER PRIMARY KEY, actor_id TEXT, actor_email TEXT,
      action TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL,
      outcome TEXT NOT NULL, status_code INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
  `);
}

export function recordAdminAudit(db, { actor, action, targetType, targetId }, outcome, status) {
  db.prepare(`
    INSERT INTO admin_audit (actor_id, actor_email, action, target_type, target_id, outcome, status_code, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(actor?.id ?? null, actor?.email ?? null, action, targetType, targetId, outcome, status, Date.now());
}

export function auditMutation(db, event, mutate) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = mutate();
    if (result) recordAdminAudit(db, event, 'success', event.successStatus ?? 200);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    recordAdminAudit(db, event, 'failure', error.status >= 400 && error.status < 600 ? error.status : 500);
    throw error;
  }
}
