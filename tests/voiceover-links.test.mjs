import assert from 'node:assert/strict';
import { test } from 'node:test';
import { videoLink } from '../src/media/media.mjs';
import { voiceRegion } from '../client_user/country-flag.mjs';

test('supported platforms remain strict while safe external HTTPS video links are accepted', () => {
  assert.deepEqual(videoLink('https://www.youtube.com/watch?v=abcdefghijk'), {
    type: 'youtube', id: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk',
  });
  assert.deepEqual(
    videoLink('https://www.tiktok.com/@vetraanhtuongnamdinh/video/7499841472045272327?is_from_webapp=1&sender_device=pc'),
    { type: 'tiktok', id: '7499841472045272327', url: 'https://www.tiktok.com/@vetraanhtuongnamdinh/video/7499841472045272327' },
  );
  // Malformed links on YouTube/TikTok/Facebook still return null
  assert.equal(videoLink('https://www.youtube.com/'), null);
  assert.equal(videoLink('https://www.tiktok.com/@someone'), null);

  // External public HTTPS video URLs are accepted as type 'web'
  assert.deepEqual(videoLink('https://cdn.example.org/media/wall-painting-demo.mp4'), {
    type: 'web', id: 'cdn.example.org', url: 'https://cdn.example.org/media/wall-painting-demo.mp4',
  });
  assert.deepEqual(videoLink('https://vimeo.com/123456789'), {
    type: 'web', id: 'vimeo.com', url: 'https://vimeo.com/123456789',
  });

  // SSRF / unsafe external URLs are rejected
  assert.equal(videoLink('http://cdn.example.org/video.mp4'), null);
  assert.equal(videoLink('https://localhost/video.mp4'), null);
  assert.equal(videoLink('https://127.0.0.1/video.mp4'), null);
  assert.equal(videoLink('https://192.168.1.10/video.mp4'), null);
  assert.equal(videoLink('https://server.local/video.mp4'), null);
  assert.equal(videoLink('https://cdn.example.org/'), null);
});

test('voiceRegion resolves country code for both Piper and Edge-TTS neural voices', () => {
  assert.equal(voiceRegion('vi/vi_VN/vais1000/medium'), 'VN');
  assert.equal(voiceRegion('vi/vi_VN/HoaiMyNeural/edge'), 'VN');
  assert.equal(voiceRegion('vi/vi_VN/NamMinhNeural/edge'), 'VN');
  assert.equal(voiceRegion('en/en_US/JennyNeural/edge'), 'US');
});

