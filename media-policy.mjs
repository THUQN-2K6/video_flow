import { bytesForMegabytes, scratchBytes } from './media-capacity.mjs';

export const minute = 60_000;
export const hour = 60 * minute;
export const historyLifetime = 30 * 24 * hour;
export const queueLimit = 8;

export function configuredLimit(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

const longMegabytes = Math.min(4096, configuredLimit('VIDFLOW_MAX_LONG_MB', 4096));
export const durationModes = {
  standard: { minutes: Math.min(30, configuredLimit('VIDFLOW_MAX_MINUTES', 30)),
    megabytes: Math.min(300, configuredLimit('VIDFLOW_MAX_MB', 300)), outputMegabytes: 512 },
  'one-hour': { minutes: 60, megabytes: Math.min(1024, configuredLimit('VIDFLOW_MAX_LONG_MB', 1024)),
    outputMegabytes: 1024 },
  'two-hours': { minutes: 120, megabytes: longMegabytes, outputMegabytes: 4096 },
  unlimited: { minutes: null, megabytes: longMegabytes, outputMegabytes: 4096 },
};

export function modesFor(role) {
  const { standard, 'two-hours': twoHours, unlimited } = durationModes;
  if (role === 'owner' || role === 'admin') return { standard, 'two-hours': twoHours, unlimited };
  return { standard };
}

export function canUseDurationMode(role, mode) {
  const availableModes = role === 'owner' || role === 'admin' ? durationModes : modesFor(role);
  return typeof mode === 'string' && Object.hasOwn(availableModes, mode);
}

export function workspaceBudget(mode, sourceBytes = bytesForMegabytes(mode.megabytes)) {
  const plannedMinutes = mode.minutes ?? durationModes['two-hours'].minutes;
  return Math.max(2 * sourceBytes, sourceBytes + scratchBytes(plannedMinutes * 60, sourceBytes))
    + bytesForMegabytes(mode.outputMegabytes + 64);
}

export function accountMediaBudget(role, totalBytes) {
  if (role === 'owner') return totalBytes;
  return bytesForMegabytes((role === 'admin' ? 16 : 3) * 1024);
}

export function outputLifetime(role) {
  if (role === 'owner') return 7 * 24 * hour;
  if (role === 'admin') return 24 * hour;
  return 2 * hour;
}

export function workingFilesLifetime(duration, mode) {
  return (Number(duration || 0) > 1800 || (!duration && mode && mode !== 'standard') ? 2 : 3) * hour;
}
