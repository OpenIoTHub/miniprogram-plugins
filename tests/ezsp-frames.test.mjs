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
const ezsp = load(path.join(LIBS, 'protocols/ezsp/ezsp.js'));

test('an extended permit-joining command and its status', () => {
  const frame = ezsp.encodeExtended(1, ezsp.PERMIT_JOINING, ezsp.permitJoining(0xff));
  assert.deepEqual(Array.from(frame), [1, 0, 1, 0x22, 0x00, 0xff]);
  const reply = ezsp.decodeExtended(Uint8Array.from([1, 0x80, 1, 0x22, 0x00, 0, 0, 0, 0]));
  assert.equal(reply.frameId, 0x0022);
  assert.equal(reply.response, true);
  assert.equal(ezsp.statusOf(reply.params), 0);
});

test('network parameters place the channel, pan and mask', () => {
  const params = ezsp.networkParameters({
    extendedPanId: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
    panId: 0x1234,
    channel: 15,
    txPower: 8,
  });
  assert.equal(params.length, 20);
  assert.equal(params[8], 0x34);
  assert.equal(params[9], 0x12);
  assert.equal(params[11], 15);
  assert.equal(params[16], 0x00);
  assert.equal(params[17], 0x80);
  assert.deepEqual(Array.from(ezsp.networkInit()), [0, 0]);
});

test('after the version reply, commands use the extended header', () => {
  const ncp = ezsp.createController();
  const host = ezsp.createController();
  const version = ncp.host.data(Uint8Array.from([0x00, 0x80, 0x00, 0x08, 0x02, 0x34, 0x12]));
  const seen = host.push(version);
  assert.equal(seen[0].version.protocol, 8);
  assert.equal(host.extended, true);
  const ask = host.command(ezsp.NETWORK_STATE);
  const ash = load(path.join(LIBS, 'protocols/ezsp/ash.js'));
  const frames = ash.createParser().push(ask);
  const header = ezsp.decodeExtended(frames[0].data);
  assert.equal(header.frameId, ezsp.NETWORK_STATE);
  assert.equal(header.params.length, 0);
  assert.equal(ezsp.NETWORK[2], 'joined');
});
