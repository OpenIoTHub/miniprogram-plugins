// The SDK (sdk/sdk.js) against the development host and the simulated device:
// what a mini program does with `oih` must work from end to end.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { startSession } from './helpers/session.mjs';

/**
 * Loads the SDK as the host serves it into a fresh global object that has
 * what a browser page has and the SDK uses. Returns that global object.
 */
async function loadSdk(base) {
  const attributes = new Map();
  const variables = new Map();
  const page = {
    fetch,
    WebSocket,
    document: {
      documentElement: {
        style: {
          setProperty: (name, value) => variables.set(name, value),
          colorScheme: '',
        },
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: (name) => attributes.get(name) ?? null,
      },
    },
    attributes,
    variables,
  };
  page.window = page;
  const source = await (await fetch(`${base}_oih/sdk.js`)).text();
  vm.runInNewContext(source, page, { filename: '_oih/sdk.js' });
  return page;
}

const SWITCH = 'examples/com.example.demo-switch';
const TEMPLATE = 'examples/com.example.template';

test('oih is there as soon as the script has run, with the launch context', async (t) => {
  const { host, base, device } = await startSession(t, SWITCH, { locale: 'zh-CN' });
  const { oih } = await loadSdk(base);
  assert.equal(oih.apiLevel, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(oih.context)), host.context());
  assert.equal(oih.endpoint, oih.context.endpoint);
  assert.equal(oih.endpoint.port, device.port);
  assert.equal(oih.locale, 'zh-CN');
});

test('the file of the repository is a template: without a host it refuses to load', () => {
  const page = { document: {} };
  page.window = page;
  const source = readFileSync(new URL('../sdk/sdk.js', import.meta.url), 'utf8');
  // Exactly one place for the launch context, as every host expects it.
  assert.equal(source.split('/*__OIH_CONTEXT__*/null').length, 2);
  assert.throws(() => vm.runInNewContext(source, page), /must be loaded from the host/);
  assert.equal(page.oih, undefined);
});

test('a host that is gone is an OihError too', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  const { oih } = await loadSdk(base);
  await host.close();
  await assert.rejects(oih.ui.toast('late'), { name: 'OihError', code: 'failed' });
});

test('the colours and the language of the app are applied to the page', async (t) => {
  const { base, host } = await startSession(t, SWITCH, { locale: 'zh_CN', dark: true });
  const page = await loadSdk(base);
  const theme = host.context().theme;
  assert.equal(page.variables.get('--oih-primary'), theme.primary);
  assert.equal(page.variables.get('--oih-on-surface-variant'), theme.onSurfaceVariant);
  assert.equal(page.variables.get('--oih-secondary-container'), theme.secondaryContainer);
  assert.ok(!page.variables.has('--oih-dark'));
  assert.equal(page.attributes.get('data-oih-theme'), 'dark');
  assert.equal(page.attributes.get('lang'), 'zh-CN');
  assert.equal(page.document.documentElement.style.colorScheme, 'dark');
});

test('oih.localize picks the text for the language of the app', async (t) => {
  const { base } = await startSession(t, SWITCH, { locale: 'zh-Hant-TW' });
  const { oih } = await loadSdk(base);
  assert.equal(oih.localize({ en: 'Lamp', zh: '灯', 'zh-TW': '燈' }), '燈');
  assert.equal(oih.localize({ en: 'Lamp', zh: '灯' }), '灯');
  assert.equal(oih.localize({ en: 'Lamp', 'zh-CN': '灯' }), '灯');
  assert.equal(oih.localize({ en: 'Lamp', de: 'Lampe' }), 'Lamp');
  assert.equal(oih.localize({ de: 'Lampe' }), 'Lampe');
  assert.equal(oih.localize('Lamp'), 'Lamp');
  assert.equal(oih.localize(null), '');
});

test('oih.device: HTTP requests and JSON', async (t) => {
  const { base, device } = await startSession(t, SWITCH);
  const { oih } = await loadSdk(base);
  assert.equal(oih.device.url('/api/status'), `${base}_oih/http/api/status`);
  assert.equal(oih.device.url('api/status', { https: true, port: 8443 }), `${base}_oih/https@8443/api/status`);
  assert.equal(oih.device.url(), `${base}_oih/http/`);
  assert.throws(() => oih.device.url('/', { port: 70000 }), { code: 'bad_request' });

  assert.equal((await oih.device.json('/api/status')).on, false);
  const status = await oih.device.json('/api/switch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ on: true }),
  });
  assert.equal(status.on, true);
  assert.equal(device.on, true);

  const response = await oih.device.fetch('/');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Demo switch/);

  // A status outside 2xx rejects with the status in the code.
  await assert.rejects(oih.device.json('/api/nothing'), { name: 'OihError', code: 'http_404' });
});

test('oih.device: WebSocket, TCP and UDP', async (t) => {
  const { base, device } = await startSession(t, SWITCH);
  const { oih } = await loadSdk(base);

  const events = oih.device.webSocket('/events');
  const [first] = await once(events, 'message');
  assert.equal(JSON.parse(first.data).on, false);
  events.close();

  const tcp = oih.device.tcp({ port: device.consolePort });
  assert.equal(tcp.binaryType, 'arraybuffer');
  await once(tcp, 'open');
  tcp.send('on\n');
  const [answer] = await once(tcp, 'message');
  assert.ok(answer.data instanceof ArrayBuffer);
  assert.equal(Buffer.from(answer.data).toString(), 'ok on\n');
  assert.equal(device.on, true);
  tcp.send('quit\n');
  await once(tcp, 'message');
  const [closed] = await once(tcp, 'close');
  assert.equal(closed.code, 1000);

  const udp = oih.device.udp({ port: device.consolePort });
  await once(udp, 'open');
  udp.send('status');
  const [datagram] = await once(udp, 'message');
  assert.equal(JSON.parse(Buffer.from(datagram.data).toString()).on, true);
  udp.close();
  await once(udp, 'close');
});

test('oih.device: other ports without the permission are refused', async (t) => {
  const { base, device } = await startSession(t, TEMPLATE);
  const { oih } = await loadSdk(base);
  await assert.rejects(oih.device.reach(device.consolePort), { name: 'OihError', code: 'permission_denied' });
  assert.deepEqual({ ...(await oih.device.reach(device.port)) }, { port: device.port });
  const response = await oih.device.fetch('/', undefined, { port: device.consolePort });
  assert.equal(response.status, 403);
});

test('oih.device.rename gives the device a new name, here and in the app', async (t) => {
  const { host, base } = await startSession(t, SWITCH);
  const { oih } = await loadSdk(base);
  assert.equal(await oih.device.rename('Desk lamp'), 'Desk lamp');
  assert.equal(oih.endpoint.name, 'Desk lamp');
  assert.equal(host.endpoint.name, 'Desk lamp');
});

test('oih.storage: for the mini program and per device', async (t) => {
  const { base } = await startSession(t, SWITCH);
  const { oih } = await loadSdk(base);
  assert.equal(await oih.storage.get('settings'), null);
  await oih.storage.set('settings', { unit: 'C' });
  await oih.storage.device.set('settings', { unit: 'F' });
  await oih.storage.device.set('seen', true);
  assert.deepEqual({ ...(await oih.storage.get('settings')) }, { unit: 'C' });
  assert.deepEqual({ ...(await oih.storage.device.get('settings')) }, { unit: 'F' });
  assert.deepEqual([...(await oih.storage.keys())], ['settings']);
  assert.deepEqual([...(await oih.storage.device.keys())], ['settings', 'seen']);
  await oih.storage.device.remove('seen');
  await oih.storage.clear();
  assert.deepEqual([...(await oih.storage.keys())], []);
  assert.deepEqual([...(await oih.storage.device.keys())], ['settings']);
  // undefined cannot be stored as JSON; it is stored as null.
  await oih.storage.set('nothing', undefined);
  assert.equal(await oih.storage.get('nothing'), null);
});

test('oih.ui and oih.call: answers and errors of the host', async (t) => {
  const { base } = await startSession(t, SWITCH);
  const { oih } = await loadSdk(base);
  assert.equal(await oih.ui.setTitle('Kitchen'), null);
  assert.equal(await oih.ui.toast('Saved'), null);
  assert.equal(await oih.ui.copy(''), null);
  assert.equal(await oih.ui.showDeviceInfo(), null);
  assert.equal(await oih.ui.close(), null);
  assert.equal(await oih.ui.openExternal('https://example.com'), false);
  await assert.rejects(oih.ui.openExternal('javascript:alert(1)'), { name: 'OihError', code: 'bad_request' });
  await assert.rejects(oih.call('no.such.method'), {
    name: 'OihError',
    code: 'unknown_method',
    message: 'no such method: no.such.method',
  });
  const error = oih.OihError('failed', 'something');
  assert.ok(error instanceof Error || error.name === 'OihError');
  assert.equal(error.code, 'failed');
});
