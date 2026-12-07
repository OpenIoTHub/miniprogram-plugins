// npm run dev: the endpoint and ports from the command line, the launch
// context, compiling into the packages directory, and the client of the
// Dimina Desktop runtime against a fake runtime.

import assert from 'node:assert/strict';
import { chmod, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { compileInto, endpointFromOptions, portsFromOptions } from '../tools/dev.mjs';
import { buildContext, decodeContext, encodeContext, launchPath, THEMES } from '../tools/lib/context.mjs';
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
  process.stdout.write(JSON.stringify({ baseUrl, protocol: 1, token }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'native-call', id: 7, name: 'x', params: {} }) + '\\n');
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
