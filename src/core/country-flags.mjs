import { resolve } from 'node:path';
import { isCountryCode } from '../admin/admin-activity.mjs';

export const flagDirectory = resolve('node_modules/country-flag-icons/3x2');
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const imageLifetime = 86_400;
const fallbackLifetime = 60;

export function createFlagHandler(fetchFlag = fetch) {
  const cache = new Map();

  async function load(code) {
    try {
      const response = await fetchFlag(`https://flagsapi.com/${code}/flat/64.png`, {
        signal: AbortSignal.timeout(1600), redirect: 'error',
      });
      if (response.ok && response.headers.get('content-type')?.split(';', 1)[0] === 'image/png') {
        const image = Buffer.from(await response.arrayBuffer());
        if (image.length <= 64 * 1024 && image.subarray(0, 8).equals(pngSignature)) return image;
      } else await response.body?.cancel();
    } catch { /* The bundled flag is available offline. */ }
    return null;
  }

  return async (req, res, next) => {
    const { code } = req.params;
    if (!isCountryCode(code)) return res.sendStatus(404);
    let entry = cache.get(code);
    if (!entry || entry.expiresAt <= Date.now()) {
      entry = { expiresAt: Infinity, pending: load(code) };
      cache.set(code, entry);
      void entry.pending.then((image) => {
        entry.expiresAt = Date.now() + (image ? imageLifetime : fallbackLifetime) * 1000;
      });
    }
    const image = await entry.pending;
    if (image) return res.set('Cache-Control', `public, max-age=${imageLifetime}`).type('png').send(image);
    res.set('Cache-Control', `public, max-age=${fallbackLifetime}`);
    return res.sendFile(`${code}.svg`, { root: flagDirectory }, (error) => { if (error) next(error); });
  };
}
