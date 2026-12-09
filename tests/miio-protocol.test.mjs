// libs/protocols/miio: packets against an independent implementation on
// node:crypto, the hello, requests and retries, MIoT properties, discovery
// and the driver, against a simulated device on a fake link datagram channel.

import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const miio = requireLibrary('protocols/miio/index.js');
const entities = requireLibrary('entities/index.js');
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
// The library runs in its own vm context. deepStrictEqual rejects those
// objects when only the prototype differs, so compare a host copy.
const plain = (value) => JSON.parse(JSON.stringify(value));

const TOKEN = '00112233445566778899aabbccddeeff';
const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
const keyOf = (token) => md5(Buffer.from(token, 'hex'));
const ivOf = (token) => md5(keyOf(token), Buffer.from(token, 'hex'));

/** A packet built the way python-miio documents it, with node:crypto. */
function referencePacket(token, deviceId, stamp, json) {
  const cipher = createCipheriv('aes-128-cbc', keyOf(token), ivOf(token));
  const data = Buffer.concat([cipher.update(Buffer.from(json, 'utf8')), cipher.final()]);
  const header = Buffer.alloc(32);
  header.writeUInt16BE(0x2131, 0);
  header.writeUInt16BE(32 + data.length, 2);
  header.writeUInt32BE(0, 4);
  header.writeUInt32BE(deviceId, 8);
  header.writeUInt32BE(stamp, 12);
  Buffer.from(token, 'hex').copy(header, 16);
  const sum = md5(header, data);
  sum.copy(header, 16);
  return Buffer.concat([header, data]);
}

function referenceOpen(token, packet) {
  const decipher = createDecipheriv('aes-128-cbc', keyOf(token), ivOf(token));
  return Buffer.concat([decipher.update(packet.subarray(32)), decipher.final()]).toString('utf8');
}

/** A simulated device on UDP 54321 behind a fake link: `handler(request) → { result } | { error } | null`. */
function fakeLink(devices, { broadcast = true } = {}) {
  const sent = [];
  const listeners = { message: [], close: [] };
  const deliver = (host, bytes) =>
    setTimeout(() => listeners.message.forEach((listener) => listener({ host, port: 54321, family: 4, data: new Uint8Array(bytes).buffer })), 1);
  const channel = {
    send(host, port, data) {
      const bytes = Buffer.from(new Uint8Array(data));
      sent.push({ host, port, bytes });
      const targets = host === '255.255.255.255' ? Object.keys(devices) : [host];
      for (const target of targets) {
        const device = devices[target];
        if (!device || port !== 54321) continue;
        if (bytes.length === 32 && bytes.readUInt32BE(4) === 0xffffffff) {
          const hello = Buffer.alloc(32);
          hello.writeUInt16BE(0x2131, 0);
          hello.writeUInt16BE(32, 2);
          hello.writeUInt32BE(device.id, 8);
          hello.writeUInt32BE(device.stamp, 12);
          Buffer.from(device.exposed ? device.token : 'ff'.repeat(16), 'hex').copy(hello, 16);
          deliver(target, hello);
          continue;
        }
        if (device.silent) continue;
        let request;
        try {
          request = JSON.parse(referenceOpen(device.token, bytes));
        } catch {
          continue; // a wrong token: the device stays silent
        }
        device.requests.push(request);
        const answer = device.handler(request);
        if (!answer) continue;
        deliver(target, referencePacket(device.token, device.id, device.stamp + 5, JSON.stringify({ id: request.id, ...answer }) + '\u0000'));
      }
    },
    onMessage: (listener) => listeners.message.push(listener),
    onClose: (listener) => listeners.close.push(listener),
    close() {},
  };
  return {
    sent,
    available: true,
    has: (name) => name === 'datagram' || name === 'mdns',
    datagram: () => Promise.resolve(channel),
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast }] }),
  };
}

function simulated(handler, options = {}) {
  return { id: 0x0123abcd, stamp: 1000, token: TOKEN, requests: [], handler, ...options };
}

test('packets match the reference and decode both ways', () => {
  const keys = miio.packet.keys(TOKEN);
  const ours = Buffer.from(miio.packet.encode(keys, 0x0123abcd, 1001, { id: 7, method: 'miIO.info', params: [] }));
  const theirs = referencePacket(TOKEN, 0x0123abcd, 1001, JSON.stringify({ id: 7, method: 'miIO.info', params: [] }));
  assert.deepEqual(ours, theirs);
  const decoded = miio.packet.decode(TOKEN, new Uint8Array(theirs));
  assert.equal(decoded.header.deviceId, 0x0123abcd);
  assert.equal(decoded.header.stamp, 1001);
  assert.deepEqual(plain(miio.packet.parseJson(decoded.data)), { id: 7, method: 'miIO.info', params: [] });
  assert.throws(() => miio.packet.decode('ffeeddccbbaa99887766554433221100', new Uint8Array(theirs)), { code: 'checksum' });
});

test('the hello and its answer', () => {
  assert.equal(Buffer.from(miio.packet.hello()).toString('hex'), '21310020' + 'ff'.repeat(28));
  const answer = Buffer.alloc(32);
  answer.writeUInt16BE(0x2131, 0);
  answer.writeUInt16BE(32, 2);
  answer.writeUInt32BE(42, 8);
  answer.writeUInt32BE(77, 12);
  answer.fill(0xff, 16);
  assert.deepEqual({ ...miio.parseHello(answer.toString('hex')) }, { deviceId: 42, stamp: 77, token: null });
  Buffer.from(TOKEN, 'hex').copy(answer, 16);
  assert.equal(miio.parseHello(new Uint8Array(answer)).token, TOKEN);
});

test('parseJson repairs what firmwares write', () => {
  const bytes = (text) => new TextEncoder().encode(text);
  assert.deepEqual(plain(miio.packet.parseJson(bytes('{"id":1,"result":["ok"]}\u0000\u0000'))), { id: 1, result: ['ok'] });
  assert.deepEqual(plain(miio.packet.parseJson(bytes('{"id":1,"result":{"a":,"b":2}}'))), { id: 1, result: { a: null, b: 2 } });
  assert.deepEqual(plain(miio.packet.parseJson(bytes('{"id":1,,"result":1}'))), { id: 1, result: 1 });
  assert.throws(() => miio.packet.parseJson(bytes('nope')), { code: 'protocol' });
});

test('instance names of _miio._udp', () => {
  assert.deepEqual({ ...miio.parseInstance('zhimi-airpurifier-mb3_miio123456789') }, { model: 'zhimi.airpurifier.mb3', deviceId: 123456789 });
  assert.equal(miio.parseInstance('yeelink-light-color1_miio5').model, 'yeelink.light.color1');
  assert.equal(miio.parseInstance('my printer'), null);
});

test('a request after the hello, with the stamp moving on', async () => {
  const device = simulated(() => ({ result: { model: 'chuangmi.plug.m1', fw_ver: '1.2.4' } }));
  const link = fakeLink({ '192.168.1.20': device });
  const udp = await miio.open(link);
  assert.equal(udp.broadcast, true);
  const client = new miio.Device({ transport: udp, host: '192.168.1.20', token: TOKEN });
  const info = await client.info();
  assert.equal(info.model, 'chuangmi.plug.m1');
  assert.equal(client.deviceId, 0x0123abcd);
  assert.equal(device.requests[0].method, 'miIO.info');
  const header = link.sent[1].bytes;
  assert.ok(header.readUInt32BE(12) > 1000);
});

test('-9999 moves the id on once; a device error rejects with its code', async () => {
  let first = true;
  const device = simulated((request) => {
    if (request.method === 'get_prop' && first) {
      first = false;
      return { error: { code: -9999, message: 'user ack timeout' } };
    }
    if (request.method === 'get_prop') return { result: ['on', 41] };
    return { error: { code: -5001, message: 'invalid arg' } };
  });
  const udp = await miio.open(fakeLink({ '192.168.1.20': device }));
  const client = new miio.Device({ transport: udp, host: '192.168.1.20', token: TOKEN });
  assert.deepEqual({ ...(await client.getProp(['power', 'temperature'])) }, { power: 'on', temperature: 41 });
  assert.ok(device.requests[1].id >= device.requests[0].id + 100 || device.requests[1].id < device.requests[0].id);
  await assert.rejects(client.send('set_power', ['bogus']), { code: 'device', deviceCode: -5001 });
});

test('a wrong token ends in timeout after the retries', async () => {
  const device = simulated(() => ({ result: ['ok'] }));
  const udp = await miio.open(fakeLink({ '192.168.1.20': device }));
  const client = new miio.Device({ transport: udp, host: '192.168.1.20', token: 'ffeeddccbbaa99887766554433221100', timeout: 100, retries: 1 });
  await assert.rejects(client.send('get_prop', ['power']), { code: 'timeout' });
});

test('MIoT properties and actions', async () => {
  const state = { '2-1': true };
  const device = simulated((request) => {
    if (request.method === 'get_properties') {
      return { result: request.params.map((p) => ({ ...p, code: state[`${p.siid}-${p.piid}`] === undefined ? -4003 : 0, value: state[`${p.siid}-${p.piid}`] })) };
    }
    if (request.method === 'set_properties') {
      request.params.forEach((p) => (state[`${p.siid}-${p.piid}`] = p.value));
      return { result: request.params.map((p) => ({ did: p.did, siid: p.siid, piid: p.piid, code: 0 })) };
    }
    if (request.method === 'action') return { result: { code: 0, out: [] } };
    return null;
  });
  const udp = await miio.open(fakeLink({ '192.168.1.20': device }));
  const client = new miio.Device({ transport: udp, host: '192.168.1.20', token: TOKEN });
  const values = await client.getProperties([{ siid: 2, piid: 1, key: 'on' }, { siid: 9, piid: 9 }]);
  assert.equal(values.on, true);
  assert.equal(values['9-9'], null);
  assert.equal(values.errors['9-9'], -4003);
  await client.setProperties([{ siid: 2, piid: 1, value: false }]);
  assert.equal(state['2-1'], false);
  assert.deepEqual(plain(await client.action(3, 1, [])), []);
  assert.deepEqual(plain(device.requests.at(-1).params), { did: 'call-3-1', siid: 3, aiid: 1, in: [] });
});

test('discovery by broadcast, one entry per device', async () => {
  const link = fakeLink({ '192.168.1.20': simulated(() => null), '192.168.1.21': simulated(() => null, { id: 99, exposed: true }) });
  const udp = await miio.open(link);
  const found = await miio.discover(udp, { timeout: 1500 });
  assert.deepEqual(plain(found.map((device) => device.host).sort()), ['192.168.1.20', '192.168.1.21']);
  assert.equal(found.find((device) => device.deviceId === 99).token, TOKEN);
  assert.equal(link.sent[0].host, '255.255.255.255');
});

test('the driver: a plug as a switch with temperature, turn_off as set_power', async () => {
  const props = { power: 'on', temperature: 40 };
  const device = simulated((request) => {
    if (request.method === 'get_prop') return { result: request.params.map((name) => props[name]) };
    if (request.method === 'set_power') {
      props.power = request.params[0];
      return { result: ['ok'] };
    }
    return null;
  });
  const udp = await miio.open(fakeLink({ '192.168.1.20': device }));
  const client = new miio.Device({ transport: udp, host: '192.168.1.20', token: TOKEN });
  await client.handshake();
  const store = entities.createStore({ optimistic: true });
  const driver = miio.attach({ device: client, store, model: 'chuangmi.plug.m1', interval: 0 });
  await driver.refresh();
  const id = `switch.miio_${0x0123abcd}_outlet`;
  assert.equal(store.get(id).state, 'on');
  assert.equal(store.get(`sensor.miio_${0x0123abcd}_temperature`).state, 40);
  await store.call(id, 'turn_off', {});
  assert.equal(props.power, 'off');
  await tick(800);
  assert.equal(store.get(id).state, 'off');
  driver.close();
});

test('specs: Philips colour temperature and vacuum states', () => {
  const { models } = miio;
  assert.equal(models.cctToKelvin(1), 3003);
  assert.equal(models.cctToKelvin(100), 5714);
  assert.equal(models.kelvinToCct(3003), 1);
  assert.equal(models.kelvinToCct(5714), 100);
  assert.equal(models.VACUUM_STATES[8], 'docked');
  assert.equal(models.VACUUM_STATES[10], 'paused');
  assert.equal(models.fanPresets('rockrobo.vacuum.v1', '3.3.9_003460').Turbo, 90);
  assert.equal(models.fanPresets('rockrobo.vacuum.v1', '3.5.8_002034').Turbo, 104);
  assert.equal(miio.specOf('cuco.plug.cp1').kind, 'plug');
  assert.equal(miio.specOf('roborock.vacuum.s5').kind, 'vacuum');
  assert.equal(miio.specOf('lumi.gateway.v3').kind, 'generic');
});
