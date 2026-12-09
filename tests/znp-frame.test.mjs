import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const file = fileURLToPath(new URL('../libs/protocols/znp/frame.js', import.meta.url));
const module = { exports: {} };
vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
  () => {
    throw new Error('znp has no imports');
  },
  module,
  module.exports,
);
const znp = module.exports;

test('SYS_PING matches the published frame and its example reply', () => {
  assert.deepEqual(Array.from(znp.ping()), [0xfe, 0x00, 0x21, 0x01, 0x20]);
  assert.deepEqual(Array.from(znp.version()), [0xfe, 0x00, 0x21, 0x02, 0x23]);
  const reply = Uint8Array.from([0xfe, 0x02, 0x61, 0x01, 0x11, 0x00, 0x73]);
  const frames = znp.createParser().push(reply);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].command, znp.PING);
  assert.equal(znp.capabilities(frames[0].data), 0x0011);
});

test('startup uses a 16-bit delay, and a state indication names the role', () => {
  const frame = znp.startup(0);
  assert.deepEqual(Array.from(frame), [0xfe, 0x02, 0x25, 0x40, 0x00, 0x00, 0x67]);
  const parsed = znp.createParser().push(frame)[0];
  assert.equal(parsed.subsystem, znp.ZDO);
  assert.equal(parsed.command, znp.STARTUP);
  assert.equal(znp.STARTUP_STATUS[0], 'restored');
  assert.equal(znp.DEVICE_STATE[9], 'coordinator');
});

test('a version split across reads comes out, and a bad checksum is dropped', () => {
  const frame = Uint8Array.from([0xfe, 0x05, 0x61, 0x02, 0x02, 0x01, 0x03, 0x00, 0x00]);
  let fcs = 0;
  for (let i = 1; i < frame.length; i++) fcs ^= frame[i];
  const whole = Uint8Array.from([...frame, fcs]);
  const parser = znp.createParser();
  assert.equal(parser.push(whole.subarray(0, 4)).length, 0);
  const got = parser.push(whole.subarray(4));
  const info = znp.versionInfo(got[0].data);
  assert.equal(info.transport, 2);
  assert.equal(info.major, 3);
  assert.equal(info.minor, 0);
  const broken = new Uint8Array(whole);
  broken[broken.length - 1] ^= 0xff;
  assert.equal(znp.createParser().push(broken).length, 0);
});
