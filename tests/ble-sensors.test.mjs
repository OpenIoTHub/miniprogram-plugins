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
const inkbird = load(path.join(LIBS, 'protocols/inkbird/parse.js'));
const miflora = load(path.join(LIBS, 'protocols/miflora/reading.js'));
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

test('an encrypted MiBeacon opens with the bind key', () => {
  const mac = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  const key = new Uint8Array(16).fill(3);
  const product = 0x045b;
  const frameCnt = 9;
  const token = new Uint8Array([0x10, 0x20, 0x30]);
  const objects = new Uint8Array([0x04, 0x10, 0x02, 0xfa, 0x00]);
  const nonce = new Uint8Array(12);
  nonce.set(mac);
  nonce[6] = product & 0xff;
  nonce[7] = product >> 8;
  nonce[8] = frameCnt;
  nonce.set(token, 9);
  const sealed = aes.ccm.encrypt(key, nonce, objects, new Uint8Array(0), 4);
  const payload = new Uint8Array(5 + 6 + sealed.length + 3);
  payload[0] = 0x58;
  payload[1] = 0x20;
  payload[2] = product & 0xff;
  payload[3] = product >> 8;
  payload[4] = frameCnt;
  payload.set(mac, 5);
  payload.set(sealed.subarray(0, objects.length), 11);
  payload.set(token, 11 + objects.length);
  payload.set(sealed.subarray(objects.length), 11 + objects.length + 3);
  const parsed = mibeacon.parse(ad16(0xfe95, payload), mac, key);
  assert.equal(parsed.encrypted, true);
  assert.equal(parsed.measurements[0].value, 25);
  assert.equal(mibeacon.parse(ad16(0xfe95, payload), mac, new Uint8Array(16)).measurements.length, 0);
});

test('Inkbird and a SwitchBot curtain', () => {
  const name = [0x07, 0x09, 0x49, 0x42, 0x53, 0x2d, 0x54, 0x48];
  const temp = 2550;
  const hum = 5010;
  const mfg = new Uint8Array([
    8, 0xff, 0x00, 0x00,
    temp & 0xff, temp >> 8,
    hum & 0xff, hum >> 8,
    0,
  ]);
  const frame = new Uint8Array(name.length + mfg.length);
  frame.set(name);
  frame.set(mfg, name.length);
  const probe = inkbird.parse(frame);
  assert.equal(probe.temperature, 25.5);
  assert.equal(probe.humidity, 50.1);
  assert.equal(inkbird.parse(mfg), null);

  const curtain = new Uint8Array(24);
  curtain[0] = 23;
  curtain[1] = 0x21;
  curtain.set([0x00, 0x0d, 0xa2, 0xcb, 0x4d, 0x22, 0xe6, 0x11, 0x9f, 0xb8, 0x00, 0x02, 0xa5, 0xd5, 0xc5, 0x1b], 2);
  curtain[18] = 0x63;
  curtain[20] = 70;
  curtain[21] = 40;
  const parsed = switchbot.parse(curtain);
  assert.equal(parsed.kind, 'curtain');
  assert.equal(parsed.position, 40);
  assert.equal(parsed.battery, 70);
});

test('a SwitchBot password press is 0x57 0x11 and the CRC-32', () => {
  assert.equal(switchbot.crc32('testpassword'), 0x9dcb7360);
  const press = switchbot.command(0, 'ab12');
  assert.deepEqual(Array.from(press.slice(0, 2)), [0x57, 0x11]);
  assert.equal(press.length, 6);
  const on = switchbot.command(1, 'ab12');
  assert.equal(on.length, 7);
  assert.equal(on[6], 0x01);
  assert.deepEqual(Array.from(switchbot.command(0, '')), [0x57, 0x01, 0x00]);
  assert.throws(() => switchbot.command(0, 'no'), /4 letters or digits/);
});

test('Flower Care realtime bytes are temperature, lux, moisture and conductivity', () => {
  const sample = Uint8Array.from([0xf6, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x32, 0x2c, 0x01]);
  const value = miflora.reading(sample);
  assert.equal(value.temperature, 24.6);
  assert.equal(value.illuminance, 256);
  assert.equal(value.moisture, 50);
  assert.equal(value.conductivity, 300);
  assert.deepEqual(Array.from(miflora.MODE), [0xa0, 0x1f]);
  const name = new Uint8Array(13);
  name[0] = 12;
  name[1] = 0x09;
  name.set([0x46, 0x6c, 0x6f, 0x77, 0x65, 0x72, 0x20, 0x63, 0x61, 0x72, 0x65], 2);
  assert.equal(miflora.isFlora(name), true);
  assert.equal(miflora.isFlora(new Uint8Array([0x03, 0x03, 0x04, 0x12])), true);
  assert.equal(miflora.reading(new Uint8Array(4)), null);
});

test('AD structures stop at a truncated length', () => {
  assert.equal(ad.structures(new Uint8Array([0x05, 0x16, 0x01])).length, 0);
});
