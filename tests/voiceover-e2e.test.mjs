import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import ffmpeg from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';

const runFile = promisify(execFile);

test('silent video upload generates editable AI/demo voiceover draft and exports voiced MP4 + SRT', { timeout: 60_000 }, async (t) => {
  const folder = await mkdtemp(join(resolve(tmpdir()), 'vidflow-voiceover-e2e-'));
  const media = join(folder, 'media');
  const silentMp4 = join(folder, 'silent-painting.mp4');

  // Generate a 5-second video with two distinct visual scenes and ZERO audio tracks (-an)
  await runFile(ffmpeg, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=0x231b32:s=640x360:r=24:d=2.5',
    '-f', 'lavfi', '-i', 'color=c=0x4a3570:s=640x360:r=24:d=2.5',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silentMp4,
  ]);

  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  const origin = `http://127.0.0.1:${port}`;

  let logs = '';
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      VIDFLOW_PORT: String(port),
      VIDFLOW_DATA_DIR: folder,
      VIDFLOW_MEDIA_DIR: media,
      VIDFLOW_MODEL_DIR: resolve('.data/models'),
      VIDFLOW_DISK_RESERVE_MB: '0',
      VIDFLOW_LLM_NORMALIZE: 'off',
      VIDFLOW_LLM_TRANSLATE: 'off',
      VIDFLOW_LLM_PROOFREAD: 'off',
      GEMINI_API_KEY: '',
      GEMINI_PAID_API_KEY: '',
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk) => { logs += chunk; });
  }

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });

  async function until(predicate) {
    for (let i = 0; i < 400; i++) {
      const value = await predicate();
      if (value) return value;
      assert.equal(child.exitCode, null, logs);
      await wait(100);
    }
    assert.fail(`Timeout waiting for E2E state.\n${logs}`);
  }

  await until(async () => {
    try { return (await fetch(`${origin}/api/session`)).ok; }
    catch { return false; }
  });

  // Register a test user
  const regRes = await fetch(`${origin}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ name: 'Thợ Vẽ Nam Định', email: 'painter@example.test', password: 'password123' }),
  });
  assert.equal(regRes.status, 201, logs);
  const cookie = regRes.headers.get('set-cookie').split(';')[0];

  // Upload the 0-audio-track MP4 in AI Voiceover mode (even with audioMode = 'mix')
  const { readFile } = await import('node:fs/promises');
  const videoBytes = await readFile(silentMp4);
  const form = new FormData();
  form.set('sourceType', 'upload');
  form.set('sourceLanguage', 'auto');
  form.set('quality', '480');
  form.set('audioMode', 'mix');
  form.set('durationMode', 'standard');
  form.set('video', new Blob([videoBytes], { type: 'video/mp4' }), 've-tranh-tuong.mp4');
  form.set('narration', JSON.stringify({
    review: true,
    topic: 'Vẽ tranh tường Nam Định',
    glossary: [],
    target: 'vi',
    voice: 'vi/vi_VN/vais1000/medium',
    narrationMode: 'voiceover',
    storyStyle: 'storytelling',
    storyPrompt: 'Quá trình vẽ bức tranh đồng quê trên tường trắng',
    storyScript: '',
    aiPolish: true,
  }));

  const createRes = await fetch(`${origin}/api/jobs`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'X-VidFlow-Duration-Mode': 'standard' },
    body: form,
  });
  assert.equal(createRes.status, 202, await createRes.clone().text());
  const { job: created } = await createRes.json();

  // Wait for job to enter 'review' with demo draft content
  const reviewJob = await until(async () => {
    const res = await fetch(`${origin}/api/jobs/${created.id}`, { headers: { Cookie: cookie } });
    const { job } = await res.json();
    if (job.status === 'failed') assert.fail(`Job failed during draft: ${job.error}\n${logs}`);
    return job.status === 'review' ? job : null;
  });
  assert.equal(reviewJob.status, 'review');

  const draftRes = await fetch(`${origin}/api/jobs/${created.id}/draft`, { headers: { Cookie: cookie } });
  assert.equal(draftRes.status, 200);
  const draft = await draftRes.json();
  assert.equal(draft.narrationMode, 'voiceover');
  assert.ok(draft.rows.length >= 1);
  assert.ok(draft.demoTemplates?.storytelling?.rows?.length >= 1);

  // User edits the demo narration text before exporting MP4
  const editedRows = [
    {
      start: 0.2,
      end: 4.8,
      text: 'Từ bức tường trắng đơn sơ, từng nét cọ vẽ tranh tường dần hiện lên sống động.',
      short: '',
      spoken: '',
      label: '',
    },
  ];
  const approveRes = await fetch(`${origin}/api/jobs/${created.id}/approve`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows: editedRows }),
  });
  assert.equal(approveRes.status, 202, await approveRes.clone().text());

  // Wait for MP4 synthesis & export to complete
  const doneJob = await until(async () => {
    const res = await fetch(`${origin}/api/jobs/${created.id}`, { headers: { Cookie: cookie } });
    const { job } = await res.json();
    if (job.status === 'failed' || job.status === 'review') {
      if (job.error) assert.fail(`Job failed during render: ${job.error}\n${logs}`);
    }
    return job.status === 'done' ? job : null;
  });
  assert.equal(doneJob.filesAvailable, true);

  // Verify SRT contains the user's edited narration
  const srtRes = await fetch(`${origin}/api/jobs/${created.id}/files/srt`, { headers: { Cookie: cookie } });
  assert.equal(srtRes.status, 200);
  const srtText = await srtRes.text();
  assert.match(srtText, /vẽ tranh tường/i);

  // Verify exported MP4 has both video stream and newly synthesized AAC audio stream!
  const mp4Res = await fetch(`${origin}/api/jobs/${created.id}/files/mp4`, { headers: { Cookie: cookie } });
  assert.equal(mp4Res.status, 200);
  const outMp4 = join(folder, 'exported.mp4');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(outMp4, Buffer.from(await mp4Res.arrayBuffer()));
  const { stdout } = await runFile(ffprobe.path, ['-v', 'error', '-show_streams', '-of', 'json', outMp4]);
  const probed = JSON.parse(stdout);
  assert.ok(probed.streams.some((s) => s.codec_type === 'video'));
  assert.ok(probed.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'));
});

