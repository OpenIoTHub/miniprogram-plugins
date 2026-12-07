// The development host: it must behave like the host in the app (same paths,
// same launch context, same permissions, same host methods).

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';

import { WebSocket } from 'ws';

import { endpointFromOptions, matchOf } from '../tools/dev.mjs';
import { callHost, closed, nextMessage, openSocket, rawRequest, startSession } from './helpers/session.mjs';
import { makePlugin, tempDir } from './helpers/temp.mjs';

const SWITCH = 'examples/com.example.demo-switch';
const TEMPLATE = 'examples/com.example.template';

/** A port of this computer on which nothing listens. */
async function unusedPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('launch context: the endpoint, how it was matched, the permissions, the app', async (t) => {
  const { host, base, device } = await startSession(t, SWITCH, { locale: 'zh-CN', dark: true });
  const context = await (await fetch(`${base}_oih/context`)).json();
  assert.deepEqual(context, host.context());
  assert.equal(context.apiLevel, 1);
  assert.equal(context.baseUrl, base);
  assert.deepEqual(context.plugin, { id: 'com.example.demo-switch', version: '1.0.0' });
  assert.equal(context.match, 'txt');
  assert.equal(context.endpoint.host, '127.0.0.1');
  assert.equal(context.endpoint.port, device.port);
  assert.equal(context.endpoint.model, 'com.example.demo-switch');
  assert.equal(context.endpoint.txt.model, 'com.example.demo-switch');
  assert.deepEqual(context.permissions, { ports: true, internet: [] });
  assert.equal(context.app.locale, 'zh-CN');
  assert.equal(context.app.platform, 'dev');
  assert.equal(context.theme.dark, true);
  assert.match(context.theme.primary, /^#[0-9a-f]{6}$/);
});

test('the SDK is served with the launch context filled in', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  const response = await fetch(`${base}_oih/sdk.js`);
  assert.match(response.headers.get('content-type'), /^application\/javascript/);
  const sdk = await response.text();
  assert.ok(!sdk.includes('/*__OIH_CONTEXT__*/null'));
  assert.ok(sdk.includes(`var context = ${JSON.stringify(host.context())};`));
});

test('the files of the mini program are served below the session, with the policy', async (t) => {
  const { host, base, device } = await startSession(t, SWITCH);
  const entry = await fetch(`${base}index.html`);
  assert.equal(entry.status, 200);
  assert.match(entry.headers.get('content-type'), /^text\/html/);
  assert.ok((await entry.text()).includes('<script src="_oih/sdk.js"></script>'));
  assert.equal((await fetch(base)).status, 200);
  assert.equal((await fetch(`${base}app.js`)).status, 200);
  assert.equal((await fetch(`${base}missing.js`)).status, 404);

  const policy = entry.headers.get('content-security-policy');
  assert.equal(policy, host.contentSecurityPolicy);
  assert.match(policy, /default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:;/);
  assert.ok(policy.includes(`connect-src 'self' ws://127.0.0.1:${host.port} http://127.0.0.1:${device.port} `));
  assert.match(policy, /object-src 'none'/);
  assert.equal(entry.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(entry.headers.get('cache-control'), 'no-store');
});

test('declared internet origins are added to the policy, nothing else', async (t) => {
  const { host } = await startSession(t, TEMPLATE);
  assert.ok(!host.contentSecurityPolicy.includes('example.com'));
  host.manifest = {
    ...host.manifest,
    permissions: { internet: ['https://api.example.com', 'wss://*.example.com'] },
  };
  assert.deepEqual(host.context().permissions, {
    ports: false,
    internet: ['https://api.example.com', 'wss://*.example.com'],
  });
  const policy = host.contentSecurityPolicy.split('; ');
  assert.ok(policy.find((part) => part.startsWith('connect-src ')).endsWith(' https://api.example.com wss://*.example.com'));
  assert.ok(policy.find((part) => part.startsWith('img-src ')).endsWith(' https://api.example.com wss://*.example.com'));
  // Scripts never come from the internet.
  assert.equal(policy[0], "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:");
  assert.ok(!policy.some((part) => part.startsWith('script-src')));
});

test('nothing outside the directory of the mini program can be read', async (t) => {
  const { base } = await startSession(t, SWITCH);
  for (const path of [
    '/dev/../package.json',
    '/dev/%2e%2e/package.json',
    '/dev/..%2fpackage.json',
    '/dev/..%5cpackage.json',
    '/dev/%2e%2e%2f%2e%2e%2fpackage.json',
    '/dev//etc/hosts',
    '/dev/.hidden',
    '/dev/sub/../../package.json',
  ]) {
    const { status, text } = await rawRequest(base, path);
    assert.equal(status, 404, path);
    assert.ok(!text.includes('openiothub-miniprogram-plugins'), path);
  }
});

test('files that a package cannot contain are not served either', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.hidden');
  await writeFile(join(directory, '.env'), 'SECRET=1');
  await writeFile(join(directory, 'my file.js'), 'SECRET=1');
  await mkdir(join(directory, 'sub'));
  await writeFile(join(directory, 'sub', 'index.html'), '<p>sub</p>');
  const { base } = await startSession(t, directory);
  assert.equal((await rawRequest(base, '/dev/.env')).status, 404);
  assert.equal((await rawRequest(base, '/dev/my%20file.js')).status, 404);
  // A directory is its index.html.
  assert.equal((await rawRequest(base, '/dev/sub/')).text, '<p>sub</p>');
});

test('requests by another host name or from another origin are refused', async (t) => {
  const { base, host } = await startSession(t, SWITCH);
  const own = `http://127.0.0.1:${host.port}`;
  assert.equal((await rawRequest(base, '/dev/_oih/context', { headers: { host: 'evil.example' } })).status, 404);
  assert.equal(
    (await rawRequest(base, '/dev/_oih/context', { headers: { host: `evil.example:${host.port}` } })).status,
    404,
  );
  const foreign = await rawRequest(base, '/dev/_oih/api/storage.keys', {
    method: 'POST',
    headers: { origin: 'http://evil.example' },
  });
  assert.equal(foreign.status, 403);
  assert.equal(JSON.parse(foreign.text).error.code, 'permission_denied');
  const sameOrigin = await rawRequest(base, '/dev/_oih/api/storage.keys', {
    method: 'POST',
    headers: { origin: own },
  });
  assert.equal(sameOrigin.status, 200);

  const socket = new WebSocket(`ws://127.0.0.1:${host.port}/dev/_oih/tcp`, 'binary', {
    origin: 'http://evil.example',
  });
  const [error] = await once(socket, 'error');
  assert.match(error.message, /403/);
});

test('HTTP: requests reach the device and its answers come back', async (t) => {
  const { base, device } = await startSession(t, SWITCH);
  const status = await fetch(`${base}_oih/http/api/status`);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).on, false);
  assert.ok(status.headers.get('content-security-policy'));

  const switched = await fetch(`${base}_oih/http/api/switch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on: true }),
  });
  assert.equal((await switched.json()).on, true);
  assert.equal(device.on, true);

  // Errors of the device are passed on as they are.
  const refused = await fetch(`${base}_oih/http/api/brightness`, { method: 'POST', body: '{"value":500}' });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /0 to 100/);
});

test('HTTP: redirects and cookies of the device stay inside the session', async (t) => {
  const { base } = await startSession(t, SWITCH);
  const redirect = await fetch(`${base}_oih/http/old-status`, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), '/dev/_oih/http/api/status');
  assert.equal((await (await fetch(`${base}_oih/http/old-status`)).json()).model, 'com.example.demo-switch');

  const session = await fetch(`${base}_oih/http/api/session`, { method: 'POST' });
  const { sid } = await session.json();
  const cookie = session.headers.get('set-cookie');
  assert.equal(cookie, `sid=${sid}; Path=/dev/_oih/http/api; HttpOnly`);
  const echoed = await fetch(`${base}_oih/http/api/session`, { headers: { cookie: `sid=${sid}` } });
  assert.deepEqual(await echoed.json(), { sid });
});

test('HTTP: a device that does not answer gives 502 with the reason as JSON', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  host.endpoint = { ...host.endpoint, port: await unusedPort() };
  const response = await fetch(`${base}_oih/http/api/status`);
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'unreachable');
});

test('other ports of the device need the ports permission', async (t) => {
  const { base, device } = await startSession(t, TEMPLATE);
  const denied = await fetch(`${base}_oih/http@${device.consolePort}/`);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, 'permission_denied');
  assert.equal((await callHost(base, 'device.reach', { port: device.consolePort })).body.error.code, 'permission_denied');
  // Naming the port of the endpoint itself is the endpoint itself.
  assert.equal((await fetch(`${base}_oih/http@${device.port}/api/status`)).status, 200);
  assert.deepEqual((await callHost(base, 'device.reach', { port: device.port })).body, {
    ok: true,
    result: { port: device.port },
  });

  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}_oih/tcp@${device.consolePort}`, 'binary');
  const [error] = await once(socket, 'error');
  assert.match(error.message, /403/);
});

test('WebSocket: the device\'s own WebSocket is proxied', async (t) => {
  const { base, device } = await startSession(t, SWITCH);
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}_oih/ws/events`);
  assert.equal(JSON.parse(await nextMessage(socket)).on, false);
  device.setOn(true);
  assert.equal(JSON.parse(await nextMessage(socket)).on, true);
  socket.close();
  await closed(socket);
});

test('TCP: messages become bytes of the connection and back', async (t) => {
  const { base, device } = await startSession(t, SWITCH);
  const socket = await openSocket(base, `_oih/tcp@${device.consolePort}`, 'binary');
  assert.equal(socket.protocol, 'binary');
  socket.send('echo hello\n');
  assert.equal((await nextMessage(socket)).toString(), 'hello\n');
  socket.send(Buffer.from('toggle\n'));
  assert.equal((await nextMessage(socket)).toString(), 'ok on\n');
  assert.equal(device.on, true);
  // The device closes the connection: close code 1000.
  socket.send('quit\n');
  assert.equal((await nextMessage(socket)).toString(), 'bye\n');
  assert.deepEqual(await closed(socket), { code: 1000, reason: 'closed by the device' });
});

test('TCP: the port of the endpoint itself needs no permission', async (t) => {
  const { base } = await startSession(t, TEMPLATE);
  const socket = await openSocket(base, '_oih/tcp', 'binary');
  socket.send('GET /api/status HTTP/1.1\r\nhost: device\r\nconnection: close\r\n\r\n');
  let received = '';
  socket.on('message', (data) => { received += data.toString(); });
  await closed(socket);
  assert.match(received, /^HTTP\/1\.1 200 OK/);
  assert.match(received, /"model":"com\.example\.demo-switch"/);
});

test('TCP: when the device cannot be connected the socket closes with 4500 and the reason', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  host.endpoint = { ...host.endpoint, port: await unusedPort() };
  const socket = await openSocket(base, '_oih/tcp', 'binary');
  const { code, reason } = await closed(socket);
  assert.equal(code, 4500);
  assert.match(reason, /^connect failed: /);
});

test('UDP: one message is one datagram, answers of the device come back', async (t) => {
  const { base, device } = await startSession(t, SWITCH);
  const socket = await openSocket(base, `_oih/udp@${device.consolePort}`, 'binary');
  socket.send('status');
  assert.equal(JSON.parse(await nextMessage(socket)).model, 'com.example.demo-switch');
  socket.send(Buffer.from([0, 1, 2, 255]));
  assert.deepEqual([...(await nextMessage(socket))], [0, 1, 2, 255]);
  socket.close();
  await closed(socket);
});

test('socket paths refuse plain requests, unknown paths do not exist', async (t) => {
  const { base } = await startSession(t, SWITCH);
  const plain = await fetch(`${base}_oih/tcp`);
  assert.equal(plain.status, 400);
  assert.equal((await plain.json()).error.code, 'bad_request');
  assert.equal((await fetch(`${base}_oih/ftp/x`)).status, 404);
  assert.equal((await fetch(`${base}_oih/http@99999/`)).status, 400);
});

test('host methods: every answer is JSON, also the errors', async (t) => {
  const { base } = await startSession(t, SWITCH);
  assert.deepEqual(await callHost(base, 'ui.setTitle', { title: 'Hello' }), {
    status: 200,
    body: { ok: true, result: null },
  });
  assert.deepEqual(await callHost(base, 'no.such.method'), {
    status: 404,
    body: { ok: false, error: { code: 'unknown_method', message: 'no such method: no.such.method' } },
  });
  assert.deepEqual(await callHost(base, 'ui.setTitle', {}), {
    status: 400,
    body: { ok: false, error: { code: 'bad_request', message: '"title" must be a string' } },
  });

  const get = await fetch(`${base}_oih/api/ui.close`);
  assert.equal(get.status, 405);
  assert.equal((await get.json()).error.code, 'bad_request');
  const notJson = await fetch(`${base}_oih/api/ui.toast`, { method: 'POST', body: '{' });
  assert.equal(notJson.status, 400);
  assert.equal((await notJson.json()).error.message, 'body is not JSON');
  const list = await fetch(`${base}_oih/api/ui.toast`, { method: 'POST', body: '[1]' });
  assert.equal((await list.json()).error.message, 'body must be a JSON object');
  const large = await fetch(`${base}_oih/api/ui.copy`, {
    method: 'POST',
    body: JSON.stringify({ text: 'x'.repeat(3 << 20) }),
  });
  assert.equal(large.status, 413);
  assert.equal((await large.json()).error.code, 'bad_request');
});

test('host methods: links are opened only after the user agreed', async (t) => {
  const { base } = await startSession(t, SWITCH);
  // No page of the app is there to ask the user.
  assert.deepEqual((await callHost(base, 'ui.openExternal', { url: 'https://example.com/' })).body, {
    ok: true,
    result: { opened: false },
  });
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'intent://x', 'not a url']) {
    assert.equal((await callHost(base, 'ui.openExternal', { url })).body.error.code, 'bad_request', url);
  }
});

test('host methods: renaming the device changes the launch context', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  assert.deepEqual((await callHost(base, 'device.rename', { name: '  Desk lamp ' })).body, {
    ok: true,
    result: { name: 'Desk lamp' },
  });
  assert.equal(host.context().endpoint.name, 'Desk lamp');
  assert.equal((await callHost(base, 'device.rename', { name: '   ' })).body.error.code, 'bad_request');
});

test('storage: values of the mini program and values per device are apart', async (t) => {
  const { base } = await startSession(t, SWITCH);
  const call = async (method, args) => (await callHost(base, `storage.${method}`, args)).body;
  assert.deepEqual(await call('get', { key: 'a' }), { ok: true, result: { value: null } });
  await call('set', { key: 'a', value: { n: 1, list: [true, null, 'x'] } });
  await call('set', { scope: 'device', key: 'a', value: 2 });
  await call('set', { scope: 'device', key: 'b', value: 'text' });
  assert.deepEqual((await call('get', { key: 'a' })).result.value, { n: 1, list: [true, null, 'x'] });
  assert.equal((await call('get', { scope: 'device', key: 'a' })).result.value, 2);
  assert.deepEqual((await call('keys', {})).result.keys, ['a']);
  assert.deepEqual((await call('keys', { scope: 'device' })).result.keys, ['a', 'b']);

  await call('remove', { scope: 'device', key: 'a' });
  assert.deepEqual((await call('keys', { scope: 'device' })).result.keys, ['b']);
  await call('clear', { scope: 'device' });
  assert.deepEqual((await call('keys', { scope: 'device' })).result.keys, []);
  assert.deepEqual((await call('keys', {})).result.keys, ['a']);

  assert.equal((await call('get', { scope: 'everything', key: 'a' })).error.code, 'bad_request');
  assert.equal((await call('set', { key: 'a' })).error.code, 'bad_request');
  assert.equal((await call('set', { key: '', value: 1 })).error.code, 'bad_request');
});

test('storage: at most 1 MiB, and what was stored survives a restart', async (t) => {
  const { base, storageFile, host } = await startSession(t, SWITCH);
  await callHost(base, 'storage.set', { key: 'kept', value: 'yes' });
  const tooMuch = await callHost(base, 'storage.set', { key: 'big', value: 'x'.repeat(1 << 20) });
  assert.equal(tooMuch.status, 507);
  assert.equal(tooMuch.body.error.code, 'quota_exceeded');
  assert.deepEqual((await callHost(base, 'storage.keys')).body.result.keys, ['kept']);

  await host.storageWrites;
  assert.deepEqual(JSON.parse(await readFile(storageFile, 'utf8')), { 'p:kept': 'yes' });
  const again = await startSession(t, SWITCH, { storageFile });
  assert.equal((await callHost(again.base, 'storage.get', { key: 'kept' })).body.result.value, 'yes');
});

test('the shell page is told what the mini program asks of the app', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  const shell = await fetch(`${host.shellUrl}__shell/events`);
  const reader = shell.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const nextEvent = async () => {
    for (;;) {
      const end = buffered.indexOf('\n\n');
      if (end >= 0) {
        const block = buffered.slice(0, end).trim();
        buffered = buffered.slice(end + 2);
        if (block.startsWith('data: ')) return JSON.parse(block.slice('data: '.length));
        continue;
      }
      const { value, done } = await reader.read();
      assert.ok(!done, 'the event stream ended');
      buffered += decoder.decode(value, { stream: true });
    }
  };
  t.after(() => reader.cancel());

  await callHost(base, 'ui.toast', { message: 'Saved', error: true });
  assert.deepEqual(await nextEvent(), { type: 'toast', message: 'Saved', error: true });
  assert.deepEqual(await nextEvent(), {
    type: 'call',
    method: 'ui.toast',
    args: { message: 'Saved', error: true },
    result: null,
  });

  // A link: the shell is asked, and its answer decides.
  const pending = callHost(base, 'ui.openExternal', { url: 'https://example.com/docs' });
  const question = await nextEvent();
  assert.equal(question.type, 'openExternal');
  assert.equal(question.url, 'https://example.com/docs');
  await fetch(`${host.shellUrl}__shell/answer`, {
    method: 'POST',
    body: JSON.stringify({ question: question.question, answer: true }),
  });
  assert.deepEqual((await pending).body, { ok: true, result: { opened: true } });

  const state = await (await fetch(`${host.shellUrl}__shell/state`)).json();
  assert.equal(state.entryUrl, '/dev/index.html');
  assert.equal(state.name, 'Demo switch');
  assert.match(await (await fetch(host.shellUrl)).text(), /<iframe id="frame"/);
});

test('dev: the endpoint is built from the command line', () => {
  assert.deepEqual(
    endpointFromOptions({
      device: '192.168.1.20:8080',
      model: 'com.example.plug',
      mdnsType: '_iotdevice._tcp',
      txt: ['mac=aa:bb', 'hw=v2=b'],
    }).endpoint,
    {
      id: 'aa:bb',
      name: '192.168.1.20:8080',
      model: 'com.example.plug',
      mdnsType: '_iotdevice._tcp',
      origin: 'lan',
      protocol: 'tcp',
      host: '192.168.1.20',
      port: 8080,
      remoteHost: null,
      remotePort: null,
      txt: { mac: 'aa:bb', hw: 'v2=b', model: 'com.example.plug' },
    },
  );
  assert.equal(endpointFromOptions({ device: '[fe80::1]:53', protocol: 'udp' }).endpoint.host, 'fe80::1');
  assert.equal(endpointFromOptions({ device: 'plug.local:80', name: 'Plug' }).endpoint.name, 'Plug');
  assert.deepEqual(endpointFromOptions({ device: 'plug.local', protocol: 'sctp', txt: ['novalue'] }).problems, [
    '--device must be <host>:<port>, for example 192.168.1.20:80',
    '--protocol must be tcp or udp',
    '--txt novalue: must be <key>=<value>',
  ]);
  assert.ok(endpointFromOptions({ device: 'plug.local:70000' }).problems);
});

test('dev: the way of matching follows the manifest', () => {
  const manifest = {
    id: 'com.example.plug',
    match: { mdnsTypes: ['_example-plug._tcp'], txt: [{ model: 'com.example.old-*', hw: 'v2' }] },
  };
  assert.equal(matchOf(manifest, { txt: { model: 'com.example.plug' }, mdnsType: null }), 'txt');
  assert.equal(matchOf(manifest, { txt: { model: 'com.example.old-plug', hw: 'v2' }, mdnsType: null }), 'txt');
  assert.equal(matchOf(manifest, { txt: { model: 'other' }, mdnsType: '_example-plug._tcp' }), 'mdnsType');
  assert.equal(matchOf(manifest, { txt: {}, mdnsType: '_http._tcp' }), 'manual');
  assert.equal(matchOf({ id: 'com.example.tool' }, { txt: {}, mdnsType: null }), 'manual');
});
