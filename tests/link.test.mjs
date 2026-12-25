// The link client (sdk/link.js) inside a fake mini program container: CONNECT
// to a TCP echo server, datagram frames bridged to a UDP echo server, mDNS,
// the gateway, the configuration and the device records. Each case runs twice:
// against a link written from docs/STANDARD.md 4.4 here, and against the
// development link of `npm run dev` (tools/lib/dev-link.mjs), so the two
// cannot drift apart without a failing test.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createSocket } from 'node:dgram';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';

import { DevLink, InternetBackend, LanBackend } from '../tools/lib/dev-link.mjs';
import { DevAccountStore } from '../tools/lib/dev-link-store.mjs';

const SOURCE = readFileSync(new URL('../sdk/link.js', import.meta.url), 'utf8');
const TOKEN = 'secret-token';

const plain = (value) => JSON.parse(JSON.stringify(value));

/** A wx TCPSocket on node:net with the events of the container. */
function netSocket() {
  const listeners = { connect: [], message: [], error: [], close: [] };
  const emit = (name, value) => listeners[name].forEach((listener) => listener(value));
  let connection = null;
  return {
    onConnect: (listener) => listeners.connect.push(listener),
    onMessage: (listener) => listeners.message.push(listener),
    onError: (listener) => listeners.error.push(listener),
    onClose: (listener) => listeners.close.push(listener),
    connect(target) {
      connection = createConnection(target.port, target.address, () => emit('connect', {}));
      connection.on('data', (data) => {
        emit('message', { message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) });
      });
      connection.on('error', (error) => emit('error', { errMsg: error.message }));
      connection.on('close', () => emit('close', {}));
    },
    write(data) {
      connection.write(Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)));
    },
    close() {
      connection?.destroy();
    },
  };
}

function load(customWx) {
  const module = { exports: {} };
  const wx = customWx ?? { createTCPSocket: () => netSocket() };
  vm.runInNewContext(
    SOURCE,
    { module, exports: module.exports, wx, Promise, console, setTimeout, clearTimeout },
    { filename: 'link.js' },
  );
  return module.exports;
}

function reply(socket, status, body) {
  const text = body === undefined ? '' : JSON.stringify(body);
  socket.end(
    `HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\n` +
      `Connection: close\r\n\r\n${text}`,
  );
}

/**
 * A link service following the standard, with the channels of `network`;
 * through gateway gw-1, or on the cloud route when `cloud`.
 */
async function fakeLink(t, network, { cloud = false } = {}) {
  const config = new Map();
  const devices = new Map();
  const authorizations = new Map();
  const seen = [];
  const bodies = [];
  const opened = [];
  const gateway = cloud ? '' : 'gw-1';
  const via = cloud ? 'cloud' : 'local';
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    const onData = (data) => {
      buffer = Buffer.concat([buffer, data]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.off('data', onData);
      const [line, ...lines] = buffer.subarray(0, end).toString().split('\r\n');
      const headers = Object.fromEntries(
        lines.map((header) => [header.slice(0, header.indexOf(':')).toLowerCase(), header.slice(header.indexOf(':') + 1).trim()]),
      );
      handle(socket, line.split(' '), headers, buffer.subarray(end + 4));
    };
    socket.on('data', onData);
    socket.on('error', () => {});
  });

  function handle(socket, [method, target], headers, rest) {
    seen.push(`${method} ${target}`);
    const auth = headers.authorization ?? headers['proxy-authorization'];
    if (auth !== `Bearer ${TOKEN}`) return reply(socket, 401, { error: 'bad token' });
    if (method === 'CONNECT') {
      if (!network.includes('tcp')) return reply(socket, 403, { error: 'tcp is not declared' });
      const colon = target.lastIndexOf(':');
      const remote = createConnection(Number(target.slice(colon + 1)), target.slice(0, colon).replace(/^\[|\]$/g, ''));
      remote.on('error', () => reply(socket, 502, { error: 'refused' }));
      remote.on('connect', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) remote.write(rest);
        socket.pipe(remote).pipe(socket);
      });
      return;
    }
    const url = new URL(target, 'http://link');
    if (url.pathname === '/v1/datagram') {
      if (!network.includes('datagram')) return reply(socket, 403, { error: 'datagram is not declared' });
      const udp = createSocket('udp4');
      udp.bind(0, '127.0.0.1', () => {
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: oih-datagram\r\nConnection: Upgrade\r\n\r\n');
      });
      udp.on('message', (message, from) => {
        const frame = Buffer.alloc(2 + 7 + message.length);
        frame.writeUInt16BE(7 + message.length, 0);
        frame[2] = 4;
        from.address.split('.').forEach((part, i) => (frame[3 + i] = Number(part)));
        frame.writeUInt16BE(from.port, 7);
        message.copy(frame, 9);
        socket.write(frame);
      });
      let frames = Buffer.from(rest);
      socket.on('data', (data) => {
        frames = Buffer.concat([frames, data]);
        while (frames.length >= 2 && frames.length >= 2 + frames.readUInt16BE(0)) {
          const body = frames.subarray(2, 2 + frames.readUInt16BE(0));
          frames = frames.subarray(2 + body.length);
          if (body[0] !== 4) continue;
          udp.send(body.subarray(7), body.readUInt16BE(5), [...body.subarray(1, 5)].join('.'));
        }
      });
      socket.on('close', () => udp.close());
      return;
    }
    const body = () => JSON.parse(rest.toString() || 'null');
    if (rest.length) bodies.push(`${method} ${url.pathname} ${rest.toString()}`);
    if (url.pathname === '/v1/devices') {
      if (method === 'GET') return reply(socket, 200, { devices: [...devices.values()] });
      if (method !== 'POST') return reply(socket, 405, { error: 'method not allowed' });
      const { name, room = '', hints = {} } = body() ?? {};
      if (typeof name !== 'string' || name.trim() === '') return reply(socket, 400, { error: '"name" must be a string' });
      if ([...name.trim()].length > 64) return reply(socket, 413, { error: 'a device name has at most 64 characters' });
      const record = {
        v: 1,
        updated: Date.now(),
        id: randomBytes(16).toString('hex'),
        plugin: 'com.example.lamp',
        name: name.trim(),
        gateway,
        room,
        hints,
        ...(cloud ? { via: 'cloud' } : {}),
      };
      devices.set(record.id, record);
      return reply(socket, 200, { device: record });
    }
    if (url.pathname.startsWith('/v1/devices/')) {
      const id = decodeURIComponent(url.pathname.slice('/v1/devices/'.length));
      const record = devices.get(id);
      if (!record) return reply(socket, 404, { error: 'no such device' });
      if (method === 'GET') return reply(socket, 200, { device: record });
      if (method === 'PUT') {
        const patch = body();
        for (const member of ['name', 'room', 'hints']) {
          if (patch[member] !== undefined) record[member] = patch[member];
        }
        record.updated += 1;
        return reply(socket, 200, { device: record });
      }
      if (method === 'DELETE') {
        devices.delete(id);
        for (const key of [...config.keys()]) if (key.startsWith(`${id}/`)) config.delete(key);
        return reply(socket, 200, {});
      }
    }
    if (url.pathname === '/v1/gateway') {
      return reply(socket, 200, { gateway, lan: false, via, network, capabilities: [{ id: 'datagram', broadcast: true }] });
    }
    if (url.pathname === '/v1/authorize' && method === 'POST') {
      const { url: page, redirect } = body() ?? {};
      if (typeof page !== 'string' || !page.startsWith('https://')) return reply(socket, 400, { error: '"url" must be https' });
      for (const earlier of authorizations.values()) earlier.finish(null);
      const id = randomBytes(16).toString('hex');
      const item = { result: undefined, waiting: [], server: null };
      item.finish = (result) => {
        if (item.result !== undefined) return;
        item.result = result;
        item.server?.close();
        item.waiting.splice(0).forEach((wake) => wake());
      };
      authorizations.set(id, item);
      opened.push(page);
      if (!redirect) {
        item.finish(null);
        return reply(socket, 200, { id, listening: false });
      }
      const back = new URL(redirect);
      const server = createHttpServer((request, response) => {
        const at = new URL(request.url, redirect);
        if (at.pathname !== back.pathname) return response.writeHead(404).end();
        response.end('done', () => item.finish(`${back.origin}${at.pathname}${at.search}`));
      });
      server.once('error', () => {
        item.finish(null);
        reply(socket, 200, { id, listening: false });
      });
      server.listen(Number(back.port), back.hostname, () => {
        item.server = server;
        reply(socket, 200, { id, listening: true });
      });
      return;
    }
    if (url.pathname.startsWith('/v1/authorize/')) {
      const id = url.pathname.slice('/v1/authorize/'.length);
      const item = authorizations.get(id);
      if (!item) return reply(socket, 404, { error: 'no such authorization' });
      if (method === 'DELETE') {
        authorizations.delete(id);
        item.finish(null);
        return reply(socket, 200, {});
      }
      const answer = () => {
        if (item.result === undefined) return reply(socket, 200, { state: 'waiting' });
        authorizations.delete(id);
        reply(socket, 200, item.result === null ? { state: 'expired' } : { state: 'done', url: item.result });
      };
      if (item.result !== undefined) return answer();
      const timer = setTimeout(answer, 200);
      item.waiting.push(() => {
        clearTimeout(timer);
        answer();
      });
      return;
    }
    if (url.pathname === '/v1/mdns') {
      if (!network.includes('mdns')) return reply(socket, 403, { error: 'mdns is not declared' });
      const { type, timeout } = body();
      return reply(socket, 200, { services: [{ name: 'lamp', type, port: 6053, timeout }] });
    }
    if (url.pathname.startsWith('/v1/config')) {
      const scope = url.searchParams.get('device') ?? '';
      const name = decodeURIComponent(url.pathname.slice('/v1/config/'.length));
      const key = `${scope}/${name}`;
      if (url.pathname === '/v1/config') {
        const values = {};
        for (const [stored, value] of config) {
          if (stored.startsWith(`${scope}/`)) values[stored.slice(scope.length + 1)] = value;
        }
        return reply(socket, 200, { values });
      }
      if (method === 'GET') {
        return config.has(key) ? reply(socket, 200, { value: config.get(key) }) : reply(socket, 404, { error: 'no such config key' });
      }
      if (method === 'PUT') {
        config.set(key, body().value);
        return reply(socket, 204);
      }
      if (method === 'DELETE') {
        config.delete(key);
        return reply(socket, 204);
      }
    }
    reply(socket, 404, { error: 'no such link resource' });
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    for (const item of authorizations.values()) item.finish(null);
  });
  const link = {
    url: `http://127.0.0.1:${server.address().port}`,
    token: TOKEN,
    gateway,
    lan: false,
    via,
    network,
    features: ['link-authorize', 'link-cloud'],
  };
  return {
    context: (device) => ({ link: device === undefined ? link : { ...link, device } }),
    seen,
    gateway,
    info: { gateway, lan: false, via, network, capabilities: [{ id: 'datagram', broadcast: true }] },
    bodies,
    opened,
  };
}

/**
 * The development link with an account file of its own, a fixed mDNS answer
 * and a browser that only notes what it opened; on the cloud route when `cloud`.
 */
async function devLink(t, network, { cloud = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'oih-link-'));
  const seen = [];
  const opened = [];
  const backend = cloud
    ? new InternetBackend()
    : new LanBackend({ mdns: async (type, timeout) => [{ name: 'lamp', type, port: 6053, timeout }] });
  const link = await DevLink.start({
    pluginId: 'com.example.lamp',
    network,
    store: new DevAccountStore(join(dir, 'account.json')),
    backend,
    onRequest: (line) => seen.push(line.slice(0, line.lastIndexOf(' '))),
    openBrowser: async (url) => {
      opened.push(String(url));
      return true;
    },
    authorizePollWaitMs: 200,
  });
  t.after(async () => {
    await link.close();
    await rm(dir, { recursive: true, force: true });
  });
  const { gateway, lan, via, features } = link.launchContext();
  return {
    context: (device) => ({ link: device === undefined ? link.launchContext() : link.launchContext({ device }) }),
    seen,
    gateway: '',
    info: { gateway, lan, via, network, features, capabilities: await backend.capabilities() },
    bodies: null,
    opened,
  };
}

const LINKS = [
  ['standard link', fakeLink],
  ['dev link', devLink],
];

async function echoServer(t) {
  const server = createServer((socket) => socket.pipe(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

/** A port of 127.0.0.1 that nothing listens on right now. */
async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('without a link member, or with a malformed one, nothing is available', async () => {
  const link = load();
  for (const context of [{}, { link: { url: 'http://192.168.1.2:80', token: 'x' } }, { link: { url: 'http://127.0.0.1:1' } }]) {
    const missing = link.of(context);
    assert.equal(missing.available, false);
    assert.equal(missing.device, '');
    assert.throws(() => missing.tcp('10.0.0.5', 80), { code: 'unsupported' });
    await assert.rejects(missing.datagram(), { code: 'unsupported' });
    await assert.rejects(missing.config.get('scene'), { code: 'unsupported' });
    await assert.rejects(missing.devices.list(), { code: 'unsupported' });
  }
});

for (const [name, start] of LINKS) {
  test(`${name}: tcp: CONNECT through the link, then the bytes of the device both ways`, async (t) => {
    const { context, seen } = await start(t, ['tcp']);
    const port = await echoServer(t);
    const link = load().of(context());
    assert.ok(link.available);
    assert.ok(link.has('tcp'));
    assert.ok(!link.has('datagram'));

    const socket = link.tcp('127.0.0.1', port);
    socket.write('early ');
    const received = [];
    const echoed = new Promise((resolve) => {
      socket.onMessage(({ message }) => {
        received.push(Buffer.from(message).toString());
        if (received.join('') === 'early hello') resolve();
      });
    });
    await new Promise((resolve) => socket.onConnect(resolve));
    socket.write('hello');
    await echoed;
    socket.close();
    assert.deepEqual(seen, [`CONNECT 127.0.0.1:${port}`]);
  });

  test(`${name}: tcp: a channel that is not declared is refused before and by the link`, async (t) => {
    const { context } = await start(t, ['datagram']);
    const link = load().of(context());
    assert.throws(() => link.tcp('127.0.0.1', 80), { code: 'forbidden' });

    const lying = load().of({ link: { ...context().link, network: ['tcp'] } });
    const socket = lying.tcp('127.0.0.1', 80);
    const error = await new Promise((resolve) => socket.onError(resolve));
    assert.equal(error.code, 'forbidden');
    assert.match(error.errMsg, /tcp/);
  });

  test(`${name}: datagram: frames to a UDP device and its answers with the source`, async (t) => {
    const { context } = await start(t, ['datagram']);
    const device = createSocket('udp4');
    device.on('message', (message, from) => device.send(Buffer.concat([Buffer.from('re:'), message]), from.port, from.address));
    device.bind(0, '127.0.0.1');
    await once(device, 'listening');
    t.after(() => device.close());

    const channel = await load().of(context()).datagram();
    const answer = new Promise((resolve) => channel.onMessage(resolve));
    channel.send('127.0.0.1', device.address().port, 'ping');
    const message = plain({ ...(await answer), data: Buffer.from((await answer).data).toString() });
    assert.deepEqual(message, { family: 4, host: '127.0.0.1', port: device.address().port, data: 're:ping' });

    assert.throws(() => channel.send('lamp.local', 80, 'x'), { code: 'bad_request' });
    const closed = new Promise((resolve) => channel.onClose(resolve));
    channel.close();
    await closed;
  });

  test(`${name}: mdns, gateway and config`, async (t) => {
    const { context, info } = await start(t, ['mdns']);
    const link = load().of(context());

    assert.deepEqual(plain(await link.mdns('_esphomelib._tcp', { timeout: 1500 })), [
      { name: 'lamp', type: '_esphomelib._tcp', port: 6053, timeout: 1500 },
    ]);
    assert.deepEqual(plain(await link.info()), info);

    assert.equal(await link.config.get('identity'), null);
    await link.config.set('identity', { key: '中文 ✓' });
    await link.config.device('lamp-1').set('psk', 'abc');
    assert.deepEqual(plain(await link.config.get('identity')), { key: '中文 ✓' });
    assert.deepEqual(plain(await link.config.all()), { identity: { key: '中文 ✓' } });
    assert.deepEqual(plain(await link.config.device('lamp-1').all()), { psk: 'abc' });
    await link.config.remove('identity');
    assert.equal(await link.config.get('identity'), null);
    assert.deepEqual(plain(await link.config.all()), {});
    assert.deepEqual(plain(await link.config.device('lamp-1').all()), { psk: 'abc' });
    assert.throws(() => link.config.device('a b'), { code: 'bad_request' });

    await assert.rejects(load().of({ link: { ...context().link, token: 'wrong' } }).info(), { code: 'unauthorized' });
  });

  test(`${name}: devices: the records of this mini program, and the one the launch was opened from`, async (t) => {
    const { context, gateway, bodies } = await start(t, []);
    assert.equal(load().of(context()).device, '');
    const link = load().of(context('opened-1'));
    assert.equal(link.device, 'opened-1');

    const hints = { mdnsType: '_esphomelib._tcp', instance: 'living-light', host: '192.168.1.20', port: 6053 };
    const added = plain(await link.devices.add({ name: '客厅灯', hints }));
    assert.match(added.id, /^[0-9a-f]{32}$/);
    assert.equal(added.plugin, 'com.example.lamp');
    assert.equal(added.gateway, gateway);
    assert.equal(added.room, '');
    assert.deepEqual(added.hints, hints);
    assert.deepEqual(plain(await link.devices.list()), [added]);
    assert.deepEqual(plain(await link.devices.get(added.id)), added);
    assert.equal(await link.devices.get('missing'), null);

    const moved = plain(await link.devices.update(added.id, { room: '客厅' }));
    assert.equal(moved.room, '客厅');
    assert.equal(moved.name, '客厅灯');
    assert.deepEqual(moved.hints, hints);
    assert.ok(moved.updated > added.updated);
    if (bodies) assert.equal(bodies.at(-1), 'PUT /v1/devices/' + added.id + ' {"room":"客厅"}');

    await link.config.device(added.id).set('psk', 'abc');
    await link.config.set('identity', 'keep');
    assert.equal(await link.devices.remove(added.id), undefined);
    assert.deepEqual(plain(await link.devices.list()), []);
    assert.deepEqual(plain(await link.config.device(added.id).all()), {});
    assert.deepEqual(plain(await link.config.all()), { identity: 'keep' });
    await assert.rejects(link.devices.update(added.id, { name: 'x' }), { code: 'not_found' });
    await assert.rejects(link.devices.remove(added.id), { code: 'not_found' });

    await assert.rejects(link.devices.add({ name: 'x'.repeat(65) }), { code: 'too_large' });
    await assert.rejects(link.devices.add({}), { code: 'bad_request' });
    await assert.rejects(link.devices.add({ name: 'x', hints: [] }), { code: 'bad_request' });
    await assert.rejects(link.devices.update(added.id, null), { code: 'bad_request' });
    await assert.rejects(link.devices.get('a b'), { code: 'bad_request' });
    await assert.rejects(link.devices.remove(''), { code: 'bad_request' });
  });

  test(`${name}: via: records of the local route have none, those of the cloud route are cloud ones`, async (t) => {
    const local = load().of((await start(t, [])).context());
    assert.equal(local.via, 'local');
    assert.equal((await local.info()).via, 'local');
    assert.equal('via' in plain(await local.devices.add({ name: 'Lamp' })), false);

    const cloud = load().of((await start(t, ['tcp'], { cloud: true })).context());
    assert.equal(cloud.via, 'cloud');
    assert.equal(cloud.gateway, '');
    assert.ok(cloud.supports('cloud'));
    assert.ok(cloud.supports('link-authorize'));
    assert.equal((await cloud.info()).via, 'cloud');
    const added = plain(await cloud.devices.add({ name: '云端插座', hints: { deviceId: 'plug-1' } }));
    assert.equal(added.via, 'cloud');
    assert.equal(added.gateway, '');
    assert.equal(plain(await cloud.devices.update(added.id, { room: '客厅' })).via, 'cloud');
  });

  test(`${name}: authorize: the browser comes back to the loopback redirect, or the login ends empty`, async (t) => {
    const { context, opened } = await start(t, []);
    const link = load().of(context());
    const port = await freePort();
    const url = 'https://auth.example.com/authorize?state=s1';
    const login = await link.authorize({ url, redirect: `http://127.0.0.1:${port}/cb` });
    assert.match(login.id, /^[0-9a-f]{32}$/);
    assert.equal(login.listening, true);
    assert.deepEqual(opened, [url]);
    const result = login.wait();
    assert.equal(login.wait(), result, 'wait() always gives the same promise');
    assert.equal((await fetch(`http://127.0.0.1:${port}/cb?code=abc&state=s1`)).status, 200);
    assert.equal(await result, `http://127.0.0.1:${port}/cb?code=abc&state=s1`);

    const pasteOnly = await link.authorize({ url: 'https://auth.example.com/authorize' });
    assert.equal(pasteOnly.listening, false);
    assert.equal(await pasteOnly.wait(), null);

    const cancelled = await link.authorize({ url, redirect: `http://127.0.0.1:${await freePort()}/cb` });
    const waiting = cancelled.wait();
    await cancelled.cancel();
    assert.equal(await waiting, null);

    await assert.rejects(link.authorize({}), { code: 'bad_request' });
    await assert.rejects(link.authorize({ url, timeout: '1' }), { code: 'bad_request' });
    await assert.rejects(link.authorize({ url: 'http://auth.example.com/' }), { code: 'bad_request' });
    const older = load().of({ link: { ...context().link, features: [] } });
    await assert.rejects(older.authorize({ url }), { code: 'unsupported' });
  });
}

test('IPv6 addresses are parsed and printed in the short form', () => {
  const link = load();
  const loopback = link.parseIPv6('::1');
  assert.equal(loopback.length, 16);
  assert.equal(link.formatIPv6(loopback), '::1');
  assert.equal(link.formatIPv6(link.parseIPv6('fe80:0:0:0:1:0:0:2%en0')), 'fe80::1:0:0:2');
  assert.equal(link.formatIPv6(link.parseIPv6('::ffff:192.168.1.2')), '::ffff:c0a8:102');
  assert.equal(link.parseIPv6('1::2::3'), null);
  assert.equal(link.parseIPv6('1:2:3'), null);
});

test('closing link.tcp synchronously cancels the deferred connect without leaking a socket', async () => {
  let connected = 0;
  let closed = 0;
  const wx = {
    createTCPSocket() {
      const listeners = {};
      return {
        onConnect(fn) { listeners.connect = fn; },
        onMessage(fn) { listeners.message = fn; },
        onError(fn) { listeners.error = fn; },
        onClose(fn) { listeners.close = fn; },
        connect() { connected += 1; },
        write() {},
        close() {
          closed += 1;
          if (listeners.close) listeners.close();
        },
      };
    },
  };
  const linkMod = load(wx);
  const link = linkMod.of({
    link: { url: 'http://127.0.0.1:12345', token: 'tok', network: ['tcp'], features: [] },
  });
  let closeEvents = 0;
  const sock = link.tcp('192.168.1.2', 80);
  sock.onClose(() => { closeEvents += 1; });
  sock.close();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(connected, 0);
  assert.equal(closed, 1);
  assert.equal(closeEvents, 1);
});
