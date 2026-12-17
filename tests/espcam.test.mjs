// Helpers and MCP tools of the ESPCAM mini program.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(path, extraGlobals = {}) {
  const url = new URL(path, import.meta.url);
  const req = (spec) => load(new URL(spec, url).href, extraGlobals);
  const module = { exports: {} };
  const keys = Object.keys(extraGlobals);
  const values = keys.map((k) => extraGlobals[k]);
  const fn = vm.runInThisContext(
    `(function (module, exports, require${keys.length ? ', ' + keys.join(', ') : ''}) {${readFileSync(url, 'utf8')}\n})`,
    { filename: url.pathname },
  );
  fn(module, module.exports, req, ...values);
  return module.exports;
}

const cam = load('../plugins/cloud.iothub.devices.espcam/utils/cam.js');

test('jpegDataUrl converts JPEG buffers and rejects non-JPEG bytes', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const url = cam.jpegDataUrl(fakeJpeg.buffer);
  assert.equal(url, 'data:image/jpeg;base64,' + Buffer.from(fakeJpeg).toString('base64'));
  assert.equal(cam.jpegDataUrl(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer), '');
  assert.equal(cam.jpegDataUrl(null), '');
});

test('framesize and control helpers match esp32-camera enum values', () => {
  assert.equal(cam.frameSizeLabel(11), 'SVGA (800×600)');
  assert.equal(cam.frameSizeLabel(6), 'QVGA (320×240)');
  assert.equal(cam.frameSizeIndex(11), 11);
  assert.equal(cam.formatKb(20480), '20.0 KB');
  assert.equal(cam.isAllowedControl('framesize'), true);
  assert.equal(cam.isAllowedControl('led_intensity'), true);
  assert.equal(cam.isAllowedControl('evil_cmd'), false);
});

test('ESPCAM MCP server handles get_status, set_control and set_led', async () => {
  const sent = [];
  const state = {
    name: 'ESP32 Camera',
    sensor_name: 'OV2640',
    framesize: 11,
    quality: 12,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    special_effect: 0,
    wb_mode: 0,
    hmirror: 0,
    vflip: 1,
    has_led: true,
    led_intensity: 0,
  };
  const mockOih = {
    http: async (req) => {
      sent.push(req);
      if (req.path === '/status') {
        return { status: 200, body: JSON.stringify(state) };
      }
      if (req.path === '/control') {
        state[req.body.var] = req.body.val;
        return { status: 200, body: JSON.stringify(state) };
      }
      return { status: 404, body: 'not found' };
    },
  };

  const mcp = load('../plugins/cloud.iothub.devices.espcam/mcp/server.js', { oih: mockOih });
  const ep = { id: 'cam1', host: '127.0.0.1', port: 8081 };

  const status = await mcp.call('get_status', {}, ep);
  assert.equal(status.sensor_name, 'OV2640');
  assert.equal(status.resolution, 'SVGA (800×600)');
  assert.equal(status.vflip, true);

  const ctrl = await mcp.call('set_control', { var: 'framesize', val: 10 }, ep);
  assert.equal(ctrl.ok, true);
  assert.equal(ctrl.resolution, 'VGA (640×480)');

  const led = await mcp.call('set_led', { intensity: 180 }, ep);
  assert.deepEqual(led, { ok: true, led_intensity: 180 });

  await assert.rejects(() => mcp.call('set_control', { var: 'bad', val: 1 }, ep));
  await assert.rejects(() => mcp.call('set_led', { intensity: 300 }, ep));
});
