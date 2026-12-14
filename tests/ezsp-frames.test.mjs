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

test('a LAN coordinator uses 6638 unless the service advertises another port', () => {
  assert.equal(ezsp.socketPort(undefined), 6638);
  assert.equal(ezsp.socketPort(80), 6638);
  assert.equal(ezsp.socketPort(443), 6638);
  assert.equal(ezsp.socketPort(7638), 7638);
});

test('the exported network key and the network parameters', () => {
  const context = ezsp.exportNetworkKey();
  assert.equal(context.length, 18);
  assert.equal(context[0], ezsp.KEY_NETWORK);
  assert.equal(context[1], 0);
  const key = new Uint8Array(20);
  key.set([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x01], 4);
  assert.equal(ezsp.keyOf(key).status, 0);
  assert.equal(ezsp.keyOf(key).key, '112233445566778899aabbccddeeff01');
  const params = new Uint8Array(25);
  params[4] = 1;
  params.set([8, 7, 6, 5, 4, 3, 2, 1], 5);
  params[13] = 0x34;
  params[14] = 0x12;
  params[16] = 15;
  const network = ezsp.networkOf(params);
  assert.equal(network.panId, 0x1234);
  assert.equal(network.channel, 15);
  assert.equal(network.extendedPanId, '0807060504030201');
  const info = new Uint8Array(12);
  info[4] = 1;
  info[6] = 3;
  info[8] = 0x78;
  info[9] = 0x56;
  assert.equal(ezsp.networkKeyInfo(info).sequence, 3);
  assert.equal(ezsp.networkKeyInfo(info).frameCounter, 0x5678);
});

test('a newer NCP is asked again in the extended format; an older one is reported unsupported', () => {
  const ash = load(path.join(LIBS, 'protocols/ezsp/ash.js'));
  const ncp = ash.createHost();
  const host = ezsp.createController();
  const asked = ash.createParser().push(host.version())[0];
  assert.equal(asked.data[3], ezsp.PROTOCOL);
  const first = host.push(ncp.data(Uint8Array.from([0x00, 0x80, 0x00, 16, 0x02, 0x34, 0x12])));
  assert.equal(first[0].version, undefined);
  const again = ezsp.decodeExtended(ash.createParser().push(first[0].send)[0].data);
  assert.equal(again.frameId, ezsp.VERSION);
  assert.deepEqual(Array.from(again.params), [16]);
  const settled = host.push(ncp.data(Uint8Array.from([again.sequence, 0x80, 0x01, 0x00, 0x00, 16, 0x02, 0x34, 0x12])));
  assert.equal(settled[0].version.protocol, 16);
  assert.equal(settled[0].version.supported, true);
  assert.ok(!settled[0].ezsp);

  const old = ezsp.createController();
  old.version();
  const seen = old.push(ash.createHost().data(Uint8Array.from([0x00, 0x80, 0x00, 13, 0x02, 0x00, 0x07])));
  assert.equal(seen[0].version.protocol, 13);
  assert.equal(seen[0].version.supported, false);
  assert.equal(seen[0].send, undefined);
});

test('incomingMessageHandler of EZSP 14: sender, LQI and RSSI from the packet info', () => {
  const params = new Uint8Array(31 + 3);
  params[0] = 0;
  params[1] = 0x04;
  params[2] = 0x01;
  params[3] = 0x02;
  params[4] = 0x04;
  params[5] = 1;
  params[6] = 1;
  params[12] = 0x34;
  params[13] = 0x12;
  params[24] = 200;
  params[25] = 0xc4;
  params[30] = 3;
  params.set([0x18, 0x01, 0x0a], 31);
  const message = ezsp.incomingMessage(params);
  assert.equal(message.profileId, ezsp.HA_PROFILE);
  assert.equal(message.clusterId, 0x0402);
  assert.equal(message.sender, 0x1234);
  assert.equal(message.lqi, 200);
  assert.equal(message.rssi, -60);
  assert.deepEqual(Array.from(message.message), [0x18, 0x01, 0x0a]);
  assert.equal(ezsp.incomingMessage(params.subarray(0, 33)), null);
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
