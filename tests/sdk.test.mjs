// The helper (sdk/oih.js) inside a fake mini program container: a `wx` that
// records what the helper asks of it.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { test } from 'node:test';
import vm from 'node:vm';

import { encodeContext } from '../tools/lib/context.mjs';
import { DemoDevice } from '../tools/lib/demo-device.mjs';

const SOURCE = readFileSync(new URL('../sdk/oih.js', import.meta.url), 'utf8');

/** A value of the helper's realm as a plain value of this one. */
const plain = (value) => JSON.parse(JSON.stringify(value));

/**
 * A wx TCPSocket on a real TCP connection (node:net), with the events of the
 * container: onConnect, onMessage({ message: ArrayBuffer }), onError, onClose.
 */
function netSocket(calls) {
  const listeners = { connect: [], message: [], error: [], close: [] };
  const emit = (name, value) => listeners[name].forEach((listener) => listener(value));
  let connection = null;
  return {
    onConnect: (listener) => listeners.connect.push(listener),
    onMessage: (listener) => listeners.message.push(listener),
    onError: (listener) => listeners.error.push(listener),
    onClose: (listener) => listeners.close.push(listener),
    connect(target) {
      calls.push(['tcp.connect', target]);
      connection = createConnection(target.port, target.address, () => emit('connect', {}));
      connection.on('data', (data) => {
        emit('message', { message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) });
      });
      connection.on('error', (error) => emit('error', { errMsg: error.message }));
      connection.on('close', () => emit('close', {}));
    },
    write(data) {
      calls.push(['tcp.write']);
      connection.write(Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)));
    },
    close() {
      calls.push(['tcp.close']);
      connection?.end();
    },
  };
}

/** A fake `wx`: every call is recorded; `answers` decides how a call ends. */
function fakeWx(answers = {}) {
  const calls = [];
  const storage = new Map();
  const finish = (name, options) => {
    const answer = answers[name];
    const result = typeof answer === 'function' ? answer(options) : answer;
    if (result && result.fail) options.fail?.(result.fail);
    else options.success?.(result ?? {});
  };
  const wx = new Proxy(
    {
      setStorage(options) {
        calls.push(['setStorage', options]);
        storage.set(options.key, options.data);
        options.success?.({});
      },
      getStorage(options) {
        calls.push(['getStorage', options]);
        if (storage.has(options.key)) options.success?.({ data: storage.get(options.key) });
        else options.fail?.({ errMsg: 'getStorage:fail data not found' });
      },
      removeStorage(options) {
        storage.delete(options.key);
        options.success?.({});
      },
      getStorageInfo(options) {
        options.success?.({ keys: [...storage.keys()] });
      },
      createTCPSocket() {
        calls.push(['createTCPSocket']);
        return netSocket(calls);
      },
      createUDPSocket() {
        calls.push(['createUDPSocket']);
        return {
          bind: () => calls.push(['udp.bind']),
          send: (options) => calls.push(['udp.send', options]),
          close: () => calls.push(['udp.close']),
        };
      },
      connectSocket(options) {
        calls.push(['connectSocket', options]);
        return { task: true };
      },
    },
    {
      get(target, name) {
        if (name in target) return target[name];
        if (answers[name] === undefined && !['request', 'extBridge', 'extOnBridge'].includes(name)) {
          return undefined;
        }
        return (options) => {
          calls.push([name, options]);
          if (name !== 'extOnBridge') finish(name, options);
        };
      },
    },
  );
  return { wx, calls, storage };
}

/** Loads oih.js as a CommonJS module in a fresh context with `wx`. */
function load(wx) {
  const module = { exports: {} };
  vm.runInNewContext(
    SOURCE,
    { module, exports: module.exports, wx, Promise, console, setTimeout, clearTimeout },
    { filename: 'oih.js' },
  );
  return module.exports;
}

const CONTEXT = {
  apiLevel: 2,
  plugin: { id: 'com.example.devices.plug', version: '1.0.0' },
  match: 'txt',
  endpoint: {
    id: 'plug-1',
    name: '插座 Plug',
    model: 'com.example.devices.plug',
    mdnsType: '_iotdevice._tcp',
    origin: 'tunnel',
    protocol: 'tcp',
    host: '127.0.0.1',
    port: 40001,
    remoteHost: '192.168.1.20',
    remotePort: 80,
    txt: { model: 'com.example.devices.plug', name: '插座 Plug' },
  },
  ports: { 23: { host: '127.0.0.1', port: 40002 } },
  permissions: { ports: [23], internet: [] },
  app: { name: 'openiothub', version: '2.0.0', platform: 'android', locale: 'zh-CN' },
  theme: { dark: true, primary: '#112233', onSurfaceVariant: '#445566' },
};

function launched(answers) {
  const fake = fakeWx(answers);
  const oih = load(fake.wx);
  oih.init({ query: { oih: encodeContext(CONTEXT) } });
  return { oih, ...fake };
}

test('init reads the launch context from App.onLaunch options or a page query', () => {
  const { wx } = fakeWx();
  const oih = load(wx);
  assert.equal(oih.apiLevel, 2);
  const encoded = encodeContext(CONTEXT);
  assert.deepEqual(JSON.parse(JSON.stringify(oih.init({ query: { oih: encoded } }))), CONTEXT);
  assert.equal(oih.endpoint.name, '插座 Plug');
  assert.equal(oih.locale, 'zh-CN');
  // A page query works too, and a second init without context keeps the first.
  assert.equal(load(wx).init({ oih: encodeURIComponent(encoded) }).endpoint.id, 'plug-1');
  assert.equal(oih.init({}).endpoint.id, 'plug-1');
});

test('without a context: no_context; with a damaged one: bad_context', () => {
  const oih = load(fakeWx().wx);
  assert.throws(() => oih.init({ query: {} }), { code: 'no_context' });
  assert.throws(() => oih.endpoint, { code: 'no_context' });
  assert.throws(() => oih.init({ query: { oih: '***' } }), { code: 'bad_context' });
  assert.throws(() => oih.init({ query: { oih: encodeContext({ apiLevel: 2 }) } }), {
    code: 'bad_context',
  });
});

test('init subscribes to the session of the launch once', () => {
  const { oih, calls } = launched();
  oih.init({ query: { oih: encodeContext(CONTEXT) } });
  const sessions = calls.filter(([name]) => name === 'extOnBridge');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0][1].module, 'oih');
  assert.equal(sessions[0][1].event, 'session');
});

test('ready asks the app when the query is empty', async () => {
  const { wx } = fakeWx({ extBridge: (options) => (options.event === 'getContext' ? CONTEXT : {}) });
  const oih = load(wx);
  const context = await oih.ready({ query: {} });
  assert.equal(context.endpoint.id, 'plug-1');
});

test('addresses: the endpoint itself, a granted port, and nothing else', () => {
  const { oih } = launched();
  assert.deepEqual({ ...oih.device.address() }, { host: '127.0.0.1', port: 40001 });
  // The device's own port number means the endpoint.
  assert.deepEqual({ ...oih.device.address({ port: 80 }) }, { host: '127.0.0.1', port: 40001 });
  assert.deepEqual({ ...oih.device.address({ port: 23 }) }, { host: '127.0.0.1', port: 40002 });
  assert.throws(() => oih.device.address({ port: 8080 }), { code: 'permission_denied' });
  assert.throws(() => oih.device.address({ port: 0 }), { code: 'bad_request' });
  assert.equal(oih.device.url('status'), 'http://127.0.0.1:40001/status');
  assert.equal(oih.device.url('/', { https: true, port: 23 }), 'https://127.0.0.1:40002/');
});


test('reach opens another port: local without the app, tunnel through it', async () => {
  const { oih, calls } = launched({
    extBridge: (options) =>
      options.event === 'reach' ? { host: '127.0.0.1', port: 59090 } : {},
  });
  assert.deepEqual(plain(await oih.device.reach(80)), { host: '127.0.0.1', port: 40001 });
  assert.deepEqual(plain(await oih.device.reach(23)), { host: '127.0.0.1', port: 40002 });
  assert.equal(calls.filter((entry) => entry[1] && entry[1].event === 'reach').length, 0);

  assert.deepEqual(plain(await oih.device.reach(9090)), { host: '127.0.0.1', port: 59090 });
  assert.equal(oih.device.url('/', { port: 9090 }), 'http://127.0.0.1:59090/');
  const asked = calls.filter((entry) => entry[1] && entry[1].event === 'reach');
  assert.equal(asked.length, 1);
  assert.equal(asked[0][1].data.port, 9090);
  await assert.rejects(oih.device.reach(0), { code: 'bad_request' });

  const local = load(fakeWx().wx);
  const endpoint = {
    ...CONTEXT.endpoint,
    origin: 'lan',
    host: '192.168.1.9',
    port: 80,
    remoteHost: null,
    remotePort: null,
  };
  local.init({ query: { oih: encodeContext({ ...CONTEXT, endpoint, ports: {} }) } });
  assert.deepEqual(plain(await local.device.reach(8080)), { host: '192.168.1.9', port: 8080 });
  assert.equal(local.device.address({ port: 8080 }).host, '192.168.1.9');
});

test('IPv6 hosts are written in brackets', () => {
  const fake = fakeWx();
  const oih = load(fake.wx);
  const endpoint = { ...CONTEXT.endpoint, origin: 'lan', host: 'fe80::1', port: 80, remoteHost: null, remotePort: null };
  oih.init({ query: { oih: encodeContext({ ...CONTEXT, endpoint }) } });
  assert.equal(oih.device.url('/a'), 'http://[fe80::1]:80/a');
});

test('request and json go to the device through wx.request', async () => {
  const { oih, calls } = launched({
    request: (options) =>
      options.url.endsWith('/missing')
        ? { statusCode: 404, header: {}, data: '' }
        : options.url.endsWith('/down')
          ? { fail: { errMsg: 'request:fail timeout' } }
          : { statusCode: 200, header: {}, data: '{"on":true}' },
  });
  assert.deepEqual({ ...(await oih.device.json('/api/status')) }, { on: true });
  const [, options] = calls.find(([name]) => name === 'request');
  assert.equal(options.url, 'http://127.0.0.1:40001/api/status');
  assert.equal(options.method, 'GET');
  await assert.rejects(oih.device.json('/missing'), { code: 'http_404' });
  await assert.rejects(oih.device.request('/down'), { code: 'unreachable' });
  await assert.rejects(oih.device.request('/', {}, { port: 9 }), { code: 'permission_denied' });
});

/** Launches with the endpoint (and granted ports) at the given addresses. */
function launchedAt(port, ports = {}) {
  const fake = fakeWx();
  const oih = load(fake.wx);
  const endpoint = { ...CONTEXT.endpoint, port, remoteHost: null, remotePort: null, origin: 'lan' };
  oih.init({ query: { oih: encodeContext({ ...CONTEXT, endpoint, ports }) } });
  return { oih, ...fake };
}

/** A TCP server on 127.0.0.1 that hands every connection to `handle`. */
async function tcpServer(t, handle) {
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return server.address().port;
}

test('wss:// is the container\'s own WebSocket', () => {
  const { oih, calls } = launched();
  const task = oih.device.webSocket('/events', { tls: true, protocols: ['v1'] });
  assert.equal(task.task, true);
  const [name, options] = calls.at(-1);
  assert.equal(name, 'connectSocket');
  assert.equal(options.url, 'wss://127.0.0.1:40001/events');
  assert.deepEqual([...options.protocols], ['v1']);
});

test('TCP connects after the current task, to a granted port', async (t) => {
  const port = await tcpServer(t, (connection) => connection.end('hello\n'));
  const { oih, calls } = launchedAt(40001, { 23: { host: '127.0.0.1', port } });
  const socket = oih.device.tcp({ port: 23 });
  assert.ok(!calls.some(([name]) => name === 'tcp.connect'), 'not connected yet');
  const received = await new Promise((resolve) => {
    // Registered after tcp() returned, and still in time.
    socket.onConnect(() => calls.push(['connected']));
    socket.onMessage((result) => resolve(Buffer.from(result.message).toString()));
  });
  assert.equal(received, 'hello\n');
  assert.deepEqual(plain(calls.find(([name]) => name === 'tcp.connect')), [
    'tcp.connect',
    { address: '127.0.0.1', port },
  ]);
  assert.ok(calls.some(([name]) => name === 'connected'));
});

test('UDP sends datagrams to the device', () => {
  const { oih, calls } = launched();
  const udp = oih.device.udp();
  udp.send('ping');
  assert.deepEqual(plain(calls.at(-1)), ['udp.send', { address: '127.0.0.1', port: 40001, message: 'ping' }]);
  udp.close();
  assert.deepEqual(plain(calls.at(-1)), ['udp.close']);
});

test('ws:// runs over TCP: the demo device pushes its state', async (t) => {
  const device = new DemoDevice();
  await device.listen(0);
  t.after(() => device.close());
  const { oih } = launchedAt(device.port);
  const socket = oih.device.webSocket('/events', { protocols: [] });
  assert.equal(socket.readyState, 0);
  const messages = [];
  await new Promise((resolve, reject) => {
    socket.onError((error) => reject(new Error(error.errMsg)));
    socket.onMessage((message) => {
      messages.push(JSON.parse(message.data));
      if (messages.length === 1) device.setOn(true);
      if (messages.length === 2) resolve();
    });
  });
  assert.equal(socket.readyState, 1);
  assert.deepEqual(messages.map((status) => status.on), [false, true]);
  const closed = new Promise((resolve) => socket.onClose(resolve));
  socket.close({ code: 1000, reason: 'bye' });
  assert.equal((await closed).code, 1000);
  assert.equal(socket.readyState, 3);
});

/** Masked client frames with short payloads in `data`: `[opcode, payload hex]`. */
function clientFrames(data) {
  const frames = [];
  for (let at = 0; at < data.length; ) {
    assert.equal(data[at + 1] & 0x80, 0x80, 'client frames are masked');
    const length = data[at + 1] & 0x7f;
    assert.ok(length < 126);
    const mask = data.subarray(at + 2, at + 6);
    const payload = Buffer.from(data.subarray(at + 6, at + 6 + length).map((byte, i) => byte ^ mask[i & 3]));
    frames.push([data[at] & 0x0f, payload.toString('hex')]);
    at += 6 + length;
  }
  return frames;
}

test('ws:// frames: fragments, binary, ping and the closing handshake', async (t) => {
  let request = '';
  let frames = Buffer.alloc(0);
  let ended;
  const deviceSawEnd = new Promise((resolve) => (ended = resolve));
  const port = await tcpServer(t, (connection) => {
    let handshaken = false;
    connection.on('end', () => {
      connection.end();
      ended();
    });
    connection.on('data', (data) => {
      if (!handshaken) {
        handshaken = true;
        request = data.toString().split('\r\n')[0];
        connection.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        // "héllo" in two fragments, a ping, 300 bytes of binary data (16-bit length), a close.
        const text = Buffer.from('héllo');
        connection.write(Buffer.concat([Buffer.from([0x01, 3]), text.subarray(0, 3)]));
        connection.write(Buffer.from([0x89, 2, 0x61, 0x62]));
        connection.write(Buffer.concat([Buffer.from([0x80, text.length - 3]), text.subarray(3)]));
        const binary = Buffer.alloc(300, 7);
        connection.write(Buffer.concat([Buffer.from([0x82, 126, 1, 44]), binary]));
        connection.write(Buffer.from([0x88, 5, 0x0f, 0xa0, 0x62, 0x79, 0x65]));
        return;
      }
      frames = Buffer.concat([frames, data]);
    });
  });
  const { oih } = launchedAt(port);
  const socket = oih.device.webSocket('/x');
  const messages = [];
  socket.onMessage((message) => {
    messages.push(typeof message.data === 'string' ? message.data : Buffer.from(message.data).length);
  });
  const closed = await new Promise((resolve) => socket.onClose(resolve));
  assert.deepEqual(messages, ['héllo', 300]);
  assert.deepEqual(plain(closed), { code: 4000, reason: 'bye' });
  await deviceSawEnd;
  assert.equal(request, 'GET /x HTTP/1.1');
  // The pong echoes the ping; the close is answered with the same code.
  assert.deepEqual(clientFrames(frames), [
    [10, '6162'],
    [8, '0fa0'],
  ]);
});

test('ws:// refused by the device: error, then close with 1006', async (t) => {
  const port = await tcpServer(t, (connection) => {
    connection.once('data', () => connection.end('HTTP/1.1 404 Not Found\r\n\r\n'));
  });
  const { oih } = launchedAt(port);
  const socket = oih.device.webSocket('/missing');
  const errors = [];
  socket.onError((error) => errors.push(error.errMsg));
  const closed = await new Promise((resolve) => socket.onClose(resolve));
  assert.equal(closed.code, 1006);
  assert.deepEqual(errors, ['the device refused the WebSocket: HTTP/1.1 404 Not Found']);
  const failures = [];
  socket.send({ data: 'late', fail: (result) => failures.push(result.errMsg) });
  assert.deepEqual(failures, ['sendSocketMessage:fail WebSocket is not connected']);
});

test('extension events: result, error codes, and unsupported without the module', async () => {
  const { oih, calls } = launched({
    extBridge: (options) => {
      if (options.event === 'rename') return { name: options.data.name.trim() };
      if (options.event === 'openExternal') return { opened: true };
      return { fail: { errMsg: 'oih.showDeviceInfo:fail permission_denied: not now' } };
    },
  });
  assert.equal(await oih.device.rename(' Lamp '), 'Lamp');
  assert.equal(oih.endpoint.name, 'Lamp');
  assert.equal(await oih.ui.openExternal('https://example.com'), true);
  await assert.rejects(oih.ui.showDeviceInfo(), { code: 'permission_denied', message: 'not now' });
  assert.ok(calls.some(([name, options]) => name === 'extBridge' && options.module === 'oih'));

  const desktop = load({});
  await assert.rejects(desktop.call('rename', {}), { code: 'unsupported' });
});

test('ui wraps the standard wx calls', async () => {
  const { oih, calls } = launched({
    setNavigationBarTitle: {},
    showToast: {},
    setClipboardData: {},
  });
  await oih.ui.setTitle('Lamp');
  await oih.ui.toast('Broken', { error: true });
  await oih.ui.copy('text');
  assert.deepEqual(
    calls.filter(([name]) => name !== 'extOnBridge').map(([name, options]) => [name, options.title ?? options.data]),
    [
      ['setNavigationBarTitle', 'Lamp'],
      ['showToast', 'Broken'],
      ['setClipboardData', 'text'],
    ],
  );
  await assert.rejects(oih.ui.close(), { code: 'unsupported' });
});

test('storage: plugin and device scopes are separate prefixes of wx storage', async () => {
  const { oih, storage } = launched();
  await oih.storage.set('unit', 'celsius');
  await oih.storage.device.set('scene', 3);
  assert.equal(await oih.storage.get('unit'), 'celsius');
  assert.equal(await oih.storage.device.get('scene'), 3);
  assert.equal(await oih.storage.device.get('unit'), null);
  assert.deepEqual([...storage.keys()].sort(), ['d:plug-1:scene', 'p:unit']);
  assert.deepEqual([...(await oih.storage.keys())], ['unit']);
  await oih.storage.device.clear();
  assert.deepEqual([...storage.keys()], ['p:unit']);
  assert.throws(() => oih.storage.get(''), { code: 'bad_request' });
});

test('theme and language', () => {
  const { oih } = launched();
  assert.equal(
    oih.themeStyle(),
    '--oih-primary:#112233;--oih-on-surface-variant:#445566;color-scheme:dark',
  );
  assert.equal(oih.localize({ en: 'Plug', zh: '插座' }), '插座');
  assert.equal(oih.localize({ en: 'Plug' }), 'Plug');
  assert.equal(oih.localize('x'), 'x');
  assert.equal(oih.localize(null), '');
});

test('reach asks the app when a LAN endpoint is relayed on loopback', async () => {
  const { wx, calls } = fakeWx({
    extBridge: (options) =>
      options.event === 'reach' ? { host: '192.168.1.20', port: options.data.port } : {},
  });
  const oih = load(wx);
  const endpoint = {
    ...CONTEXT.endpoint,
    origin: 'lan',
    host: '127.0.0.1',
    port: 54321,
    remoteHost: null,
    remotePort: null,
  };
  oih.init({ query: { oih: encodeContext({ ...CONTEXT, endpoint, ports: {} }) } });
  assert.deepEqual(plain(await oih.device.reach(8080)), { host: '192.168.1.20', port: 8080 });
  const asked = calls.filter((entry) => entry[1] && entry[1].event === 'reach');
  assert.equal(asked.length, 1);
  assert.equal(asked[0][1].data.port, 8080);
});

test('decodeContext handles malformed UTF-8 without throwing RangeError', () => {
  const { oih } = launched();
  // Base64url of raw bytes containing invalid UTF-8 0x80 inside a JSON string: {"endpoint":{"id":"a\x80b"}}
  const raw = Buffer.from([
    ...Buffer.from('{"endpoint":{"id":"a'),
    0x80,
    0xff,
    ...Buffer.from('b"}}'),
  ]);
  const encoded = raw.toString('base64url');
  const decoded = oih.decodeContext(encoded);
  assert.equal(decoded.endpoint.id, 'a\ufffd\ufffdb');
});
