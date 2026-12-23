import { isIP } from 'node:net';
import { hasFlag } from 'country-flag-icons';
import geoip from 'geoip-country';

export const downloadFormats = ['mp4', 'mp4-clean', 'mp4-captioned', 'srt', 'trace'];
const countryRefreshInterval = 15 * 60_000;

export function isCountryCode(value) {
  return typeof value === 'string' && /^[A-Z]{2}$/.test(value) && hasFlag(value);
}

export function accessCountry(req) {
  const ip = req.ip;
  const code = isIP(ip) ? geoip.lookup(ip)?.country : null;
  return isCountryCode(code) ? code : null;
}

export function setupAdminActivity(db) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'country_code'").get()) {
    db.exec('ALTER TABLE users ADD COLUMN country_code TEXT');
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'country_seen_at'").get()) {
    db.exec('ALTER TABLE users ADD COLUMN country_seen_at INTEGER');
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'country_override'").get()) {
    db.exec('ALTER TABLE users ADD COLUMN country_override TEXT');
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS users_country ON users (country_code);
    CREATE TABLE IF NOT EXISTS file_downloads (
      id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      job_id TEXT NOT NULL, title TEXT NOT NULL, target_language TEXT NOT NULL,
      format TEXT NOT NULL, country_code TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS downloads_time ON file_downloads (created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS downloads_country ON file_downloads (country_code, created_at DESC);
    CREATE INDEX IF NOT EXISTS downloads_user ON file_downloads (user_id, created_at DESC);
  `);
  const updateCountry = db.prepare(`
    UPDATE users SET country_code = ?, country_seen_at = ?
    WHERE id = ? AND (country_seen_at IS NULL OR country_seen_at <= ?)
  `);
  const insertDownload = db.prepare(`
    INSERT INTO file_downloads (user_id, job_id, title, target_language, format, country_code, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function rememberCountry(userId, country, observedAt) {
    if (country) updateCountry.run(country, observedAt, userId, observedAt);
  }

  function observeAccess(user, country, observedAt) {
    if (country && (country !== user.country_code
      || observedAt - (user.country_seen_at ?? 0) >= countryRefreshInterval)) {
      rememberCountry(user.id, country, observedAt);
    }
  }

  function recordDownload(job, format, country, observedAt) {
    db.exec('BEGIN');
    try {
      insertDownload.run(job.user_id, job.id, job.title, job.target_language, format, country, Date.now());
      rememberCountry(job.user_id, country, observedAt);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { observeAccess, rememberCountry, recordDownload };
}
