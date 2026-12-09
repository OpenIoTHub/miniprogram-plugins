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
const zcl = load(path.join(LIBS, 'protocols/ezsp/zcl.js'));
const zdo = load(path.join(LIBS, 'protocols/ezsp/zdo.js'));
const ezsp = load(path.join(LIBS, 'protocols/ezsp/ezsp.js'));
const devices = load(path.join(LIBS, 'protocols/ezsp/devices.js'));

test('an on command and a temperature report', () => {
  const on = zcl.onOff(zcl.ON, 4);
  assert.deepEqual(Array.from(on), [0x01, 4, 0x01]);
  const report = zcl.decode(Uint8Array.from([0x08, 7, 0x0a, 0x00, 0x00, 0x29, 0xe8, 0x03]));
  const values = zcl.reports(report);
  assert.equal(values.length, 1);
  assert.equal(values[0].id, 0);
  assert.equal(values[0].value, 1000);
});

test('a device announce carries the network address and the EUI-64', () => {
  const announced = zdo.deviceAnnounce(Uint8Array.from([1, 0xd2, 0x04, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x11, 0x22, 0x33, 6]));
  assert.equal(announced.nwk, 0x04d2);
  assert.equal(announced.eui, '332211eeddccbbaa');
  assert.equal(announced.capability, 6);
});

test('an incoming message yields the APS cluster and the ZCL payload', () => {
  const params = new Uint8Array(31 + 3);
  params[0] = 0;
  params[1] = 0x04;
  params[2] = 0x01;
  params[3] = 0x06;
  params[4] = 0x00;
  params[5] = 1;
  params[6] = 1;
  params[12] = 0xd2;
  params[13] = 0x04;
  params[24] = 80;
  params[25] = 0xfb;
  params[30] = 3;
  params.set([0x01, 9, 0x02], 31);
  const message = ezsp.incomingMessage(params);
  assert.equal(message.profileId, 0x0104);
  assert.equal(message.clusterId, zcl.ON_OFF);
  assert.equal(message.sender, 0x04d2);
  assert.equal(message.rssi, -5);
  assert.equal(zcl.decode(message.message).command, zcl.TOGGLE);
  const sent = ezsp.sendUnicast(0x04d2, ezsp.HA_PROFILE, zcl.ON_OFF, 1, 1, 3, zcl.onOff(zcl.TOGGLE, 3), 1);
  assert.equal(sent[0], 0);
  assert.equal(sent[1], 0xd2);
  assert.equal(sent[2], 0x04);
  assert.equal(sent[16], 3);
  assert.equal(sent[19], zcl.TOGGLE);
});

test('a read response becomes a light and a temperature', () => {
  const frame = zcl.decode(Uint8Array.from([0x08, 1, 0x01, 0x00, 0x00, 0x00, 0x20, 127, 0x01, 0x00, 0x86]));
  const items = zcl.readResponse(frame);
  assert.equal(items.length, 1);
  assert.equal(items[0].value, 127);
  const device = devices.blank('332211eeddccbbaa', 0x04d2);
  devices.apply(device, zcl.LEVEL, items);
  devices.apply(device, zcl.TEMPERATURE, [{ id: 0, type: 0x29, value: 2150 }]);
  const entities = devices.entitiesOf(device);
  assert.equal(entities[0].entityId, 'light.zb_332211eeddccbbaa');
  assert.equal(entities[0].attributes.brightness, Math.round((127 * 255) / 254));
  assert.equal(entities[1].state, 21.5);
  assert.equal(entities[1].attributes.unit_of_measurement, '°C');
});
