import { statfs } from 'node:fs/promises';

const minute = 60_000;
const maxTimer = 2_147_000_000;
export const bytesForMegabytes = (megabytes) => megabytes * 1024 * 1024;

export function stageTimeout(duration, minimumMinutes, realtimeMultiple) {
  return Math.min(maxTimer, Math.max(minimumMinutes * minute, Math.ceil(duration * 1000 * realtimeMultiple)));
}

export class DiskCapacityError extends Error {
  constructor(message = 'Không đủ dung lượng đĩa để xử lý video. Hãy giải phóng dung lượng hoặc chọn video ngắn hơn.') {
    super(message);
  }
}

export function diskReserve() {
  const configured = Number(process.env.VIDFLOW_DISK_RESERVE_MB || 512);
  return bytesForMegabytes(Number.isSafeInteger(configured) && configured >= 0 ? configured : 512);
}

export async function requireDiskSpace(directory, additionalBytes = 0) {
  const { bavail, bsize } = await statfs(directory, { bigint: true });
  if (bavail * bsize < BigInt(Math.ceil(diskReserve() + additionalBytes))) throw new DiskCapacityError();
}

export function scratchBytes(duration, sourceBytes, { source = true, mix = true } = {}) {
  // Mono PCM at 16 kHz for the source and up to 48 kHz for Piper speech.
  const pcmPerSecond = (source ? 32_000 : 0) + 96_000 + (mix ? 32_000 : 0);
  return Math.ceil(duration * pcmPerSecond + sourceBytes * 1.25);
}

export function timelineOffset(holds) {
  const points = [];
  let offset = 0;
  for (const { sourceAt, seconds } of [...holds].sort((a, b) => a.sourceAt - b.sourceAt)) {
    offset += seconds;
    if (points.at(-1)?.time === sourceAt) points.at(-1).offset = offset;
    else points.push({ time: sourceAt, offset });
  }
  function print(low, high) {
    if (low === high) return (points[low - 1]?.offset ?? 0).toFixed(6);
    const mid = Math.floor((low + high) / 2);
    return `if(lt(T,${points[mid].time.toFixed(6)}),${print(low, mid)},${print(mid + 1, high)})`;
  }
  return print(0, points.length);
}

export function orderedOverlap(cues) {
  const ordered = [...cues].sort((a, b) => a.start - b.start);
  let next = 0;
  let active = [];
  return (start, end) => {
    active = active.filter((cue) => cue.end > start);
    while (next < ordered.length && ordered[next].start < end) {
      const cue = ordered[next++];
      if (cue.end > start) active.push(cue);
    }
    return active.filter((cue) => cue.start < end);
  };
}

export function originalAudioVolume(gaps, holds, base) {
  if (!gaps.length) return String(base);
  const fade = .1;
  const ordered = [...holds].sort((first, second) => first.sourceAt - second.sourceAt);
  const ranges = [];
  let next = 0;
  let offset = 0;
  for (const { start, end } of gaps) {
    while (next < ordered.length && ordered[next].sourceAt <= start) offset += ordered[next++].seconds;
    const left = start + offset - fade;
    while (next < ordered.length && ordered[next].sourceAt < end) offset += ordered[next++].seconds;
    const right = end + offset + fade;
    const last = ranges.at(-1);
    if (last && left <= last.end) last.end = Math.max(last.end, right);
    else ranges.push({ start: left, end: right });
  }
  function envelope(low, high) {
    if (high - low === 1) {
      const { start, end } = ranges[low];
      return `clip(min((t-(${start.toFixed(6)}))/${fade},(${end.toFixed(6)}-t)/${fade}),0,1)`;
    }
    const middle = Math.floor((low + high) / 2);
    return `if(lt(t,${ranges[middle].start.toFixed(6)}),${envelope(low, middle)},${envelope(middle, high)})`;
  }
  return `'${base}+${(.92 - base).toFixed(2)}*${envelope(0, ranges.length)}':eval=frame`;
}

export function findSilentNarration(rows, silence) {
  const matching = orderedOverlap(silence);
  return rows.find(({ speechStart: start, speechEnd: end }) => {
    const duration = end - start;
    if (duration < .22) return false;
    const silentTime = matching(start, end).reduce((sum, gap) =>
      sum + Math.min(gap.end, end) - Math.max(gap.start, start), 0);
    return silentTime >= duration * .9;
  });
}
