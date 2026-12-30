import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function createDevReload(app) {
  const browsers = new Set();
  let revision = randomUUID();

  app.get('/__dev/client.js', (_req, res) => res.sendFile('dev-client.js', { root: resolve('scripts') }));
  app.get('/__dev/changes', (_req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(`retry: 400\ndata: ${revision}\n\n`);
    browsers.add(res);
    res.once('close', () => browsers.delete(res));
  });

  return {
    sendPage(res, path) {
      const page = readFileSync(path, 'utf8');
      const script = `<script defer src="/__dev/client.js" data-revision="${revision}"></script>`;
      res.set('Cache-Control', 'no-store').type('html').send(page.replace('</body>', `${script}\n</body>`));
    },
    publish() {
      revision = randomUUID();
      for (const browser of browsers) browser.write(`data: ${revision}\n\n`);
    },
    close() {
      for (const browser of browsers) browser.end();
    },
  };
}
