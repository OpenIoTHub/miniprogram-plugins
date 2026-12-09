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
const ad = load(path.join(LIBS, 'protocols/ble-adv/ad.js'));
const bthome = load(path.join(LIBS, 'protocols/bthome/parse.js'));
const mibeacon = load(path.join(LIBS, 'protocols/mibeacon/parse.js'));
const switchbot = load(path.join(LIBS, 'protocols/switchbot/parse.js'));
const govee = load(path.join(LIBS, 'protocols/govee-ble/parse.js'));
const aes = load(path.join(LIBS, 'crypto/aes.js'));

function ad16(uuid, payload) {
  const body = new Uint8Array(4 + payload.length);
  body[0] = 3 + payload.length;
  body[1] = 0x16;
  body[2] = uuid & 0xff;
  body[3] = uuid >> 8;
  body.set(payload, 4);
  return body;
}

test('BTHome v2 temperature and humidity', () => {
  const payload = new Uint8Array([0x40, 0x02, 0xca, 0x09, 0x03, 0xbf, 0x13]);
  const parsed = bthome.parse(ad16(0xfcd2, payload), new Uint8Array(6));
  assert.equal(parsed.version, 2);
  assert.equal(parsed.measurements[0].value, 25.06);
  assert.equal(parsed.measurements[1].value, 50.55);
});

test('BTHome v2 decrypts a payload sealed with the bind key', () => {
  const key = new Uint8Array(16).fill(7);
  const mac = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  const info = 0x41;
  const objects = new Uint8Array([0x02, 0xca, 0x09]);
  const counter = new Uint8Array([1, 0, 0, 0]);
  const nonce = new Uint8Array(13);
  nonce.set(mac);
  nonce[6] = 0xd2;
  nonce[7] = 0xfc;
  nonce[8] = info;
  nonce.set(counter, 9);
  const sealed = aes.ccm.encrypt(key, nonce, objects, new Uint8Array(0), 4);
  const payload = new Uint8Array(1 + sealed.length + 4);
  payload[0] = info;
  payload.set(sealed.subarray(0, objects.length), 1);
  payload.set(counter, 1 + objects.length);
  payload.set(sealed.subarray(objects.length), 1 + objects.length + 4);
  const parsed = bthome.parse(ad16(0xfcd2, payload), mac, key);
  assert.equal(parsed.encrypted, true);
  assert.equal(parsed.measurements[0].value, 25.06);
  assert.equal(bthome.parse(ad16(0xfcd2, payload), mac, new Uint8Array(16)).measurements.length, 0);
});

test('MiBeacon temperature object and the encrypted flag', () => {
  const payload = new Uint8Array([
    0x50, 0x20, 0x5b, 0x04, 0x01,
    0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
    0x04, 0x10, 0x02, 0xfa, 0x00,
  ]);
  const parsed = mibeacon.parse(ad16(0xfe95, payload));
  assert.equal(parsed.product, 0x045b);
  assert.equal(parsed.measurements[0].name, 'temperature');
  assert.equal(parsed.measurements[0].value, 25);
  const encrypted = new Uint8Array(payload);
  encrypted[0] = 0x58;
  assert.equal(mibeacon.parse(ad16(0xfe95, encrypted)).encrypted, true);
});

test('SwitchBot Meter and Govee H5075', () => {
  const frame = new Uint8Array(24);
  frame[0] = 23;
  frame[1] = 0x21;
  frame.set([0x00, 0x0d, 0xa2, 0xcb, 0x4d, 0x22, 0xe6, 0x11, 0x9f, 0xb8, 0x00, 0x02, 0xa5, 0xd5, 0xc5, 0x1b], 2);
  frame[18] = 0x54;
  frame[20] = 80;
  frame[21] = 5;
  frame[22] = 21;
  frame[23] = 45;
  const meter = switchbot.parse(frame);
  assert.equal(meter.kind, 'meter');
  assert.equal(meter.temperature, 21.5);
  assert.equal(meter.humidity, 45);
  assert.equal(meter.battery, 80);

  const packed = 255 * 1000 + 501;
  const goveeFrame = new Uint8Array([7, 0xff, 0x88, 0xec, 0x00, (packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff]);
  const reading = govee.parse(goveeFrame);
  assert.equal(reading.temperature, 25.5);
  assert.equal(reading.humidity, 50.1);
});

test('AD structures stop at a truncated length', () => {
  assert.equal(ad.structures(new Uint8Array([0x05, 0x16, 0x01])).length, 0);
});
