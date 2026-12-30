import express from 'express';
import { countries as flagCountries } from 'country-flag-icons';
import { auditMutation, recordAdminAudit } from './admin-audit.mjs';
import { downloadFormats, isCountryCode } from './admin-activity.mjs';
import { registerAdminStorage } from './admin-storage.mjs';
import { canRetryJob, mediaReady } from '../media/media.mjs';
import { defaultRoleRetention, isValidRetentionHours, maxMilestoneMegabytes,
  maxMilestoneMinutes, maxRetentionHours, milestoneScopes } from '../media/media-policy.mjs';

const pageSize = 20;
const jobStatuses = ['queued', 'running', 'review', 'done', 'failed', 'cancelling', 'cancelled', 'deleting'];
const roles = ['user', 'admin', 'owner'];
const accountStates = ['active', 'locked', 'archived'];
const milestoneKeyPattern = /^[a-z0-9_-]{1,48}$/;
const userColumns = 'id, name, email, role, created_at, account_state, country_code, country_seen_at, country_override, duration_modes_override, retention_hours_override';
const effectiveCountry = 'coalesce(country_override, country_code)';
const countryChoices = flagCountries.filter(isCountryCode);
const recordId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const errorDescriptions = [
  ['Ứng dụng đã dừng', 'Ứng dụng đã dừng khi tác vụ đang chạy.'],
  ['Không tải được video', 'Không tải được video từ nguồn đã chọn.'],
  ['Không mở được liên kết', 'Không mở được liên kết video.'],
  ['Không đọc được tệp video', 'Tệp video không đọc được hoặc định dạng không hợp lệ.'],
  ['Tệp đã chọn không có hình ảnh', 'Tệp nguồn thiếu hình ảnh video.'],
  ['Video không có đường tiếng', 'Tệp nguồn thiếu âm thanh.'],
  ['Video vượt quá', 'Video vượt giới hạn dung lượng hoặc thời lượng.'],
  ['Không xuất được MP4', 'Không xuất được video MP4.'],
];

export function hasAdminAccess(user) {
  return user?.role === 'admin' || user?.role === 'owner';
}

function listPage(value, total) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : 1;
  return { page: Math.max(1, Math.min(page, pages)), pageSize, pages, total };
}

function searchText(value) {
  return typeof value === 'string' ? value.trim().slice(0, 120) : '';
}

function formatUserRow(account, policy) {
  const { id, name, email, role, created_at, account_state, country_code, country_seen_at, country_override } = account;
  return {
    id, name, email, role, createdAt: created_at, state: account_state,
    country: country_override ?? country_code, countryOverride: country_override ?? null, countrySeenAt: country_seen_at,
    modesOverride: policy.modesOverride,
    retentionHoursOverride: policy.retentionHoursOverride,
    effectiveModes: Object.entries(policy.durationModes).map(([key, info]) => ({ key, label: info.label, minutes: info.minutes, megabytes: info.megabytes })),
    effectiveRetentionHours: policy.retentionHours,
    hasCustomLimits: policy.hasCustomLimits,
  };
}

function jobRow(job) {
  let error = null;
  if (job.error) {
    const description = errorDescriptions.find(([start]) => job.error.startsWith(start));
    error = description?.[1] ?? (job.status === 'review'
      ? 'Lời dẫn cần được đối chiếu trong bản duyệt.'
      : 'Xử lý video gặp lỗi. Xem nhật ký máy chủ để biết chi tiết kỹ thuật.');
  }
  return {
    id: job.id, title: job.title, sourceType: job.source_type, status: job.status, progress: job.progress,
    userId: job.user_id, email: job.email, name: job.name, error, createdAt: job.created_at, updatedAt: job.updated_at,
    canRetry: canRetryJob(job), retryCount: job.retry_count, targetLanguage: job.target_language, outputVoice: job.output_voice,
  };
}

const jobSelect = `
  SELECT j.id, j.user_id, j.title, j.source_type, j.status, j.progress, j.error,
    j.created_at, j.updated_at, j.retry_count, j.retry_available, j.files_expires_at, j.duration_mode, j.media_bytes,
    j.target_language, j.output_voice, u.name, u.email
  FROM jobs j JOIN users u ON u.id = j.user_id
`;

export function createAdminRouter({ db, requireLogin, RequestError, drain, readName, readEmail, readNewAccount, createAccount,
  cancelJob, deleteJob, retryBudget, mediaPolicies, storage }) {
  const router = express.Router();
  const readJson = express.json({ limit: '8kb' });
  db.function('admin_fold', { deterministic: true }, (value) => value.normalize('NFD').toLocaleLowerCase('vi')
    .replace(/\p{M}/gu, '').replaceAll('đ', 'd'));
  const countsByStatus = (rows) => Object.fromEntries(rows.map(({ status, total }) => [status, total]));
  const searchAccount = (columns) => columns.map((column) => `instr(admin_fold(${column}), admin_fold(?)) > 0`).join(' OR ');
  const jobsByStatus = db.prepare('SELECT status, count(*) AS total FROM jobs WHERE user_id = ? GROUP BY status');
  const lookupUser = db.prepare(`SELECT ${userColumns} FROM users WHERE id = ?`);
  const lookupUserByEmail = db.prepare(`SELECT ${userColumns} FROM users WHERE registration_email(email) = registration_email(?)`);
  const lookupJob = db.prepare(`${jobSelect} WHERE j.id = ?`);
  const revokeSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const revokeResets = db.prepare('DELETE FROM password_resets WHERE user_id = ?');
  const userRow = (account, preloaded = null) =>
    formatUserRow(account, mediaPolicies.effectivePolicy(account, preloaded));

  function parseRetentionHours(raw, allowEmpty) {
    if (allowEmpty && (raw === undefined || raw === null || raw === '')) return null;
    const text = typeof raw === 'number' && Number.isInteger(raw) ? String(raw)
      : typeof raw === 'string' ? raw.trim() : '';
    const value = /^\d{1,4}$/.test(text) ? Number(text) : NaN;
    if (!isValidRetentionHours(value)) {
      throw new RequestError(400, `Thời gian giữ tệp tải về cần là số nguyên từ 1 đến ${maxRetentionHours} giờ (30 ngày).`);
    }
    return value;
  }

  function parseUserModesOverride(body) {
    const accessMode = body?.accessMode;
    const rawModes = body?.modes;
    if (accessMode === 'role' || (accessMode === undefined && (rawModes === undefined || rawModes === null || rawModes === ''))) {
      return null;
    }
    if (accessMode === 'all' || rawModes === '*') return '*';
    const list = Array.isArray(rawModes) ? rawModes
      : typeof rawModes === 'string' && rawModes.trim() ? [rawModes.trim()] : [];
    const available = new Set(mediaPolicies.listMilestones().map((item) => item.key));
    const cleaned = [...new Set(list.filter((key) => typeof key === 'string' && available.has(key)))];
    if (!cleaned.length) {
      throw new RequestError(400, 'Hãy tích chọn ít nhất 1 mốc thời lượng hợp lệ, hoặc chọn Theo cấu hình chung.');
    }
    return mediaPolicies.serializeModesOverride(cleaned);
  }

  function parseMilestoneMinutes(body, partial = false) {
    const unlimitedFlag = body?.unlimited;
    const hasMinutes = body?.minutes !== undefined;
    if (partial && unlimitedFlag === undefined && !hasMinutes) return undefined;
    const isUnlimited = unlimitedFlag === true || unlimitedFlag === '1' || unlimitedFlag === 'true'
      || unlimitedFlag === 'unlimited' || body?.minutes === null;
    if (isUnlimited) return null;
    const text = typeof body?.minutes === 'number' && Number.isInteger(body.minutes) ? String(body.minutes)
      : typeof body?.minutes === 'string' ? body.minutes.trim() : '';
    const minutes = /^\d{1,4}$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxMilestoneMinutes) {
      throw new RequestError(400, `Thời lượng tối đa cần từ 1 đến ${maxMilestoneMinutes} phút (24 tiếng), hoặc chọn Không giới hạn.`);
    }
    return minutes;
  }

  function parseMilestoneMegabytes(body, partial = false) {
    const hasDirect = body?.megabytes !== undefined;
    const hasSized = body?.sizeValue !== undefined;
    if (partial && !hasDirect && !hasSized) return undefined;
    let megabytes;
    if (hasSized && !hasDirect) {
      const unit = body?.sizeUnit === 'GiB' ? 'GiB' : 'MiB';
      const raw = typeof body.sizeValue === 'number' ? body.sizeValue
        : typeof body.sizeValue === 'string' ? Number(body.sizeValue.trim().replace(',', '.')) : NaN;
      if (!Number.isFinite(raw) || raw <= 0) {
        throw new RequestError(400, 'Hãy nhập dung lượng tệp nguồn tối đa hợp lệ.');
      }
      megabytes = Math.round(unit === 'GiB' ? raw * 1024 : raw);
    } else {
      const raw = typeof body?.megabytes === 'number' ? body.megabytes
        : typeof body?.megabytes === 'string' ? Number(body.megabytes.trim()) : NaN;
      megabytes = Number.isInteger(raw) ? raw : NaN;
    }
    if (!Number.isInteger(megabytes) || megabytes < 10 || megabytes > maxMilestoneMegabytes) {
      throw new RequestError(400, `Dung lượng tệp nguồn tối đa cần từ 10 MiB đến ${maxMilestoneMegabytes / 1024} GiB.`);
    }
    return megabytes;
  }

  function parseMilestonePayload(body, partial = false) {
    const payload = {};
    const minutes = parseMilestoneMinutes(body, partial);
    if (minutes !== undefined) payload.minutes = minutes;
    const megabytes = parseMilestoneMegabytes(body, partial);
    if (megabytes !== undefined) payload.megabytes = megabytes;
    if (body?.label !== undefined || !partial) {
      const label = typeof body?.label === 'string' ? body.label.trim() : '';
      if (label.length > 64 || /\p{Cc}/u.test(label)) {
        throw new RequestError(400, 'Tên hiển thị mốc thời lượng tối đa 64 ký tự.');
      }
      payload.label = label;
    }
    if (body?.scope !== undefined || !partial) {
      const scope = body?.scope ?? 'all';
      if (!milestoneScopes.includes(scope)) throw new RequestError(400, 'Phạm vi hiển thị mốc thời lượng không hợp lệ.');
      payload.scope = scope;
    }
    if (body?.enabled !== undefined || !partial) {
      const rawEnabled = body?.enabled;
      payload.enabled = rawEnabled === undefined ? true
        : rawEnabled === true || rawEnabled === 1 || rawEnabled === '1' || rawEnabled === 'true';
    }
    if (body?.sortOrder !== undefined && body?.sortOrder !== '') {
      const rawOrder = typeof body.sortOrder === 'number' ? body.sortOrder : Number(String(body.sortOrder).trim());
      if (!Number.isInteger(rawOrder) || rawOrder < 1 || rawOrder > 999) {
        throw new RequestError(400, 'Thứ tự hiển thị cần là số nguyên từ 1 đến 999.');
      }
      payload.sortOrder = rawOrder;
    }
    return payload;
  }

  function requireOwner(user) {
    if (user.role !== 'owner') throw new RequestError(403, 'Chỉ Chủ admin mới có thể thực hiện thao tác này.');
  }

  function userMutation(req, action, mutate, successStatus = 200) {
    const id = req.params.id;
    if (!recordId.test(id)) throw new RequestError(404, 'Không tìm thấy tài khoản.');
    return auditMutation(db, { actor: req.user, action, targetType: 'user', targetId: id, successStatus }, () => {
      requireOwner(req.user);
      const account = lookupUser.get(id);
      if (!account) throw new RequestError(404, 'Không tìm thấy tài khoản.');
      return mutate(account);
    });
  }

  function changeState(account, state) {
    if (account.role === 'owner') throw new RequestError(403, 'Tài khoản Chủ admin được bảo vệ.');
    if (account.account_state === state || (account.account_state === 'archived' && state === 'locked')) {
      throw new RequestError(409, 'Trạng thái tài khoản đã thay đổi. Hãy tải lại trang.');
    }
    if (state !== 'active') {
      revokeSessions.run(account.id);
      revokeResets.run(account.id);
    }
    return db.prepare(`UPDATE users SET account_state = ? WHERE id = ? RETURNING ${userColumns}`).get(state, account.id);
  }

  function getJob(id) {
    const job = recordId.test(id) && lookupJob.get(id);
    if (!job) throw new RequestError(404, 'Không tìm thấy tác vụ.');
    return job;
  }

  function filterValue(value, allowed, message) {
    if (value === undefined || value === '') return null;
    if (!allowed.includes(value)) throw new RequestError(400, message);
    return value;
  }

  function countryFilter(value) {
    if (value === undefined || value === '') return null;
    if (value !== 'unknown' && !isCountryCode(value)) throw new RequestError(400, 'Mã quốc gia không hợp lệ.');
    return value;
  }

  function milliseconds(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) throw new RequestError(400, 'Khoảng thời gian không hợp lệ.');
    return Number(value);
  }

  function dateRange(query) {
    const from = milliseconds(query.from);
    const to = milliseconds(query.to);
    if (from !== null && to !== null && from >= to) throw new RequestError(400, 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.');
    return { from, to };
  }

  router.use(requireLogin, (req, res, next) => {
    if (!hasAdminAccess(req.user)) throw new RequestError(403, 'Bạn không có quyền truy cập khu vực quản trị.');
    next();
  });

  registerAdminStorage(router, { db, RequestError, listPage, ...storage });

  router.get('/', (req, res) => {
    const { users, knownCountries } = db.prepare(
      `SELECT count(*) AS users, count(DISTINCT ${effectiveCountry}) AS knownCountries FROM users`).get();
    const counts = countsByStatus(db.prepare('SELECT status, count(*) AS total FROM jobs GROUP BY status').all());
    const jobs = db.prepare(`${jobSelect} ORDER BY j.updated_at DESC, j.id DESC LIMIT 8`).all();
    const downloads = db.prepare('SELECT count(*) AS total, count(DISTINCT user_id) AS accounts FROM file_downloads').get();
    const countries = db.prepare(`
      SELECT ${effectiveCountry} AS country, count(*) AS accounts FROM users WHERE ${effectiveCountry} IS NOT NULL
      GROUP BY country ORDER BY accounts DESC, country LIMIT 6
    `).all();
    res.json({ users, counts, jobs: jobs.map(jobRow), knownCountries, downloads, countries });
  });

  router.get('/users', (req, res) => {
    const q = searchText(req.query.q);
    const role = filterValue(req.query.role, roles, 'Vai trò tài khoản không hợp lệ.');
    const state = filterValue(req.query.state, accountStates, 'Trạng thái tài khoản không hợp lệ.');
    const country = countryFilter(req.query.country);
    const where = `WHERE (${searchAccount(['name', 'email'])}) AND (? IS NULL OR role = ?)
      AND (? IS NULL OR account_state = ?) AND (? IS NULL OR coalesce(${effectiveCountry}, 'unknown') = ?)`;
    const filters = [q, q, role, role, state, state, country, country];
    const total = db.prepare(`SELECT count(*) AS total FROM users ${where}`).get(...filters).total;
    const pagination = listPage(req.query.page, total);
    const users = db.prepare(`
      SELECT ${userColumns} FROM users ${where}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
    `).all(...filters, pageSize, (pagination.page - 1) * pageSize);
    const countries = db.prepare(`SELECT DISTINCT ${effectiveCountry} AS code FROM users WHERE ${effectiveCountry} IS NOT NULL`)
      .all().map(({ code }) => code);
    const preloaded = { milestones: mediaPolicies.listMilestones(), retentions: mediaPolicies.roleRetentions() };
    res.json({ users: users.map((entry) => userRow(entry, preloaded)), countries, pagination });
  });

  router.post('/users', readJson, async (req, res) => {
    requireOwner(req.user);
    const { user } = await createAccount(readNewAccount(req.body), {
      actor: req.user, action: 'create_user', targetType: 'user', successStatus: 201,
    });
    res.status(201).json({ user: userRow(user) });
  });

  router.get('/users/:id', (req, res) => {
    const user = lookupUser.get(req.params.id);
    if (!user) throw new RequestError(404, 'Không tìm thấy tài khoản.');
    const milestones = mediaPolicies.listMilestones();
    const retentions = mediaPolicies.roleRetentions();
    res.json({
      user: userRow(user, { milestones, retentions }),
      milestones,
      counts: countsByStatus(jobsByStatus.all(user.id)),
      countryChoices: req.user.role === 'owner' ? countryChoices : undefined,
    });
  });

  router.patch('/users/:id/role', readJson, (req, res) => {
    const role = req.body?.role;
    const action = role === 'admin' ? 'grant_admin' : role === 'user' ? 'revoke_admin' : 'change_role';
    const user = userMutation(req, action, (account) => {
      if (role !== 'admin' && role !== 'user') throw new RequestError(400, 'Vai trò tài khoản không hợp lệ.');
      if (account.role === 'owner') throw new RequestError(403, 'Quyền Chủ admin được cố định.');
      if (account.role === role) throw new RequestError(409, 'Tài khoản đã có vai trò này. Hãy tải lại trang.');
      if (role === 'admin' && account.account_state !== 'active') throw new RequestError(409, 'Hãy mở lại tài khoản trước khi cấp quyền admin.');
      return db.prepare(`UPDATE users SET role = ? WHERE id = ? RETURNING ${userColumns}`).get(role, account.id);
    });
    res.json({ user: userRow(user) });
  });

  router.patch('/users/:id', readJson, (req, res) => {
    const user = userMutation(req, 'edit_user', (account) =>
      db.prepare(`UPDATE users SET name = ? WHERE id = ? RETURNING ${userColumns}`).get(readName(req.body?.name), account.id));
    res.json({ user: userRow(user) });
  });

  router.patch('/users/:id/country', readJson, (req, res) => {
    const country = req.body?.country;
    const user = userMutation(req, 'set_user_country', (account) => {
      if (country !== '' && !isCountryCode(country)) throw new RequestError(400, 'Mã quốc gia không hợp lệ.');
      return db.prepare(`UPDATE users SET country_override = ? WHERE id = ? RETURNING ${userColumns}`)
        .get(country || null, account.id);
    });
    res.json({ user: userRow(user) });
  });

  router.patch('/users/:id/limits', readJson, (req, res) => {
    const user = userMutation(req, 'set_user_limits', (account) => {
      const modesOverride = parseUserModesOverride(req.body);
      const retentionHours = parseRetentionHours(req.body?.retentionHours, true);
      const updated = db.prepare(`
        UPDATE users SET duration_modes_override = ?, retention_hours_override = ?
        WHERE id = ? RETURNING ${userColumns}
      `).get(modesOverride, retentionHours, account.id);
      mediaPolicies.refreshActiveDeadlines({ userId: account.id });
      return updated;
    });
    res.json({ user: userRow(user) });
  });

  router.get('/limits', (req, res) => {
    const q = searchText(req.query.q);
    const where = `WHERE (duration_modes_override IS NOT NULL OR retention_hours_override IS NOT NULL)
      AND (${searchAccount(['name', 'email'])})`;
    const filters = [q, q];
    const total = db.prepare(`SELECT count(*) AS total FROM users ${where}`).get(...filters).total;
    const pagination = listPage(req.query.page, total);
    const accounts = db.prepare(`
      SELECT ${userColumns} FROM users ${where}
      ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
    `).all(...filters, pageSize, (pagination.page - 1) * pageSize);
    const milestones = mediaPolicies.listMilestones();
    const retentions = mediaPolicies.roleRetentions();
    const preloaded = { milestones, retentions };
    res.json({
      maxRetentionHours,
      maxMilestoneMinutes,
      maxMilestoneMegabytes,
      milestones,
      roles: roles.map((role) => ({
        role,
        retentionHours: retentions[role],
        defaultRetentionHours: defaultRoleRetention[role],
      })),
      overrides: accounts.map((entry) => userRow(entry, preloaded)),
      pagination,
    });
  });

  router.post('/limits/milestones', readJson, (req, res) => {
    const event = { actor: req.user, action: 'create_milestone', targetType: 'milestone', targetId: 'new', successStatus: 201 };
    const milestone = auditMutation(db, event, () => {
      requireOwner(req.user);
      const created = mediaPolicies.createMilestone(parseMilestonePayload(req.body, false));
      event.targetId = created.key;
      return created;
    });
    res.status(201).json({ milestone });
  });

  router.post('/limits/milestones/reset', (req, res) => {
    const event = { actor: req.user, action: 'reset_milestones', targetType: 'milestone', targetId: 'defaults' };
    const milestones = auditMutation(db, event, () => {
      requireOwner(req.user);
      return mediaPolicies.resetDefaultMilestones();
    });
    res.json({ milestones });
  });

  router.patch('/limits/milestones/:key', readJson, (req, res) => {
    const key = req.params.key;
    if (!milestoneKeyPattern.test(key)) throw new RequestError(404, 'Không tìm thấy mốc thời lượng.');
    const event = { actor: req.user, action: 'update_milestone', targetType: 'milestone', targetId: key };
    const milestone = auditMutation(db, event, () => {
      requireOwner(req.user);
      return mediaPolicies.updateMilestone(key, parseMilestonePayload(req.body, true));
    });
    res.json({ milestone });
  });

  router.delete('/limits/milestones/:key', (req, res) => {
    const key = req.params.key;
    if (!milestoneKeyPattern.test(key)) throw new RequestError(404, 'Không tìm thấy mốc thời lượng.');
    const event = { actor: req.user, action: 'delete_milestone', targetType: 'milestone', targetId: key, successStatus: 204 };
    auditMutation(db, event, () => {
      requireOwner(req.user);
      return mediaPolicies.deleteMilestone(key);
    });
    res.status(204).end();
  });

  router.patch('/limits/roles/:role', readJson, (req, res) => {
    const role = req.params.role;
    if (!roles.includes(role)) throw new RequestError(404, 'Vai trò tài khoản không hợp lệ.');
    const event = { actor: req.user, action: 'update_role_limits', targetType: 'policy', targetId: role };
    const policy = auditMutation(db, event, () => {
      requireOwner(req.user);
      const retentionHours = parseRetentionHours(req.body?.retentionHours, false);
      return mediaPolicies.setRoleRetention(role, retentionHours);
    });
    res.json({ policy });
  });

  router.post('/limits/email', readJson, (req, res) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const event = { actor: req.user, action: 'set_user_limits', targetType: 'user', targetId: rawEmail.slice(0, 254) || 'email' };
    const user = auditMutation(db, event, () => {
      requireOwner(req.user);
      const email = readEmail(rawEmail);
      if (!email) throw new RequestError(400, 'Hãy nhập địa chỉ email hợp lệ.');
      const account = lookupUserByEmail.get(email);
      if (!account) throw new RequestError(404, 'Không tìm thấy tài khoản với email này.');
      event.targetId = account.id;
      const modesOverride = parseUserModesOverride(req.body);
      const retentionHours = parseRetentionHours(req.body?.retentionHours, true);
      const updated = db.prepare(`
        UPDATE users SET duration_modes_override = ?, retention_hours_override = ?
        WHERE id = ? RETURNING ${userColumns}
      `).get(modesOverride, retentionHours, account.id);
      mediaPolicies.refreshActiveDeadlines({ userId: account.id });
      return updated;
    });
    res.json({ user: userRow(user) });
  });

  router.patch('/users/:id/state', readJson, (req, res) => {
    const { state } = req.body ?? {};
    const action = state === 'active' ? 'activate_user' : state === 'locked' ? 'lock_user' : 'change_user_state';
    const user = userMutation(req, action, (account) => {
      if (state !== 'active' && state !== 'locked') throw new RequestError(400, 'Trạng thái tài khoản không hợp lệ.');
      return changeState(account, state);
    });
    res.json({ user: userRow(user) });
  });

  router.post('/users/:id/revoke-sessions', (req, res) => {
    const result = userMutation(req, 'revoke_sessions', (account) => {
      if (account.role === 'owner') throw new RequestError(403, 'Tài khoản Chủ admin được bảo vệ.');
      revokeResets.run(account.id);
      return { sessionsRevoked: revokeSessions.run(account.id).changes };
    });
    res.json(result);
  });

  router.delete('/users/:id', (req, res) => {
    userMutation(req, 'archive_user', (account) => changeState(account, 'archived'), 204);
    res.status(204).end();
  });

  router.get('/jobs', (req, res) => {
    const status = filterValue(req.query.status, jobStatuses, 'Trạng thái tác vụ không hợp lệ.');
    const userId = req.query.userId || null;
    if (userId !== null && (typeof userId !== 'string' || !recordId.test(userId))) throw new RequestError(400, 'Mã tài khoản không hợp lệ.');
    const creator = searchText(req.query.creator);
    const { from, to } = dateRange(req.query);
    const where = `WHERE (? IS NULL OR j.status = ?) AND (${searchAccount(['u.email', 'u.name'])})
      AND (? IS NULL OR j.user_id = ?) AND (? IS NULL OR j.created_at >= ?) AND (? IS NULL OR j.created_at < ?)`;
    const filters = [status, status, creator, creator, userId, userId, from, from, to, to];
    const total = db.prepare(`SELECT count(*) AS total FROM jobs j JOIN users u ON u.id = j.user_id ${where}`).get(...filters).total;
    const pagination = listPage(req.query.page, total);
    const jobs = db.prepare(`${jobSelect} ${where} ORDER BY j.created_at DESC, j.id DESC LIMIT ? OFFSET ?`)
      .all(...filters, pageSize, (pagination.page - 1) * pageSize);
    const account = userId ? lookupUser.get(userId) : null;
    res.json({ jobs: jobs.map(jobRow), pagination, account: account ? userRow(account) : null });
  });

  router.patch('/jobs/:id', readJson, (req, res) => {
    const current = getJob(req.params.id);
    const event = { actor: req.user, action: 'edit_job', targetType: 'job', targetId: current.id };
    const job = auditMutation(db, event, () => {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      if (!title || title.length > 160 || /\p{Cc}/u.test(title)) throw new RequestError(400, 'Tiêu đề cần từ 1 đến 160 ký tự, trên một dòng.');
      const result = db.prepare("UPDATE jobs SET title = ?, custom_title = 1, updated_at = ? WHERE id = ? AND status <> 'deleting'")
        .run(title, Date.now(), current.id);
      if (!result.changes) throw new RequestError(409, 'Tác vụ đang được xóa.');
      return lookupJob.get(current.id);
    });
    res.json({ job: jobRow(job) });
  });

  router.post('/jobs/:id/cancel', async (req, res) => {
    const current = getJob(req.params.id);
    const event = { actor: req.user, action: 'cancel_job', targetType: 'job', targetId: current.id, successStatus: 202 };
    const job = await cancelJob(current, event);
    res.status(202).json({ job: jobRow({ ...current, ...job }) });
  });

  router.delete('/jobs/:id', async (req, res) => {
    const current = getJob(req.params.id);
    const event = { actor: req.user, action: 'delete_job', targetType: 'job', targetId: current.id, successStatus: 204 };
    try { requireOwner(req.user); } catch (error) {
      recordAdminAudit(db, event, 'failure', error.status);
      throw error;
    }
    await deleteJob(current, event);
    res.status(204).end();
  });

  router.post('/jobs/:id/retry', readJson, (req, res) => {
    const id = req.params.id;
    if (!recordId.test(id)) throw new RequestError(404, 'Không tìm thấy tác vụ.');
    const event = { actor: req.user, action: 'retry_job', targetType: 'job', targetId: id, successStatus: 202 };
    const job = auditMutation(db, event, () => {
      const current = getJob(id);
      if (!Number.isInteger(req.body?.retryCount)) throw new RequestError(400, 'Cần phiên bản tác vụ để chạy lại.');
      if (current.status !== 'failed' || current.retry_count !== req.body.retryCount) {
        throw new RequestError(409, 'Tác vụ đã thay đổi. Hãy tải lại danh sách.');
      }
      if (!canRetryJob(current)) throw new RequestError(409, 'Không còn cấu hình nguồn để chạy lại. Hãy tạo tác vụ mới.');
      if (!mediaReady()) throw new RequestError(503, 'Cần cài mô hình xử lý video trước khi chạy lại.');
      const bytes = retryBudget(current);
      const queued = db.prepare(`
        UPDATE jobs SET status = 'queued', stage = 'queued', progress = 0, error = NULL,
          duration = NULL, detected_language = NULL, retry_count = retry_count + 1, retry_available = 0, updated_at = ?,
          media_bytes = ?, files_expires_at = NULL, files_purged_at = NULL, history_expires_at = NULL
        WHERE id = ?
        RETURNING id, status, updated_at, retry_count
      `).get(Date.now(), bytes, id);
      if (!queued) throw new RequestError(429, 'Hàng đợi đang đầy. Hãy thử lại sau.');
      return { ...current, ...queued, error: null, progress: 0 };
    });
    res.status(202).json({ job: jobRow(job) });
    void drain();
  });

  router.get('/downloads', (req, res) => {
    const q = searchText(req.query.q);
    const country = countryFilter(req.query.country);
    const format = filterValue(req.query.format, downloadFormats, 'Loại tệp tải xuống không hợp lệ.');
    const userId = req.query.userId === undefined ? null : req.query.userId;
    if (userId !== null && (typeof userId !== 'string' || !recordId.test(userId))) {
      throw new RequestError(400, 'Mã tài khoản không hợp lệ.');
    }
    const { from, to } = dateRange(req.query);
    const source = `FROM file_downloads d JOIN users u ON d.user_id = u.id
      WHERE (${searchAccount(['u.name', 'u.email', 'd.title'])})
      AND (? IS NULL OR coalesce(d.country_code, 'unknown') = ?)
      AND (? IS NULL OR d.format = ?) AND (? IS NULL OR d.user_id = ?)
      AND (? IS NULL OR d.created_at >= ?) AND (? IS NULL OR d.created_at < ?)`;
    const args = [q, q, q, country, country, format, format, userId, userId, from, from, to, to];
    const total = db.prepare(`SELECT count(*) AS total ${source}`).get(...args).total;
    const pagination = listPage(req.query.page, total);
    const downloads = db.prepare(`
      SELECT d.job_id AS jobId, d.title, d.user_id AS userId, u.name, u.email, d.target_language AS language, d.format,
        d.country_code AS country, d.created_at AS createdAt
      ${source} ORDER BY d.created_at DESC, d.id DESC LIMIT ? OFFSET ?
    `).all(...args, pageSize, (pagination.page - 1) * pageSize);
    const countries = db.prepare('SELECT DISTINCT country_code AS code FROM file_downloads WHERE country_code IS NOT NULL')
      .all().map(({ code }) => code);
    const account = userId ? lookupUser.get(userId) : null;
    res.json({ downloads, countries, pagination, account: account ? userRow(account) : null });
  });

  function auditQuery(query) {
    const q = searchText(query.q);
    const action = searchText(query.action);
    const outcome = filterValue(query.outcome, ['success', 'failure'], 'Kết quả thao tác không hợp lệ.');
    const { from, to } = dateRange(query);
    const where = `WHERE (${searchAccount(["coalesce(actor_email, '')", 'target_id'])})
      AND (? = '' OR action = ?) AND (? IS NULL OR outcome = ?)
      AND (? IS NULL OR created_at >= ?) AND (? IS NULL OR created_at < ?)`;
    const args = [q, q, action, action, outcome, outcome, from, from, to, to];
    const select = `
      SELECT actor_email AS actor, action, target_type AS targetType, target_id AS targetId,
        outcome, status_code AS statusCode, created_at AS createdAt
      FROM admin_audit ${where} ORDER BY id DESC`;
    return { where, args, select };
  }

  router.get('/audit', (req, res) => {
    const { where, args, select } = auditQuery(req.query);
    const total = db.prepare(`SELECT count(*) AS total FROM admin_audit ${where}`).get(...args).total;
    const pagination = listPage(req.query.page, total);
    const entries = db.prepare(`${select} LIMIT ? OFFSET ?`).all(...args, pageSize, (pagination.page - 1) * pageSize);
    res.json({ entries, pagination });
  });

  router.get('/audit/export', (req, res) => {
    const { args, select } = auditQuery(req.query);
    res.attachment('vidflow-nhat-ky-quan-tri.json').json({ entries: db.prepare(select).all(...args) });
  });

  return router;
}
