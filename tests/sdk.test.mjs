// The helper (sdk/oih.js) inside a fake mini program container: a `wx` that
// records what the helper asks of it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { encodeContext } from '../tools/lib/context.mjs';

const SOURCE = readFileSync(new URL('../sdk/oih.js', import.meta.url), 'utf8');

/** A value of the helper's realm as a plain value of this one. */
const plain = (value) => JSON.parse(JSON.stringify(value));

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
        const socket = { connect: (target) => calls.push(['tcp.connect', target]) };
        calls.push(['createTCPSocket']);
        return socket;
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
  vm.runInNewContext(SOURCE, { module, exports: module.exports, wx, Promise, console }, {
    filename: 'oih.js',
  });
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

test('WebSocket, TCP and UDP use the standard sockets with the device address', () => {
  const { oih, calls } = launched();
  oih.device.webSocket('/events', { tls: true, protocols: ['v1'] });
  const [name, options] = calls.at(-1);
  assert.equal(name, 'connectSocket');
  assert.equal(options.url, 'wss://127.0.0.1:40001/events');
  assert.deepEqual([...options.protocols], ['v1']);
  oih.device.tcp({ port: 23 });
  assert.deepEqual(plain(calls.at(-1)), ['tcp.connect', { address: '127.0.0.1', port: 40002 }]);
  const udp = oih.device.udp();
  udp.send('ping');
  assert.deepEqual(plain(calls.at(-1)), ['udp.send', { address: '127.0.0.1', port: 40001, message: 'ping' }]);
  udp.close();
  assert.deepEqual(plain(calls.at(-1)), ['udp.close']);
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
