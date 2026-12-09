// The channels of the link added after the first version (STANDARD.md 4.4):
// /v1/random, TLS on CONNECT, /v1/ble and /v1/serial. The SDK side runs
// sdk/link.js in a fake container against a small link service; the
// development link (tools/lib/dev-link.mjs) is checked against the app's
// answers.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { createConnection, createServer } from 'node:net';
import { test } from 'node:test';
import { createServer as createHttpsServer } from 'node:https';
import { connect as tlsConnect, createServer as createTlsServer } from 'node:tls';
import vm from 'node:vm';

import { WebSocketServer } from 'ws';

import { DevLink, LINK_FEATURES, multicastTarget, tlsOptions } from '../tools/lib/dev-link.mjs';
import { requireLibrary } from '../tools/lib/libs.mjs';

const SOURCE = readFileSync(new URL('../sdk/link.js', import.meta.url), 'utf8');
const TOKEN = 'secret-token';

// Self-signed for device.local, valid for a hundred years; for these tests only.
const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBfTCCASOgAwIBAgIUbL3THHRe0M5R+kGJeOxlhvTNjeYwCgYIKoZIzj0EAwIw
FzEVMBMGA1UEAwwMZGV2aWNlLmxvY2FsMCAXDTI2MTIwOTA0MzQ0OFoYDzIxMjYx
MTE1MDQzNDQ4WjAXMRUwEwYDVQQDDAxkZXZpY2UubG9jYWwwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAARuSAkIbfMVDVU+8vUaaKfRItqu/gU5J7NvlLDmUD4kSkg4
PA/pwoszNkbjkEah1G7FH+qAhsNTC4jg/mWa5Mvqo0swSTAdBgNVHQ4EFgQUzz59
KZHPP8JZmAP7bKQr66jP+DIwDwYDVR0TAQH/BAUwAwEB/zAXBgNVHREEEDAOggxk
ZXZpY2UubG9jYWwwCgYIKoZIzj0EAwIDSAAwRQIhAIcoi4w2QicDiXk/LVx50a7W
8e4RywOEpxzXRLrZRRkBAiAhABuSiUvJEz11hIHGeL9a013fV9O72GUnLX4Z6r86
/A==
-----END CERTIFICATE-----
`;

const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgs8oXHfH2TBthLUoW
bdJudofsXki38xTVZE+BPDzLKVuhRANCAARuSAkIbfMVDVU+8vUaaKfRItqu/gU5
J7NvlLDmUD4kSkg4PA/pwoszNkbjkEah1G7FH+qAhsNTC4jg/mWa5Mvq
-----END PRIVATE KEY-----
`;

const plain = (value) => JSON.parse(JSON.stringify(value));

// ------------------------------------------------------- the fake container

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

function load() {
  const module = { exports: {} };
  const wx = { createTCPSocket: () => netSocket() };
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

function bleFrame(message) {
  const body = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

/** Calls `onFrame(message)` for every ble frame that arrives on `socket`. */
function readBleFrames(socket, rest, onFrame) {
  let buffer = Buffer.from(rest);
  const drain = () => {
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE(0)) {
      const length = buffer.readUInt32BE(0);
      onFrame(JSON.parse(buffer.subarray(4, 4 + length).toString()));
      buffer = buffer.subarray(4 + length);
    }
  };
  socket.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    drain();
  });
  drain();
}

/**
 * A link with a gateway that has Bluetooth (one device, A4:C1:38:00:11:22,
 * with a battery level at handle 3) and two serial ports that echo.
 */
async function fakeLink(t, network, { oldApp = false } = {}) {
  const seen = [];
  const commands = [];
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
    if (headers.authorization !== `Bearer ${TOKEN}`) return reply(socket, 401, { error: 'bad token' });
    const url = new URL(target, 'http://link');
    if (url.pathname === '/v1/ble') {
      if (!network.includes('ble')) return reply(socket, 403, { error: 'ble is not declared' });
      if (headers.upgrade !== 'oih-ble') return reply(socket, 426, { error: 'Upgrade: oih-ble' });
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: oih-ble\r\nConnection: Upgrade\r\n\r\n');
      readBleFrames(socket, rest, (message) => {
        commands.push(message);
        const answer = (fields) => socket.write(bleFrame({ id: message.id, ok: true, ...fields }));
        const fail = (error, fields) => socket.write(bleFrame({ id: message.id, ok: false, error, message: error, ...fields }));
        switch (message.op) {
          case 'scan':
            answer({});
            socket.write(
              bleFrame({ event: 'adv', address: 'A4:C1:38:00:11:22', addressType: 'public', rssi: -60, data: '020106', connectable: true }),
            );
            return;
          case 'connect':
            return message.address === 'A4:C1:38:00:11:22' ? answer({ conn: 1, mtu: 23 }) : fail('timeout');
          case 'services':
            return answer({
              services: [
                {
                  uuid: '0000180f-0000-1000-8000-00805f9b34fb',
                  start: 1,
                  end: 5,
                  characteristics: [{ uuid: '00002a19-0000-1000-8000-00805f9b34fb', handle: 3, properties: ['read', 'notify'] }],
                },
              ],
            });
          case 'read':
            return message.handle === 3 ? answer({ value: '5a' }) : fail('gatt', { att: 1 });
          case 'write':
            return answer({});
          case 'subscribe':
            answer({});
            socket.write(bleFrame({ event: 'notify', conn: 1, handle: 3, value: '59' }));
            return;
          case 'disconnect':
            return answer({});
          default:
            return fail('something_new');
        }
      });
      return;
    }
    if (url.pathname === '/v1/datagram') {
      if (!network.includes('datagram')) return reply(socket, 403, { error: 'datagram is not declared' });
      const listen = url.searchParams.get('listen');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: oih-datagram\r\nConnection: Upgrade\r\n' +
          (listen !== null && !oldApp ? `OIH-Datagram-Listen: ${listen}\r\n` : '') +
          '\r\n',
      );
      // What a gateway's ListenMulticastUDP gives: no source.
      const payload = Buffer.from('coiot');
      const frame = Buffer.alloc(2 + 7 + payload.length);
      frame.writeUInt16BE(7 + payload.length, 0);
      frame[2] = 4;
      payload.copy(frame, 9);
      socket.write(frame);
      socket.resume();
      return;
    }
    if (url.pathname === '/v1/serial') {
      if (!network.includes('serial')) return reply(socket, 403, { error: 'serial is not declared' });
      if (headers.upgrade === undefined && !url.searchParams.has('name')) {
        return reply(socket, 200, {
          ports: [
            { name: '/dev/ttyUSB0', description: 'CP2102N', manufacturer: 'Silicon Labs', serialNumber: '01', vid: '10C4', pid: 'EA60' },
          ],
        });
      }
      if (headers.upgrade !== 'oih-serial') return reply(socket, 426, { error: 'Upgrade: oih-serial' });
      if (url.searchParams.get('name') !== '/dev/ttyUSB0') return reply(socket, 502, { error: 'the gateway could not open the port' });
      // The port says hello before the mini program listens: it must not be lost.
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: oih-serial\r\nConnection: Upgrade\r\n\r\nhello');
      if (rest.length) socket.write(rest);
      socket.pipe(socket);
      return;
    }
    reply(socket, 404, { error: 'no such link resource' });
  }

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const context = {
    link: { url: `http://127.0.0.1:${server.address().port}`, token: TOKEN, gateway: 'gw-1', lan: false, network },
  };
  return { context, seen, commands };
}

// --------------------------------------------------------------------- ble

test('ble: commands, replies by id, events, and values as ArrayBuffers', async (t) => {
  const { context, commands } = await fakeLink(t, ['ble']);
  const ble = await load().of(context).ble();

  const advertised = new Promise((resolve) => ble.onAdvertisement(resolve));
  await ble.scan({ active: true });
  const advertisement = await advertised;
  assert.equal(advertisement.address, 'A4:C1:38:00:11:22');
  assert.equal(advertisement.rssi, -60);
  assert.deepEqual([...new Uint8Array(advertisement.data)], [2, 1, 6]);
  assert.equal(advertisement.scanResponse, null);

  assert.deepEqual(plain(await ble.connect('a4:c1:38:00:11:22')), { conn: 1, mtu: 23 });
  const services = await ble.services(1);
  assert.equal(services[0].characteristics[0].handle, 3);
  assert.deepEqual([...new Uint8Array(await ble.read(1, 3))], [0x5a]);
  await ble.write(1, 3, new Uint8Array([1, 0xff]), { response: false });

  const notified = new Promise((resolve) => ble.onNotify(resolve));
  await ble.subscribe(1, 3);
  const notification = await notified;
  assert.deepEqual([notification.conn, notification.handle, [...new Uint8Array(notification.value)]], [1, 3, [0x59]]);

  await assert.rejects(ble.read(1, 9), (error) => error.code === 'gatt' && error.att === 1);
  await assert.rejects(ble.connect('00:00:00:00:00:01'), { code: 'timeout' });
  await assert.rejects(ble.request('teleport', {}), { code: 'failed' });
  await assert.rejects(ble.connect('not an address'), { code: 'bad_request' });
  await assert.rejects(ble.read(1, 0), { code: 'bad_request' });
  await ble.disconnect(1);

  const sent = commands.map(({ id, ...rest }) => rest);
  assert.deepEqual(sent.slice(0, 6), [
    { op: 'scan', active: true },
    { op: 'connect', address: 'A4:C1:38:00:11:22' },
    { op: 'services', conn: 1 },
    { op: 'read', conn: 1, handle: 3 },
    { op: 'write', conn: 1, handle: 3, response: false, value: '01ff' },
    { op: 'subscribe', conn: 1, handle: 3, enable: true, indicate: false },
  ]);
  assert.equal(new Set(commands.map(({ id }) => id)).size, commands.length);

  const closed = new Promise((resolve) => ble.onClose(resolve));
  ble.close();
  await closed;
  await assert.rejects(ble.scan(), { code: 'failed' });
});

test('ble: not declared, and refused by the link', async (t) => {
  const { context } = await fakeLink(t, ['tcp']);
  await assert.rejects(load().of(context).ble(), { code: 'forbidden' });
  const lying = load().of({ link: { ...context.link, network: ['ble'] } });
  await assert.rejects(lying.ble(), { code: 'forbidden' });
});

// ------------------------------------------------------------------ serial

test('serial: list, open with options, bytes both ways, early bytes kept', async (t) => {
  const { context, seen } = await fakeLink(t, ['serial']);
  const link = load().of(context);
  assert.deepEqual(plain(await link.serial.list()), [
    { name: '/dev/ttyUSB0', description: 'CP2102N', manufacturer: 'Silicon Labs', serialNumber: '01', vid: '10C4', pid: 'EA60' },
  ]);

  const port = await link.serial.open('/dev/ttyUSB0', {
    baudRate: 9600,
    parity: 'even',
    rtscts: true,
    rs485: { enable: true, delayRtsBeforeSend: 2 },
  });
  const received = [];
  const echoed = new Promise((resolve) => {
    port.onMessage(({ message }) => {
      received.push(Buffer.from(message).toString());
      if (received.join('') === 'hellops') resolve();
    });
  });
  port.write('ps');
  await echoed;
  const closed = new Promise((resolve) => port.onClose(resolve));
  port.close();
  await closed;

  assert.equal(
    seen[1],
    'GET /v1/serial?name=%2Fdev%2FttyUSB0&baudRate=9600&parity=even&rtscts=true&rs485=true&rs485DelayRtsBeforeSend=2',
  );
  await assert.rejects(link.serial.open('/dev/ttyS9'), { code: 'gateway' });
  await assert.rejects(link.serial.open(''), { code: 'bad_request' });
  await assert.rejects(link.serial.open('/dev/ttyUSB0', { baudRate: '9600' }), { code: 'bad_request' });
});

// --------------------------------------------------------------- multicast

test('datagram({ listen }): receive only, the source unknown through a gateway', async (t) => {
  const { context, seen } = await fakeLink(t, ['datagram']);
  const link = load().of(context);
  const channel = await link.datagram({ listen: '224.0.1.187:5683' });
  const message = await new Promise((resolve) => channel.onMessage(resolve));
  assert.deepEqual(plain({ ...message, data: Buffer.from(message.data).toString() }), {
    family: 4,
    host: '0.0.0.0',
    port: 0,
    data: 'coiot',
  });
  assert.throws(() => channel.send('224.0.1.187', 5683, 'x'), { code: 'bad_request' });
  channel.close();
  assert.equal(seen[0], 'GET /v1/datagram?listen=224.0.1.187%3A5683');

  for (const listen of ['192.168.1.2:5683', '224.0.1.187', '224.0.1.187:70000', 'ff02::fb:5353', 5683]) {
    await assert.rejects(link.datagram({ listen }), { code: 'bad_request' }, String(listen));
  }
});

test('datagram({ listen }): an app without it answers an ordinary channel, which is refused', async (t) => {
  const { context } = await fakeLink(t, ['datagram'], { oldApp: true });
  await assert.rejects(load().of(context).datagram({ listen: '224.0.1.187:5683' }), { code: 'unsupported' });
});

// -------------------------------------------------------- the development link

/** Sends `text` on a new connection to the link; resolves with { status, headers, body, socket }. */
function exchange(link, text) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(link.port, '127.0.0.1');
    let buffer = Buffer.alloc(0);
    const onData = (data) => {
      buffer = Buffer.concat([buffer, data]);
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const [line, ...lines] = buffer.subarray(0, end).toString().split('\r\n');
      const headers = Object.fromEntries(
        lines.map((header) => [header.slice(0, header.indexOf(':')).toLowerCase(), header.slice(header.indexOf(':') + 1).trim()]),
      );
      const status = Number(line.split(' ')[1]);
      const length = Number(headers['content-length'] ?? 0);
      if (status !== 200 && buffer.length < end + 4 + length) return;
      socket.off('data', onData);
      resolve({ status, headers, body: buffer.subarray(end + 4), socket });
    };
    socket.on('data', onData);
    socket.on('error', reject);
    socket.write(text);
  });
}

async function devLink(t, network) {
  const link = await DevLink.start({ pluginId: 'org.test.lamp', network });
  t.after(() => link.close());
  return link;
}

const auth = (link) => `Authorization: Bearer ${link.token}\r\n`;

test('dev link: /v1/random gives n bytes, and refuses other sizes and methods', async (t) => {
  const link = await devLink(t, []);
  const answer = await exchange(link, `GET /v1/random?n=48 HTTP/1.1\r\n${auth(link)}\r\n`);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers['content-type'], 'application/octet-stream');
  assert.equal(answer.headers['cache-control'], 'no-store');
  assert.equal(answer.body.length, 48);
  answer.socket.destroy();
  for (const n of ['0', '1025', 'x']) {
    const refused = await exchange(link, `GET /v1/random?n=${n} HTTP/1.1\r\n${auth(link)}\r\n`);
    assert.equal(refused.status, 400);
    refused.socket.destroy();
  }
  const post = await exchange(link, `POST /v1/random HTTP/1.1\r\n${auth(link)}Content-Length: 0\r\n\r\n`);
  assert.equal(post.status, 405);
  post.socket.destroy();
});

test('dev link: ble and serial are 403 when not declared and 501 when they are', async (t) => {
  const undeclared = await devLink(t, ['tcp']);
  const declared = await devLink(t, ['ble', 'serial']);
  for (const path of ['/v1/ble', '/v1/serial']) {
    const forbidden = await exchange(undeclared, `GET ${path} HTTP/1.1\r\n${auth(undeclared)}\r\n`);
    assert.equal(forbidden.status, 403);
    forbidden.socket.destroy();
    const missing = await exchange(declared, `GET ${path} HTTP/1.1\r\n${auth(declared)}\r\n`);
    assert.equal(missing.status, 501);
    missing.socket.destroy();
  }
});

test('dev link: the OIH-TLS headers', () => {
  assert.equal(tlsOptions({}), null);
  assert.deepEqual(tlsOptions({ 'oih-tls': 'Insecure', 'oih-tls-alpn': 'h2, http/1.1' }), {
    verify: false,
    serverName: null,
    alpn: ['h2', 'http/1.1'],
    cert: null,
    key: null,
  });
  assert.throws(() => tlsOptions({ 'oih-tls-sni': 'device.local' }), { status: 400 });
  assert.throws(() => tlsOptions({ 'oih-tls': 'maybe' }), { status: 400 });
  assert.throws(() => tlsOptions({ 'oih-tls': 'verify', 'oih-tls-cert': Buffer.from(CERTIFICATE).toString('base64') }), {
    status: 400,
  });
});

test('dev link: TLS on CONNECT, insecure accepts the self-signed device and verify does not', async (t) => {
  const device = createTlsServer({ cert: CERTIFICATE, key: PRIVATE_KEY, ALPNProtocols: ['echo'] }, (socket) => socket.pipe(socket));
  device.listen(0, '127.0.0.1');
  await once(device, 'listening');
  t.after(() => device.close());
  const target = `127.0.0.1:${device.address().port}`;
  const link = await devLink(t, ['tcp']);

  const opened = await exchange(
    link,
    `CONNECT ${target} HTTP/1.1\r\n${auth(link)}OIH-TLS: insecure\r\nOIH-TLS-SNI: device.local\r\nOIH-TLS-ALPN: echo\r\n\r\n`,
  );
  assert.equal(opened.status, 200);
  assert.equal(opened.headers['oih-tls-alpn'], 'echo');
  const der = Buffer.from(opened.headers['oih-tls-peer-certificate'], 'base64');
  const pem = CERTIFICATE.split('\n').filter((line) => line && !line.startsWith('-----')).join('');
  assert.deepEqual(der, Buffer.from(pem, 'base64'));
  const echoed = new Promise((resolve) => opened.socket.once('data', resolve));
  opened.socket.write('plaintext');
  assert.equal((await echoed).toString(), 'plaintext');
  opened.socket.destroy();

  const refused = await exchange(link, `CONNECT ${target} HTTP/1.1\r\n${auth(link)}OIH-TLS: verify\r\nOIH-TLS-SNI: device.local\r\n\r\n`);
  assert.equal(refused.status, 502);
  assert.equal(JSON.parse(refused.body.toString()).code, 'tls_certificate');
  refused.socket.destroy();
});

test('dev link: the listen target', () => {
  assert.deepEqual(multicastTarget('224.0.1.187:5683'), { group: '224.0.1.187', port: 5683 });
  for (const text of ['10.0.0.1:5683', '240.0.0.1:1', '224.0.1.187:0', '224.0.1.187', 'ff02::fb:5353']) {
    assert.throws(() => multicastTarget(text), { status: 400 }, text);
  }
});

test('dev link: listen joins the group on this computer, 101 with OIH-Datagram-Listen, sends nothing', async (t) => {
  // Needs a network interface that loops multicast back (any usual one does).
  const link = await devLink(t, ['datagram']);
  const group = '239.255.77.31';
  const port = 40000 + Math.floor(Math.random() * 20000);
  const opened = await exchange(
    link,
    `GET /v1/datagram?listen=${group}:${port} HTTP/1.1\r\n${auth(link)}Upgrade: oih-datagram\r\nConnection: Upgrade\r\n\r\n`,
  );
  assert.equal(opened.status, 101);
  assert.equal(opened.headers['oih-datagram-listen'], `${group}:${port}`);

  const sender = createSocket('udp4');
  t.after(() => sender.close());
  await new Promise((resolve) => sender.bind(0, resolve));
  const received = new Promise((resolve) => {
    let buffer = Buffer.from(opened.body);
    const check = () => {
      if (buffer.length >= 2 && buffer.length >= 2 + buffer.readUInt16BE(0)) resolve(buffer.subarray(2, 2 + buffer.readUInt16BE(0)));
    };
    opened.socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      check();
    });
    check();
  });
  const timer = setInterval(() => sender.send('status', port, group), 100);
  t.after(() => clearInterval(timer));
  const body = await received;
  clearInterval(timer);
  assert.equal(body[0], 4);
  assert.equal(body.subarray(7).toString(), 'status');
  opened.socket.destroy();

  const wrong = await exchange(
    link,
    `GET /v1/datagram?listen=10.0.0.1:5683 HTTP/1.1\r\n${auth(link)}Upgrade: oih-datagram\r\nConnection: Upgrade\r\n\r\n`,
  );
  assert.equal(wrong.status, 400);
  wrong.socket.destroy();
});

// ------------------------------------------------------------ host features

test('supports(): from the features of the context; false for everything in an older app', () => {
  const base = { url: 'http://127.0.0.1:9', token: TOKEN, gateway: '', lan: true, network: ['tcp'] };
  const current = load().of({ link: { ...base, features: LINK_FEATURES } });
  for (const feature of ['tls', 'ble', 'serial', 'multicast', 'random', 'link-tls', 'link']) {
    assert.equal(current.supports(feature), true, feature);
  }
  assert.equal(current.supports('teleport'), false);
  assert.deepEqual(plain(current.features), LINK_FEATURES);

  const older = load().of({ link: base });
  for (const feature of ['tls', 'ble', 'serial', 'multicast', 'random']) assert.equal(older.supports(feature), false, feature);
  assert.deepEqual(plain(older.features), []);
  assert.equal(load().of({}).supports('tls'), false);
});

test('dev link: features in the launch context and in /v1/gateway', async (t) => {
  const link = await devLink(t, []);
  assert.deepEqual(link.launchContext().features, LINK_FEATURES);
  const answer = await exchange(link, `GET /v1/gateway HTTP/1.1\r\n${auth(link)}\r\n`);
  assert.deepEqual(JSON.parse(answer.body.toString()).features, LINK_FEATURES);
  answer.socket.destroy();
});

test('tcp({ tls }): a 200 without the peer certificate is an app that ignored OIH-TLS; nothing is sent', async (t) => {
  const written = [];
  const server = createServer((socket) => {
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.on('data', (data) => written.push(data));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const link = load().of({
    link: { url: `http://127.0.0.1:${server.address().port}`, token: TOKEN, gateway: '', lan: true, network: ['tcp'] },
  });
  const socket = link.tcp('192.168.1.20', 8883, { tls: true });
  socket.write('CONNECT packet');
  let connected = false;
  socket.onConnect(() => (connected = true));
  const error = await new Promise((resolve) => socket.onError(resolve));
  assert.equal(error.code, 'unsupported');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(connected, false);
  assert.deepEqual(written, []);
});

test('dev link + sdk: a TLS 200 always has the peer certificate', async (t) => {
  const device = createTlsServer({ cert: CERTIFICATE, key: PRIVATE_KEY }, (socket) => socket.pipe(socket));
  device.listen(0, '127.0.0.1');
  await once(device, 'listening');
  t.after(() => device.close());
  const dev = await devLink(t, ['tcp']);
  const link = load().of({ link: dev.launchContext() });
  const socket = link.tcp('127.0.0.1', device.address().port, { tls: { mode: 'insecure', serverName: 'device.local' } });
  const { tls } = await new Promise((resolve, reject) => {
    socket.onConnect(resolve);
    socket.onError(reject);
  });
  assert.ok(tls.peerCertificate.byteLength > 0);
  socket.close();
});

// ------------------------------------------------------------- libs/net wss

function loadNet() {
  const wx = { createTCPSocket: () => netSocket(), getSystemInfoSync: () => ({ platform: 'devtools' }) };
  return requireLibrary('net/index.js', { wx });
}

/** A link whose tcp() makes TLS (insecure) to `port` on this machine, as the app would. */
function tlsLink(port, { supports = true } = {}) {
  const calls = [];
  const link = {
    calls,
    available: true,
    has: (channel) => channel === 'tcp',
    tcp(host, target, options) {
      calls.push({ host, port: target, tls: options && options.tls });
      const listeners = { connect: [], message: [], error: [], close: [] };
      const emit = (name, value) => listeners[name].forEach((listener) => listener(value));
      const serverName = options?.tls?.serverName ?? host;
      const secure = tlsConnect({ host: '127.0.0.1', port, servername: serverName, rejectUnauthorized: false }, () => {
        const raw = secure.getPeerCertificate().raw;
        emit('connect', { tls: { peerCertificate: raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length), alpn: null } });
      });
      secure.on('data', (data) => emit('message', { message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) }));
      secure.on('error', (error) => emit('error', { errMsg: error.message }));
      secure.on('close', () => emit('close', {}));
      return {
        onConnect: (listener) => listeners.connect.push(listener),
        onMessage: (listener) => listeners.message.push(listener),
        onError: (listener) => listeners.error.push(listener),
        onClose: (listener) => listeners.close.push(listener),
        write: (data) => secure.write(Buffer.from(new Uint8Array(data))),
        close: () => secure.destroy(),
      };
    },
  };
  if (supports !== null) link.supports = (feature) => supports && (feature === 'tls' || feature === 'link-tls');
  return link;
}

test('libs/net webSocket({ tls }): wss through the link, Host is the name TLS checks', async (t) => {
  const server = createHttpsServer({ cert: CERTIFICATE, key: PRIVATE_KEY });
  const hosts = [];
  const wss = new WebSocketServer({ server });
  wss.on('connection', (socket, request) => {
    hosts.push(request.headers.host);
    socket.on('message', (data) => socket.send(`echo ${data}`));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    wss.close();
    server.close();
  });
  const port = server.address().port;
  const link = tlsLink(port);
  const net = loadNet();
  const socket = net.webSocket(link, { host: '192.168.1.30', port, tls: { mode: 'insecure', serverName: 'device.local' } });
  const opened = await new Promise((resolve, reject) => {
    socket.onOpen(resolve);
    socket.onError(reject);
  });
  assert.ok(opened.tls.peerCertificate.byteLength > 0);
  const echoed = new Promise((resolve) => socket.onMessage(resolve));
  socket.send({ data: 'hello' });
  assert.equal((await echoed).data, 'echo hello');
  socket.close({ code: 1000 });
  assert.deepEqual(hosts, [`device.local:${port}`]);
  assert.equal(link.calls[0].host, '192.168.1.30');
  assert.deepEqual(link.calls[0].tls, { mode: 'insecure', serverName: 'device.local' });
});

test('libs/net: tls defaults to port 443, and fails with unsupported without a link that supports it', async () => {
  const net = loadNet();
  const link = tlsLink(1);
  const pending = net.webSocket(link, { host: 'broker.local', tls: true, timeout: 200 });
  await new Promise((resolve) => pending.onClose(resolve));
  assert.deepEqual([link.calls[0].host, link.calls[0].port], ['broker.local', 443]);

  for (const [name, candidate, route] of [
    ['an app without TLS', tlsLink(1, { supports: false }), undefined],
    ['an old copy of link.js', tlsLink(1, { supports: null }), undefined],
    ['the direct route', tlsLink(1), 'direct'],
  ]) {
    const socket = net.webSocket(candidate, { host: 'broker.local', port: 8884, tls: true, route });
    const error = await new Promise((resolve) => socket.onError(resolve));
    assert.equal(error.code, 'unsupported', name);
    assert.deepEqual(candidate.calls, [], name);
  }
});
