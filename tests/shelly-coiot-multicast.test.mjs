// libs/protocols/shelly: CoIoT heard on the multicast group through the link
// (datagram({ listen })), matched by the device option, merged blocks split,
// values put into the entities, and the fallbacks when listening is not possible.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const shelly = requireLibrary('protocols/shelly/index.js', { wx: {} });
const entities = requireLibrary('entities/index.js', { wx: {} });
const { coiot } = shelly;
const fixture = JSON.parse(readFileSync(new URL('./fixtures/shelly/shsw-pm.json', import.meta.url), 'utf8'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A CoAP message as a Shelly sends it: version 1, no token, option 3332 `type#id#revision`, JSON payload. */
function coap(code, messageId, device, payload) {
  const option = new TextEncoder().encode(device);
  const head = [0x50, code, messageId >> 8, messageId & 0xff];
  // Option 3332: delta 3332 = 269 + 3063 (nibble 14, two extra bytes).
  const length = option.length < 13 ? [option.length] : [13, option.length - 13];
  const optionHead = [(14 << 4) | length[0], 3063 >> 8, 3063 & 0xff, ...length.slice(1)];
  const body = new TextEncoder().encode(JSON.stringify(payload));
  return Uint8Array.from([...head, ...optionHead, ...option, 0xff, ...body]);
}

const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

/** A datagram channel of the link: `emit(event)` delivers a message, `sent` keeps what was sent. */
function fakeChannel(listen) {
  const listeners = { message: [], close: [] };
  return {
    listen,
    sent: [],
    closed: false,
    send(host, port, data) {
      if (listen) throw Object.assign(new Error('receive only'), { code: 'bad_request' });
      this.sent.push({ host, port, data });
    },
    onMessage: (fn) => listeners.message.push(fn),
    onClose: (fn) => listeners.close.push(fn),
    close() {
      this.closed = true;
      listeners.close.forEach((fn) => fn());
    },
    emit: (event) => listeners.message.forEach((fn) => fn(event)),
  };
}

/** A link with `capabilities` and what datagram({ listen }) does: 'ok', 'unsupported' or 'gateway'. */
function fakeLink({ capabilities = ['tcp', 'datagram', 'multicast'], listen = 'ok' } = {}) {
  const link = {
    available: true,
    opened: [],
    has: (channel) => channel === 'datagram' || channel === 'tcp',
    info: async () => ({ capabilities: capabilities.map((id) => ({ id })) }),
    async datagram(options) {
      if (options && options.listen !== undefined) {
        if (listen !== 'ok') throw Object.assign(new Error(listen), { code: listen });
        const channel = fakeChannel(options.listen);
        link.opened.push(channel);
        return channel;
      }
      const channel = fakeChannel(null);
      link.opened.push(channel);
      return channel;
    },
  };
  return link;
}

/** net.create's `json()` on the fixture, counting the reads of each path. */
function fakeClient(device) {
  const reads = {};
  return {
    reads,
    status: structuredClone(device.status),
    async json({ path }) {
      reads[path] = (reads[path] || 0) + 1;
      if (path === '/shelly') return device.shelly;
      if (path === '/settings') return device.settings;
      if (path === '/status') return structuredClone(this.status);
      if (path === '/cit/d') return device.citD;
      throw Object.assign(new Error('not found'), { code: 'http_404' });
    },
  };
}

test('decode reads a periodic message and its device option', () => {
  const message = coiot.decode(coap(30, 7, 'SHSW-PM#A4CF12F3D5C7#2', fixture.citS.on));
  assert.equal(message.type, 'periodic');
  assert.equal(message.messageId, 7);
  assert.deepEqual({ ...message.device }, { type: 'SHSW-PM', id: 'A4CF12F3D5C7', revision: '2' });
  assert.equal(coiot.statusValues(message.payload)[1101], 1);
});

test('decodeAll splits messages that came as one block and drops a broken tail', () => {
  const a = coap(30, 1, 'SHSW-PM#A4CF12F3D5C7#2', fixture.citS.on);
  const b = coap(30, 2, 'SHHT-1#6A3B2C#2', { G: [[0, 3101, 21.5]] });
  const broken = Uint8Array.from([0x50, 30, 0, 3, 0xff, 0x7b, 0x22]);
  const list = coiot.decodeAll(join(a, b, broken));
  assert.equal(list.length, 2);
  assert.equal(list[0].device.id, 'A4CF12F3D5C7');
  assert.equal(list[1].device.id, '6A3B2C');
  assert.deepEqual(JSON.parse(JSON.stringify(coiot.decodeAll(Uint8Array.from([1, 2, 3])))), []);
});

test('a payload with braces inside strings is not cut there', () => {
  const message = coap(69, 9, 'SHSW-1#ABCDEF#2', { blk: [{ I: 1, D: 'relay_0 }{' }], sen: [] });
  const list = coiot.decodeAll(join(message, coap(30, 10, 'SHSW-1#ABCDEF#2', { G: [] })));
  assert.equal(list.length, 2);
  assert.equal(list[0].payload.blk[0].D, 'relay_0 }{');
});

test('describe and toStatus turn values into /status members', () => {
  const sensors = coiot.describe(fixture.citD);
  assert.equal(sensors[4101].block, 'relay');
  assert.equal(sensors[3104].block, 'device');
  const patch = coiot.toStatus(sensors, coiot.statusValues(fixture.citS.on));
  assert.equal(patch.relays[0].ison, true);
  assert.equal(patch.meters[0].power, 57.3);
  assert.equal(patch.meters[0].total, 6120);
  assert.equal(patch.temperature, 43.5);
  const status = structuredClone(fixture.status);
  assert.equal(coiot.applyStatus(status, patch), true);
  assert.equal(status.relays[0].ison, true);
  assert.equal(status.relays[0].source, 'http');
  assert.equal(coiot.applyStatus(status, patch), false);
});

test('listen resolves with null without the capability, on unsupported and on gateway', async () => {
  assert.equal(await coiot.listen(fakeLink({ capabilities: ['tcp', 'datagram'] })), null);
  assert.equal(await coiot.listen(fakeLink({ listen: 'unsupported' })), null);
  assert.equal(await coiot.listen(fakeLink({ listen: 'gateway' })), null);
  const channel = await coiot.listen(fakeLink());
  assert.equal(channel.listen, '224.0.1.187:5683');
});

test('open without a device address only listens; without multicast only asks', async () => {
  const onlyGroup = await coiot.open(fakeLink(), { ask: false });
  assert.equal(onlyGroup.listening(), true);
  assert.equal(onlyGroup.request('192.168.1.40', 's'), false);
  const onlyAsk = await coiot.open(fakeLink({ listen: 'unsupported' }));
  assert.equal(onlyAsk.listening(), false);
  assert.equal(onlyAsk.request('192.168.1.40', 's'), true);
  assert.equal(await coiot.open({ available: false }), null);
});

test('messages from 0.0.0.0 reach the device of their option only', async () => {
  const link = fakeLink();
  const channel = await coiot.open(link);
  const group = link.opened.find((item) => item.listen);
  const got = [];
  channel.subscribe('192.168.1.40', 'A4:CF:12:F3:D5:C7', (message) => got.push(['pm', message.via]));
  channel.subscribe('192.168.1.41', 'C4:5B:BE:6A:3B:2C', (message) => got.push(['ht', message.via]));
  group.emit({ host: '0.0.0.0', port: 0, data: coap(30, 1, 'SHHT-1#6A3B2C#2', { G: [] }) });
  group.emit({ host: '0.0.0.0', port: 0, data: coap(30, 2, 'SHSW-1#111111#2', { G: [] }) });
  group.emit({ host: '0.0.0.0', port: 0, data: join(coap(30, 3, 'SHSW-PM#A4CF12F3D5C7#2', { G: [] }), Uint8Array.from([0x50, 1])) });
  assert.deepEqual(got, [['ht', 'multicast'], ['pm', 'multicast']]);
  channel.close();
  assert.equal(group.closed, true);
});

test('a first-generation device heard on the group updates its entities without HTTP', async () => {
  const link = fakeLink();
  const client = fakeClient(fixture);
  const store = entities.createStore({});
  const states = [];
  const device = await shelly.connect({
    client,
    store,
    link,
    host: '127.0.0.1',
    port: 18080,
    coapHost: null,
    onState: (state) => states.push({ ...state }),
  });
  await sleep(20);
  assert.equal(client.reads['/cit/d'], 1);
  const group = link.opened.find((item) => item.listen);
  assert.ok(group, 'the group is listened to without a device address');
  assert.equal(link.opened.length, 1, 'no socket for asking without coapHost');
  const reads = client.reads['/status'];
  group.emit({ host: '0.0.0.0', port: 0, data: coap(30, 1, 'SHSW-PM#A4CF12F3D5C7#2', fixture.citS.on) });
  assert.equal(store.get('switch.shelly_a4cf12f3d5c7_relay_0').state, 'on');
  assert.equal(store.get('sensor.shelly_a4cf12f3d5c7_meter_0_power').state, 57.3);
  assert.equal(device.state.transport, 'multicast');
  await sleep(300);
  assert.equal(client.reads['/status'], reads, 'the first status is not followed by a read');
  // cfgChanged has no /status member: a change of it reads /status.
  group.emit({ host: '0.0.0.0', port: 0, data: coap(30, 2, 'SHSW-PM#A4CF12F3D5C7#2', fixture.citS.config) });
  await sleep(300);
  assert.equal(client.reads['/status'], reads + 1);
  device.close();
  assert.equal(group.closed, true);
});

test('without multicast the device asks /cit/s over the datagram socket', async () => {
  const link = fakeLink({ listen: 'unsupported' });
  const client = fakeClient(fixture);
  const store = entities.createStore({});
  const device = await shelly.connect({ client, store, link, host: '127.0.0.1', port: 18080, coapHost: '192.168.1.40' });
  const socket = link.opened.find((item) => !item.listen);
  assert.ok(socket.sent.some((item) => item.host === '192.168.1.40' && item.port === 5683));
  socket.emit({ host: '192.168.1.40', port: 5683, data: coap(69, 1, 'SHSW-PM#A4CF12F3D5C7#2', fixture.citS.on) });
  assert.equal(device.state.transport, 'coiot');
  device.close();
});

test('RPC Digest recomputes HA1 when challenge updates realm and bounds stale retries', async () => {
  const rpc = requireLibrary('protocols/shelly/rpc.js', { wx: {}, crypto: globalThis.crypto });
  const digest = new rpc.Digest('', 'admin', 'secret');
  digest.challenge({ realm: 'shellyplus1-1234', nonce: 'n1', nc: 1, algorithm: 'SHA-256' });
  const expectedHa1 = rpc.sha256Hex('admin:shellyplus1-1234:secret');
  assert.equal(digest.ha1, expectedHa1);

  let sentCount = 0;
  const handlers = {};
  const fakeClient = {
    webSocket() {
      return {
        onOpen(fn) {
          handlers.open = fn;
          setTimeout(fn, 0);
        },
        onMessage(fn) {
          handlers.message = fn;
        },
        onError() {},
        onClose(fn) {
          handlers.close = fn;
        },
        send(raw) {
          sentCount++;
          const req = JSON.parse(raw);
          setTimeout(() => {
            handlers.message({
              data: JSON.stringify({
                id: req.id,
                error: {
                  code: 401,
                  message: JSON.stringify({ realm: 'shellyplus1-1234', nonce: 'n' + sentCount, nc: 1, algorithm: 'SHA-256', stale: true }),
                },
              }),
            });
          }, 0);
        },
        close() {},
      };
    },
  };
  const client = new rpc.RpcClient({ client: fakeClient, host: '127.0.0.1', password: 'secret' });
  await client.open();
  await assert.rejects(() => client.call('Shelly.GetStatus'), { code: 'unauthorized' });
  assert.equal(sentCount, 3);
  client.close();
});
