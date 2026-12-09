import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const file = fileURLToPath(new URL('../libs/protocols/deconz/frame.js', import.meta.url));
const module = { exports: {} };
vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
  () => {
    throw new Error('deconz has no imports');
  },
  module,
  module.exports,
);
const deconz = module.exports;

test('a VERSION request is nine bytes before the checksum, inside SLIP', () => {
  const wire = deconz.versionRequest(1);
  assert.equal(wire[0], 0xc0);
  assert.equal(wire[wire.length - 1], 0xc0);
  const frames = deconz.createParser().push(wire);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].command, deconz.VERSION);
  assert.equal(frames[0].sequence, 1);
  assert.equal(frames[0].payload.length, 4);
});

test('device state is eight bytes and connecting asks for state 2', () => {
  const read = deconz.createParser().push(deconz.deviceState(3))[0];
  assert.equal(read.command, deconz.DEVICE_STATE);
  assert.equal(read.payload.length, 3);
  const change = deconz.createParser().push(deconz.changeNetwork(4, 2))[0];
  assert.equal(change.command, deconz.CHANGE_NETWORK);
  assert.equal(change.payload[0], 2);
  assert.equal(deconz.networkState(0x22), 'connected');
  assert.equal(deconz.networkState(1), 'joining');
});

test('a parameter read returns the id and the following bytes', () => {
  const request = deconz.createParser().push(deconz.readParameter(2, deconz.PARAM_KEY))[0];
  assert.equal(request.command, deconz.READ_PARAMETER);
  assert.equal(request.payload[2], deconz.PARAM_KEY);
  const payload = new Uint8Array(19);
  payload[0] = 17;
  payload[2] = deconz.PARAM_KEY;
  payload[3] = 0xab;
  const item = deconz.parameter(payload);
  assert.equal(item.id, deconz.PARAM_KEY);
  assert.equal(item.value.length, 16);
  assert.equal(item.value[0], 0xab);
});

test('an APS indication and a data request use the short address', () => {
  const asdu = Uint8Array.from([0x01, 2, 0x01]);
  const request = deconz.createParser().push(deconz.apsRequest(5, 0x04d2, 1, 1, 0x0006, asdu))[0];
  assert.equal(request.command, deconz.DATA_REQUEST);
  const body = request.payload.subarray(2);
  assert.equal(body[2], 0x02);
  assert.equal(body[3], 0xd2);
  assert.equal(body[4], 0x04);
  const fields = new Uint8Array(20);
  fields[0] = 18;
  fields[2] = 0x0a;
  fields[3] = 0x02;
  fields[4] = 0x00;
  fields[5] = 0x00;
  fields[6] = 1;
  fields[7] = 0x02;
  fields[8] = 0xd2;
  fields[9] = 0x04;
  fields[10] = 1;
  fields[11] = 0x04;
  fields[12] = 0x01;
  fields[13] = 0x06;
  fields[15] = 3;
  fields.set(asdu, 17);
  const message = deconz.indication(fields);
  assert.equal(message.source, 0x04d2);
  assert.equal(message.cluster, 0x0006);
  assert.equal(message.profile, 0x0104);
  assert.deepEqual(Array.from(message.asdu), Array.from(asdu));
});

test('the example firmware word is major, minor and platform', () => {
  const body = Uint8Array.from([0x0d, 1, 0, 9, 0, 0x00, 0x05, 0x33, 0x26]);
  const crc = deconz.checksum(body);
  const raw = Uint8Array.from([...body, crc & 0xff, (crc >> 8) & 0xff]);
  const stuffed = [0xc0];
  raw.forEach((byte) => {
    if (byte === 0xc0) stuffed.push(0xdb, 0xdc);
    else stuffed.push(byte);
  });
  stuffed.push(0xc0);
  const frame = deconz.createParser().push(Uint8Array.from(stuffed))[0];
  const firmware = deconz.firmware(frame.payload);
  assert.equal(firmware.major, 0x26);
  assert.equal(firmware.minor, 0x33);
  assert.equal(firmware.platform, 0x05);
  const broken = Uint8Array.from(stuffed);
  broken[3] ^= 0xff;
  assert.equal(deconz.createParser().push(broken).length, 0);
});
