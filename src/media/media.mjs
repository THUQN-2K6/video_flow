import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';
import outputLanguages from '../../profiles/languages.json' with { type: 'json' };
import { bytesForMegabytes, DiskCapacityError, findSilentNarration, originalAudioVolume, requireDiskSpace, scratchBytes,
  stageTimeout, timelineOffset } from './media-capacity.mjs';
import { configuredLimit, durationModes, hour, workspaceBudget } from './media-policy.mjs';
export { bytesForMegabytes };

export const data = resolve(process.env.VIDFLOW_DATA_DIR || '.data');
export const mediaRoot = resolve(process.env.VIDFLOW_MEDIA_DIR || data);
const models = resolve(process.env.VIDFLOW_MODEL_DIR || join(data, 'models'));
export { models as modelDirectory };
const python = resolve(process.env.VIDFLOW_PYTHON || '.venv/Scripts/python.exe');
const limitsScript = fileURLToPath(new URL('../../worker/media-limits.py', import.meta.url));
const workerScript = fileURLToPath(new URL('../../worker/worker.py', import.meta.url));
const memoryLimit = Math.min(16384, configuredLimit('VIDFLOW_WORKER_MEMORY_MB', 4096));
const cpuLimit = Math.min(90, configuredLimit('VIDFLOW_WORKER_CPU_PERCENT', 75));
export const jobsDirectory = join(mediaRoot, 'jobs');
export const jobDirectory = (id) => join(jobsDirectory, id);
export const downloadFiles = {
  'mp4-clean': 'vietnamese-clean.mp4',
  'mp4-captioned': 'vietnamese-captioned.mp4',
};

export function baseVideoFile(id) {
  return existsSync(join(jobDirectory(id), 'vietnamese.mp4')) ? 'vietnamese.mp4' : downloadFiles['mp4-clean'];
}

const sourceSampleRate = 16000;
const inputOptions = [
  '-protocol_whitelist', 'file,pipe',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi',
];
const isoLanguages = {
  ...Object.fromEntries(Object.entries(outputLanguages).map(([code, { audioTag }]) => [audioTag, code])),
  alb: 'sq', baq: 'eu', bur: 'my', chi: 'zh', cze: 'cs', dut: 'nl', fre: 'fr', ger: 'de', gre: 'el',
  per: 'fa', rum: 'ro', slo: 'sk',
};
const streamLanguage = (stream) => {
  const code = stream?.tags?.language?.toLowerCase().split(/[-_]/)[0];
  return isoLanguages[code] || (/^[a-z]{2}$/.test(code || '') ? code : null);
};

export function mediaReady() {
  return existsSync(python) && Boolean(ffmpeg && existsSync(ffmpeg)) && existsSync(ffprobe.path) && existsSync(join(models, 'ready'));
}

export const videoPlatforms = { youtube: 'YouTube', tiktok: 'TikTok', facebook: 'Facebook', web: 'Liên kết ngoài' };

const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);
const tiktokHosts = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'www.tiktokv.com']);
const facebookHosts = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.watch']);
const facebookId = /^(?:\d+|pfbid[A-Za-z0-9]+)$/;
const blockedHostSuffixes = ['.local', '.internal', '.localhost', '.lan', '.home', '.arpa', '.invalid', '.test'];

function externalVideoLink(url) {
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.startsWith('[') || /^(?:\d+\.){3}\d+$/.test(host)) return null;
  if (!/^[a-z0-9.-]+\.[a-z]{2,24}$/.test(host) || blockedHostSuffixes.some((suffix) => host.endsWith(suffix))) return null;
  if (!url.pathname || url.pathname === '/') return null;
  return { type: 'web', id: host.replace(/^www\./, ''), url: url.href };
}

export function videoLink(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password) return null;
  const { hostname, pathname, searchParams } = url;
  if (youtubeHosts.has(hostname)) {
    const [, route, segment, ...rest] = pathname.split('/');
    let id;
    if (hostname === 'youtu.be' && !segment) id = route;
    if (hostname !== 'youtu.be') {
      if (pathname === '/watch') id = searchParams.get('v');
      if (['shorts', 'live', 'embed'].includes(route) && rest.length === 0) id = segment;
    }
    if (/^[\w-]{11}$/.test(id ?? '')) return { type: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}` };
    return null;
  }
  if (tiktokHosts.has(hostname)) {
    const video = pathname.match(/^\/(?:@[\w.-]+|share)\/video\/(\d+)\/?$/);
    const embed = pathname.match(/^\/embed\/(\d+)\/?$/);
    const short = pathname.match(/^\/t\/(\w+)\/?$/);
    if (video) return { type: 'tiktok', id: video[1], url: `https://www.tiktok.com${pathname}` };
    if (embed) return { type: 'tiktok', id: embed[1], url: `https://www.tiktok.com/share/video/${embed[1]}` };
    if (short) return { type: 'tiktok', id: short[1], url: `https://www.tiktok.com/t/${short[1]}/` };
    return null;
  }
  if (hostname === 'vm.tiktok.com' || hostname === 'vt.tiktok.com') {
    const short = pathname.match(/^\/(\w+)\/?$/);
    if (short) return { type: 'tiktok', id: short[1], url: `https://${hostname}/${short[1]}/` };
    return null;
  }
  if (facebookHosts.has(hostname)) return facebookLink(url);
  return externalVideoLink(url);
}

function facebookLink({ hostname, pathname, searchParams }) {
  const short = hostname === 'fb.watch' ? pathname.match(/^\/([\w-]+)\/?$/)
    : pathname.match(/^\/share\/[rvp]\/([\w-]+)\/?$/);
  if (short) {
    return { type: 'facebook', id: short[1], url: `https://${hostname}${pathname}`, short: true };
  }
  if (hostname === 'fb.watch') return null;

  const base = 'https://www.facebook.com';
  const reel = pathname.match(/^\/reel\/(\d+)\/?$/);
  if (reel) return { type: 'facebook', id: reel[1], url: `${base}/reel/${reel[1]}/` };
  const video = pathname.match(/^\/(?:[^/]+\/)?videos\/(?:[^/]+\/)?(\d+)\/?$/);
  if (video) return { type: 'facebook', id: video[1], url: `${base}/watch/?v=${video[1]}` };
  if (/^\/(?:watch(?:\/live)?\/?|video(?:\/video)?\.php|video\/embed)$/.test(pathname)) {
    const id = searchParams.get('v') || searchParams.get('video_id');
    if (/^\d+$/.test(id ?? '')) return { type: 'facebook', id, url: `${base}/watch/?v=${id}` };
  }
  const post = pathname.match(/^\/(?:[^/]+\/posts|groups\/[^/]+\/(?:posts|permalink))\/([^/]+)\/?$/);
  if (post && facebookId.test(post[1])) return { type: 'facebook', id: post[1], url: base + pathname };
  if (pathname === '/story.php' || pathname === '/permalink.php') {
    const id = searchParams.get('story_fbid');
    const owner = searchParams.get('id');
    if (facebookId.test(id ?? '') && /^\d+$/.test(owner ?? '')) {
      return { type: 'facebook', id, url: `${base}${pathname}?story_fbid=${id}&id=${owner}` };
    }
  }
  return null;
}

async function resolveFacebookLink(url, signal) {
  const timeout = AbortSignal.timeout(20_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let redirects = 0; redirects < 6; redirects++) {
    const link = videoLink(url);
    if (link?.type !== 'facebook') break;
    if (!link.short) return link.url;
    // Follow only redirects to supported Facebook video links.
    const response = await fetch(link.url, { redirect: 'manual', signal: requestSignal });
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) break;
    url = new URL(location, link.url).href;
  }
  return null;
}

const windows = process.platform === 'win32';

function stopProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    return new Promise((done) => {
      const taskkill = join(process.env.SystemRoot || 'C:/Windows', 'System32', 'taskkill.exe');
      execFile(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, (error) => {
        if (error && child.exitCode === null && child.signalCode === null) child.kill();
        done();
      });
    });
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') child.kill('SIGKILL');
  }
}

function command(program, args, { cwd, line, signal, timeout = 20 * 60_000 } = {}) {
  return new Promise((resolveCommand, reject) => {
    signal?.throwIfAborted();
    const child = spawn(python, [limitsScript, String(memoryLimit), String(cpuLimit), String(process.pid), program, ...args], {
      cwd, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' },
    });
    let stdout = '';
    let stderr = '';
    let expired = false;
    let stop;
    let spawnError;
    let outputError;
    const terminate = () => { stop ??= Promise.resolve(stopProcess(child)); };
    function acceptLine(value) {
      if (outputError) return;
      try { line(value); }
      catch (error) {
        outputError = error;
        terminate();
      }
    }
    signal?.addEventListener('abort', terminate, { once: true });
    const timer = timeout === null ? undefined : setTimeout(() => {
      expired = true;
      terminate();
    }, timeout);
    let partial = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-512_000);
      if (!line) return;
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop().slice(-512_000);
      lines.forEach(acceptLine);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-12_000); });
    child.once('error', (error) => { spawnError = error; });
    child.once('close', async (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', terminate);
      await stop;
      if (signal?.aborted) return reject(signal.reason);
      if (spawnError) return reject(spawnError);
      if (line && partial) acceptLine(partial);
      if (outputError) return reject(outputError);
      if (code === 0 && !expired) return resolveCommand(stdout);
      reject(expired ? Object.assign(new Error('Quá thời gian xử lý.'), { code: 'MEDIA_TIMEOUT' })
        : new Error(stderr.trim() || stdout.trim() || `Tiến trình trả mã ${code}.`));
    });
  });
}

async function downloadVideo(job, cwd, update, signal, { minutes, megabytes }, extended) {
  const platform = videoPlatforms[job.source_type];
  const extractors = { tiktok: 'tiktok,vm[.]tiktok', facebook: 'facebook,facebook:reel' }[job.source_type];
  const format = ['-S', `res:${job.quality}`];
  if (job.source_type === 'youtube') format.push('-f', 'bv+ba/b');
  let title = job.title;
  let rejected = '';
  let reported = 4;
  let url = job.source_url;
  if (job.source_type === 'facebook') {
    try {
      url = await resolveFacebookLink(url, signal);
    } catch {
      signal?.throwIfAborted();
      url = null;
    }
    if (!url) {
      throw new Error('Không mở được liên kết Facebook. Hãy sao chép liên kết trực tiếp của video hoặc Reel công khai.');
    }
  }
  try {
    await command(python, [
      '-m', 'yt_dlp', '--ignore-config', '--no-playlist', '--no-cache-dir', '--no-simulate',
      '--playlist-items', '1', ...(extractors ? ['--use-extractors', extractors] : []),
      '--js-runtimes', `node:${process.execPath}`, '--ffmpeg-location', ffmpeg,
      '--socket-timeout', '20', '--retries', '2', '--no-colors', '--newline',
      '--match-filters', minutes === null ? '!is_live'
        : job.source_type === 'web' ? `!is_live & (duration <= ${minutes * 60} | !duration)`
          : `!is_live & duration <= ${minutes * 60}`,
      '--max-filesize', String(bytesForMegabytes(megabytes)), '--merge-output-format', 'mp4',
      ...format,
      '--print', 'before_dl:INFO %(title)j',
      '--progress', '--progress-template', 'download:DOWNLOAD %(progress._percent_str)s',
      '-o', 'source.%(ext)s', '--', url,
    ], {
      cwd, signal, timeout: (extended ? 45 : 20) * 60_000,
      line(value) {
        if (value.startsWith('INFO ')) {
          let metadataTitle;
          try { metadataTitle = JSON.parse(value.slice(5)); } catch { return; }
          if (typeof metadataTitle === 'string') {
            title = metadataTitle.slice(0, 160);
            update('downloading', reported, { title });
          }
        }
        if (value.startsWith('DOWNLOAD ')) {
          const percent = Number.parseFloat(value.slice(9).trim());
          const next = 4 + Math.floor(percent * .17);
          if (next > reported) {
            reported = next;
            update('downloading', reported);
          }
        }
        if (value.includes('does not pass filter')) {
          rejected = minutes === null ? `Video ${platform} phải được phát xong.`
            : `Video ${platform} phải được phát xong và dài tối đa ${minutes} phút.`;
        }
        if (value.includes('File is larger')) rejected = `Video ${platform} vượt quá giới hạn dung lượng.`;
      },
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'MEDIA_TIMEOUT') throw new Error(`Quá thời gian tải video từ ${platform}.`);
    console.error(`${platform}:`, error.message);
    throw new Error(rejected || `Không tải được video từ ${platform}. Hãy thử liên kết video công khai khác hoặc dùng tệp video từ máy.`);
  }
  if (rejected) throw new Error(rejected);
  const inputs = (await readdir(cwd)).filter((name) => /^source\.(mp4|mkv|webm|mov)$/.test(name));
  if (inputs.length !== 1) throw new Error(`${platform} chưa trả về một tệp video hoàn chỉnh.`);
  await writeFile(join(cwd, 'source-title.json'), JSON.stringify(title), 'utf8');
  return inputs[0];
}

async function probeMedia(input, cwd, signal) {
  return JSON.parse(await command(ffprobe.path, [
    '-v', 'error', ...inputOptions, '-show_streams', '-show_format', '-of', 'json', '-i', input,
  ], { cwd, signal, timeout: 30_000 }));
}

function checkVideoComplexity(video) {
  const [average, nominal] = [video.avg_frame_rate, video.r_frame_rate].map((value) => {
    const [frames, seconds] = String(value).split('/').map(Number);
    return seconds > 0 ? frames / seconds : 0;
  });
  if (!Number.isSafeInteger(video.width) || !Number.isSafeInteger(video.height) || video.width < 1 || video.height < 1
    || Math.max(video.width, video.height) > 4096 || video.width * video.height > 3840 * 2160
    || (average || nominal) > 60) {
    throw new Error('Video nguồn phải có tối đa 8,3 triệu điểm ảnh mỗi khung hình và 60 FPS.');
  }
}

async function inspect(input, cwd, signal, sourceLanguage, { minutes, megabytes }, { allowSilent = false } = {}) {
  if ((await stat(join(cwd, input))).size > bytesForMegabytes(megabytes)) {
    throw new Error(`Video vượt quá giới hạn ${megabytes} MB.`);
  }
  let info;
  try {
    info = await probeMedia(input, cwd, signal);
  } catch {
    signal?.throwIfAborted();
    throw new Error('Không đọc được tệp video. Hãy chọn tệp MP4, MOV, MKV, WebM hoặc AVI hợp lệ.');
  }
  const video = info.streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audioTracks = info.streams.filter((stream) => stream.codec_type === 'audio');
  const audio = audioTracks.find((stream) => streamLanguage(stream) === sourceLanguage)
    || audioTracks.find((stream) => stream.disposition?.default) || audioTracks[0];
  const duration = Number(info.format.duration);
  if (!video) throw new Error('Tệp đã chọn không có hình ảnh video.');
  checkVideoComplexity(video);
  if (!audio && !allowSilent) throw new Error('Video không có đường tiếng để nhận diện lời thoại.');
  if (!Number.isFinite(duration) || duration < .1) throw new Error('Video cần có thời lượng hợp lệ.');
  if (minutes !== null && duration > minutes * 60) {
    throw new Error(`Video vượt quá thời lượng tối đa ${minutes} phút.`);
  }
  const language = sourceLanguage === 'auto' ? streamLanguage(audio) : sourceLanguage;
  const textCodecs = ['ass', 'ssa', 'subrip', 'mov_text', 'text', 'webvtt'];
  const subtitle = language && info.streams.find((stream) => stream.codec_type === 'subtitle'
    && textCodecs.includes(stream.codec_name) && streamLanguage(stream) === language && !stream.disposition?.forced);
  return { video, audio: audio ?? null, duration, subtitle, captionLanguage: language, container: info.format.format_name };
}

async function runWorker(action, cwd, args, update, signal, timeout) {
  let workerError;
  try {
    await command(python, [
      '-X', 'utf8', workerScript, action, models, cwd, ...args,
    ], {
      cwd, signal,
      timeout,
      line(value) {
        let event;
        try { event = JSON.parse(value); } catch { return; }
        if (typeof event?.error === 'string') workerError = event.error;
        if (typeof event?.stage === 'string' && Number.isFinite(event.progress)) {
          update(event.stage, event.progress, event);
        }
      },
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'MEDIA_TIMEOUT') throw new Error('Đã vượt quá thời gian xử lý ở bước AI hoặc phụ đề.');
    console.error('Language worker:', error.message);
    throw new Error(workerError || 'Lỗi nhận diện, dịch hoặc tạo giọng đọc. Kiểm tra mô hình đã được cài đầy đủ.');
  }
}

const jsonFile = async (cwd, name) => JSON.parse(await readFile(join(cwd, name), 'utf8'));

async function prepareReviewVideo(input, info, cwd, signal, timeout) {
  const webVideo = ['h264', 'av1', 'vp8', 'vp9'].includes(info.video.codec_name);
  const webAudio = !info.audio || ['aac', 'opus', 'vorbis', 'mp3'].includes(info.audio.codec_name);
  const webm = info.container?.includes('webm');
  const webmCodecs = info.video.codec_name !== 'h264' && (!info.audio || ['opus', 'vorbis'].includes(info.audio.codec_name));
  if (webVideo && webAudio && info.container !== 'avi' && (!webm || webmCodecs)) return;
  const reviewSource = 'review-source.mp4';
  const audioMap = info.audio ? ['-map', `0:${info.audio.index}`, '-c:a', 'aac', '-b:a', '96k'] : ['-an'];
  await command(ffmpeg, [
    '-v', 'error', '-nostdin', '-y', ...inputOptions, '-i', input,
    '-map', `0:${info.video.index}`, ...audioMap,
    '-vf', "scale=w='min(iw,854)':h='min(ih,480)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', reviewSource,
  ], { cwd, signal, timeout });
  await writeFile(join(cwd, 'media.json'), JSON.stringify({ input, ...info, reviewSource }), 'utf8');
}

function assTime(seconds) {
  const ticks = Math.round(seconds * 100);
  return `${Math.floor(ticks / 360000)}:${String(Math.floor(ticks / 6000) % 60).padStart(2, '0')}:${String(Math.floor(ticks / 100) % 60).padStart(2, '0')}.${String(ticks % 100).padStart(2, '0')}`;
}

function displayAspect(video) {
  const rotation = video.side_data_list?.find((side) => Number.isFinite(side.rotation))?.rotation ?? 0;
  const [horizontal, vertical] = (video.sample_aspect_ratio || '').split(':').map(Number);
  const pixelAspect = horizontal > 0 && vertical > 0 ? horizontal / vertical : 1;
  const aspect = video.width * pixelAspect / video.height;
  return Math.abs(rotation % 180) === 90 ? 1 / aspect : aspect;
}

async function visualFilters(cwd, trace, video) {
  const filters = [];
  if (trace.holds.length) {
    const last = trace.holds.filter(({ sourceAt }) => sourceAt >= trace.duration - .05);
    const holds = trace.holds.filter(({ sourceAt }) => sourceAt < trace.duration - .05);
    const fps = /^[1-9]\d*\/[1-9]\d*$/.test(video.avg_frame_rate ?? '')
      ? video.avg_frame_rate : '30';
    if (holds.length) filters.push(`setpts='PTS+(${timelineOffset(holds)})/TB'`, `fps=${fps}`);
    if (last.length) filters.push(`tpad=stop_mode=clone:stop_duration=${last.reduce((sum, hold) => sum + hold.seconds, 0).toFixed(6)}`);
  }
  const labels = trace.rows.filter((row) => row.label);
  if (labels.length) {
    const header = [
      '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1280', 'PlayResY: 800', 'WrapStyle: 0',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Note,Arial,28,&H00CBF5FF,&H00FFFFFF,&H00261515,&H00261515,-1,0,0,0,100,100,0,0,1,1,0,2,24,24,22,1',
      '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ];
    for (const row of labels) {
      const start = row.speechStart;
      const end = Math.max(row.speechEnd, Math.min(start + 2, row.slotEnd + start - row.start));
      const text = row.label.replace(/[{}\\<>\r\n]/g, ' ');
      header.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Note,,0,0,0,,${text}`);
    }
    await writeFile(join(cwd, 'notes.ass'), header.join('\n') + '\n', 'utf8');
    filters.push('pad=iw:ih+ceil(ih*.13/2)*2:0:0:color=0x151526', 'ass=notes.ass');
  }
  return filters;
}

export async function directoryBytes(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  let bytes = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try { bytes += (await stat(join(directory, entry.name))).size; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return bytes;
}

async function withWorkspaceLimit(cwd, budget, signal, timeout, run) {
  const capacity = new AbortController();
  const deadline = new AbortController();
  const combined = AbortSignal.any([signal, capacity.signal, deadline.signal].filter(Boolean));
  async function check() {
    await requireDiskSpace(cwd);
    if (await directoryBytes(cwd) > budget) {
      throw new DiskCapacityError('Tác vụ vượt quá hạn mức lưu trữ tạm.');
    }
  }
  let checking = false;
  const monitor = setInterval(() => {
    if (checking) return;
    checking = true;
    void check().catch((error) => capacity.abort(error)).finally(() => { checking = false; });
  }, 1500).unref();
  const timer = setTimeout(() => deadline.abort(new Error('Đã vượt quá tổng thời gian xử lý tác vụ.')), timeout).unref();
  try {
    combined.throwIfAborted();
    await check();
    const result = await run(combined);
    await check();
    combined.throwIfAborted();
    return result;
  } finally {
    clearInterval(monitor);
    clearTimeout(timer);
  }
}

export async function processJob(job, update, signal, resolvedMode) {
  const cwd = jobDirectory(job.id);
  const mode = resolvedMode ?? durationModes[job.duration_mode] ?? durationModes.standard;
  const timedMinutes = Math.max(30, mode.minutes ?? durationModes['two-hours'].minutes);
  return withWorkspaceLimit(cwd, job.media_bytes || workspaceBudget(mode), signal, timedMinutes / 15 * hour,
    (boundedSignal) => runJob(job, mode, cwd, update, boundedSignal));
}

async function runJob(job, mode, cwd, update, signal) {
  const optionsFile = join(cwd, 'options.json');
  const options = existsSync(optionsFile) ? await jsonFile(cwd, 'options.json') : {};
  const extended = mode.minutes === null || mode.minutes > 30;
  const timeBudget = (duration, minimumMinutes, multiplier) =>
    stageTimeout(extended ? duration : 0, minimumMinutes, multiplier);
  const prepared = existsSync(join(cwd, 'approved.json'));
  const mixOriginal = job.audio_mode === 'mix';
  const approval = prepared ? await jsonFile(cwd, 'approved.json') : null;
  const preserveMissingSpeech = approval?.gapAction === 'keep-source' && approval.unresolvedSpeech?.length > 0;
  let input;
  let info;
  async function openReview(quality) {
    try {
      await prepareReviewVideo(input, info, cwd, signal, timeBudget(info.duration, 20, 3));
    } catch (error) {
      signal?.throwIfAborted();
      console.warn('Review video:', error.message);
    }
    return { review: true, quality };
  }
  if (prepared) {
    ({ input, ...info } = await jsonFile(cwd, 'media.json'));
    checkVideoComplexity(info.video);
    if ((mode.minutes !== null && info.duration > mode.minutes * 60)
      || (await stat(join(cwd, input))).size > bytesForMegabytes(mode.megabytes)) {
      throw new Error('Bản duyệt vượt quá giới hạn của mức thời lượng hiện tại.');
    }
  } else {
    input = 'uploaded.video';
    if (Object.hasOwn(videoPlatforms, job.source_type)) {
      update('downloading', 4);
      input = await downloadVideo(job, cwd, update, signal, mode, extended);
    }
    const isVoiceover = options.narrationMode === 'voiceover';
    update('preparing', 23);
    info = await inspect(input, cwd, signal, job.source_language, mode, { allowSilent: isVoiceover });
    update('preparing', 24, { duration: info.duration });
    await requireDiskSpace(cwd, scratchBytes(info.duration, (await stat(join(cwd, input))).size,
      { source: Boolean(info.audio), mix: Boolean(info.audio) && mixOriginal }));
    update('preparing', 25, { duration: info.duration });
    if (!options.topic) {
      options.topic = (await jsonFile(cwd, 'source-title.json').catch(() => null)) || job.title;
      options.inferredTopic = true;
    }
    if (!isVoiceover && info.subtitle && !['source.srt', 'source.vtt'].some((name) => existsSync(join(cwd, name)))) {
      const embedded = 'embedded.srt';
      try {
        await command(ffmpeg, [
          '-v', 'error', '-nostdin', '-y', ...inputOptions, '-i', input,
          '-map', `0:${info.subtitle.index}`, '-c:s', 'srt', embedded,
        ], { cwd, signal, timeout: timeBudget(info.duration, .5, .5) });
        if ((await stat(join(cwd, embedded))).size > 0) options.captionLanguage = info.captionLanguage;
        else await rm(join(cwd, embedded), { force: true });
      } catch (error) {
        signal?.throwIfAborted();
        await rm(join(cwd, embedded), { force: true });
        console.warn('Embedded captions:', error.message);
      }
    }
    await writeFile(optionsFile, JSON.stringify(options), 'utf8');
    await writeFile(join(cwd, 'media.json'), JSON.stringify({ input, ...info }), 'utf8');
    if (info.audio && (!isVoiceover || mixOriginal)) {
      await command(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-copyts', '-start_at_zero',
        ...inputOptions, '-i', input, '-map', `0:${info.audio.index}`, '-vn',
        '-af', `aresample=${sourceSampleRate}:async=1:first_pts=0`, '-t', String(info.duration),
        '-ac', '1', '-f', 's16le', 'source.pcm',
      ], { cwd, signal, timeout: timeBudget(info.duration, 20, 3) });
    }
    await command(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', ...inputOptions, '-i', input,
      '-map', `0:${info.video.index}`, '-an', '-vf',
      "fps=5,scale=-2:160,select='gt(scene,0.43)',metadata=print:file=cuts.txt", '-f', 'null', '-',
    ], { cwd, signal, timeout: timeBudget(info.duration, 20, 3) }).catch((error) => {
      signal?.throwIfAborted();
      console.warn('Scene detection:', error.message);
    });
    if (isVoiceover) {
      const frameCount = Math.min(8, Math.max(2, Math.ceil(info.duration / 6)));
      const sampleFps = (frameCount / Math.max(1, info.duration)).toFixed(6);
      await mkdir(join(cwd, 'frames'), { recursive: true });
      await command(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...inputOptions, '-i', input,
        '-map', `0:${info.video.index}`, '-an', '-vf', `fps=${sampleFps},scale=-2:360`,
        '-frames:v', String(frameCount), '-q:v', '6', 'frames/frame_%02d.jpg',
      ], { cwd, signal, timeout: timeBudget(info.duration, 5, 1) }).catch((error) => {
        signal?.throwIfAborted();
        console.warn('Keyframe sampling:', error.message);
      });
    }
    await runWorker('draft', cwd, [job.source_language, String(info.duration)], update, signal, timeBudget(info.duration, 60, 8));
    const { quality } = await jsonFile(cwd, 'draft.json');
    if (options.review || quality?.flaggedRows || quality?.unmappedSourceIds?.length || quality?.speechReview?.length) {
      return openReview(quality);
    }
  }

  update('synthesizing', 71);
  const sourceBytes = (await stat(join(cwd, input))).size;
  const { video, audio } = info;
  const hasOriginalAudio = Boolean(audio);
  const effectiveAudioMode = hasOriginalAudio ? job.audio_mode : 'replace';
  await requireDiskSpace(cwd, scratchBytes(info.duration, sourceBytes,
    { source: false, mix: hasOriginalAudio && (mixOriginal || preserveMissingSpeech) }));
  const burnCaptions = Boolean(job.burn_captions);
  const renderArgs = [ffmpeg, effectiveAudioMode];
  if (burnCaptions) renderArgs.push(String(displayAspect(video)));
  await runWorker('render', cwd, renderArgs, update, signal, timeBudget(info.duration, 60, 8));
  const trace = await jsonFile(cwd, 'trace.json');
  await requireDiskSpace(cwd, Math.ceil(sourceBytes * 1.25));
  update('exporting', 92);
  const height = job.quality;
  const longEdge = Math.round(height * 16 / 9);
  const visuals = await visualFilters(cwd, trace, video);
  const copyVideo = !burnCaptions && !visuals.length && video.codec_name === 'h264' && video.pix_fmt === 'yuv420p'
    && Math.min(video.width, video.height) <= height && Math.max(video.width, video.height) <= longEdge;
  const scale = `scale=w='if(gte(iw,ih),min(iw,${longEdge}),min(iw,${height}))':h='if(gte(iw,ih),min(ih,${height}),min(ih,${longEdge}))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const gapFallback = trace.keepSourceForGaps ? trace.unresolvedSpeech : [];
  const useOriginal = hasOriginalAudio && (mixOriginal || gapFallback?.length > 0);
  const aligned = useOriginal && trace.holds.length > 0;
  const originalTrack = aligned ? '2:a:0' : hasOriginalAudio ? `0:${audio.index}` : '1:a:0';
  const mix = useOriginal ? ['-filter_complex_script', 'audio-filters.txt', '-map', '[audio]'] : ['-map', '1:a:0'];
  if (useOriginal) {
    const volume = originalAudioVolume(gapFallback ?? [], trace.holds, mixOriginal ? .42 : 0);
    await writeFile(join(cwd, 'audio-filters.txt'), [
      `[${originalTrack}]volume=${volume}[original]`,
      '[1:a]asplit[dub][sidechain]',
      '[original][sidechain]sidechaincompress=threshold=0.03:ratio=8:attack=25:release=330:knee=2[bed]',
      '[dub][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0:latency=1[audio]',
    ].join(';'), 'utf8');
  }
  if (!copyVideo) {
    const padded = trace.rows.some((row) => row.label);
    // Place captions inside the picture, above the optional annotation band.
    const index = padded ? visuals.length - 2 : visuals.length;
    visuals.splice(index, 0, scale);
    if (burnCaptions) visuals.splice(index + 1, 0, 'ass=captions.ass');
    await writeFile(join(cwd, 'video-filters.txt'), visuals.join(','), 'utf8');
  }
  const videoOptions = copyVideo
    ? ['-c:v', 'copy']
    : ['-filter_script:v', 'video-filters.txt', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
  const pcmInput = (file, rate) => ['-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', file];
  const output = burnCaptions ? 'vietnamese.mp4' : downloadFiles['mp4-clean'];
  try {
    await command(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...inputOptions, '-i', input,
      ...pcmInput('dub.pcm', trace.dubSampleRate),
      ...(aligned ? pcmInput('original-aligned.pcm', trace.originalSampleRate) : []),
      '-map', `0:${video.index}`, ...mix, ...videoOptions,
      '-map_metadata', '-1', '-map_chapters', '-1',
      '-c:a', 'aac', '-b:a', '160k', '-metadata:s:a:0', `language=${trace.audioTag}`,
      '-max_muxing_queue_size', '1024', '-movflags', '+faststart',
      '-fs', String(bytesForMegabytes(mode.outputMegabytes)), output,
    ], { cwd, signal, timeout: timeBudget(trace.outputDuration, 20, 4) });
    const mux = await probeMedia(output, cwd, signal);
    const audioStream = mux.streams.find((stream) => stream.codec_type === 'audio');
    const videoStream = mux.streams.find((stream) => stream.codec_type === 'video');
    const actualDuration = Number(mux.format.duration);
    if (!audioStream || !videoStream || !Number.isFinite(actualDuration) || actualDuration <= 0) {
      throw new Error('Tệp xuất thiếu video, âm thanh hoặc thời lượng.');
    }
    const audioDuration = Number(audioStream.duration);
    const videoDuration = Number(videoStream.duration);
    if (actualDuration + 1 < trace.outputDuration ||
        (Number.isFinite(audioDuration) && audioDuration + 1 < trace.outputDuration)) {
      throw new Error('Thời lượng bản xuất ngắn hơn thời lượng lời dẫn đã dựng.');
    }
    const bytes = (await stat(join(cwd, output))).size;
    if (bytes > bytesForMegabytes(mode.outputMegabytes)) throw new DiskCapacityError('MP4 vượt quá hạn mức bản xuất.');
    update('checking_audio', 97);
    const inspectOptions = { cwd, signal, timeout: timeBudget(trace.outputDuration, 2, 1) };
    const silentDub = useOriginal && findSilentNarration(trace.rows,
      await audioSilence(pcmInput('dub.pcm', trace.dubSampleRate), trace.outputDuration, inspectOptions));
    const silent = silentDub || findSilentNarration(trace.rows,
      await audioSilence(['-i', output], audioDuration || actualDuration, inspectOptions));
    if (silent) {
      await rm(join(cwd, output), { force: true });
      const message = `Đoạn ${silent.id} bị im tiếng trong bản xuất. Hãy mở bản duyệt để kiểm tra.`;
      if (prepared) throw Object.assign(new Error(message), { code: 'SILENT_NARRATION' });
      const draft = await jsonFile(cwd, 'draft.json');
      const row = draft.rows.find(({ id }) => id === silent.id);
      if (row && !row.blockers?.includes(message)) {
        row.blockers = [...(row.blockers ?? []), message];
        row.warnings = [...(row.warnings ?? []), message];
        draft.quality.flaggedRows = draft.rows.filter(({ blockers }) => blockers?.length).length;
        await writeFile(join(cwd, 'draft.json'), JSON.stringify(draft), 'utf8');
      }
      return openReview(draft.quality);
    }
    trace.outputCheck = {
      expectedSeconds: trace.outputDuration, durationSeconds: actualDuration,
      audioSeconds: Number.isFinite(audioDuration) ? audioDuration : null,
      videoSeconds: Number.isFinite(videoDuration) ? videoDuration : null,
      durationDeltaSeconds: actualDuration - trace.outputDuration,
      audioVideoDeltaSeconds: Number.isFinite(audioDuration) && Number.isFinite(videoDuration)
        ? audioDuration - videoDuration : null,
      checkedNarrationRows: trace.rows.length,
      bytes,
    };
    await writeFile(join(cwd, 'trace.json'), JSON.stringify(trace), 'utf8');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof DiskCapacityError || error.code === 'MEDIA_TIMEOUT' || error.code === 'SILENT_NARRATION') throw error;
    console.error('Video export:', error.message);
    throw new Error('Không xuất được MP4. Hãy thử nguồn video hoặc chất lượng khác.');
  }
}

async function audioSilence(input, duration, options) {
  const silence = [];
  let start;
  await command(ffmpeg, [
    '-v', 'error', '-nostdin', ...input, '-map', '0:a:0',
    '-af', 'silencedetect=noise=-50dB:duration=0.2,ametadata=mode=print:file=-', '-f', 'null', '-',
  ], { ...options, line(value) {
    const match = /^lavfi\.silence_(start|end)=([\d.e+-]+)$/.exec(value.trim());
    if (!match) return;
    if (match[1] === 'start') start = Number(match[2]);
    else if (start !== undefined) {
      silence.push({ start, end: Number(match[2]) });
      start = undefined;
    }
  } });
  if (start !== undefined) silence.push({ start, end: duration });
  return silence;
}

export async function prepareMp4Download(job, type, { signal, budget, outputBytes }) {
  const cwd = jobDirectory(job.id);
  await withWorkspaceLimit(cwd, budget, signal, hour, (boundedSignal) =>
    renderDownload(job, type, cwd, boundedSignal, outputBytes));
}

async function renderDownload(job, type, cwd, signal, outputBytes) {
  const input = baseVideoFile(job.id);
  const output = downloadFiles[type];
  const downloadId = `download-${randomUUID()}`;
  const temporary = `${downloadId}.mp4`;
  const captions = `${downloadId}.ass`;
  const captioned = type === 'mp4-captioned';
  const { streams, format } = await probeMedia(input, cwd, signal);
  await requireDiskSpace(cwd, Math.ceil((await stat(join(cwd, input))).size * 1.25));
  const timeout = stageTimeout(Number(format.duration) || job.duration || 0, 20, 4);
  try {
    if (captioned) {
      const video = streams.find((stream) => stream.codec_type === 'video');
      const trace = existsSync(join(cwd, 'trace.json')) ? await jsonFile(cwd, 'trace.json') : null;
      // Exports with notes have a band of roughly 13% of the original image height.
      const inset = trace?.rows?.some((row) => row.label) ? .13 / 1.13 : 0;
      await runWorker('captions', cwd, [
        String(format.duration), String(displayAspect(video)), String(inset), captions, job.target_language || 'vi',
      ], () => {}, signal, timeout);
    }
    const videoOptions = captioned
      ? ['-vf', `ass=${captions}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p']
      : ['-c:v', 'copy'];
    await command(ffmpeg, [
      '-v', 'error', '-nostdin', '-y', ...inputOptions, '-i', input,
      '-map', '0:v:0', '-map', '0:a:0', ...videoOptions, '-c:a', 'copy', '-movflags', '+faststart',
      '-fs', String(outputBytes), temporary,
    ], { cwd, signal, timeout });
    const rendered = await probeMedia(temporary, cwd, signal);
    if ((await stat(join(cwd, temporary))).size > outputBytes
      || !(Number(rendered.format.duration) + 1 >= Number(format.duration))) {
      throw new DiskCapacityError('Bản xuất có phụ đề vượt quá hạn mức tệp.');
    }
    signal?.throwIfAborted();
    await rename(join(cwd, temporary), join(cwd, output));
  } finally {
    const temporaryFiles = captioned ? [temporary, captions] : [temporary];
    await Promise.all(temporaryFiles.map((name) => rm(join(cwd, name), { force: true }).catch(console.error)));
  }
}

export function canRetryJob(job) {
  return job.status === 'failed' && Boolean(job.retry_available)
    && (job.files_expires_at === null || job.files_expires_at === undefined || job.files_expires_at > Date.now())
    && existsSync(join(jobDirectory(job.id), 'options.json'));
}

export async function cleanFailedJob(job) {
  const cwd = jobDirectory(job.id);
  if (!Object.hasOwn(videoPlatforms, job.source_type) || !job.source_url || !existsSync(join(cwd, 'options.json'))) {
    await cleanJob(job.id, false);
    return false;
  }
  const sourceFiles = ['options.json', 'source.srt', 'source.vtt'];
  const names = await readdir(cwd);
  await Promise.all(names.filter((name) => !sourceFiles.includes(name)).map((name) => rm(join(cwd, name), { force: true })));
  return true;
}

const voicePreviewsDirectory = join(data, 'voice-previews');
const bundledVoiceSamplesDirectory = resolve('client_user/assets/voice-samples');
const pendingVoicePreviews = new Map();

export function bundledSampleName(language, voice) {
  return `${language}--${voice.replaceAll('/', '--')}.mp3`;
}

export async function ensureVoicePreview(language, voice) {
  const entry = outputLanguages[language];
  const voices = entry?.voices;
  if (!voices) throw new Error('Ngôn ngữ đầu ra chưa hỗ trợ giọng đọc.');
  const resolvedVoice = voice || Object.keys(voices)[0];
  if (!Object.hasOwn(voices, resolvedVoice)) throw new Error('Giọng đọc không hợp lệ.');

  const bundledFile = bundledSampleName(language, resolvedVoice);
  const bundledPath = join(bundledVoiceSamplesDirectory, bundledFile);
  if (existsSync(bundledPath) && (await stat(bundledPath)).size > 256) {
    return { root: bundledVoiceSamplesDirectory, file: bundledFile, mime: 'audio/mpeg' };
  }

  await mkdir(voicePreviewsDirectory, { recursive: true });
  const key = createHash('sha256').update(`v2:${language}:${resolvedVoice}`).digest('hex').slice(0, 24);
  const file = `${key}.mp3`;
  const target = join(voicePreviewsDirectory, file);
  if (existsSync(target) && (await stat(target)).size > 256) {
    return { root: voicePreviewsDirectory, file, mime: 'audio/mpeg' };
  }
  let task = pendingVoicePreviews.get(key);
  if (!task) {
    task = (async () => {
      let workerError;
      try {
        await command(python, [
          '-X', 'utf8', workerScript, 'preview', models, language, resolvedVoice, target, ffmpeg,
        ], {
          cwd: voicePreviewsDirectory,
          timeout: 45_000,
          line(value) {
            try {
              const parsed = JSON.parse(value);
              if (typeof parsed?.error === 'string') workerError = parsed.error;
            } catch { /* ignore non-JSON stdout */ }
          },
        });
      } catch (error) {
        throw new Error(workerError || 'Không tạo được đoạn nghe thử cho giọng đọc này.');
      }
      return { root: voicePreviewsDirectory, file, mime: 'audio/mpeg' };
    })().finally(() => pendingVoicePreviews.delete(key));
    pendingVoicePreviews.set(key, task);
  }
  return task;
}

export async function cleanJob(id, keepOutput) {
  const cwd = jobDirectory(id);
  if (!keepOutput) {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return;
  }
  const names = await readdir(cwd);
  const outputs = ['vietnamese.mp4', ...Object.values(downloadFiles), 'vietnamese.srt', 'vietnamese.vtt', 'trace.json'];
  await Promise.all(names.filter((name) => !outputs.includes(name))
    .map((name) => rm(join(cwd, name), { force: true })));
}
