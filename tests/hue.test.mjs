import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../libs/', import.meta.url));
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
    (request) => load(path.resolve(path.dirname(file), request)),
    module,
    module.exports,
  );
  return module.exports;
}
const hue = load(path.join(LIBS, 'protocols/hue/api.js'));

test('pairing wants the button, then returns the username', () => {
  assert.deepEqual(hue.pairResult([{ error: { type: 101, description: 'link button not pressed' } }]), { button: true });
  assert.deepEqual(hue.pairResult([{ success: { username: 'abc' } }]), { username: 'abc' });
});

test('a room uses its grouped light, and a scene recall asks for active', () => {
  const rooms = hue.roomsOf(
    { data: [{ id: 'room', metadata: { name: 'Living' }, services: [{ rid: 'group', rtype: 'grouped_light' }] }] },
    { data: [{ id: 'group', on: { on: false }, dimming: { brightness: 20 } }] },
  );
  assert.equal(rooms[0].name, 'Living');
  assert.equal(rooms[0].id, 'group');
  assert.equal(rooms[0].brightness, 20);
  assert.deepEqual(hue.scenesOf({ data: [{ id: 's', metadata: { name: 'Relax' } }] }), [{ id: 's', name: 'Relax' }]);
  assert.deepEqual(hue.recallOf(), { recall: { action: 'active' } });
  assert.equal(hue.roomsOf({ data: [{ id: 'room', services: [] }] }, { data: [] }).length, 0);
});

test('temperature, motion and light level become readings', () => {
  assert.equal(hue.temperatureOf({ id: 't', temperature: { temperature: 21.5 } }).celsius, 21.5);
  assert.equal(hue.motionOf({ id: 'm', metadata: { name: 'Hall' }, motion: { motion: true } }).motion, true);
  assert.equal(hue.lightLevelOf({ id: 'l', light: { light_level: 1, light_level_valid: true } }).lux, 1);
  assert.equal(hue.lightLevelOf({ id: 'l', light: { light_level: 10001, light_level_valid: true } }).lux, 10);
  assert.equal(hue.lightLevelOf({ id: 'l', light: { light_level: 40000, light_level_valid: false } }), null);
});

test('a chunked event stream updates a light and keeps the brightness', () => {
  const body = 'data: [{"type":"update","data":[{"id":"1","type":"light","on":{"on":false}}]}]\n\n';
  const bytes = new TextEncoder().encode(
    'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n' +
    body.length.toString(16) + '\r\n' + body + '\r\n',
  );
  const seen = [];
  const reader = new hue.EventReader((value) => seen.push(value));
  assert.equal(reader.push(bytes.subarray(0, 12)), 0);
  assert.equal(reader.push(bytes.subarray(12)), 200);
  assert.equal(seen[0][0].data[0].id, '1');
  const merged = hue.mergeLight({ id: '1', name: 'Lamp', on: true, brightness: 40 }, seen[0][0].data[0]);
  assert.equal(merged.on, false);
  assert.equal(merged.brightness, 40);
  assert.equal(merged.name, 'Lamp');
  assert.match(new TextDecoder().decode(hue.eventRequest('bridge.local', 'key')), /hue-application-key: key/);
});

test('a CLIP v2 light becomes on, a name and a brightness, and converts HA brightness/color', () => {
  const light = hue.lightOf({
    id: '1',
    metadata: { name: 'Lamp' },
    on: { on: true },
    dimming: { brightness: 40 },
    color_temperature: { mirek: 250, mirek_valid: true, mirek_schema: { mirek_minimum: 153, mirek_maximum: 500 } },
    color: { xy: { x: 0.5, y: 0.4 } },
  });
  assert.equal(light.on, true);
  assert.equal(light.brightness, 40);
  assert.equal(hue.hueBrightnessToHa(100), 255);
  assert.equal(hue.hueBrightnessToHa(40), 102);
  assert.equal(hue.haBrightnessToHue(255), 100);
  assert.deepEqual(hue.commandOf(light, 'turn_off', {}), { on: { on: false } });
  assert.deepEqual(hue.commandOf({ on: false }, 'turn_on', { brightness: 255 }), {
    on: { on: true },
    dimming: { brightness: 100 },
  });
  assert.deepEqual(hue.commandOf({ on: false }, 'turn_on', { brightness_pct: 50 }), {
    on: { on: true },
    dimming: { brightness: 50 },
  });
  assert.deepEqual(hue.commandOf(light, 'turn_on', { color_temp_kelvin: 4000 }), {
    on: { on: true },
    color_temperature: { mirek: 250 },
  });
  const rgbCmd = hue.commandOf(light, 'turn_on', { rgb_color: [255, 0, 0] });
  assert.equal(rgbCmd.on.on, true);
  assert.ok(rgbCmd.color.xy.x > 0.6 && rgbCmd.color.xy.y > 0.25);
});

test('EventReader handles multi-byte UTF-8 characters split across SSE chunks', () => {
  const payload = 'data: [{"type":"update","data":[{"id":"1","type":"light","metadata":{"name":"客厅主灯"}}]}]\n\n';
  const raw = new TextEncoder().encode(payload);
  // Split right in the middle of the 3-byte UTF-8 sequence for "客".
  const splitAt = payload.indexOf('客') + 1;
  const part1 = raw.subarray(0, splitAt);
  const part2 = raw.subarray(splitAt);
  const head = new TextEncoder().encode('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n');
  const frame = (bytes) => {
    const pre = new TextEncoder().encode(bytes.length.toString(16) + '\r\n');
    const post = new TextEncoder().encode('\r\n');
    const out = new Uint8Array(pre.length + bytes.length + post.length);
    out.set(pre, 0);
    out.set(bytes, pre.length);
    out.set(post, pre.length + bytes.length);
    return out;
  };
  const seen = [];
  const reader = new hue.EventReader((value) => seen.push(value));
  reader.push(head);
  reader.push(frame(part1));
  reader.push(frame(part2));
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0].data[0].metadata.name, '客厅主灯');
});
