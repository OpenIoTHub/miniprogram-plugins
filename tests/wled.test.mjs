// plugins/me.wled.light/utils/wled.js: warm and cold white as Home Assistant's
// `wled` light reads them (_has_warm_and_cold_white, split_white and
// combine_white of the wled library 1.1.1).

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { openLibraries } from '../tools/lib/libs.mjs';

const utils = fileURLToPath(new URL('../plugins/me.wled.light/utils/', import.meta.url));
const load = openLibraries({}, utils);
const wled = load('wled.js');
const entities = load('libs/entities/index.js');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('split_white and combine_white of the wled library', () => {
  // What the Python library gives (wled 1.1.1, utils.py).
  assert.deepEqual(plain(wled.splitWhite(255, 0, 0)), [255, 0]);
  assert.deepEqual(plain(wled.splitWhite(255, 255, 0)), [0, 255]);
  assert.deepEqual(plain(wled.splitWhite(200, 127, 0)), [100, 99]);
  assert.deepEqual(plain(wled.splitWhite(255, 127, 50)), [170, 169]);
  assert.deepEqual(plain(wled.splitWhite(255, 100, -50)), [182, 73]);
  const combined = [
    [0, 0, 0, [0, 127]],
    [255, 0, 0, [255, 0]],
    [0, 255, 0, [255, 255]],
    [64, 192, 0, [255, 191]],
    [120, 40, 0, [161, 64]],
    [10, 200, 0, [211, 242]],
    [255, 255, 0, [255, 0]],
    [120, 40, 30, [137, 64]],
    [10, 200, 30, [200, 243]],
    [255, 255, 30, [255, 38]],
    [120, 40, -40, [161, 89]],
    [10, 200, -40, [211, 196]],
    [255, 255, -40, [255, 0]],
  ];
  for (const [warm, cold, blend, expected] of combined) {
    assert.deepEqual(plain(wled.combineWhite(warm, cold, blend)), expected, `${warm}/${cold} at ${blend}`);
  }
});

/** A WLED 16 device with one segment of capabilities 7 over the outputs of `cfg`. */
function fakeClient(cfg) {
  const posts = [];
  const state = { on: true, bri: 255, seg: [{ id: 0, start: 0, stop: 60, on: true, bri: 255, cct: 64, col: [[10, 20, 30, 200]], fx: 0, lc: 7 }] };
  const info = { ver: '16.0.0', name: 'Strip', mac: 'aabbccddeeff', leds: { count: 60, lc: 7 }, fxcount: 1, palcount: 1, uptime: 10 };
  const answers = {
    '/json': { state, info, effects: ['Solid'], palettes: ['Default'] },
    '/json/si': { state, info },
    '/json/eff': ['Solid'],
    '/json/pal': ['Default'],
    '/presets.json': {},
  };
  return {
    posts,
    json(request) {
      if (request.method === 'POST') {
        posts.push(request.json);
        return Promise.resolve(state);
      }
      if (request.path === '/json/cfg') {
        if (cfg === 404) return Promise.reject(Object.assign(new Error('not found'), { code: 'http_404', status: 404 }));
        return Promise.resolve(cfg);
      }
      return Promise.resolve(answers[request.path]);
    },
    webSocket() {
      return { onOpen() {}, onMessage() {}, onClose() {}, close() {} };
    },
  };
}

async function strip(cfg) {
  const client = fakeClient(cfg);
  const store = entities.createStore();
  const device = wled.connect({ client, store, host: '192.168.1.60' });
  await device.ready;
  return { client, store, device, light: () => store.get('light.wled_aabbccddeeff_0') };
}

const CCT_STRIP = { hw: { led: { cr: false, cb: 0, ins: [{ start: 0, len: 60, type: 32 }] } } };

test('a strip with warm and cold white offers rgbww and the colour temperature', async () => {
  const { client, store, device, light } = await strip(CCT_STRIP);
  try {
    const attributes = light().attributes;
    assert.deepEqual(plain(attributes.supported_color_modes), ['color_temp', 'rgbww']);
    assert.equal(attributes.color_mode, 'rgbww');
    assert.deepEqual(plain(attributes.rgbww_color), [10, 20, 30, 50, 149]);

    await store.call(light().entityId, 'turn_on', { rgbww_color: [1, 2, 3, 64, 192] });
    const sent = client.posts.at(-1).seg[0];
    assert.deepEqual(plain(sent.col), [[1, 2, 3, 255]]);
    assert.equal(sent.cct, 63);

    await store.call(light().entityId, 'turn_on', { rgb_color: [255, 0, 0] });
    assert.deepEqual(plain(client.posts.at(-1).seg[0].col), [[255, 0, 0, 0]]);
  } finally {
    device.close();
  }
});

test('without the LED setup, with RGB-made CCT or other LEDs, it stays rgbw', async () => {
  const setups = [
    404,
    { hw: { led: { cr: true, cb: 0, ins: [{ start: 0, len: 60, type: 32 }] } } },
    { hw: { led: { cr: false, ins: [{ start: 0, len: 60, type: 30 }] } } },
  ];
  for (const cfg of setups) {
    const { device, light } = await strip(cfg);
    try {
      assert.deepEqual(plain(light().attributes.supported_color_modes), ['color_temp', 'rgbw']);
      assert.equal(light().attributes.rgbww_color, undefined);
    } finally {
      device.close();
    }
  }
});
