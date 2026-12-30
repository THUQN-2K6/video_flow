import { randomBytes } from 'node:crypto';
import { bytesForMegabytes, scratchBytes } from './media-capacity.mjs';

export const minute = 60_000;
export const hour = 60 * minute;
export const historyLifetime = 30 * 24 * hour;
export const queueLimit = 8;
export const maxRetentionHours = 30 * 24;
export const maxMilestoneMinutes = 24 * 60;
export const maxMilestoneMegabytes = 16 * 1024;
export const milestoneScopes = ['all', 'admin', 'owner'];

export function configuredLimit(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export const durationModeOrder = ['standard', 'one-hour', 'two-hours', 'unlimited'];
export const defaultRoleRetention = {
  user: 2,
  admin: 24,
  owner: 7 * 24,
};

const longMegabytes = Math.min(4096, configuredLimit('VIDFLOW_MAX_LONG_MB', 4096));
export const durationModes = {
  standard: {
    label: `Tối đa ${Math.min(30, configuredLimit('VIDFLOW_MAX_MINUTES', 30))} phút`,
    minutes: Math.min(30, configuredLimit('VIDFLOW_MAX_MINUTES', 30)),
    megabytes: Math.min(300, configuredLimit('VIDFLOW_MAX_MB', 300)),
    outputMegabytes: 512,
  },
  'one-hour': {
    label: 'Tối đa 1 tiếng',
    minutes: 60,
    megabytes: Math.min(1024, configuredLimit('VIDFLOW_MAX_LONG_MB', 1024)),
    outputMegabytes: 1024,
  },
  'two-hours': {
    label: 'Tối đa 2 tiếng',
    minutes: 120,
    megabytes: longMegabytes,
    outputMegabytes: 4096,
  },
  unlimited: {
    label: 'Không giới hạn thời lượng',
    minutes: null,
    megabytes: longMegabytes,
    outputMegabytes: 4096,
  },
};

export function formatDefaultMilestoneLabel(minutes) {
  if (minutes === null) return 'Không giới hạn thời lượng';
  if (minutes >= 60 && minutes % 60 === 0) return `Tối đa ${minutes / 60} tiếng`;
  if (minutes > 60) return `Tối đa ${Math.floor(minutes / 60)} tiếng ${minutes % 60} phút`;
  return `Tối đa ${minutes} phút`;
}

export function deriveOutputMegabytes(megabytes) {
  return Math.min(maxMilestoneMegabytes, Math.max(512, megabytes));
}

export const isValidRetentionHours = (hours) =>
  Number.isInteger(hours) && hours >= 1 && hours <= maxRetentionHours;

export function modesFor(role) {
  if (role === 'owner' || role === 'admin') return { ...durationModes };
  return { standard: durationModes.standard };
}

export function canUseDurationMode(role, mode) {
  return typeof mode === 'string' && Object.hasOwn(modesFor(role), mode);
}

export function workspaceBudget(mode, sourceBytes = bytesForMegabytes(mode.megabytes)) {
  const plannedMinutes = mode.minutes ?? durationModes['two-hours'].minutes;
  return Math.max(2 * sourceBytes, sourceBytes + scratchBytes(plannedMinutes * 60, sourceBytes))
    + bytesForMegabytes((mode.outputMegabytes ?? deriveOutputMegabytes(mode.megabytes)) + 64);
}

export function accountMediaBudget(subject, totalBytes) {
  const role = typeof subject === 'string' ? subject : subject?.role;
  if (role === 'owner') return totalBytes;
  const baseBytes = bytesForMegabytes((role === 'admin' ? 16 : 3) * 1024);
  const modes = typeof subject === 'object' && subject !== null && subject.modes
    ? Object.values(subject.modes) : [];
  if (!modes.length) return baseBytes;
  const maxRequired = Math.max(...modes.map((mode) => workspaceBudget(mode)));
  return Math.max(baseBytes, maxRequired + bytesForMegabytes(256));
}

export function outputLifetime(role) {
  return (defaultRoleRetention[role] ?? 2) * hour;
}

export function workingFilesLifetime(duration, mode) {
  return (Number(duration || 0) > 1800 || (!duration && mode && mode !== 'standard') ? 2 : 3) * hour;
}

function defaultSeedMilestones() {
  return [
    { key: 'standard', ...durationModes.standard, enabled: 1, forUser: 1, forAdmin: 1, sortOrder: 1 },
    { key: 'one-hour', ...durationModes['one-hour'], enabled: 1, forUser: 0, forAdmin: 1, sortOrder: 2 },
    { key: 'two-hours', ...durationModes['two-hours'], enabled: 1, forUser: 0, forAdmin: 1, sortOrder: 3 },
    { key: 'unlimited', ...durationModes.unlimited, enabled: 1, forUser: 0, forAdmin: 1, sortOrder: 4 },
  ];
}

function scopeFromFlags(forUser, forAdmin) {
  if (forUser) return 'all';
  if (forAdmin) return 'admin';
  return 'owner';
}

function flagsFromScope(scope) {
  if (scope === 'all') return { forUser: 1, forAdmin: 1 };
  if (scope === 'admin') return { forUser: 0, forAdmin: 1 };
  return { forUser: 0, forAdmin: 0 };
}

function parseModesOverride(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  if (raw === '*') return '*';
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const cleaned = [...new Set(parsed.filter((item) => typeof item === 'string' && /^[a-z0-9_-]{1,48}$/.test(item)))];
      return cleaned.length ? cleaned : null;
    }
  } catch { /* Ignore invalid JSON */ }
  return null;
}

export function setupMediaPolicies(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS duration_milestones (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      minutes INTEGER,
      megabytes INTEGER NOT NULL CHECK(megabytes BETWEEN 1 AND ${maxMilestoneMegabytes}),
      output_megabytes INTEGER NOT NULL CHECK(output_megabytes BETWEEN 64 AND ${maxMilestoneMegabytes}),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      for_user INTEGER NOT NULL DEFAULT 0 CHECK(for_user IN (0, 1)),
      for_admin INTEGER NOT NULL DEFAULT 1 CHECK(for_admin IN (0, 1)),
      sort_order INTEGER NOT NULL DEFAULT 100,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS role_policies (
      role TEXT PRIMARY KEY CHECK(role IN ('user', 'admin', 'owner')),
      max_duration_mode TEXT NOT NULL DEFAULT 'standard',
      retention_hours INTEGER NOT NULL CHECK(retention_hours BETWEEN 1 AND ${maxRetentionHours}),
      updated_at INTEGER NOT NULL
    );
  `);
  for (const [column, definition] of Object.entries({
    duration_mode_override: 'TEXT',
    duration_modes_override: 'TEXT',
    retention_hours_override: 'INTEGER',
  })) {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = ?").get(column)) {
      db.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
    }
  }

  const insertMilestone = db.prepare(`
    INSERT INTO duration_milestones (
      key, label, minutes, megabytes, output_megabytes, enabled, for_user, for_admin, sort_order, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  if (db.prepare('SELECT count(*) AS total FROM duration_milestones').get().total === 0) {
    const now = Date.now();
    for (const item of defaultSeedMilestones()) {
      insertMilestone.run(
        item.key, item.label, item.minutes, item.megabytes, item.outputMegabytes,
        item.enabled, item.forUser, item.forAdmin, item.sortOrder, now,
      );
    }
  }

  const seedRole = db.prepare(`
    INSERT OR IGNORE INTO role_policies (role, max_duration_mode, retention_hours, updated_at)
    VALUES (?, 'standard', ?, ?)
  `);
  const seededAt = Date.now();
  for (const [role, hours] of Object.entries(defaultRoleRetention)) {
    seedRole.run(role, hours, seededAt);
  }

  // Migrate any legacy single-tier duration_mode_override into duration_modes_override
  const legacyUsers = db.prepare(`
    SELECT id, duration_mode_override FROM users
    WHERE duration_mode_override IS NOT NULL AND duration_modes_override IS NULL
  `).all();
  if (legacyUsers.length) {
    const migrateUser = db.prepare('UPDATE users SET duration_modes_override = ?, duration_mode_override = NULL WHERE id = ?');
    for (const row of legacyUsers) {
      const idx = durationModeOrder.indexOf(row.duration_mode_override);
      if (idx >= 0) {
        const value = row.duration_mode_override === 'unlimited'
          ? '*' : JSON.stringify(durationModeOrder.slice(0, idx + 1));
        migrateUser.run(value, row.id);
      } else {
        migrateUser.run(null, row.id);
      }
    }
  }

  const selectAllMilestones = db.prepare(`
    SELECT key, label, minutes, megabytes, output_megabytes, enabled, for_user, for_admin, sort_order, updated_at
    FROM duration_milestones
    ORDER BY sort_order ASC, CASE WHEN minutes IS NULL THEN 1 ELSE 0 END ASC, minutes ASC, key ASC
  `);
  const selectOneMilestone = db.prepare(`
    SELECT key, label, minutes, megabytes, output_megabytes, enabled, for_user, for_admin, sort_order, updated_at
    FROM duration_milestones WHERE key = ?
  `);
  const updateMilestoneStmt = db.prepare(`
    UPDATE duration_milestones
    SET label = ?, minutes = ?, megabytes = ?, output_megabytes = ?, enabled = ?,
        for_user = ?, for_admin = ?, sort_order = ?, updated_at = ?
    WHERE key = ?
  `);
  const deleteMilestoneStmt = db.prepare('DELETE FROM duration_milestones WHERE key = ?');
  const readAllRoles = db.prepare('SELECT role, retention_hours, updated_at FROM role_policies');
  const readOneRole = db.prepare('SELECT retention_hours, updated_at FROM role_policies WHERE role = ?');
  const writeRoleRetention = db.prepare(`
    UPDATE role_policies SET retention_hours = ?, updated_at = ?
    WHERE role = ? RETURNING role, retention_hours, updated_at
  `);
  const effectiveHoursSql = `(
    SELECT coalesce(u.retention_hours_override, rp.retention_hours, 2)
    FROM users u LEFT JOIN role_policies rp ON rp.role = u.role
    WHERE u.id = jobs.user_id
  )`;
  const refreshDeadlinesStmt = db.prepare(`
    UPDATE jobs
    SET files_expires_at = output_ready_at + ${effectiveHoursSql} * ${hour},
        history_expires_at = max(
          coalesce(history_expires_at, output_ready_at + ${historyLifetime}),
          output_ready_at + ${effectiveHoursSql} * ${hour}
        )
    WHERE status = 'done' AND output_ready_at IS NOT NULL AND files_purged_at IS NULL
      AND files_expires_at > ?
      AND (? IS NULL OR user_id = ?)
      AND (? IS NULL OR user_id IN (SELECT id FROM users WHERE role = ?))
  `);

  function mapMilestone(row) {
    return {
      key: row.key,
      label: row.label,
      minutes: row.minutes,
      megabytes: row.megabytes,
      outputMegabytes: row.output_megabytes,
      enabled: Boolean(row.enabled),
      forUser: Boolean(row.for_user),
      forAdmin: Boolean(row.for_admin),
      scope: scopeFromFlags(row.for_user, row.for_admin),
      sortOrder: row.sort_order,
      updatedAt: row.updated_at,
    };
  }

  function publicModeShape(milestone) {
    return {
      label: milestone.label,
      minutes: milestone.minutes,
      megabytes: milestone.megabytes,
      outputMegabytes: milestone.outputMegabytes,
    };
  }

  function listMilestones() {
    return selectAllMilestones.all().map(mapMilestone);
  }

  function getMilestone(key) {
    if (typeof key !== 'string' || !key) return null;
    const row = selectOneMilestone.get(key);
    return row ? mapMilestone(row) : null;
  }

  function assertValidSystemMilestones(milestones) {
    const enabledForUsers = milestones.filter((item) => item.enabled && item.forUser);
    if (!enabledForUsers.length) {
      const error = new Error('Cần giữ ít nhất 1 mốc thời lượng đang bật cho Mọi người dùng để ô Thời lượng video ở Studio không bị trống.');
      error.status = 409;
      throw error;
    }
  }

  function roleRetentions() {
    const map = { ...defaultRoleRetention };
    for (const row of readAllRoles.all()) {
      if (Object.hasOwn(defaultRoleRetention, row.role) && isValidRetentionHours(row.retention_hours)) {
        map[row.role] = row.retention_hours;
      }
    }
    return map;
  }

  function roleRetention(role) {
    const fallback = defaultRoleRetention[role] ?? defaultRoleRetention.user;
    const row = role ? readOneRole.get(role) : null;
    return row && isValidRetentionHours(row.retention_hours) ? row.retention_hours : fallback;
  }

  function modesForRole(role, enabledList) {
    if (role === 'owner') return enabledList;
    if (role === 'admin') {
      const adminList = enabledList.filter((item) => item.forAdmin || item.forUser);
      return adminList.length ? adminList : enabledList.slice(0, 1);
    }
    const userList = enabledList.filter((item) => item.forUser);
    return userList.length ? userList : enabledList.slice(0, 1);
  }

  function effectivePolicy(account, preloaded = null) {
    const all = preloaded?.milestones ?? listMilestones();
    const enabledList = all.filter((item) => item.enabled);
    const activePool = enabledList.length ? enabledList : [ { key: 'standard', ...durationModes.standard, enabled: true, forUser: true, forAdmin: true } ];
    const retentions = preloaded?.retentions ?? null;

    if (!account) {
      const guestList = modesForRole('user', activePool);
      return {
        durationModes: Object.fromEntries(guestList.map((item) => [item.key, publicModeShape(item)])),
        retentionHours: retentions ? retentions.user : roleRetention('user'),
        outputLifetime: (retentions ? retentions.user : roleRetention('user')) * hour,
        modesOverride: null,
        retentionHoursOverride: null,
        hasCustomLimits: false,
      };
    }

    const baseRetention = retentions ? (retentions[account.role] ?? defaultRoleRetention.user) : roleRetention(account.role);
    const hoursOverride = isValidRetentionHours(account.retention_hours_override) ? account.retention_hours_override : null;
    const retentionHours = hoursOverride ?? baseRetention;
    const modesOverride = parseModesOverride(account.duration_modes_override);

    let chosen;
    if (modesOverride === '*') {
      chosen = activePool;
    } else if (Array.isArray(modesOverride)) {
      const keySet = new Set(modesOverride);
      // Allow any milestone specifically granted to this email (even if only enabled, or fallback to role modes if none remain)
      const matched = activePool.filter((item) => keySet.has(item.key));
      chosen = matched.length ? matched : modesForRole(account.role, activePool);
    } else {
      chosen = modesForRole(account.role, activePool);
    }

    const modesMap = Object.fromEntries(chosen.map((item) => [item.key, publicModeShape(item)]));
    return {
      durationModes: modesMap,
      retentionHours,
      outputLifetime: retentionHours * hour,
      modesOverride,
      retentionHoursOverride: hoursOverride,
      hasCustomLimits: modesOverride !== null || hoursOverride !== null,
    };
  }

  function createMilestone({ label, minutes, megabytes, scope = 'all', enabled = true, sortOrder }) {
    const current = listMilestones();
    if (current.length >= 24) {
      throw Object.assign(new Error('Hệ thống hỗ trợ tối đa 24 mốc thời lượng.'), { status: 400 });
    }
    const key = `tier-${randomBytes(4).toString('hex')}`;
    const resolvedLabel = (typeof label === 'string' && label.trim()) ? label.trim() : formatDefaultMilestoneLabel(minutes);
    const outputMegabytes = deriveOutputMegabytes(megabytes);
    const { forUser, forAdmin } = flagsFromScope(scope);
    const nextOrder = Number.isInteger(sortOrder) ? sortOrder
      : (current.length ? Math.max(...current.map((item) => item.sortOrder)) + 1 : 1);
    const candidate = { key, label: resolvedLabel, minutes, megabytes, outputMegabytes, enabled: Boolean(enabled), forUser: Boolean(forUser), forAdmin: Boolean(forAdmin) };
    assertValidSystemMilestones([...current, candidate]);
    insertMilestone.run(key, resolvedLabel, minutes, megabytes, outputMegabytes,
      enabled ? 1 : 0, forUser, forAdmin, nextOrder, Date.now());
    return getMilestone(key);
  }

  function updateMilestone(key, changes) {
    const existing = getMilestone(key);
    if (!existing) throw Object.assign(new Error('Không tìm thấy mốc thời lượng.'), { status: 404 });
    const minutes = changes.minutes !== undefined ? changes.minutes : existing.minutes;
    const megabytes = changes.megabytes !== undefined ? changes.megabytes : existing.megabytes;
    const outputMegabytes = deriveOutputMegabytes(megabytes);
    const label = changes.label !== undefined
      ? (changes.label.trim() || formatDefaultMilestoneLabel(minutes))
      : existing.label;
    const scope = changes.scope !== undefined ? changes.scope : existing.scope;
    const { forUser, forAdmin } = flagsFromScope(scope);
    const enabled = changes.enabled !== undefined ? Boolean(changes.enabled) : existing.enabled;
    const sortOrder = Number.isInteger(changes.sortOrder) ? changes.sortOrder : existing.sortOrder;

    const simulated = listMilestones().map((item) => item.key === key
      ? { ...item, label, minutes, megabytes, outputMegabytes, enabled, forUser: Boolean(forUser), forAdmin: Boolean(forAdmin), sortOrder }
      : item);
    assertValidSystemMilestones(simulated);
    updateMilestoneStmt.run(label, minutes, megabytes, outputMegabytes,
      enabled ? 1 : 0, forUser, forAdmin, sortOrder, Date.now(), key);
    return getMilestone(key);
  }

  function deleteMilestone(key) {
    const existing = getMilestone(key);
    if (!existing) throw Object.assign(new Error('Không tìm thấy mốc thời lượng.'), { status: 404 });
    const remaining = listMilestones().filter((item) => item.key !== key);
    assertValidSystemMilestones(remaining);
    deleteMilestoneStmt.run(key);
    return existing;
  }

  function resetDefaultMilestones() {
    db.prepare('DELETE FROM duration_milestones').run();
    const now = Date.now();
    for (const item of defaultSeedMilestones()) {
      insertMilestone.run(
        item.key, item.label, item.minutes, item.megabytes, item.outputMegabytes,
        item.enabled, item.forUser, item.forAdmin, item.sortOrder, now,
      );
    }
    return listMilestones();
  }

  function refreshActiveDeadlines({ userId = null, role = null, now = Date.now() } = {}) {
    return refreshDeadlinesStmt.run(now, userId, userId, role, role).changes;
  }

  function setRoleRetention(role, retentionHours, now = Date.now()) {
    const updated = writeRoleRetention.get(retentionHours, now, role);
    refreshActiveDeadlines({ role, now });
    return {
      role: updated.role,
      retentionHours: updated.retention_hours,
      updatedAt: updated.updated_at,
    };
  }

  function resolveJobMode(job) {
    const live = job?.duration_mode ? getMilestone(job.duration_mode) : null;
    if (live) return publicModeShape(live);
    if (job?.duration_mode && Object.hasOwn(durationModes, job.duration_mode)) {
      return durationModes[job.duration_mode];
    }
    const first = listMilestones().find((item) => item.enabled);
    return first ? publicModeShape(first) : durationModes.standard;
  }

  return {
    listMilestones,
    getMilestone,
    createMilestone,
    updateMilestone,
    deleteMilestone,
    resetDefaultMilestones,
    roleRetention,
    roleRetentions,
    setRoleRetention,
    effectivePolicy,
    defaultModeKey: (account) => Object.keys(effectivePolicy(account).durationModes)[0] ?? 'standard',
    modesForAccount: (account) => effectivePolicy(account).durationModes,
    canUseAccountMode: (account, mode) => typeof mode === 'string' && Object.hasOwn(effectivePolicy(account).durationModes, mode),
    budgetForAccount: (account, totalBytes) =>
      accountMediaBudget({ role: account?.role, modes: effectivePolicy(account).durationModes }, totalBytes),
    lifetimeForAccount: (account) => effectivePolicy(account).outputLifetime,
    resolveJobMode,
    refreshActiveDeadlines,
    serializeModesOverride: (choice) => {
      if (!choice) return null;
      if (choice === '*') return '*';
      return Array.isArray(choice) && choice.length ? JSON.stringify(choice) : null;
    },
  };
}
