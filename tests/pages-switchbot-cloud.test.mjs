// The SwitchBot Cloud page with the real libraries on a cloud link, against a
// local stand-in for the SwitchBot API: signing in from "Other device",
// listing and saving the account's devices, controlling one, and opening a
// saved device with the account kept in the plugin's settings.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import { cloudLink, cloudServer } from './helpers/cloud-link.mjs';
import { loadPage, openPage } from './helpers/page.mjs';
import { record } from './helpers/records-link.mjs';

const DIR = new URL('../plugins/com.switchbot.cloud/', import.meta.url).pathname;
const HOST = 'api.switch-bot.com';
const TOKEN = 'token-of-the-app';
const SECRET = 'secret-of-the-app';
const SETUP = { match: 'setup', endpoint: { id: 'setup:com.switchbot.cloud', host: '', port: 0 } };

const DEVICES = {
  deviceList: [
    { deviceId: 'PLUG1', deviceName: 'Desk plug', deviceType: 'Plug Mini (US)', enableCloudService: true, hubDeviceId: '' },
    { deviceId: 'CURT1', deviceName: 'Living curtain', deviceType: 'Curtain3', enableCloudService: true, hubDeviceId: 'HUB1' },
  ],
  infraredRemoteList: [
    { deviceId: '02-TV', deviceName: 'Living TV', remoteType: 'TV', hubDeviceId: 'HUB1' },
    { deviceId: '02-DIY', deviceName: 'Learned', remoteType: 'Others', hubDeviceId: 'HUB1' },
  ],
};
const STATUS = {
  PLUG1: { deviceId: 'PLUG1', deviceType: 'Plug Mini (US)', power: 'on', voltage: 120.5, electricCurrent: 310 },
  CURT1: { deviceId: 'CURT1', deviceType: 'Curtain3', slidePosition: 30, battery: 80 },
};

async function switchbotServer(t, { token = TOKEN, secret = SECRET } = {}) {
  const commands = [];
  const server = await cloudServer(t, (request) => {
    const { authorization, sign, nonce, t: time } = request.headers;
    const expected = createHmac('sha256', secret).update(token + time + nonce).digest('base64').toUpperCase();
    if (authorization !== token || sign !== expected) return { status: 401, json: { message: 'Unauthorized' } };
    const match = /^\/v1\.1\/devices(?:\/([^/]+)\/(status|commands))?$/.exec(request.path);
    if (!match) return { status: 404, json: { message: 'not found' } };
    const [, id, what] = match;
    if (!id) return { json: { statusCode: 100, message: 'success', body: DEVICES } };
    if (what === 'status') return { json: { statusCode: 100, message: 'success', body: STATUS[id] ?? {} } };
    commands.push({ id, ...request.json });
    return { json: { statusCode: 100, message: 'success', body: {} } };
  });
  return { ...server, commands };
}

/** Waits for real sockets as well as promise callbacks. */
async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function open(link, context = SETUP) {
  const page = loadPage(DIR, { modules: { 'utils/link.js': { of: () => link } } });
  return { page, opened: openPage(page, context) };
}

const entityIds = (page) => page.data.groups.flatMap((group) => group.entities.map((entity) => entity.entityId));

test('setup launch: signs in, keeps the account, lists the devices and saves one', async (t) => {
  const server = await switchbotServer(t);
  const link = cloudLink({ servers: { [HOST]: server.port } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  assert.equal(page.data.status, '');

  page.onInput({ currentTarget: { dataset: { field: 'token' } }, detail: { value: ` ${TOKEN} ` } });
  page.onInput({ currentTarget: { dataset: { field: 'secret' } }, detail: { value: SECRET } });
  await page.onSignIn();
  assert.equal(page.data.mode, 'devices');
  assert.deepEqual(link.values.get('account/account'), { token: TOKEN, secret: SECRET });
  assert.ok(link.connections.every((connection) => connection.host === HOST && connection.port === 443 && connection.tls === 'verify'));
  assert.deepEqual(
    page.data.items.map((item) => [item.id, item.detail, item.controllable, item.saved]),
    [
      ['PLUG1', 'Plug Mini (US)', true, false],
      ['CURT1', 'Curtain3', true, false],
      ['02-TV', 'Infrared remote · TV', true, false],
      ['02-DIY', 'Infrared remote · Others', false, false],
    ]
  );

  await page.onRemember({ currentTarget: { dataset: { id: 'PLUG1' } } });
  await until(() => page.data.items[0].saved, 'the saved mark');
  assert.deepEqual(page.toasts, ['Added to my devices']);
  assert.equal(link.list.length, 1);
  assert.equal(link.list[0].via, 'cloud');
  assert.equal(link.list[0].name, 'Desk plug');
  assert.deepEqual(link.list[0].hints, { id: 'PLUG1', type: 'Plug Mini (US)', remote: false });

  await page.onRemember({ currentTarget: { dataset: { id: 'PLUG1' } } });
  assert.equal(link.list.length, 1, 'saving again finds the record by the cloud id');
  page.onUnload();
});

test('setup launch: shows a device, controls it and hides it again', async (t) => {
  const server = await switchbotServer(t);
  const link = cloudLink({ servers: { [HOST]: server.port }, values: { 'account/account': { token: TOKEN, secret: SECRET } } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.items.length === 4, 'the device list');

  await page.onToggleShow({ currentTarget: { dataset: { id: 'CURT1' } } });
  await until(() => entityIds(page).includes('cover.switchbot_curt1'), 'the curtain');
  await until(() => page.data.items[1].shown, 'the shown mark');
  page.onEntityCall({ detail: { entityId: 'cover.switchbot_curt1', service: 'set_cover_position', data: { position: 20 } } });
  await until(() => server.commands.length === 1, 'the command');
  assert.deepEqual(server.commands[0], { id: 'CURT1', command: 'setPosition', parameter: '0,ff,80', commandType: 'command' });

  await page.onToggleShow({ currentTarget: { dataset: { id: 'CURT1' } } });
  await until(() => entityIds(page).length === 0, 'the hidden curtain');
  page.onUnload();
});

test('a saved device opens alone, with the account named by its hints', async (t) => {
  const server = await switchbotServer(t);
  const saved = record('r1', { account: 'home', id: 'PLUG1', type: 'Plug Mini (US)', remote: false }, { via: 'cloud', name: 'Desk plug' });
  const link = cloudLink({
    servers: { [HOST]: server.port },
    device: 'r1',
    stored: [saved],
    values: { 'account/account.home': { token: TOKEN, secret: SECRET } },
  });
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => entityIds(page).includes('switch.switchbot_plug1'), 'the plug');
  assert.equal(page.data.mode, 'device');
  assert.ok(server.requests.every((request) => request.path !== '/v1.1/devices'), 'no device list on a record launch');

  page.onEntityCall({ detail: { entityId: 'switch.switchbot_plug1', service: 'turn_off', data: {} } });
  await until(() => server.commands.length === 1, 'the command');
  assert.deepEqual(server.commands[0], { id: 'PLUG1', command: 'turnOff', parameter: 'default', commandType: 'command' });
  page.onUnload();
});

test('a saved device of an account that is not signed in asks to sign in, and keeps the label', async (t) => {
  const server = await switchbotServer(t);
  const saved = record('r1', { account: 'home', id: 'PLUG1', type: 'Plug Mini (US)' }, { via: 'cloud' });
  const link = cloudLink({ servers: { [HOST]: server.port }, device: 'r1', stored: [saved] });
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  assert.match(page.data.status, /not signed in/);

  page.setData({ token: TOKEN, secret: SECRET });
  await page.onSignIn();
  assert.deepEqual(link.values.get('account/account.home'), { token: TOKEN, secret: SECRET });
  await until(() => entityIds(page).includes('switch.switchbot_plug1'), 'the plug');
  page.onUnload();
});

test('refused credentials are not kept, and signing out forgets the account', async (t) => {
  const server = await switchbotServer(t);
  const link = cloudLink({ servers: { [HOST]: server.port } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');

  page.setData({ token: TOKEN, secret: 'wrong' });
  await page.onSignIn();
  assert.match(page.data.status, /refused/);
  assert.equal(link.values.has('account/account'), false);
  assert.equal(page.data.mode, 'account');

  page.setData({ token: '', secret: SECRET });
  await page.onSignIn();
  assert.equal(page.data.status, 'Enter both the token and the secret.');

  page.setData({ token: TOKEN, secret: SECRET });
  await page.onSignIn();
  assert.equal(page.data.mode, 'devices');
  await page.onForget();
  assert.equal(link.values.has('account/account'), false);
  assert.equal(page.data.mode, 'account');
  assert.equal(page.data.secret, '');
  page.onUnload();
});

test('without a usable link the page says so', async () => {
  const { page, opened } = open({ available: false });
  await opened;
  assert.match(page.data.error, /link of the OpenIoTHub app/);
});
