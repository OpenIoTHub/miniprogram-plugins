// npm run dev: the endpoint and ports from the command line, the launch
// context, compiling into the packages directory, the client of the Dimina
// Desktop runtime against a fake runtime, and the link the tools provide
// (CONNECT, datagram, mDNS, gateway, config and device records).

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createSocket } from 'node:dgram';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';

import { compileInto, endpointFromOptions, portsFromOptions, startLink } from '../tools/dev.mjs';
import { buildContext, decodeContext, encodeContext, launchPath, THEMES } from '../tools/lib/context.mjs';
import {
  encodeDatagramFrame,
  ipBytes,
  ipText,
  LAN_CAPABILITIES,
  LINK_FEATURES,
  LanBackend,
  parseAuthority,
  readDatagramFrames,
} from '../tools/lib/dev-link.mjs';
import { DiminaDesktop, parseHandshake } from '../tools/lib/dimina-desktop.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { makePlugin, tempDir } from './helpers/temp.mjs';

const declaration = {
  apiLevel: 2,
  id: 'org.test.lamp',
  version: '1.2.3',
  name: 'Lamp',
  author: { name: 'Test' },
  permissions: { ports: [23, 8081] },
};

test('endpoint: address, TXT record and the names that follow from it', () => {
  const { endpoint } = endpointFromOptions({
    device: '[fe80::1]:80',
    txt: ['mac=aabb', 'hw=v2=x'],
    model: 'org.test.lamp',
    mdnsType: '_lamp._tcp',
  });
  assert.deepEqual(endpoint, {
    id: 'aabb',
    name: 'fe80::1:80',
    model: 'org.test.lamp',
    mdnsType: '_lamp._tcp',
    origin: 'lan',
    protocol: 'tcp',
    host: 'fe80::1',
    port: 80,
    remoteHost: null,
    remotePort: null,
    txt: { mac: 'aabb', hw: 'v2=x', model: 'org.test.lamp' },
  });
  assert.deepEqual(endpointFromOptions({ device: 'lamp', protocol: 'sctp', txt: ['=x'] }).problems, [
    '--device must be <host>:<port>, for example 192.168.1.20:80',
    '--protocol must be tcp or udp',
    '--txt =x: must be <key>=<value>',
  ]);
});

test('ports: every declared port on the device, unless mapped elsewhere', () => {
  const { endpoint } = endpointFromOptions({ device: '192.168.1.20:80' });
  assert.deepEqual(portsFromOptions(declaration, endpoint).ports, {
    23: { host: '192.168.1.20', port: 23 },
    8081: { host: '192.168.1.20', port: 8081 },
  });
  assert.deepEqual(portsFromOptions(declaration, endpoint, ['23=127.0.0.1:4023']).ports[23], {
    host: '127.0.0.1',
    port: 4023,
  });
  assert.deepEqual(portsFromOptions(declaration, endpoint, ['22=127.0.0.1:22', '23=x']).problems, [
    '--port 22=127.0.0.1:22: port 22 is not in permissions.ports',
    '--port 23=x: must be <device port>=<host>:<port>',
  ]);
});

test('the launch context and its encoding in the entry path', () => {
  const { endpoint } = endpointFromOptions({ device: '10.0.0.2:80', name: '台灯' });
  const context = buildContext({ declaration, endpoint, match: 'manual', locale: 'zh-CN', dark: true });
  assert.equal(context.apiLevel, 2);
  assert.deepEqual(context.plugin, { id: 'org.test.lamp', version: '1.2.3' });
  assert.deepEqual(context.permissions, { ports: [23, 8081], internet: [] });
  assert.deepEqual(context.ports[23], { host: '10.0.0.2', port: 23 });
  assert.equal(context.app.locale, 'zh-CN');
  assert.equal(context.app.platform, 'dev');
  assert.deepEqual(context.theme, THEMES.dark);

  const path = launchPath('pages/index/index', context);
  const [page, query] = path.split('?');
  assert.equal(page, 'pages/index/index');
  const value = new URLSearchParams(query).get('oih');
  assert.match(value, /^[A-Za-z0-9_-]+$/, 'base64url without padding needs no escaping');
  assert.deepEqual(decodeContext(value), context);
  assert.equal(decodeContext(encodeContext({ name: '台灯 💡' })).name, '台灯 💡');
});

test('compileInto writes <packages>/<appId>/main and keeps the last good build', async (t) => {
  const parent = await tempDir(t);
  const directory = await makePlugin(join(parent, 'src'), 'org.test.dev');
  const { appId } = await readPlugin(directory);
  const packages = join(parent, 'packages');

  assert.equal((await compileInto(directory, packages, appId)).ok, true);
  assert.deepEqual(await readdir(packages), [appId]);
  const files = await readdir(join(packages, appId, 'main'));
  assert.ok(files.includes('logic.js'));

  await writeFile(join(directory, 'pages', 'index', 'index.js'), 'Page({');
  const failed = await compileInto(directory, packages, appId);
  assert.equal(failed.ok, false);
  assert.notEqual(failed.log, '');
  assert.deepEqual(await readdir(join(packages, appId, 'main')), files);
  assert.deepEqual(await readdir(packages), [appId], 'no staging directory is left');
});

test('handshake: only the protocol of Dimina Desktop 1.9 is accepted', () => {
  const token = 'a'.repeat(48);
  const good = { baseUrl: 'http://127.0.0.1:5000/abc/sdk/control/', protocol: 1, token };
  assert.equal(parseHandshake(JSON.stringify(good)).token, token);
  assert.throws(() => parseHandshake('Dimina starting'), /did not start with a handshake/);
  for (const bad of [
    { ...good, protocol: 2 },
    { ...good, baseUrl: 'http://192.168.1.2:5000/abc/sdk/control/' },
    { ...good, baseUrl: 'https://127.0.0.1:5000/abc/sdk/control/' },
    { ...good, baseUrl: 'http://127.0.0.1:5000/abc/' },
    { ...good, token: 'short' },
  ]) {
    assert.throws(() => parseHandshake(JSON.stringify(bad)), /protocol these tools do not know/);
  }
});

/** Waits until `read()` matches `pattern`; fails with the last value after `timeout` ms. */
async function eventually(read, pattern, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!pattern.test(read()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.match(read(), pattern);
}

/** A stand-in for the runtime: the handshake, then the control API in memory. */
const FAKE_RUNTIME = `#!/usr/bin/env node
const http = require('node:http');
const token = 'b'.repeat(48);
const args = process.argv.slice(2);
const windows = [];
let next = 1;
const server = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    const answer = (value, error) => {
      response.writeHead(error ? 400 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(error ? { error } : { value }));
    };
    if (request.headers.authorization !== 'Bearer ' + token) return answer(null, 'unauthorized');
    const method = request.url.split('/').pop();
    const payload = body ? JSON.parse(body) : {};
    if (method === 'open') {
      const window = { id: String(next++), appId: payload.appId, name: payload.name, path: payload.path, args };
      windows.push(window);
      return answer(window);
    }
    if (method === 'windows') return answer(windows);
    if (method === 'close') {
      const index = windows.findIndex((window) => window.id === payload.id);
      if (index < 0) return answer(null, 'no such window');
      windows.splice(index, 1);
      return answer({});
    }
    if (method === 'closeAll') { windows.length = 0; return answer({}); }
    answer(null, 'unknown method');
  });
});
server.listen(0, '127.0.0.1', () => {
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/x/sdk/control/';
  process.stdout.write(JSON.stringify({ baseUrl, protocol: 1, token }) + '\\n' + JSON.stringify({ type: 'native-call', id: 7, name: 'x', params: {} }) + '\\n');
});
process.stdin.on('data', (chunk) => process.stderr.write('stdin ' + chunk));
process.stdin.on('end', () => server.close(() => process.exit(0)));
`;

test('the runtime client opens, lists and closes windows, and stops the runtime', { skip: process.platform === 'win32' }, async (t) => {
  const parent = await tempDir(t);
  const runtimePath = join(parent, 'fake-runtime');
  await writeFile(runtimePath, FAKE_RUNTIME);
  await chmod(runtimePath, 0o755);
  let log = '';
  const runtime = await DiminaDesktop.start({
    runtimePath,
    packagesDir: join(parent, 'packages'),
    dataDir: join(parent, 'data'),
    onLog: (text) => (log += text),
  });
  t.after(() => runtime.dispose());

  const opened = await runtime.open({ appId: 'org_test_lamp', path: 'pages/index/index?oih=e30', name: 'Lamp' });
  assert.equal(opened.appId, 'org_test_lamp');
  assert.deepEqual(opened.args, [
    '--sdk-host',
    '--packages-dir',
    join(parent, 'packages'),
    '--data-dir',
    join(parent, 'data'),
  ]);
  assert.deepEqual((await runtime.windows()).map((window) => window.path), ['pages/index/index?oih=e30']);
  await runtime.close(opened.id);
  assert.deepEqual(await runtime.windows(), []);
  await assert.rejects(runtime.close('42'), /no such window/);

  // Native calls are refused: this host offers no native APIs. The fake
  // runtime echoes its stdin on stderr, which may arrive after the calls above.
  await eventually(() => log, /stdin \{"type":"native-result","id":7,"error":"unsupported"\}/);

  await runtime.dispose();
  assert.equal(runtime.stopped, true);
  await assert.rejects(runtime.windows(), /stopped/);
});

test('the runtime client refuses relative paths and a missing runtime', async () => {
  await assert.rejects(
    DiminaDesktop.start({ runtimePath: 'runtime', packagesDir: '/p', dataDir: '/d' }),
    /runtimePath must be an absolute path/,
  );
  await assert.rejects(
    DiminaDesktop.start({ runtimePath: '/nonexistent/dimina', packagesDir: '/p', dataDir: '/d' }),
    /no Dimina runtime at/,
  );
});

// ------------------------------------------------------------------ the link

const linkDeclaration = (network, id = 'org.test.lamp') => ({ ...declaration, id, permissions: { network } });

/** A link for `network` with its values in a temporary file; closed when the test ends. */
async function devLink(t, network, { id, storeFile, backend } = {}) {
  const file = storeFile ?? join(await tempDir(t), 'account.json');
  const link = await startLink(linkDeclaration(network, id), { storeFile: file, backend });
  t.after(() => link.close());
  return { link, storeFile: file };
}

/** Sends `text` on a new connection and resolves with everything the link answered. */
function exchange(port, text) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, '127.0.0.1');
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks)));
    socket.on('error', reject);
    socket.write(text);
  });
}

/** One request as sdk/link.js sends it: `{ status, headers, json }` of the answer. */
async function call(link, method, path, { body, token = link.token } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const head =
    `${method} ${path} HTTP/1.1\r\nHost: ${link.url.slice(7)}\r\nConnection: close\r\n` +
    (token === null ? '' : `Authorization: Bearer ${token}\r\n`) +
    (payload ? `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n` : '') +
    '\r\n';
  const answer = (await exchange(link.port, head + payload)).toString('utf8');
  const end = answer.indexOf('\r\n\r\n');
  const [line, ...lines] = answer.slice(0, end).split('\r\n');
  const headers = Object.fromEntries(
    lines.map((header) => [header.slice(0, header.indexOf(':')).toLowerCase(), header.slice(header.indexOf(':') + 1).trim()]),
  );
  const text = answer.slice(end + 4);
  return { status: Number(line.split(' ')[1]), headers, json: text === '' ? null : JSON.parse(text) };
}

/** Collects what `socket` receives until `done(bytes)` is true. */
function receiveUntil(socket, done, timeout = 5000) {
  return new Promise((resolve, reject) => {
    let bytes = Buffer.alloc(0);
    const timer = setTimeout(() => reject(new Error(`timed out with ${JSON.stringify(bytes.toString('latin1'))}`)), timeout);
    const onData = (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (!done(bytes)) return;
      clearTimeout(timer);
      socket.off('data', onData);
      resolve(bytes);
    };
    socket.on('data', onData);
  });
}

test('link: the launch context names the link and the declared channels in the app\'s order', async (t) => {
  const { link } = await devLink(t, ['mdns', 'tcp', 'zigbee']);
  const member = link.launchContext();
  assert.deepEqual(member, {
    url: `http://127.0.0.1:${link.port}`,
    token: link.token,
    gateway: '',
    lan: true,
    network: ['tcp', 'mdns'],
    device: '',
    features: LINK_FEATURES,
  });
  assert.match(link.token, /^[A-Za-z0-9_-]{32}$/, '24 random bytes, base64url without padding');
  assert.equal(link.launchContext({ device: 'abc' }).device, 'abc');

  const { endpoint } = endpointFromOptions({ device: '10.0.0.2:80' });
  const context = buildContext({ declaration, endpoint, match: 'manual', link: member });
  assert.deepEqual(context.link, member);
  assert.equal('link' in buildContext({ declaration, endpoint, match: 'manual' }), false);
});

test('link: OPTIONS needs no token, everything else does', async (t) => {
  const { link } = await devLink(t, ['tcp']);
  const options = await call(link, 'OPTIONS', '/v1/config', { token: null });
  assert.equal(options.status, 204);
  assert.equal(options.headers['access-control-allow-origin'], '*');
  assert.equal(options.headers['access-control-allow-headers'], 'Authorization, Content-Type');
  assert.equal(options.headers['access-control-allow-methods'], 'GET, PUT, POST, DELETE');
  assert.equal(options.json, null);

  for (const token of [null, 'wrong']) {
    const answer = await call(link, 'GET', '/v1/gateway', { token });
    assert.equal(answer.status, 401);
    assert.deepEqual(answer.json, { error: 'missing or wrong link token' });
  }
  assert.equal((await call(link, 'GET', '/v1/nothing')).status, 404);
  assert.equal((await call(link, 'POST', '/v1/gateway')).status, 405);
  assert.equal((await exchange(link.port, 'nonsense\r\n\r\n')).toString().split('\r\n')[0], 'HTTP/1.1 400 Bad Request');
});

test('link: the gateway is this computer, with mdns and datagram (broadcast, multicast)', async (t) => {
  const { link } = await devLink(t, ['datagram', 'mdns']);
  const answer = await call(link, 'GET', '/v1/gateway');
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json, {
    gateway: '',
    lan: true,
    network: ['datagram', 'mdns'],
    capabilities: LAN_CAPABILITIES,
    features: LINK_FEATURES,
  });
});

test('link: CONNECT reaches a TCP server, bytes sent with the request included', async (t) => {
  const echo = createServer((socket) => socket.pipe(socket));
  await new Promise((resolve) => echo.listen(0, '127.0.0.1', resolve));
  t.after(() => echo.close());
  const target = `127.0.0.1:${echo.address().port}`;
  const { link } = await devLink(t, ['tcp']);

  const socket = createConnection(link.port, '127.0.0.1');
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Bearer ${link.token}\r\n\r\nhello`);
  const established = 'HTTP/1.1 200 Connection Established\r\n\r\n';
  const first = await receiveUntil(socket, (bytes) => bytes.toString('latin1').endsWith('hello'));
  assert.equal(first.toString('latin1'), `${established}hello`);
  socket.write(' world');
  assert.equal((await receiveUntil(socket, (bytes) => bytes.length >= 6)).toString(), ' world');
  socket.end();
  await once(socket, 'close');
});

test('link: CONNECT is refused for an undeclared channel, a bad target and an unreachable host', async (t) => {
  const { link: noTcp } = await devLink(t, ['mdns']);
  const refused = await call(noTcp, 'CONNECT', '127.0.0.1:9');
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.json, { error: 'the mini program did not declare "tcp" in permissions.network' });

  const { link } = await devLink(t, ['tcp']);
  for (const target of ['127.0.0.1', '127.0.0.1:0', ':80', '[::1]80']) {
    assert.equal((await call(link, 'CONNECT', target)).status, 400, target);
  }
  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const unreachable = await call(link, 'CONNECT', `127.0.0.1:${port}`);
  assert.equal(unreachable.status, 502);
  assert.match(unreachable.json.error, new RegExp(`^cannot reach 127\\.0\\.0\\.1:${port}: `));
});

test('link: datagram frames go out of a UDP socket of this computer and the answers come back', async (t) => {
  const peer = createSocket('udp4');
  peer.on('message', (message, from) => peer.send(Buffer.concat([Buffer.from('re:'), message]), from.port, from.address));
  await new Promise((resolve) => peer.bind(0, '127.0.0.1', resolve));
  t.after(() => peer.close());
  const { link } = await devLink(t, ['datagram']);

  const socket = createConnection(link.port, '127.0.0.1');
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  const frame = encodeDatagramFrame(Uint8Array.of(127, 0, 0, 1), peer.address().port, Buffer.from('ping'));
  socket.write(
    `GET /v1/datagram HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${link.token}\r\n` +
      'Upgrade: oih-datagram\r\nConnection: Upgrade\r\n\r\n',
  );
  socket.write(frame);
  const head = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: oih-datagram\r\nConnection: Upgrade\r\n\r\n';
  const bytes = await receiveUntil(socket, (received) => received.length >= head.length + 2 + 1 + 4 + 2 + 7);
  assert.equal(bytes.subarray(0, head.length).toString('latin1'), head);
  const packets = [];
  const { rest } = readDatagramFrames(bytes.subarray(head.length), (packet) => packets.push(packet));
  assert.equal(rest.length, 0);
  assert.equal(packets.length, 1);
  assert.deepEqual([...packets[0].ip], [127, 0, 0, 1]);
  assert.equal(packets[0].port, peer.address().port);
  assert.equal(Buffer.from(packets[0].data).toString(), 're:ping');

  // A frame without a body ends the channel.
  socket.write(Buffer.from([0, 0]));
  await once(socket, 'close');
});

test('link: the datagram upgrade needs the channel, GET and the Upgrade header', async (t) => {
  const { link: noDatagram } = await devLink(t, ['tcp']);
  const upgrade = { Upgrade: 'oih-datagram' };
  const request = (link, method, headers) =>
    exchange(
      link.port,
      `${method} /v1/datagram HTTP/1.1\r\nAuthorization: Bearer ${link.token}\r\n` +
        Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('') +
        '\r\n',
    ).then((bytes) => bytes.toString('latin1').split('\r\n')[0]);
  assert.equal(await request(noDatagram, 'GET', upgrade), 'HTTP/1.1 403 Forbidden');
  const { link } = await devLink(t, ['datagram']);
  assert.equal(await request(link, 'GET', {}), 'HTTP/1.1 426 Upgrade Required');
  assert.equal(await request(link, 'POST', upgrade), 'HTTP/1.1 405 Method Not Allowed');
});

test('link: mDNS browses with the timeout clamped to 500–10000 ms', async (t) => {
  const asked = [];
  const service = {
    name: 'living-light',
    type: '_esphomelib._tcp',
    domain: 'local',
    hostname: 'living-light.local.',
    port: 6053,
    text: ['version=1.0'],
    ttl: 120,
    addripv4: ['192.168.1.20'],
    addripv6: [],
  };
  const backend = new LanBackend({
    mdns: async (type, timeout) => {
      asked.push([type, timeout]);
      return [service];
    },
  });
  const { link } = await devLink(t, ['mdns'], { backend });
  const found = await call(link, 'POST', '/v1/mdns', { body: { type: '_esphomelib._tcp', timeout: 50 } });
  assert.equal(found.status, 200);
  assert.deepEqual(found.json, { services: [service] });
  await call(link, 'POST', '/v1/mdns', { body: { type: '_hap._udp', timeout: 60000 } });
  await call(link, 'POST', '/v1/mdns', { body: { type: '_hap._tcp' } });
  assert.deepEqual(asked, [
    ['_esphomelib._tcp', 500],
    ['_hap._udp', 10000],
    ['_hap._tcp', 3000],
  ]);
  assert.equal((await call(link, 'POST', '/v1/mdns', { body: { type: 'hap' } })).status, 400);
  assert.equal((await call(link, 'POST', '/v1/mdns', { body: ['_hap._tcp'] })).status, 400);
  assert.equal((await call(link, 'GET', '/v1/mdns')).status, 405);

  const { link: noMdns } = await devLink(t, ['tcp'], { backend });
  assert.equal((await call(noMdns, 'POST', '/v1/mdns', { body: { type: '_hap._tcp' } })).status, 403);
});

test('link: config values of the mini program and of one device', async (t) => {
  const { link, storeFile } = await devLink(t, []);
  assert.deepEqual((await call(link, 'GET', '/v1/config')).json, { values: {} });
  assert.equal((await call(link, 'GET', '/v1/config/identity')).status, 404);

  assert.equal((await call(link, 'PUT', '/v1/config/identity', { body: { value: { key: 'abc' } } })).status, 204);
  assert.equal((await call(link, 'PUT', '/v1/config/psk?device=lamp-1', { body: { value: 'secret' } })).status, 204);
  assert.deepEqual((await call(link, 'GET', '/v1/config/identity')).json, { value: { key: 'abc' } });
  assert.deepEqual((await call(link, 'GET', '/v1/config')).json, { values: { identity: { key: 'abc' } } });
  assert.deepEqual((await call(link, 'GET', '/v1/config?device=lamp-1')).json, { values: { psk: 'secret' } });

  // Stored under the app's keys, with "v" and "updated".
  const { entries } = JSON.parse(await readFile(storeFile, 'utf8'));
  assert.deepEqual(Object.keys(entries).sort(), ['oih.mp.org.test.lamp:c.identity', 'oih.mp.org.test.lamp:d.lamp-1.psk']);
  assert.equal(entries['oih.mp.org.test.lamp:c.identity'].v, 1);
  assert.ok(Number.isInteger(entries['oih.mp.org.test.lamp:c.identity'].updated));

  assert.equal((await call(link, 'DELETE', '/v1/config/identity')).status, 204);
  assert.equal((await call(link, 'DELETE', '/v1/config/identity')).status, 204, 'removing twice is fine');
  assert.deepEqual((await call(link, 'GET', '/v1/config')).json, { values: {} });

  const bad = await call(link, 'GET', '/v1/config/.hidden');
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { error: 'invalid config key: .hidden' });
  assert.equal((await call(link, 'GET', '/v1/config?device=a%20b')).status, 400);
  assert.equal((await call(link, 'PUT', '/v1/config/x', { body: { other: 1 } })).status, 400);
  assert.equal((await call(link, 'POST', '/v1/config')).status, 405);
  assert.equal((await call(link, 'PATCH', '/v1/config/x')).status, 405);
  assert.equal((await call(link, 'GET', '/v1/config/a/b')).status, 404);
});

test('link: a value is at most 32 KiB, a mini program at most 256 KiB', async (t) => {
  const { link } = await devLink(t, []);
  const large = await call(link, 'PUT', '/v1/config/large', { body: { value: 'x'.repeat(33000) } });
  assert.equal(large.status, 413);
  for (let i = 0; i < 8; i++) {
    assert.equal((await call(link, 'PUT', `/v1/config/k${i}`, { body: { value: 'x'.repeat(31000) } })).status, 204);
  }
  const full = await call(link, 'PUT', '/v1/config/k8', { body: { value: 'x'.repeat(31000) } });
  assert.equal(full.status, 507);
  assert.match(full.json.error, /^config under oih\.mp\.org\.test\.lamp: would exceed 262144 bytes$/);
  // Replacing a value counts it once.
  assert.equal((await call(link, 'PUT', '/v1/config/k0', { body: { value: 'x'.repeat(31000) } })).status, 204);
});

test('link: device records of the mini program', async (t) => {
  const { link, storeFile } = await devLink(t, []);
  const { link: other } = await devLink(t, [], { id: 'org.test.fan', storeFile });

  const added = await call(link, 'POST', '/v1/devices', {
    body: { name: ' 客厅灯 ', room: ' ', hints: { mdnsType: '_esphomelib._tcp', instance: 'living-light' } },
  });
  assert.equal(added.status, 200);
  const record = added.json.device;
  assert.match(record.id, /^[0-9a-f]{32}$/);
  assert.equal(record.plugin, 'org.test.lamp');
  assert.equal(record.name, '客厅灯', 'spaces around the name are dropped');
  assert.equal(record.gateway, '');
  assert.equal(record.room, '');
  assert.deepEqual(record.hints, { mdnsType: '_esphomelib._tcp', instance: 'living-light' });
  assert.equal(record.v, 1);
  assert.ok(Number.isInteger(record.updated));

  assert.deepEqual((await call(link, 'GET', '/v1/devices')).json, { devices: [record] });
  assert.deepEqual((await call(link, 'GET', `/v1/devices/${record.id}`)).json, { device: record });

  // Only the members given are replaced; none given changes nothing.
  const moved = await call(link, 'PUT', `/v1/devices/${record.id}`, { body: { room: 'Living room ' } });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.device.room, 'Living room');
  assert.equal(moved.json.device.name, '客厅灯');
  assert.deepEqual(moved.json.device.hints, record.hints);
  assert.ok(moved.json.device.updated > record.updated);
  const unchanged = await call(link, 'PUT', `/v1/devices/${record.id}`, { body: { other: 1 } });
  assert.deepEqual(unchanged.json, moved.json);

  // Another mini program does not see it.
  assert.deepEqual((await call(other, 'GET', '/v1/devices')).json, { devices: [] });
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const answer = await call(other, method, `/v1/devices/${record.id}`, method === 'PUT' ? { body: { name: 'x' } } : {});
    assert.equal(answer.status, 404, method);
  }

  // Removing the device removes what the mini program kept for it.
  await call(link, 'PUT', `/v1/config/psk?device=${record.id}`, { body: { value: 'secret' } });
  await call(link, 'PUT', '/v1/config/identity', { body: { value: 1 } });
  assert.equal((await call(link, 'DELETE', `/v1/devices/${record.id}`)).status, 200);
  assert.equal((await call(link, 'GET', `/v1/devices/${record.id}`)).status, 404);
  assert.deepEqual((await call(link, 'GET', `/v1/config?device=${record.id}`)).json, { values: {} });
  assert.deepEqual((await call(link, 'GET', '/v1/config')).json, { values: { identity: 1 } });
});

test('link: device records are checked like the app checks them', async (t) => {
  const { link } = await devLink(t, []);
  const add = (body) => call(link, 'POST', '/v1/devices', { body });
  const refused = async (answer, status, error) => {
    const { status: got, json } = await answer;
    assert.deepEqual({ status: got, json }, { status, json: { error } });
  };
  await refused(add([]), 400, 'body must be a JSON object');
  await refused(add({}), 400, '"name" must be a string');
  await refused(add({ name: '   ' }), 400, 'a device name must not be empty');
  await refused(add({ name: 'x', room: 1 }), 400, '"room" must be a string');
  await refused(add({ name: 'x', hints: [] }), 400, '"hints" must be a JSON object');
  await refused(add({ name: 'n'.repeat(65) }), 413, 'a device name has at most 64 characters');
  await refused(add({ name: 'x', hints: { blob: 'h'.repeat(4097) } }), 413, 'hints are larger than 4096 bytes');
  assert.equal((await add({ name: '💡'.repeat(64) })).status, 200, '64 characters, 128 UTF-16 units');

  await refused(call(link, 'GET', '/v1/devices/not%20an%20id'), 400, 'a device id has 1 to 64 letters, digits, "_" or "-"');
  await refused(call(link, 'GET', '/v1/devices/'), 404, 'no such link resource');
  await refused(call(link, 'PUT', '/v1/devices/abc', { body: { name: 1 } }), 400, '"name" must be a string');
  await refused(call(link, 'PUT', '/v1/devices/abc', { body: { name: 'x' } }), 404, 'no such device');
  assert.equal((await call(link, 'DELETE', '/v1/devices')).status, 405);
  assert.equal((await call(link, 'POST', '/v1/devices/abc')).status, 405);

  const names = ['b', 'a', 'c'];
  for (const name of names) await add({ name });
  const listed = (await call(link, 'GET', '/v1/devices')).json.devices.map((record) => record.name);
  assert.deepEqual(listed, ['a', 'b', 'c', '💡'.repeat(64)], 'sorted by name');
});

test('link: the device records of a mini program take at most 256 KiB, apart from its values', async (t) => {
  const { link } = await devLink(t, []);
  await call(link, 'PUT', '/v1/config/large', { body: { value: 'x'.repeat(31000) } });
  const hints = { blob: 'h'.repeat(4000) };
  let added = 0;
  let answer;
  for (;;) {
    answer = await call(link, 'POST', '/v1/devices', { body: { name: `d${added}`, hints } });
    if (answer.status !== 200) break;
    added++;
    assert.ok(added < 80, 'the limit was not applied');
  }
  assert.equal(answer.status, 507);
  assert.equal(answer.json.error, 'device records of org.test.lamp would exceed 262144 bytes');
  assert.ok(added >= 60 && added <= 63, `${added} records of about 4.2 KB fit`);
});

test('link helpers: addresses, CONNECT targets and datagram frames', () => {
  assert.deepEqual([...ipBytes('192.168.1.20')], [192, 168, 1, 20]);
  assert.deepEqual([...ipBytes('::ffff:10.0.0.1')], [10, 0, 0, 1]);
  assert.deepEqual([...ipBytes('fe80::1%en0')], [0xfe, 0x80, ...new Array(13).fill(0), 1]);
  assert.equal(ipBytes('lamp.local'), null);
  assert.equal(ipText(ipBytes('fe80::1:2')), 'fe80:0:0:0:0:0:1:2');

  assert.deepEqual(parseAuthority('[fe80::1]:80'), { host: 'fe80::1', port: 80 });
  assert.deepEqual(parseAuthority('lamp.local:6053'), { host: 'lamp.local', port: 6053 });
  assert.throws(() => parseAuthority('lamp.local:65536'), /host:port/);

  const frame = encodeDatagramFrame(ipBytes('ff02::fb'), 5353, Buffer.from('q'));
  assert.equal(frame.length, 2 + 1 + 16 + 2 + 1);
  const packets = [];
  const unknownFamily = Buffer.from([0, 1, 9]);
  const { rest } = readDatagramFrames(Buffer.concat([unknownFamily, frame, frame.subarray(0, 5)]), (p) => packets.push(p));
  assert.equal(packets.length, 1);
  assert.equal(ipText(packets[0].ip), 'ff02:0:0:0:0:0:0:fb');
  assert.equal(packets[0].port, 5353);
  assert.equal(rest.length, 5);
  assert.deepEqual(readDatagramFrames(Buffer.from([0, 2, 4, 1]), () => {}), {
    error: 'datagram frame shorter than its header',
  });
});
