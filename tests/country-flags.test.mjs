import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createFlagHandler } from '../src/core/country-flags.mjs';

test('FlagsAPI responses are shared and the bundled flag covers an outage', async (t) => {
  const calls = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGxoAAAAASUVORK5CYII=', 'base64');
  const app = express();
  app.get('/assets/flags/:code.png', createFlagHandler(async (url) => {
    calls.push(url);
    if (url.includes('/SG/')) throw new Error('Network unavailable');
    return new Response(png, { headers: { 'Content-Type': 'image/png' } });
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => server.close(done)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const flag = (code) => fetch(`${origin}/assets/flags/${code}.png`);

  for (const response of await Promise.all([flag('VN'), flag('VN')])) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  }
  for (const response of await Promise.all([flag('SG'), flag('SG')])) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^image\/svg\+xml/);
    assert.match(await response.text(), /<svg/);
  }
  assert.equal((await flag('bad')).status, 404);
  assert.deepEqual(calls, ['https://flagsapi.com/VN/flat/64.png', 'https://flagsapi.com/SG/flat/64.png']);
});
