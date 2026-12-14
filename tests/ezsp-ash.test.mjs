import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../libs/', import.meta.url));
function load(file) {
  const module = { exports: {} };
  vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
    () => {
      throw new Error('ash has no imports');
    },
    module,
    module.exports,
  );
  return module.exports;
}
const ash = load(path.join(LIBS, 'protocols/ezsp/ash.js'));

test('the published CRC, LFSR and RST frame', () => {
  assert.equal(ash.crc16(Uint8Array.from([0xc0])), 0x38bc);
  assert.deepEqual(
    Array.from(ash.randomize(Uint8Array.from([0, 0, 0, 0, 0]))),
    [0x42, 0x21, 0xa8, 0x54, 0x2a],
  );
  const bytes = Uint8Array.from([0x7e, 0x11, 0x01]);
  assert.deepEqual(Array.from(ash.randomize(ash.randomize(bytes))), Array.from(bytes));
  assert.deepEqual(Array.from(ash.encodeRst()), [0x1a, 0xc0, 0x38, 0xbc, 0x7e]);
});

test('the published DATA(2, 5, 0) frame carrying the version command', () => {
  const frame = ash.encodeData(Uint8Array.from([0x00, 0x00, 0x00, 0x02]), 2, 5, false);
  assert.deepEqual(Array.from(frame), [0x25, 0x42, 0x21, 0xa8, 0x56, 0xa6, 0x09, 0x7e]);
  const got = ash.createParser().push(frame)[0];
  assert.equal(got.frmNum, 2);
  assert.equal(got.ackNum, 5);
  assert.equal(got.reTx, false);
  const again = ash.createParser().push(ash.encodeData(Uint8Array.from([1]), 3, 1, true))[0];
  assert.equal(again.frmNum, 3);
  assert.equal(again.reTx, true);
});

test('a DATA frame with reserved bytes comes back, and a bad CRC is dropped', () => {
  const payload = Uint8Array.from([0x7e, 0x11, 0x00, 0x08]);
  const frame = ash.encodeData(payload, 1, 2, false);
  const parser = ash.createParser();
  assert.equal(parser.push(frame.subarray(0, 3)).length, 0);
  const got = parser.push(frame.subarray(3));
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'data');
  assert.equal(got[0].frmNum, 1);
  assert.equal(got[0].ackNum, 2);
  assert.deepEqual(Array.from(got[0].data), Array.from(payload));
  const broken = new Uint8Array(frame);
  broken[1] ^= 0xff;
  assert.equal(ash.createParser().push(broken).length, 0);
});

test('the host ACKs an in-order DATA frame and reads a version reply', () => {
  const ncp = ash.createHost();
  const host = ash.createHost();
  const reply = Uint8Array.from([0x00, 0x80, 0x00, 0x08, 0x02, 0x34, 0x12]);
  const data = ncp.data(reply);
  const events = host.push(data);
  assert.equal(events[0].ezsp.protocol, 8);
  assert.equal(events[0].ezsp.stackVersion, 0x1234);
  const ack = ash.createParser().push(events[0].reply);
  assert.equal(ack[0].type, 'ack');
  assert.equal(ack[0].ackNum, 1);
  const again = host.push(data);
  assert.equal(again[0].reply[0] !== undefined && ash.createParser().push(again[0].reply)[0].type, 'nak');
});
