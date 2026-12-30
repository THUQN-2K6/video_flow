import express from 'express';
import multer from 'multer';
import { createHash, randomBytes, randomUUID, scrypt as callbackScrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import outputLanguages from './profiles/languages.json' with { type: 'json' };
import { createAdminRouter, hasAdminAccess } from './src/admin/admin.mjs';
import { auditMutation, ensureAdminAudit, recordAdminAudit } from './src/admin/admin-audit.mjs';
import { accessCountry, setupAdminActivity } from './src/admin/admin-activity.mjs';
import { setupAccountRecovery } from './src/core/account-recovery.mjs';
import { createFlagHandler, flagDirectory } from './src/core/country-flags.mjs';
import { createDevReload } from './src/core/dev-reload.mjs';
import { createJobRetention, filesExpired } from './src/media/job-retention.mjs';
import { DiskCapacityError, orderedOverlap, requireDiskSpace } from './src/media/media-capacity.mjs';
import { uncoveredSpeech } from './client_user/speech-coverage.mjs';
import { configuredLimit, durationModes, historyLifetime, hour, minute,
  queueLimit, setupMediaPolicies, workingFilesLifetime, workspaceBudget } from './src/media/media-policy.mjs';
import { adminHome, adminPage } from './client_admin/admin-routes.mjs';
import { baseVideoFile, bytesForMegabytes, cleanFailedJob, cleanJob, data, directoryBytes, downloadFiles,
  ensureVoicePreview, jobDirectory, jobsDirectory, mediaReady, mediaRoot, prepareMp4Download, processJob, videoLink,
  videoPlatforms } from './src/media/media.mjs';

const port = Number(process.env.VIDFLOW_PORT || 3000);
const host = '127.0.0.1';
const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
const app = express();
if (process.env.VIDFLOW_TRUST_LOCAL_PROXY === '1') app.set('trust proxy', 'loopback');
const sessionAge = 14 * 24 * 60 * 60_000;
const uploadDirectory = join(mediaRoot, 'uploads');
const sourceLanguages = new Set(['auto', ...Object.keys(outputLanguages)]);
const languageChoices = Object.entries(outputLanguages).map(([code, { name, native, voices }]) => ({ code, name, native, voices }));
const scrypt = promisify(callbackScrypt);
const downloadStates = new Map();
const submissions = new Map();
const openFiles = new Map();
const jobFilesBusy = (id) => activeJob?.id === id || [...openFiles.values()].some((entry) => entry.id === id);
const mediaBudget = bytesForMegabytes(Math.min(1_048_576, configuredLimit('VIDFLOW_MEDIA_BUDGET_MB', 24 * 1024)));
const removableJobStatuses = ['done', 'failed', 'review', 'cancelled'];
const dummySalt = randomBytes(16).toString('hex');

mkdirSync(uploadDirectory, { recursive: true });
mkdirSync(jobsDirectory, { recursive: true });
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(join(data, 'studio.sqlite'));
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL,
    account_state TEXT NOT NULL DEFAULT 'active' CHECK(account_state IN ('active', 'locked', 'archived'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner ON users (role) WHERE role = 'owner';
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL,
    source_type TEXT NOT NULL, source_url TEXT, source_language TEXT NOT NULL,
    target_language TEXT NOT NULL DEFAULT 'vi', output_voice TEXT,
    quality INTEGER NOT NULL, audio_mode TEXT NOT NULL, status TEXT NOT NULL,
    burn_captions INTEGER NOT NULL DEFAULT 0, custom_title INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0, retry_available INTEGER NOT NULL DEFAULT 0,
    stage TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0, error TEXT, duration REAL, detected_language TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS jobs_user_created ON jobs (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS jobs_queue ON jobs (status, created_at);
  CREATE INDEX IF NOT EXISTS jobs_admin_updated ON jobs (updated_at DESC, id DESC);
`);
for (const [column, definition] of Object.entries({
  burn_captions: 'INTEGER NOT NULL DEFAULT 0', retry_count: 'INTEGER NOT NULL DEFAULT 0',
  retry_available: 'INTEGER NOT NULL DEFAULT 0', target_language: "TEXT NOT NULL DEFAULT 'vi'", output_voice: 'TEXT',
  custom_title: 'INTEGER NOT NULL DEFAULT 0',
  duration_mode: 'TEXT', files_expires_at: 'INTEGER', history_expires_at: 'INTEGER', files_purged_at: 'INTEGER',
  media_bytes: 'INTEGER NOT NULL DEFAULT 0', output_ready_at: 'INTEGER',
})) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('jobs') WHERE name = ?").get(column)) {
    db.exec(`ALTER TABLE jobs ADD COLUMN ${column} ${definition}`);
  }
}
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'account_state'").get()) {
  db.exec("ALTER TABLE users ADD COLUMN account_state TEXT NOT NULL DEFAULT 'active' CHECK(account_state IN ('active', 'locked', 'archived'))");
}
ensureAdminAudit(db);
const mediaPolicies = setupMediaPolicies(db);
const adminActivity = setupAdminActivity(db);
const retention = createJobRetention(db, {
  uploadDirectory,
  busy: jobFilesBusy,
  onPurge: clearDownloadStates,
  policies: mediaPolicies,
});

class RequestError extends Error {
  constructor(status, message, reviewJobId) {
    super(message);
    this.status = status;
    this.reviewJobId = reviewJobId;
  }
}

const duplicateRegistration = 'Email này đã được đăng ký. Hãy dùng địa chỉ email khác để tạo tài khoản.';
db.function('registration_email', { deterministic: true }, (email) => {
  const address = email.trim().toLowerCase();
  const gmail = /^([^@]+)@(?:gmail|googlemail)\.com$/.exec(address);
  return gmail ? `${gmail[1].split('+', 1)[0].replaceAll('.', '')}@gmail.com` : address;
});
const duplicateAccount = 'SELECT 1 FROM users WHERE registration_email(email) = registration_email(?)';
const findRegistration = db.prepare(`${duplicateAccount} LIMIT 1`);
const insertAccount = db.prepare(`
  INSERT INTO users (id, name, email, salt, password_hash, role, created_at)
  SELECT ?, ?, ?, ?, ?, 'user', ? WHERE NOT EXISTS (${duplicateAccount})
  ON CONFLICT(email) DO NOTHING
  RETURNING id, name, email, role, created_at, account_state, country_code, country_seen_at, duration_modes_override, retention_hours_override
`);
const recovery = setupAccountRecovery({
  db, RequestError, readEmail, newPassword, fingerprint, origin: `http://${host}:${port}`,
});

async function updateInterrupted() {
  const interrupted = db.prepare("SELECT * FROM jobs WHERE status = 'running'").all();
  const markFailed = db.prepare(`
    UPDATE jobs SET status = 'failed', stage = 'failed', error = ?, updated_at = ?, retry_available = ?,
      media_bytes = ?, files_expires_at = ?, history_expires_at = ?
    WHERE id = ? AND status = 'running'
  `);
  for (const job of interrupted) {
    const retryAvailable = await cleanFailedJob(job).catch((error) => { console.error(error); return false; });
    const error = retryAvailable ? 'Ứng dụng đã dừng khi đang xử lý.'
      : 'Ứng dụng đã dừng khi đang xử lý. Hãy tạo lại tác vụ.';
    const now = Date.now();
    markFailed.run(error, now, Number(retryAvailable), await directoryBytes(jobDirectory(job.id)),
      now + (retryAvailable ? workingFilesLifetime(job.duration, job.duration_mode) : 0), now + historyLifetime, job.id);
  }
  const cancelled = db.prepare("SELECT id FROM jobs WHERE status = 'cancelling'").all();
  for (const { id } of cancelled) await finishCancellation(id);
  const deleting = db.prepare("SELECT id FROM jobs WHERE status = 'deleting'").all();
  for (const { id } of deleting) {
    try {
      await cleanJob(id, false);
      auditMutation(db, { action: 'finish_interrupted_delete', targetType: 'job', targetId: id, successStatus: 204 }, () =>
        db.prepare("DELETE FROM jobs WHERE id = ? AND status = 'deleting' RETURNING id").get(id));
    } catch (error) { console.error(error); }
  }
}

async function finishCancellation(id) {
  await cleanJob(id, false).catch(console.error);
  const now = Date.now();
  const bytes = await directoryBytes(jobDirectory(id));
  db.prepare(`
    UPDATE jobs SET status = 'cancelled', stage = 'cancelled', progress = 0, error = NULL, updated_at = ?,
      media_bytes = ?, files_expires_at = ?, history_expires_at = ?, files_purged_at = ?
    WHERE id = ? AND status = 'cancelling'
  `).run(now, bytes, now, now + historyLifetime, bytes ? null : now, id);
}

function userView({ id, name, email, role }) {
  return { id, name, email, role, adminPath: hasAdminAccess({ role }) ? adminHome : undefined };
}

function getToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)vidflow=([\da-f]{64})(?:;|$)/)?.[1];
}

function fingerprint(token) {
  return createHash('sha256').update(token).digest('hex');
}

function currentUser(req) {
  const token = getToken(req);
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.country_code, u.country_seen_at,
      u.duration_modes_override, u.retention_hours_override
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.account_state = 'active'
  `).get(fingerprint(token), Date.now()) ?? null;
}

const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' };
function login(req, res, user, passwordHash) {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  const token = randomBytes(32).toString('hex');
  // The account may have reset its password while login was hashing the old one.
  const session = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    SELECT ?, id, ? FROM users WHERE id = ? AND password_hash = ? AND account_state = 'active'
  `).run(fingerprint(token), now + sessionAge, user.id, passwordHash);
  if (!session.changes) throw new RequestError(401, 'Email hoặc mật khẩu không đúng.');
  const previous = getToken(req);
  if (previous) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(fingerprint(previous));
  adminActivity.rememberCountry(user.id, accessCountry(req), now);
  res.cookie('vidflow', token, { ...cookieOptions, maxAge: sessionAge });
  return userView(user);
}

function requireLogin(req, res, next) {
  req.user = currentUser(req);
  if (!req.user) throw new RequestError(401, 'Bạn cần đăng nhập để tiếp tục.');
  req.accessCountry = accessCountry(req);
  adminActivity.observeAccess(req.user, req.accessCountry, Date.now());
  next();
}

function limitAttempts(max, minutes) {
  const attempts = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const current = attempts.get(req.ip);
    const entry = current?.until > now ? current : { count: 0, until: now + minutes * 60_000 };
    attempts.set(req.ip, entry);
    if (++entry.count > max) throw new RequestError(429, 'Bạn đã thử quá nhiều lần. Hãy thử lại sau vài phút.');
    next();
  };
}

const verifyAttempts = limitAttempts(25, 5);
const limitRecoveryRequests = limitAttempts(10, 15);
const limitResetAttempts = limitAttempts(25, 5);

function readEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const valid = /^[^\s@<>,;:"\\()\[\]\p{Cc}]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(email);
  return email.length <= 254 && valid ? email : '';
}

function readName(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 64) throw new RequestError(400, 'Họ và tên cần từ 2 đến 64 ký tự.');
  return name;
}

function requireNewPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new RequestError(400, 'Mật khẩu cần từ 8 đến 128 ký tự.');
  }
  return password;
}

async function newPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(password, salt, 64)).toString('hex') };
}

function credentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || typeof password !== 'string' || password.length > 128) {
    throw new RequestError(400, 'Hãy nhập email và mật khẩu hợp lệ.');
  }
  return { email, password };
}

function readNewAccount(body) {
  const email = readEmail(body?.email);
  if (!email) throw new RequestError(400, 'Hãy nhập địa chỉ email hợp lệ.');
  const name = readName(body?.name);
  const password = requireNewPassword(body?.password);
  if (findRegistration.get(email)) throw new RequestError(409, duplicateRegistration);
  return { email, name, password };
}

function requireNewAccount(req, res, next) {
  req.registration = readNewAccount(req.body);
  next();
}

async function createAccount({ email, name, password }, event) {
  const { salt, hash } = await newPassword(password);
  const id = randomUUID();
  const insert = () => {
    const user = insertAccount.get(id, name, email, salt, hash, Date.now(), email);
    if (!user) throw new RequestError(409, duplicateRegistration);
    return { user, hash };
  };
  return event ? auditMutation(db, { ...event, targetId: id }, insert) : insert();
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  const path = req.path;
  const isApi = /^\/api(?:\/|$)/i.test(path);
  if (isApi) {
    const startedAt = performance.now();
    res.once('close', () => {
      const elapsed = Math.round(performance.now() - startedAt);
      const status = res.writableFinished ? res.statusCode : 'ngắt kết nối';
      console.log(`[API] ${req.method} ${path} → ${status} (${elapsed} ms)`);
    });
  }
  if (!origins.has(`http://${req.get('host')}`)) throw new RequestError(403, 'Địa chỉ ứng dụng không hợp lệ.');
  if (['POST', 'PATCH', 'DELETE'].includes(req.method) && req.get('origin') && !origins.has(req.get('origin'))) {
    throw new RequestError(403, 'Yêu cầu từ trang web khác bị từ chối.');
  }
  res.set({
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (isApi) res.set('Cache-Control', 'no-store');
  next();
});
const readSmallJson = express.json({ limit: '384kb' });
let devReload;
if (process.env.VIDFLOW_DEV === '1' && process.send) {
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  devReload = createDevReload(app);
  app.get(['/', '/index.html'], (_req, res) => devReload.sendPage(res, resolve('client_user/index.html')));
}
app.use('/assets/fonts', express.static(resolve('node_modules/@fontsource/be-vietnam-pro')));
app.get('/assets/flags/:code.png', createFlagHandler());
app.use('/assets/flags', express.static(flagDirectory));
app.get('/assets/icons.js', (req, res) => res.sendFile(resolve('node_modules/lucide/dist/umd/lucide.min.js')));
app.use(express.static(resolve('client_user'), {
  setHeaders(res, filePath) {
    if (/\.(?:html|m?js|css)$/i.test(filePath)) res.set('Cache-Control', 'no-cache');
  },
}));

function requireAdminPage(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!hasAdminAccess(currentUser(req))) return res.status(404).type('text/plain').send('Không tìm thấy trang.');
  next();
}

for (const file of ['admin.js', 'admin.css', 'admin-routes.mjs']) {
  app.get(`/${file}`, requireAdminPage, (_req, res) => res.sendFile(file, { root: resolve('client_admin') }));
}

app.get(['/admin', '/admin/{*path}'], requireAdminPage, (req, res) => {
  if (!adminPage(req.path)) return res.redirect(adminHome);
  const page = resolve('client_admin/admin.html');
  return devReload ? devReload.sendPage(res, page) : res.sendFile(page);
});

const limitVoicePreviews = limitAttempts(45, 5);
app.get('/api/voice-preview', limitVoicePreviews, async (req, res, next) => {
  if (!mediaReady()) throw new RequestError(503, 'Cần cài mô hình để nghe thử giọng đọc.');
  const language = typeof req.query.language === 'string' ? req.query.language.trim() : 'vi';
  const voice = typeof req.query.voice === 'string' ? req.query.voice.trim() : '';
  if (!Object.hasOwn(outputLanguages, language) || !outputLanguages[language].voices) {
    throw new RequestError(400, 'Ngôn ngữ nghe thử chưa được hỗ trợ.');
  }
  if (voice && !Object.hasOwn(outputLanguages[language].voices, voice)) {
    throw new RequestError(400, 'Giọng đọc nghe thử không hợp lệ.');
  }
  try {
    const { root, file, mime } = await ensureVoicePreview(language, voice);
    res.set('Cache-Control', 'public, max-age=86400').type(mime || 'audio/mpeg');
    return res.sendFile(file, { root }, (error) => { if (error) next(error); });
  } catch (error) {
    throw new RequestError(502, error.message || 'Không phát được mẫu giọng đọc.');
  }
});

app.get('/api/session', (req, res) => {
  const user = currentUser(req);
  if (user) adminActivity.observeAccess(user, accessCountry(req), Date.now());
  const policy = mediaPolicies.effectivePolicy(user);
  const primaryMode = Object.values(policy.durationModes)[0] ?? durationModes.standard;
  res.json({ user: user ? userView(user) : null, ready: mediaReady(),
    limits: { ...primaryMode, durationModes: policy.durationModes, retentionHours: policy.retentionHours },
    downloadOptions: true, outputLanguages: languageChoices });
});

app.post('/api/register', readSmallJson, verifyAttempts, requireNewAccount, async (req, res) => {
  const { user, hash } = await createAccount(req.registration);
  const policy = mediaPolicies.effectivePolicy(user);
  res.status(201).json({ user: login(req, res, user, hash), durationModes: policy.durationModes, retentionHours: policy.retentionHours });
});

app.post('/api/login', readSmallJson, verifyAttempts, async (req, res) => {
  const { email, password } = credentials(req.body);
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const hash = await scrypt(password, user?.salt ?? dummySalt, 64);
  if (!user || !timingSafeEqual(hash, Buffer.from(user.password_hash, 'hex'))) {
    throw new RequestError(401, 'Email hoặc mật khẩu không đúng.');
  }
  if (user.account_state !== 'active') throw new RequestError(403, 'Tài khoản đã bị khóa hoặc lưu trữ. Hãy liên hệ quản trị viên.');
  const policy = mediaPolicies.effectivePolicy(user);
  res.json({ user: login(req, res, user, user.password_hash), durationModes: policy.durationModes, retentionHours: policy.retentionHours });
});

app.post('/api/forgot-password', readSmallJson, limitRecoveryRequests, (req, res) => {
  const email = readEmail(req.body?.email);
  if (!email) throw new RequestError(400, 'Hãy nhập địa chỉ email hợp lệ.');
  res.status(202).json({ message: recovery.requestLink(email) });
});

app.post('/api/reset-password', readSmallJson, limitResetAttempts, async (req, res) => {
  const password = requireNewPassword(req.body?.password);
  await recovery.reset(req.body?.token, password);
  res.clearCookie('vidflow', cookieOptions).status(204).end();
});

app.post('/api/logout', (req, res) => {
  const token = getToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(fingerprint(token));
  res.clearCookie('vidflow', cookieOptions).status(204).end();
});

function jobView(job) {
  const filesAvailable = job.status === 'done' && !filesExpired(job)
    && existsSync(join(jobDirectory(job.id), baseVideoFile(job.id)));
  return {
    id: job.id, title: job.title, sourceType: job.source_type, sourceLanguage: job.source_language,
    targetLanguage: job.target_language, outputVoice: job.output_voice, audioMode: job.audio_mode,
    status: job.status, stage: job.stage, progress: job.progress, error: job.error,
    duration: job.duration, detectedLanguage: job.detected_language, quality: job.quality,
    burnCaptions: Boolean(job.burn_captions),
    createdAt: job.created_at, updatedAt: job.updated_at, sourceUrl: job.source_url,
    filesExpiresAt: job.files_expires_at, filesAvailable,
    reviewExpired: job.status === 'review' && filesExpired(job),
    hasTrace: filesAvailable && existsSync(join(jobDirectory(job.id), 'trace.json')),
  };
}

function createUploadParser(megabytes) {
  return multer({
    dest: uploadDirectory,
    limits: { fileSize: bytesForMegabytes(megabytes), files: 2, fields: 12, parts: 15, fieldSize: 32768 },
  }).fields([{ name: 'video', maxCount: 1 }, { name: 'sourceCaptions', maxCount: 1 }]);
}

const allowedNarrationModes = new Set(['translate', 'voiceover']);
const allowedStoryStyles = new Set(['storytelling', 'showcase', 'review', 'educational', 'humorous']);

function jobOptions(value) {
  if (value === undefined) return { review: false, target: 'vi', topic: '', glossary: [] };
  let options;
  try { options = JSON.parse(value); } catch { throw new RequestError(400, 'Tùy chọn lời dẫn không hợp lệ.'); }
  if (!options || typeof options.topic !== 'string' || options.topic.length > 160 || typeof options.review !== 'boolean'
    || (options.burnCaptions !== undefined && typeof options.burnCaptions !== 'boolean')
    || !Array.isArray(options.glossary) || options.glossary.length > 20
    || options.glossary.some((entry) => !entry || [entry.source, entry.target]
      .some((text) => typeof text !== 'string' || !text.trim() || text.length > 85))) {
    throw new RequestError(400, 'Tùy chọn lời dẫn không hợp lệ.');
  }
  const {
    target = 'vi', voice = '', narrationMode = 'translate', storyStyle = 'storytelling',
    storyPrompt = '', storyScript = '', aiPolish = true,
  } = options;
  if (!allowedNarrationModes.has(narrationMode) || !allowedStoryStyles.has(storyStyle)
    || typeof storyPrompt !== 'string' || storyPrompt.length > 600
    || typeof storyScript !== 'string' || storyScript.length > 4000
    || typeof aiPolish !== 'boolean') {
    throw new RequestError(400, 'Tùy chọn thuyết minh AI không hợp lệ.');
  }
  if (typeof target !== 'string' || !Object.hasOwn(outputLanguages, target) || !outputLanguages[target].voices) {
    throw new RequestError(400, 'Ngôn ngữ đầu ra chưa được hỗ trợ.');
  }
  if (typeof voice !== 'string' || (voice && !Object.hasOwn(outputLanguages[target].voices, voice))) {
    throw new RequestError(400, 'Giọng đọc không phù hợp với ngôn ngữ đầu ra.');
  }
  const parsed = {
    review: options.review, burnCaptions: options.burnCaptions === true, target, voice, topic: options.topic.trim(),
    glossary: options.glossary.map(({ source, target }) => ({ source: source.trim(), target: target.trim() })),
  };
  if (narrationMode === 'voiceover') {
    Object.assign(parsed, {
      narrationMode, storyStyle, storyPrompt: storyPrompt.trim(), storyScript: storyScript.trim(), aiPolish,
    });
  }
  return parsed;
}

function pendingDownloads() {
  return [...downloadStates.values()].filter(({ state }) => state !== 'failed');
}

function assertQueueAvailable(user, exceptId = null) {
  if (devRestart) throw new RequestError(503, 'Studio đang chờ khởi động lại sau khi cập nhật mã.');
  if (recovering) throw new RequestError(503, 'Studio đang khôi phục hàng đợi. Hãy thử lại sau.');
  if (!mediaReady()) throw new RequestError(503, 'Cần chạy npm run setup:media để cài các mô hình xử lý video.');
  const pending = pendingDownloads();
  const { count } = db.prepare("SELECT count(*) AS count FROM jobs WHERE status IN ('queued', 'running', 'cancelling')").get();
  if (count + pending.length + submissions.size >= queueLimit) {
    throw new RequestError(429, 'Hàng đợi đang đầy. Hãy thử lại khi có tác vụ hoàn thành.');
  }
  const { count: personal, review_id: reviewJobId } = db.prepare(`
    SELECT count(*) AS count, max(CASE WHEN status = 'review' THEN id END) AS review_id
    FROM jobs WHERE user_id = ? AND id IS NOT ?
      AND status IN ('queued', 'running', 'review', 'cancelling')
      AND (status <> 'review' OR files_expires_at IS NULL OR files_expires_at > ?)
  `).get(user.id, exceptId, Date.now());
  const allowed = user.role === 'owner' ? 3 : user.role === 'admin' ? 2 : 1;
  if (submissions.has(user.id) || personal + pending.filter(({ userId }) => userId === user.id).length >= allowed) {
    if (reviewJobId) {
      throw new RequestError(429, 'Bạn đã dùng hết lượt tác vụ. Hãy duyệt video đang chờ để tác vụ xử lý tiếp.', reviewJobId);
    }
    throw new RequestError(429, 'Tài khoản đã đạt giới hạn tác vụ đang chờ hoặc đang xử lý.');
  }
}

function selectDurationMode(name, account) {
  const milestone = typeof name === 'string' ? mediaPolicies.getMilestone(name) : null;
  if (!milestone) {
    throw new RequestError(400, 'Mức thời lượng video không hợp lệ.');
  }
  if (!mediaPolicies.canUseAccountMode(account, name)) {
    throw new RequestError(403, 'Tài khoản chưa có quyền xử lý video ở mức này.');
  }
  return milestone;
}

function reservedBytes(userId) {
  return [...submissions.values(), ...pendingDownloads()].reduce((sum, entry) =>
    sum + (userId === undefined || entry.userId === userId ? entry.bytes : 0), 0);
}

async function checkWritingCapacity() {
  const work = db.prepare("SELECT id, media_bytes FROM jobs WHERE status IN ('queued', 'running', 'cancelling')").all();
  const remaining = await Promise.all(work.map(async (job) =>
    Math.max(0, job.media_bytes - await directoryBytes(jobDirectory(job.id)))));
  await requireDiskSpace(mediaRoot, reservedBytes() + remaining.reduce((sum, bytes) => sum + bytes, 0));
}

function assertMediaAvailable(user, bytes) {
  const total = db.prepare('SELECT coalesce(sum(media_bytes), 0) AS bytes FROM jobs').get().bytes;
  const personal = db.prepare('SELECT coalesce(sum(media_bytes), 0) AS bytes FROM jobs WHERE user_id = ?').get(user.id).bytes;
  const accountBudget = mediaPolicies.budgetForAccount(user, mediaBudget);
  if (total + reservedBytes() + bytes > mediaBudget) {
    throw new RequestError(507, 'Kho video tạm đã đạt hạn mức. Hãy thử lại sau khi có tệp được dọn.');
  }
  if (personal + reservedBytes(user.id) + bytes > accountBudget) {
    throw new RequestError(507, 'Tài khoản đã đạt hạn mức dung lượng video tạm.');
  }
}

app.post('/api/jobs', requireLogin, readSmallJson, async (req, res) => {
  assertQueueAvailable(req.user);
  const multipart = req.is('multipart/form-data');
  const announcedMode = req.get('x-vidflow-duration-mode');
  const defaultMode = mediaPolicies.defaultModeKey(req.user);
  const uploadMode = announcedMode ?? (multipart ? Object.keys(mediaPolicies.modesForAccount(req.user)).at(-1)
    : req.body?.durationMode ?? defaultMode);
  const uploadLimit = selectDurationMode(uploadMode, req.user);
  req.uploadLimit = uploadLimit;
  const length = Number(req.get('content-length'));
  const maxRequest = bytesForMegabytes(uploadLimit.megabytes) + 576 * 1024;
  if (multipart && length > maxRequest) throw new RequestError(413, 'Yêu cầu tải tệp vượt quá dung lượng cho phép.');
  const reservation = {
    userId: req.user.id,
    bytes: workspaceBudget(uploadLimit, multipart && length > 0
      ? Math.min(length, bytesForMegabytes(uploadLimit.megabytes)) : undefined),
  };
  assertMediaAvailable(req.user, reservation.bytes);
  submissions.set(req.user.id, reservation);
  const id = randomUUID();
  const cwd = jobDirectory(id);
  let created = false;
  try {
    await checkWritingCapacity();
    if (res.destroyed) return;
    if (multipart) await new Promise((resolveUpload, rejectUpload) => {
      createUploadParser(uploadLimit.megabytes)(req, res, (error) => error ? rejectUpload(error) : resolveUpload());
    });
    if (res.destroyed) return;
    const video = req.files?.video?.[0];
    const captions = req.files?.sourceCaptions?.[0];
    const { sourceType, url, sourceLanguage = 'auto', quality = '720', audioMode = 'replace', durationMode = defaultMode } = req.body ?? {};
    const isLink = sourceType === 'link' || Object.hasOwn(videoPlatforms, sourceType);
    const link = isLink && !video && typeof url === 'string' ? videoLink(url.trim()) : null;
    const validUpload = sourceType === 'upload' && Boolean(video?.size) && !url;
    if (isLink && (!link || (sourceType !== 'link' && link.type !== sourceType))) {
      const platforms = videoPlatforms[sourceType] || 'YouTube, TikTok, Facebook hoặc liên kết video HTTPS';
      throw new RequestError(400, `Hãy dán liên kết đến một video ${platforms} công khai.`);
    }
    if (!link && !validUpload) throw new RequestError(400, 'Hãy chọn một tệp video từ máy.');
    if (!sourceLanguages.has(sourceLanguage) || !['480', '720', '1080'].includes(quality) || !['replace', 'mix'].includes(audioMode)) {
      throw new RequestError(400, 'Tùy chọn lồng tiếng không hợp lệ.');
    }
    const mode = selectDurationMode(durationMode, req.user);
    if (announcedMode !== undefined && durationMode !== announcedMode) {
      throw new RequestError(400, 'Mức thời lượng không khớp với yêu cầu tải tệp.');
    }
    const { megabytes } = mode;
    if (validUpload && video.size > bytesForMegabytes(megabytes)) {
      throw new RequestError(400, `Video vượt quá ${megabytes} MB ở mức thời lượng đã chọn.`);
    }
    const bytes = workspaceBudget(mode, validUpload ? video.size : undefined);
    if (bytes > reservation.bytes) {
      assertMediaAvailable(req.user, bytes - reservation.bytes);
      reservation.bytes = bytes;
      await checkWritingCapacity();
    }
    const captionExtension = captions?.originalname.match(/\.(srt|vtt)$/i)?.[1].toLowerCase();
    if (captions && (!captions.size || captions.size > 512 * 1024 || !captionExtension || sourceLanguage === 'auto')) {
      throw new RequestError(400, 'Phụ đề nguồn cần là tệp SRT hoặc VTT tối đa 512 KB và có ngôn ngữ nguồn được chọn.');
    }
    const { burnCaptions = false, ...options } = jobOptions(req.body?.narration);
    const title = validUpload
      ? Buffer.from(video.originalname, 'latin1').toString('utf8').replace(/\.[^.]+$/, '').slice(0, 160) || 'Video từ máy'
      : `${videoPlatforms[link.type]} · ${link.id}`.slice(0, 160);
    await mkdir(cwd);
    if (validUpload) await rename(video.path, join(cwd, 'uploaded.video'));
    if (captions) await rename(captions.path, join(cwd, `source.${captionExtension}`));
    await writeFile(join(cwd, 'options.json'), JSON.stringify({ ...options, durationMode }), 'utf8');
    if (res.destroyed) return;
    const now = Date.now();
    const job = db.prepare(`
      INSERT INTO jobs (id, user_id, title, source_type, source_url, source_language, target_language, output_voice,
        quality, audio_mode, burn_captions, status, stage, created_at, updated_at, duration_mode, media_bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'queued', ?, ?, ?, ?)
      RETURNING *
    `).get(id, req.user.id, title, link?.type ?? 'upload', link?.url ?? null, sourceLanguage, options.target, options.voice || null,
      Number(quality), audioMode, Number(burnCaptions), now, now, durationMode, bytes);
    created = true;
    res.status(202).json({ job: jobView(job) });
  } finally {
    for (const file of [req.files?.video?.[0], req.files?.sourceCaptions?.[0]]) {
      if (file?.path) await rm(file.path, { force: true }).catch(console.error);
    }
    if (!created) await cleanJob(id, false).catch(console.error);
    submissions.delete(req.user.id);
    if (created) void drain();
  }
});

app.get('/api/jobs', requireLogin, (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM jobs WHERE user_id = ? AND (history_expires_at IS NULL OR history_expires_at > ?)
    ORDER BY created_at DESC LIMIT 100
  `).all(req.user.id, Date.now());
  const policy = mediaPolicies.effectivePolicy(req.user);
  res.json({ jobs: rows.map(jobView), adminPath: userView(req.user).adminPath,
    durationModes: policy.durationModes, retentionHours: policy.retentionHours });
});

function requireJob(req, res, next) {
  req.job = db.prepare(`
    SELECT * FROM jobs WHERE id = ? AND user_id = ? AND (history_expires_at IS NULL OR history_expires_at > ?)
  `).get(req.params.id, req.user.id, Date.now());
  if (!req.job) throw new RequestError(404, 'Không tìm thấy tác vụ.');
  next();
}

app.get('/api/jobs/:id', requireLogin, requireJob, (req, res) => res.json({ job: jobView(req.job) }));
function requireReview(job) {
  if (job?.status !== 'review') throw new RequestError(409, 'Tác vụ chưa ở bước duyệt lời dẫn.');
  if (filesExpired(job)) throw new RequestError(410, 'Bản duyệt đã hết hạn lưu.');
}

function startFileStream(req, res) {
  const personal = [...openFiles.values()].filter(({ userId }) => userId === req.user.id).length;
  if (personal >= 4 || openFiles.size >= 24) throw new RequestError(429, 'Có quá nhiều lượt tải đang mở.');
  openFiles.set(res, { id: req.job.id, userId: req.user.id });
  const timer = setTimeout(() => res.destroy(), 30 * minute).unref();
  res.once('close', () => {
    clearTimeout(timer);
    openFiles.delete(res);
    const job = db.prepare('SELECT files_expires_at, files_purged_at FROM jobs WHERE id = ?').get(req.job.id);
    if (job && job.files_purged_at == null && filesExpired(job)) void retention.sweep().catch(console.error);
  });
}

app.get('/api/jobs/:id/draft', requireLogin, requireJob, (req, res, next) => {
  requireReview(req.job);
  const root = jobDirectory(req.job.id);
  if (existsSync(join(root, 'approved.json'))) {
    const draft = JSON.parse(readFileSync(join(root, 'draft.json'), 'utf8'));
    const approved = JSON.parse(readFileSync(join(root, 'approved.json'), 'utf8'));
    draft.rows = Array.isArray(approved) ? approved : approved.rows;
    draft.gapAction = approved.gapAction;
    return res.json(draft);
  }
  startFileStream(req, res);
  return res.sendFile('draft.json', { root }, (error) => { if (error) next(error); });
});
app.get('/api/jobs/:id/source', requireLogin, requireJob, (req, res, next) => {
  requireReview(req.job);
  const root = jobDirectory(req.job.id);
  const { input, reviewSource, container } = JSON.parse(readFileSync(join(root, 'media.json'), 'utf8'));
  if (!reviewSource && input === 'uploaded.video') {
    res.type(container?.includes('webm') ? 'video/webm' : 'video/mp4');
  }
  startFileStream(req, res);
  return res.sendFile(reviewSource || input, { root }, (error) => { if (error) next(error); });
});

function approvedRows(body, draft) {
  const maxRows = Math.max(draft.narrationMode === 'voiceover' ? 120 : 0,
    draft.rows.length * 3 + (draft.quality?.speechReview?.length ?? 0));
  if (!Array.isArray(body?.rows) || !body.rows.length || body.rows.length > maxRows) {
    throw new RequestError(400, 'Bản duyệt cần có các đoạn lời dẫn.');
  }
  const matchSource = orderedOverlap(draft.sourceCues);
  const matchMachine = orderedOverlap(draft.rows);
  let previousEnd = 0;
  const rows = body.rows.map((row, index) => {
    if (!row || typeof row !== 'object') throw new RequestError(400, 'Đoạn lời dẫn không hợp lệ.');
    const { start, end, text, short = '', spoken = '', label = '' } = row;
    if (![start, end].every(Number.isFinite) || start < previousEnd - 0.001 || end - start < .075
      || end > draft.duration || typeof text !== 'string' || !text.trim() || text.length > 800
      || typeof short !== 'string' || short.length > 800 || typeof spoken !== 'string' || spoken.length > 880
      || typeof label !== 'string' || label.length > 82) {
      throw new RequestError(400, `Đoạn ${index + 1} có mốc thời gian hoặc lời dẫn không hợp lệ.`);
    }
    previousEnd = end;
    const refs = matchSource(start, end);
    const machineRows = matchMachine(start, end);
    const pronunciations = machineRows.flatMap((cue) => cue.pronunciations ?? []);
    return { id: index + 1, start, end, text: text.trim(), short: short.trim(), spoken: spoken.trim(),
      label: label.trim(), source: refs.map((cue) => cue.text).join(' '), sourceIds: refs.map((cue) => cue.id),
      translation: machineRows.map((cue) => cue.translation).join(' '),
      method: 'reviewed', pronunciations, qualityReview: machineRows.flatMap((cue) =>
        cue.qualityReview ? [cue.qualityReview] : []) };
  });
  const covered = new Set(rows.flatMap((row) => row.sourceIds));
  if (draft.sourceCues.some((cue) => cue.end - cue.start > .3 && !covered.has(cue.id))) {
    throw new RequestError(400, 'Bản duyệt còn bỏ trống đoạn có lời thoại nguồn.');
  }
  return rows;
}

const readApproval = express.json({ limit: '8mb', inflate: false });
app.post('/api/jobs/:id/approve', requireLogin, requireJob, async (req, res) => {
  requireReview(req.job);
  if (req.job.duration_mode && mediaPolicies.getMilestone(req.job.duration_mode)) {
    selectDurationMode(req.job.duration_mode, req.user);
  }
  assertQueueAvailable(req.user, req.job.id);
  submissions.set(req.user.id, { userId: req.user.id, bytes: 0 });
  try {
    await new Promise((resolveBody, rejectBody) => {
      readApproval(req, res, (error) => error ? rejectBody(error) : resolveBody());
    });
    if (res.destroyed) return;
    requireReview(db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.job.id));
    const cwd = jobDirectory(req.job.id);
    const draft = JSON.parse(readFileSync(join(cwd, 'draft.json'), 'utf8'));
    const rows = approvedRows(req.body, draft);
    const gaps = uncoveredSpeech(draft.quality?.speechReview ?? [], rows);
    const gapAction = req.job.audio_mode === 'mix' ? 'keep-source' : req.body?.gapAction;
    if (gaps.length && gapAction !== 'keep-source' && gapAction !== 'skip') {
      throw new RequestError(409, 'Còn đoạn chưa có lời lồng. Hãy thêm lời hoặc chọn cách xử lý tiếng gốc trước khi xuất.');
    }
    const approval = { rows, ...(gaps.length && { gapAction, unresolvedSpeech: gaps }) };
    writeFileSync(join(cwd, 'approved.next.json'), JSON.stringify(approval), 'utf8');
    renameSync(join(cwd, 'approved.next.json'), join(cwd, 'approved.json'));
    const job = db.prepare(`
      UPDATE jobs SET status = 'queued', stage = 'queued', updated_at = ?,
        files_expires_at = NULL, history_expires_at = NULL WHERE id = ? RETURNING *
    `).get(Date.now(), req.job.id);
    res.status(202).json({ job: jobView(job) });
  } finally {
    submissions.delete(req.user.id);
    void drain();
  }
});

async function cancelJob(current, event) {
  const { id, status } = current;
  if (['cancelling', 'cancelled'].includes(status)) return current;
  const cancel = () => {
    const job = db.prepare(`
      UPDATE jobs SET status = 'cancelling', stage = 'cancelling', updated_at = ?
      WHERE id = ? AND status IN ('queued', 'running') RETURNING *
    `).get(Date.now(), id);
    if (!job) throw new RequestError(409, 'Chỉ có thể hủy tác vụ đang chờ hoặc đang xử lý.');
    return job;
  };
  const job = event ? auditMutation(db, event, cancel) : cancel();
  if (activeJob?.id === id) {
    activeJob.controller.abort();
    return job;
  }
  await finishCancellation(id);
  return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
}

app.post('/api/jobs/:id/cancel', requireLogin, requireJob, async (req, res) => {
  const job = await cancelJob(req.job);
  res.status(job.status === 'cancelling' && req.job.status !== 'cancelling' ? 202 : 200).json({ job: jobView(job) });
});

async function deleteJob({ id, status }, event) {
  let claimed = false;
  try {
    if (!removableJobStatuses.includes(status)) throw new RequestError(409, 'Tác vụ đang xử lý.');
    if (retention.isPurging(id) || jobFilesBusy(id)) {
      throw new RequestError(409, 'Đang xuất hoặc tải tệp. Hãy thử lại sau.');
    }
    const markDeleting = () => {
      const job = db.prepare("UPDATE jobs SET status = 'deleting' WHERE id = ? AND status = ? RETURNING id").get(id, status);
      if (!job) throw new RequestError(409, 'Tác vụ đã thay đổi. Hãy tải lại danh sách.');
      return job;
    };
    if (event) auditMutation(db, { ...event, action: 'request_delete_job', successStatus: 202 }, markDeleting);
    else markDeleting();
    claimed = true;
    await cleanJob(id, false);
  } catch (error) {
    if (claimed) db.prepare("UPDATE jobs SET status = ? WHERE id = ? AND status = 'deleting'").run(status, id);
    if (event) recordAdminAudit(db, event, 'failure', error.status ?? 500);
    throw error;
  }
  const remove = () => db.prepare("DELETE FROM jobs WHERE id = ? AND status = 'deleting' RETURNING id").get(id);
  if (event) auditMutation(db, event, remove);
  else remove();
  clearDownloadStates(id);
}

app.delete('/api/jobs/:id', requireLogin, requireJob, async (req, res) => {
  await deleteJob(req.job);
  res.status(204).end();
});

function clearDownloadStates(id) {
  for (const type of Object.keys(downloadFiles)) {
    const key = `${id}/${type}`;
    if (downloadStates.get(key)?.state !== 'preparing') downloadStates.delete(key);
  }
}

async function expireJobFiles(current, { defer = false } = {}) {
  if (current.status !== 'done') throw new RequestError(409, 'Tác vụ chưa có tệp kết quả để xóa.');
  if (!defer && (recovering || retention.isPurging(current.id) || jobFilesBusy(current.id))) {
    throw new RequestError(409, 'Studio đang dùng tệp. Hãy thử lại sau.');
  }
  const now = Date.now();
  const job = db.prepare(`
    UPDATE jobs SET files_expires_at = min(coalesce(files_expires_at, ?), ?) WHERE id = ? RETURNING *
  `).get(now, now, current.id);
  clearDownloadStates(job.id);
  if (activeJob?.id === job.id) activeJob.controller.abort(new Error('Tệp kết quả đã được xóa.'));
  const removed = job.files_purged_at != null || await retention.purge(job);
  return { job, removed };
}

app.delete('/api/jobs/:id/files', requireLogin, requireJob, async (req, res) => {
  const { job, removed } = await expireJobFiles(req.job, { defer: true });
  res.json({ job: jobView(job), pendingDeletion: !removed });
});

function requireOutput(job) {
  if (job.status !== 'done') throw new RequestError(404, 'Tệp kết quả chưa có.');
  if (filesExpired(job)) throw new RequestError(410, 'Tệp kết quả đã hết hạn lưu hoặc đã được xóa.');
}

function mp4DownloadStatus(req, res) {
  const { job } = req;
  const { type } = req.params;
  requireOutput(job);
  if (!Object.hasOwn(downloadFiles, type)) {
    throw new RequestError(404, 'Tệp kết quả chưa có.');
  }
  if (job.burn_captions && type === 'mp4-clean') {
    throw new RequestError(409, 'Bản MP4 này đã gắn phụ đề trực tiếp vào khung hình.');
  }
  const name = job.burn_captions ? baseVideoFile(job.id) : downloadFiles[type];
  if (existsSync(join(jobDirectory(job.id), name))) return res.json({ preparing: false });
  const key = `${job.id}/${type}`;
  const download = downloadStates.get(key);
  if (download && download.state !== 'failed') return res.status(202).json({ preparing: true, queued: download.state === 'queued' });
  if (req.method !== 'POST') {
    if (download?.state === 'failed') throw new RequestError(500, download.error);
    throw new RequestError(404, 'Tệp tải xuống chưa được chuẩn bị. Hãy bấm Tải MP4.');
  }
  assertQueueAvailable(req.user);
  const mode = mediaPolicies.resolveJobMode(job);
  const bytes = bytesForMegabytes(mode.outputMegabytes + 16);
  assertMediaAvailable(req.user, bytes);
  downloadStates.set(key, {
    key, id: job.id, userId: req.user.id, type, bytes, outputBytes: bytesForMegabytes(mode.outputMegabytes),
    createdAt: Date.now(), state: 'queued',
  });
  void drain();
  return res.status(202).json({ preparing: true, queued: downloadStates.get(key)?.state === 'queued' });
}

app.route('/api/jobs/:id/download/:type')
  .all(requireLogin, requireJob)
  .get(mp4DownloadStatus)
  .post(mp4DownloadStatus);

app.get('/api/jobs/:id/files/:type', requireLogin, requireJob, (req, res, next) => {
  const { job } = req;
  const type = req.params.type;
  const isVariant = Object.hasOwn(downloadFiles, type);
  requireOutput(job);
  if (!isVariant && !['mp4', 'srt', 'preview', 'captions', 'trace'].includes(type)) {
    throw new RequestError(404, 'Tệp kết quả chưa có.');
  }
  const extension = type === 'captions' ? 'vtt' : type === 'srt' ? 'srt' : 'mp4';
  let path = type === 'trace' ? 'trace.json' : `vietnamese.${extension}`;
  if (type === 'mp4' || type === 'preview' || (type === 'mp4-captioned' && job.burn_captions)) path = baseVideoFile(job.id);
  else if (isVariant) path = downloadFiles[type];
  startFileStream(req, res);
  const options = { root: jobDirectory(job.id) };
  if (type === 'preview' || type === 'captions') return res.sendFile(path, options, (error) => { if (error) next(error); });
  const title = job.title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 90);
  const target = outputLanguages[job.target_language]?.native ?? outputLanguages.vi.native;
  const filename = type === 'trace' ? `${title} - ${target} - doi chieu.json`
    : `${title} - ${target}${type === 'mp4-captioned' ? ' - co phu de' : ''}.${extension}`;
  if (req.method === 'GET') {
    const observedAt = Date.now();
    const country = req.accessCountry;
    res.once('finish', () => {
      if (res.statusCode !== 200) return;
      try { adminActivity.recordDownload(job, type, country, observedAt); }
      catch (failure) { console.error('Download log:', failure.message); }
    });
  }
  return res.download(path, filename, options, (error) => { if (error) next(error); });
});

function retryBudget(job) {
  const user = db.prepare(`
    SELECT id, role, duration_modes_override, retention_hours_override
    FROM users WHERE id = ? AND account_state = ?
  `).get(job.user_id, 'active');
  if (!user) throw new RequestError(409, 'Tài khoản của tác vụ hiện không hoạt động.');
  assertQueueAvailable(user, job.id);
  const fallbackKey = mediaPolicies.defaultModeKey(user);
  const mode = job.duration_mode && mediaPolicies.getMilestone(job.duration_mode)
    ? selectDurationMode(job.duration_mode, user)
    : selectDurationMode(fallbackKey, user);
  const bytes = workspaceBudget(mode);
  assertMediaAvailable(user, Math.max(0, bytes - job.media_bytes));
  return bytes;
}

app.use('/api/admin', createAdminRouter({
  db, requireLogin, RequestError, drain, readName, readEmail, readNewAccount, createAccount, cancelJob, deleteJob, retryBudget,
  mediaPolicies,
  storage: { uploadDirectory, expireJobFiles, requireOutput, startFileStream },
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Không tìm thấy API.' }));
app.use((error, req, res, next) => {
  if (res.destroyed || (error.code === 'ECONNABORTED' && req.destroyed)) return;
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? `Tệp vượt quá ${req.uploadLimit?.megabytes ?? durationModes.standard.megabytes} MB.` : 'Yêu cầu tải tệp không hợp lệ.';
    return res.status(400).json({ error: message });
  }
  if (error instanceof DiskCapacityError) return res.status(507).json({ error: error.message });
  const status = error.status || 500;
  if (status >= 500 && !(error instanceof RequestError)) console.error(error);
  const message = error instanceof RequestError ? error.message
    : { 400: 'Dữ liệu yêu cầu không hợp lệ.', 404: 'Không tìm thấy tệp.', 413: 'Yêu cầu quá lớn.' }[status]
      || 'Ứng dụng gặp lỗi. Hãy thử lại.';
  res.status(status).json({ error: message, reviewJobId: error instanceof RequestError ? error.reviewJobId : undefined });
});

let active = false;
let activeJob;
let recovering = true;
let recoveryTask;
let retentionTimer;
let devRestart;

function restartWhenIdle() {
  if (devRestart !== 'requested' || active || recoveryTask || !server.listening) return;
  devRestart = 'closing';
  clearInterval(retentionTimer);
  devReload.close();
  server.close(() => {
    if (process.connected) process.disconnect();
  });
}

async function runDownload(download) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ? AND status = 'done'").get(download.id);
  if (!job || filesExpired(job)) {
    downloadStates.delete(download.key);
    return;
  }
  download.state = 'preparing';
  const controller = new AbortController();
  activeJob = { id: job.id, controller };
  const remaining = Math.min(hour, (job.files_expires_at ?? Date.now() + hour) - Date.now());
  const timer = setTimeout(() => controller.abort(new Error('Hết thời gian chuẩn bị tệp tải xuống.')), Math.max(0, remaining)).unref();
  try {
    await checkWritingCapacity();
    await prepareMp4Download(job, download.type, {
      signal: controller.signal, budget: job.media_bytes + download.bytes, outputBytes: download.outputBytes,
    });
    db.prepare('UPDATE jobs SET media_bytes = ? WHERE id = ?').run(await directoryBytes(jobDirectory(job.id)), job.id);
    downloadStates.delete(download.key);
  } catch (error) {
    await rm(join(jobDirectory(job.id), downloadFiles[download.type]), { force: true }).catch(console.error);
    download.state = 'failed';
    download.error = error instanceof DiskCapacityError ? error.message : 'Không chuẩn bị được MP4. Hãy thử tải lại.';
    console.error(`Download ${download.key}:`, error.message);
  } finally {
    clearTimeout(timer);
    activeJob = undefined;
    void retention.sweep().catch(console.error);
  }
}

async function drain() {
  if (active || recovering || devRestart || !mediaReady()) return;
  active = true;
  try {
    const nextJob = db.prepare("SELECT id, updated_at FROM jobs WHERE status = 'queued' ORDER BY updated_at, id LIMIT 1");
    const claim = db.prepare("UPDATE jobs SET status = 'running', updated_at = ? WHERE id = ? RETURNING *");
    const save = db.prepare(`
      UPDATE jobs SET stage = ?, progress = max(progress, ?),
      title = CASE WHEN custom_title = 1 THEN title ELSE coalesce(?, title) END,
      duration = coalesce(?, duration), detected_language = coalesce(?, detected_language), updated_at = ?
      WHERE id = ? AND status = 'running'
    `);
    const finish = db.prepare(`
      UPDATE jobs SET status = ?, stage = ?, progress = ?, error = ?, retry_available = ?, updated_at = ?,
        media_bytes = ?, files_expires_at = ?, history_expires_at = ?, output_ready_at = ?
      WHERE id = ? AND status = 'running'
    `);
    const details = db.prepare(`
      SELECT j.duration, u.role, u.duration_modes_override, u.retention_hours_override
      FROM jobs j JOIN users u ON u.id = j.user_id WHERE j.id = ?
    `);
    const owner = db.prepare(`
      SELECT role, duration_modes_override, retention_hours_override
      FROM users WHERE id = ? AND account_state = 'active'
    `);
    while (!devRestart) {
      const queued = nextJob.get();
      const download = pendingDownloads().find(({ state }) => state === 'queued');
      if (download && (!queued || download.createdAt <= queued.updated_at)) {
        await runDownload(download);
        continue;
      }
      if (!queued) break;
      const job = claim.get(Date.now(), queued.id);
      const controller = new AbortController();
      activeJob = { id: job.id, controller };
      const cwd = jobDirectory(job.id);
      async function finishJob(status, progress, error, retryAvailable = false) {
        const now = Date.now();
        const remaining = await directoryBytes(cwd);
        const jobAccount = details.get(job.id);
        const completed = status === 'done';
        const lifetime = completed ? mediaPolicies.lifetimeForAccount(jobAccount)
          : status === 'review' || retryAvailable ? workingFilesLifetime(jobAccount.duration, job.duration_mode) : 0;
        finish.run(status, status, progress, error, Number(retryAvailable), now,
          status === 'review' ? Math.max(remaining, job.media_bytes) : remaining,
          now + lifetime, now + historyLifetime, completed ? now : null, job.id);
      }
      try {
        const user = owner.get(job.user_id);
        if (!user) throw new Error('Tài khoản của tác vụ hiện không hoạt động.');
        const activeMode = job.duration_mode && mediaPolicies.getMilestone(job.duration_mode)
          ? selectDurationMode(job.duration_mode, user)
          : mediaPolicies.resolveJobMode(job);
        const result = await processJob(job, (stage, progress, details = {}) => {
          const { title, duration, detectedLanguage } = details;
          save.run(stage, progress, title?.slice(0, 160) ?? null, duration ?? null, detectedLanguage ?? null, Date.now(), job.id);
        }, controller.signal, activeMode);
        if (result?.review) {
          const { flaggedRows = 0, unmappedSourceIds = [], speechReview = [] } = result.quality || {};
          const summary = [flaggedRows && `${flaggedRows} đoạn cần đối chiếu`,
            speechReview.length && `${speechReview.length} khoảng cần nghe lại`,
            unmappedSourceIds.length && `${unmappedSourceIds.length} đoạn nguồn cần gắn lời dẫn`].filter(Boolean).join(', ');
          await finishJob('review', 69, summary || null);
        } else {
          await cleanJob(job.id, true).catch(console.error);
          await finishJob('done', 100, null);
        }
      } catch (error) {
        if (controller.signal.aborted) continue;
        console.error(`Job ${job.id}:`, error.message);
        if (!(error instanceof DiskCapacityError) && !(error instanceof RequestError)
          && existsSync(join(cwd, 'approved.json'))) {
          await finishJob('review', 69, error.message);
        } else {
          const retryAvailable = await cleanFailedJob(job).catch((failure) => { console.error(failure); return false; });
          await finishJob('failed', 0, error.message, retryAvailable);
        }
      } finally {
        if (controller.signal.aborted) await finishCancellation(job.id);
        activeJob = undefined;
        void retention.sweep().catch(console.error);
      }
    }
  } catch (error) {
    console.error('Queue:', error);
  } finally {
    active = false;
    restartWhenIdle();
  }
}

const server = app.listen(port, host, (error) => {
  if (error) {
    const message = error.code === 'EADDRINUSE'
      ? `Cổng ${port} đang được sử dụng. Dừng tiến trình đang dùng cổng này trước khi khởi động VidFlow Studio.`
      : `Không khởi động được VidFlow Studio (${error.message}).`;
    console.error(message);
    db.close();
    process.exitCode = 1;
    if (devReload && process.connected) process.disconnect();
    return;
  }
  const url = `http://${host}:${port}`;
  console.log(`VidFlow Studio · ${url}`);
  console.log(`[API] Đang lắng nghe · ${url}/api/session`);
  console.log(`[Media] ${mediaReady() ? 'Sẵn sàng xử lý video' : 'Chưa sẵn sàng xử lý video'}`);
  recoveryTask = retention.recoverFiles().then(updateInterrupted).then(() => retention.sweep()).then(() => {
    recovering = false;
    retentionTimer = setInterval(() => void retention.sweep().catch(console.error), 30_000).unref();
  }).catch((error) => console.error('Khôi phục vùng lưu video:', error.message)).finally(() => {
    recoveryTask = undefined;
    if (devRestart) restartWhenIdle();
    else void drain();
  });
});
server.requestTimeout = 20 * minute;
server.headersTimeout = 30_000;

if (devReload) {
  function requestDevRestart() {
    if (devRestart) return;
    devRestart = 'requested';
    if (active) console.log('[dev] Chờ tác vụ media đang chạy hoàn tất.');
    restartWhenIdle();
  }
  process.on('message', (message) => {
    if (message?.type === 'dev:restart') requestDevRestart();
    if (message?.type === 'dev:reload' && !devRestart) devReload.publish();
  });
  process.once('disconnect', requestDevRestart);
}
