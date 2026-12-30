import { fork } from 'node:child_process';
import { watch as watchDirectory } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const server = resolve(root, 'server.mjs');
let child;
let closing = false;
let restarting = false;
let pending;
let debounce;

function start() {
  child = fork(server, [], { cwd: root, env: { ...process.env, VIDFLOW_DEV: '1' }, windowsHide: true });
  child.once('error', (error) => console.error('[dev] Không chạy được server:', error.message));
  child.once('close', () => {
    child = undefined;
    if (closing) return;
    if (restarting) {
      restarting = false;
      start();
    } else console.log('[dev] Server đã dừng. Lưu mã để thử chạy lại.');
  });
}

function send(type) {
  if (child?.connected) child.send({ type }, (error) => {
    if (error && error.code !== 'ERR_IPC_CHANNEL_CLOSED') console.error('[dev]', error.message);
  });
}

function schedule(action) {
  if (!action || closing) return;
  if (pending !== 'restart') pending = action;
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    const change = pending;
    pending = undefined;
    if (!child) start();
    else if (change === 'restart' && !restarting) {
      restarting = true;
      console.log('[dev] Đang khởi động lại server.');
      send('dev:restart');
    } else if (change === 'reload' && !restarting) send('dev:reload');
  }, 250);
}

const clientFile = /\.(?:html|css|[cm]?js|svg|png|webp|jpe?g|gif|ico|woff2?)$/i;
const serverFile = /(?:^|\/)[^./][^/]*\.(?:[cm]?js|py)$/;
const isServerSource = (name) => !name || (!name.includes('__pycache__') && serverFile.test(name));
const configurationFiles = new Set(['.env', 'package.json', 'package-lock.json']);
const watchers = [
  watch('.', {}, (name) => !name || configurationFiles.has(name) || isServerSource(name) ? 'restart' : null),
  watch('src', { recursive: true }, (name) => isServerSource(name) ? 'restart' : null),
  watch('worker', { recursive: true }, (name) => isServerSource(name) ? 'restart' : null),
  watch('client_user', { recursive: true }, (name) => {
    return !name || clientFile.test(name) ? 'reload' : null;
  }),
  watch('client_admin', { recursive: true }, (name) => {
    if (!name || name === 'admin-routes.mjs') return 'restart';
    return clientFile.test(name) ? 'reload' : null;
  }),
  watch('profiles', { recursive: true }, (name) => !name || name.endsWith('.json') ? 'restart' : null),
  watch('scripts', {}, (name) => !name || name === 'dev-client.js' ? 'reload' : null),
];

function watch(directory, options, classify) {
  const watcher = watchDirectory(resolve(root, directory), options, (_event, filename) =>
    schedule(classify(filename?.replaceAll('\\', '/'))));
  watcher.on('error', (error) => {
    console.error(`[dev] Không theo dõi được ${directory}:`, error.message);
    stop();
    process.exitCode = 1;
  });
  return watcher;
}

function stop() {
  if (closing) return;
  closing = true;
  clearTimeout(debounce);
  watchers.forEach((watcher) => watcher.close());
  send('dev:restart');
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
start();
