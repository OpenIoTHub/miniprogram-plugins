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
  frame[22] = 0x80 | 21; // bit 7 set = positive temperature per SwitchBot BLE spec
  frame[23] = 45;
  const meter = switchbot.parse(frame);
  assert.equal(meter.kind, 'meter');
  assert.equal(meter.temperature, 21.5);
  assert.equal(meter.humidity, 45);
  assert.equal(meter.battery, 80);

  // Negative temperature (bit 7 clear) and 16-bit 0xfd3d / 0x0d00 service data from HA fixtures.
  const neg = new Uint8Array(frame);
  neg[22] = 5;
  neg[21] = 3;
  assert.equal(switchbot.parse(neg).temperature, -5.3);
  const haMeter = switchbot.parse(ad16(0xfd3d, new Uint8Array([0x54, 0x00, 0x64, 0x00, 0x96, 0xac])));
  assert.equal(haMeter.kind, 'meter');
  assert.equal(haMeter.temperature, 22);
  assert.equal(haMeter.humidity, 44);
  assert.equal(haMeter.battery, 100);
  const haBot = switchbot.parse(ad16(0x0d00, new Uint8Array([0x48, 0x90, 0xd9])));
  assert.equal(haBot.kind, 'bot');
  assert.equal(haBot.battery, 89);

  const packed = 255 * 1000 + 501;
  const goveeFrame = new Uint8Array([8, 0xff, 0x88, 0xec, 0x00, (packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff, 88]);
  const reading = govee.parse(goveeFrame);
  assert.equal(reading.temperature, 25.5);
  assert.equal(reading.humidity, 50.1);
  assert.equal(reading.battery, 88);

  // HA GVH5075_SERVICE_INFO fixture: 60552 (0xec88): b"\x00\x03A\xc2d\x00..." -> 21.3°C, 44.2%, 100%
  const haGovee = new Uint8Array([8, 0xff, 0x88, 0xec, 0x00, 0x03, 0x41, 0xc2, 0x64]);
  const haGoveeParsed = govee.parse(haGovee);
  assert.equal(haGoveeParsed.temperature, 21.3);
  assert.equal(haGoveeParsed.humidity, 44.2);
  assert.equal(haGoveeParsed.battery, 100);
  // Govee button packet (body[0] = 0x01) must not be misparsed as thermometer
  assert.equal(govee.parse(new Uint8Array([8, 0xff, 0x88, 0xec, 0x01, 0x0a, 0x2e, 0xaf, 0xd9])), null);
});

const hex = (text) => Uint8Array.from(text.match(/../g).map((byte) => parseInt(byte, 16)));
const printed = (address) => Uint8Array.from(address.split(':').map((part) => parseInt(part, 16)));

test('encrypted MiBeacon v5 frames from the Home Assistant tests open with their bind keys', () => {
  // tests/components/xiaomi_ble/test_sensor.py: 58:2D:34:12:20:89 reports 22.6 °C.
  const withMac = hex('58586f0607892012342d585f176dd54f0200002fa453fa');
  const parsed = mibeacon.parse(ad16(0xfe95, withMac), printed('58:2D:34:12:20:89'), hex('a3bfe9853dd85a620debe3620caaa351'));
  assert.equal(parsed.encrypted, true);
  assert.equal(parsed.measurements[0].name, 'temperature');
  assert.equal(Math.round(parsed.measurements[0].value * 10) / 10, 22.6);
  assert.equal(mibeacon.parse(ad16(0xfe95, withMac), printed('58:2D:34:12:20:89'), new Uint8Array(16)).measurements.length, 0);

  // Without the address in the frame, the printed one is reversed for the nonce (toothbrush ED:DE:34:3F:48:0C).
  const withoutMac = hex('48580608c9480ef11281079733fc1400005644db41');
  const body = mibeacon.decrypt(withoutMac, 5, printed('ED:DE:34:3F:48:0C').reverse(), hex('1330b99cded13258acc391627e9771f7'));
  assert.ok(body);
  assert.equal(body[body.length - 1], 83);
});

test('a MiBeacon capability byte with the IO bit is followed by one more byte', () => {
  const frame = Uint8Array.from([0x60, 0x20, 0x5b, 0x04, 0x01, 0x20, 0x00, 0x04, 0x10, 0x02, 0xfa, 0x00]);
  const parsed = mibeacon.parse(ad16(0xfe95, frame));
  assert.equal(parsed.measurements[0].value, 25);
});

test('BTHome v1 objects carry their format and length; v2 0x10 is one byte, CO2 is 0x12', () => {
  const v1 = bthome.parse(ad16(0x181c, Uint8Array.from([0x23, 0x02, 0xca, 0x09, 0x03, 0x03, 0xbf, 0x13, 0x02, 0x99, 0x01])), new Uint8Array(6));
  assert.deepEqual(v1.measurements.map((item) => item.value), [25.06, 50.55]);
  const v2 = bthome.objectsFrom(Uint8Array.from([0x10, 0x01, 0x12, 0xe2, 0x04, 0x01, 0x61]));
  assert.deepEqual(v2.map((item) => [item.name, item.value]), [['power_on', 1], ['co2', 1250], ['battery', 97]]);
});

test('Inkbird and a SwitchBot curtain', () => {
  // HA SPS_SERVICE_INFO fixture: name="sps", manufacturer_data={2096: b"\x0f\x12\x00Z\xc7W\x06"}
  // On-air 0xFF payload puts signed temp/100 in bytes 0..1 (2096 -> 20.96°C), hum/100 in 2..3 (4623 -> 46.23%), battery in 7 (0x57 -> 87%).
  const spsName = [0x04, 0x09, 0x73, 0x70, 0x73];
  const spsMfg = new Uint8Array([
    10, 0xff,
    2096 & 0xff, (2096 >> 8) & 0xff,
    0x0f, 0x12, 0x00, 0x5a, 0xc7, 0x57, 0x06,
  ]);
  const spsFrame = new Uint8Array(spsName.length + spsMfg.length);
  spsFrame.set(spsName);
  spsFrame.set(spsMfg, spsName.length);
  const probe = inkbird.parse(spsFrame);
  assert.equal(probe.temperature, 20.96);
  assert.equal(probe.humidity, 46.23);
  assert.equal(probe.battery, 87);
  assert.equal(inkbird.parse(spsMfg), null);

  // Negative temperature (signed 16-bit LE in bytes 0..1)
  const negName = [0x07, 0x09, 0x49, 0x42, 0x53, 0x2d, 0x54, 0x48];
  const negTemp = (-525) & 0xffff;
  const negMfg = new Uint8Array([5, 0xff, negTemp & 0xff, (negTemp >> 8) & 0xff, 0x88, 0x13]);
  const negFrame = new Uint8Array(negName.length + negMfg.length);
  negFrame.set(negName);
  negFrame.set(negMfg, negName.length);
  const negProbe = inkbird.parse(negFrame);
  assert.equal(negProbe.temperature, -5.25);
  assert.equal(negProbe.humidity, 50);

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

test('Bluetooth sensors MCP server merges saved bindkeys/passwords via setKeys/setPasswords and reads sensors', async () => {
  const mcpUrl = new URL('../plugins/org.bluetooth.sensors/mcp/server.js', import.meta.url);
  const linkUrl = new URL('../plugins/org.bluetooth.sensors/utils/link.js', import.meta.url);
  const localCache = new Map();
  const spsName = [0x04, 0x09, 0x73, 0x70, 0x73];
  const spsMfg = [10, 0xff, 2096 & 0xff, (2096 >> 8) & 0xff, 0x0f, 0x12, 0x00, 0x5a, 0xc7, 0x57, 0x06];
  const advBytes = new Uint8Array([...spsName, ...spsMfg]);

  const fakeLink = {
    available: true,
    device: null,
    config: {
      get: async (k) => (k === 'bindkeys' ? { 'AA:BB:CC:DD:EE:FF': '00112233445566778899aabbccddeeff' } : {}),
      device: () => ({ get: async (k) => (k === 'bindkey' ? 'ffeeddccbbaa99887766554433221100' : 'ab12') }),
    },
    devices: {
      list: async () => [{ id: 'd1', hints: { ble: '11:22:33:44:55:66' } }],
    },
    ble: async () => {
      let cb = null;
      return {
        onAdvertisement(fn) { cb = fn; },
        async scan() {
          setImmediate(() => cb && cb({ address: '11:22:33:44:55:66', data: advBytes }));
        },
        close() {},
      };
    },
  };

  function loadRel(url) {
    if (url.href === linkUrl.href) return { of: () => fakeLink };
    if (localCache.has(url.href)) return localCache.get(url.href);
    const m = { exports: {} };
    localCache.set(url.href, m.exports);
    vm.runInThisContext(`(function (require, module, exports) {${readFileSync(url, 'utf8')}\n})`, { filename: url.pathname })(
      (spec) => loadRel(new URL(spec, url)),
      m,
      m.exports,
    );
    localCache.set(url.href, m.exports);
    return m.exports;
  }

  const mcp = loadRel(mcpUrl);
  const res = await mcp.call('read_sensors', { duration_ms: 1000 }, { id: 'ble1' });
  const byId = Object.fromEntries(res.sensors.map((s) => [s.entity_id, s.state]));
  assert.equal(byId['sensor.ble_112233445566_temperature'], 20.96);
  assert.equal(byId['sensor.ble_112233445566_humidity'], 46.23);
  assert.equal(byId['sensor.ble_112233445566_battery'], 87);
});
