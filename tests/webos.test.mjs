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
const webos = load(path.join(LIBS, 'protocols/webos/protocol.js'));

test('registration keeps the sample signature, and drops it when asked', () => {
  const signed = webos.registerMessage(null, true);
  assert.equal(signed.payload.manifest.signatures[0].signatureVersion, 1);
  assert.equal(signed.payload.manifest.signatures[0].signature.endsWith('Atw=='), true);
  assert.equal(signed.payload['client-key'], undefined);
  const again = webos.registerMessage('abc', false);
  assert.equal(again.payload['client-key'], 'abc');
  assert.equal(again.payload.manifest.signatures, undefined);
  assert.equal(again.payload.manifest.permissions.includes('CONTROL_AUDIO'), true);
  assert.equal(again.payload.manifest.permissions.includes('WRITE_SETTINGS'), true);
});

test('a prompt waits, a key finishes, a blacklisted certificate is named', () => {
  assert.deepEqual(webos.registrationOf({ type: 'response', payload: { pairingType: 'PROMPT', returnValue: true } }), { prompt: true });
  assert.deepEqual(webos.registrationOf({ type: 'registered', payload: { 'client-key': 'abc' } }), { key: 'abc' });
  const blocked = webos.registrationOf({ type: 'error', error: '403 Pairing rejected: blacklisted certificate detected' });
  assert.equal(blocked.blacklist, true);
});

test('a magic packet repeats the MAC, and a connected interface is preferred', () => {
  const packet = webos.magicPacket('aa:bb:cc:dd:ee:ff');
  assert.equal(packet.length, 102);
  assert.equal(packet[0], 0xff);
  assert.equal(packet[5], 0xff);
  assert.equal(packet[6], 0xaa);
  assert.equal(packet[11], 0xff);
  assert.equal(packet[6 + 15 * 6], 0xaa);
  assert.equal(webos.macOf({
    wiredInfo: { state: 'disconnected', macAddress: '11:22:33:44:55:66' },
    wifiInfo: { state: 'connected', macAddress: 'aa:bb:cc:dd:ee:ff' },
  }), 'aa:bb:cc:dd:ee:ff');
  assert.throws(() => webos.magicPacket('nope'), /MAC/);
});

test('wake sends the packet to the broadcast address', async () => {
  const sent = [];
  const link = {
    supports: () => true,
    datagram: () => Promise.resolve({
      send: (host, port, data) => sent.push({ host, port, data }),
      close: () => sent.push('closed'),
    }),
  };
  await webos.wake(link, 'AA-BB-CC-DD-EE-FF');
  assert.equal(sent[0].host, '255.255.255.255');
  assert.equal(sent[0].port, 9);
  assert.equal(sent[0].data[6], 0xaa);
  assert.equal(sent[1], 'closed');
});

test('volume, inputs and the foreground app become one player', () => {
  assert.deepEqual(webos.volumeOf({ volume: 15, mute: true }), { level: 0.15, muted: true });
  const view = webos.blankView('Living room');
  webos.applyPayload(view, 'ssap://audio/getVolume', { volume: 40, muted: false });
  webos.applyPayload(view, 'ssap://tv/getExternalInputList', { devices: [{ id: 'HDMI_1', label: 'HDMI 1' }] });
  webos.applyPayload(view, 'ssap://com.webos.applicationManager/listLaunchPoints', { launchPoints: [{ id: 'netflix', title: 'Netflix' }] });
  webos.applyPayload(view, 'ssap://com.webos.applicationManager/getForegroundAppInfo', { appId: 'netflix' });
  const entity = webos.entityOf(view);
  assert.equal(entity.state, 'on');
  assert.equal(entity.attributes.volume_level, 0.4);
  assert.deepEqual(entity.attributes.source_list, ['HDMI 1', 'Netflix']);
  assert.equal(entity.attributes.source, 'Netflix');
  assert.equal(entity.name, 'Living room');
});

test('the prompt does not finish pairing, and the key does', async () => {
  const session = new webos.Session(null, '10.0.0.9');
  const sent = [];
  session.socket = { send: (text) => sent.push(JSON.parse(text)) };
  let prompted = 0;
  session.onPrompt = () => {
    prompted += 1;
  };
  const pending = session.register(null);
  assert.equal(sent[0].type, 'register');
  session.handle(JSON.stringify({ type: 'response', id: 'register', payload: { pairingType: 'PROMPT', returnValue: true } }));
  assert.equal(prompted, 1);
  session.handle(JSON.stringify({ type: 'registered', id: 'register', payload: { 'client-key': 'key-1' } }));
  assert.equal(await pending, 'key-1');
});

test('volume_set clamps volume_level above 1 to 100 rather than 1', async () => {
  const sent = [];
  const store = {
    handle(fn) {
      this._handler = fn;
    },
    get() {
      return null;
    },
    setDevice() {},
    add() {},
    update() {},
  };
  const hub = webos.createHub({ link: null, store, host: '10.0.0.9' });
  hub.session.socket = {
    send(text) {
      const msg = JSON.parse(text);
      sent.push(msg);
      hub.session.handle(JSON.stringify({ type: 'response', id: msg.id, payload: { returnValue: true } }));
    },
  };
  await hub.carryOut({ entityId: 'media_player.webos', service: 'volume_set', data: { volume_level: 1.2 } });
  assert.equal(sent[0].payload.volume, 100);
  await hub.carryOut({ entityId: 'media_player.webos', service: 'volume_set', data: { volume_level: -0.5 } });
  assert.equal(sent[1].payload.volume, 0);
  hub.close();
});
