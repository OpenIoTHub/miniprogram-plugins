// The Tuya Cloud page with the real libraries on a cloud link, against the
// local stand-in for the Tuya cloud API: signing in with a project from
// "Other device", listing and saving the linked accounts' devices,
// controlling one, and opening a saved device with the project kept in the
// plugin's settings.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cloudLink } from './helpers/cloud-link.mjs';
import { loadPage, openPage } from './helpers/page.mjs';
import { record } from './helpers/records-link.mjs';
import { CLIENT_ID, HOST, SECRET, tuyaServer } from './helpers/tuya-server.mjs';

const DIR = new URL('../plugins/com.tuya.cloud/', import.meta.url).pathname;
const SETUP = { match: 'setup', endpoint: { id: 'setup:com.tuya.cloud', host: '', port: 0 } };
const ACCOUNT = { clientId: CLIENT_ID, secret: SECRET, region: 'eu' };
const EU = 3;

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
const tap = (id) => ({ currentTarget: { dataset: { id } } });

test('setup launch: signs in with the project, keeps it, lists the devices and saves one', async (t) => {
  const server = await tuyaServer(t);
  const link = cloudLink({ servers: { [HOST]: server.port } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the project form');
  assert.equal(page.data.regions.length, 7);
  assert.equal(page.data.regions[page.data.regionIndex], 'Central Europe');

  page.onInput({ currentTarget: { dataset: { field: 'clientId' } }, detail: { value: ` ${CLIENT_ID} ` } });
  page.onInput({ currentTarget: { dataset: { field: 'secret' } }, detail: { value: SECRET } });
  page.onRegion({ detail: { value: String(EU) } });
  await page.onSignIn();
  assert.equal(page.data.mode, 'devices');
  assert.deepEqual(link.values.get('account/account'), ACCOUNT);
  assert.ok(link.connections.every((connection) => connection.host === HOST && connection.tls === 'verify'));
  assert.deepEqual(
    page.data.items.map((item) => [item.id, item.detail, item.saved]),
    [
      ['bf_light_1', 'Smart bulb', false],
      ['bf_plug_1', 'Smart plug', false],
      ['bf_curtain_1', 'Curtain motor · offline', false],
    ]
  );

  await page.onRemember(tap('bf_plug_1'));
  await until(() => page.data.items[1].saved, 'the saved mark');
  assert.deepEqual(page.toasts, ['Added to my devices']);
  assert.equal(link.list.length, 1);
  assert.equal(link.list[0].via, 'cloud');
  assert.deepEqual(link.list[0].hints, { id: 'bf_plug_1', category: 'cz', product: 'Smart plug' });
  assert.ok(!JSON.stringify(link.list[0]).includes(SECRET), 'no credential in the record');
  page.onUnload();
});

test('setup launch: shows a device from its specification and controls it', async (t) => {
  const server = await tuyaServer(t);
  const link = cloudLink({ servers: { [HOST]: server.port }, values: { 'account/account': ACCOUNT } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.items.length === 3, 'the device list');

  await page.onToggleShow(tap('bf_light_1'));
  await until(() => entityIds(page).includes('light.tuya_bf_light_1'), 'the light');
  page.onEntityCall({ detail: { entityId: 'light.tuya_bf_light_1', service: 'turn_off', data: {} } });
  await until(() => server.state.commands.length === 1, 'the command');
  assert.deepEqual(server.state.commands[0], { id: 'bf_light_1', commands: [{ code: 'switch_led', value: false }] });

  await page.onToggleShow(tap('bf_light_1'));
  await until(() => entityIds(page).length === 0, 'the hidden light');
  page.onUnload();
});

test('a saved device opens alone, with the project named by its hints', async (t) => {
  const server = await tuyaServer(t);
  const saved = record('r1', { account: 'home', id: 'bf_plug_1', category: 'cz' }, { via: 'cloud', name: 'Kettle plug' });
  const link = cloudLink({ servers: { [HOST]: server.port }, device: 'r1', stored: [saved], values: { 'account/account.home': ACCOUNT } });
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => entityIds(page).includes('switch.tuya_bf_plug_1_switch_1'), 'the plug');
  assert.equal(page.data.mode, 'device');
  assert.ok(server.requests.every((request) => !request.path.endsWith('/associated-users/devices')), 'no device list on a record launch');

  page.onEntityCall({ detail: { entityId: 'switch.tuya_bf_plug_1_switch_1', service: 'turn_on', data: {} } });
  await until(() => server.state.commands.length === 1, 'the command');
  assert.deepEqual(server.state.commands[0], { id: 'bf_plug_1', commands: [{ code: 'switch_1', value: true }] });
  page.onUnload();
});

test('a saved device of a project that is not signed in asks for it and keeps the label', async (t) => {
  const server = await tuyaServer(t);
  const saved = record('r1', { account: 'home', id: 'bf_plug_1', category: 'cz' }, { via: 'cloud' });
  const link = cloudLink({ servers: { [HOST]: server.port }, device: 'r1', stored: [saved] });
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => page.data.mode === 'account', 'the project form');
  assert.match(page.data.status, /not signed in/);

  page.setData({ clientId: CLIENT_ID, secret: SECRET, regionIndex: EU });
  await page.onSignIn();
  assert.deepEqual(link.values.get('account/account.home'), ACCOUNT);
  await until(() => entityIds(page).includes('switch.tuya_bf_plug_1_switch_1'), 'the plug');
  page.onUnload();
});

test('refused credentials and a wrong data centre are said so and not kept; signing out forgets the project', async (t) => {
  const server = await tuyaServer(t);
  const link = cloudLink({ servers: { [HOST]: server.port } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the project form');

  page.setData({ clientId: CLIENT_ID, secret: 'wrong', regionIndex: EU });
  await page.onSignIn();
  assert.equal(page.data.status, 'Tuya refused the Access ID and Access Secret.');
  assert.equal(link.values.has('account/account'), false);

  page.setData({ secret: SECRET, regionIndex: 0 });
  await page.onSignIn();
  assert.match(page.data.status, /cannot connect to openapi\.tuyacn\.com/, 'the stand-in only serves Europe');
  assert.equal(link.values.has('account/account'), false);

  page.setData({ regionIndex: EU });
  await page.onSignIn();
  assert.equal(page.data.mode, 'devices');
  await page.onForget();
  assert.equal(link.values.has('account/account'), false);
  assert.equal(page.data.mode, 'account');
  page.onUnload();
});

test('a project the cloud places in another data centre is told to choose another', async (t) => {
  const server = await tuyaServer(t, { fail: { '/v1.0/iot-01/associated-users/devices': 2007 } });
  const link = cloudLink({ servers: { [HOST]: server.port } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the project form');
  page.setData({ clientId: CLIENT_ID, secret: SECRET, regionIndex: EU });
  await page.onSignIn();
  assert.equal(page.data.status, 'The project is in another data centre: choose another one.');
  page.onUnload();
});
