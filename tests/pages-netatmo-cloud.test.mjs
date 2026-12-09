// The Netatmo page with the real libraries on a cloud link, against the local
// stand-in for api.netatmo.com: signing in from "Other device" in the
// browser (coming back to the app, or by pasting the address), listing and
// saving rooms and stations, controlling a room, the refreshed token kept,
// and opening a saved room or station with the account kept in the
// plugin's settings.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cloudLink } from './helpers/cloud-link.mjs';
import { CLIENT_ID, CLIENT_SECRET, HOST, REDIRECT, netatmoBrowser, netatmoServer } from './helpers/netatmo-server.mjs';
import { loadPage, openPage } from './helpers/page.mjs';
import { record } from './helpers/records-link.mjs';

const DIR = new URL('../plugins/com.netatmo.cloud/', import.meta.url).pathname;
const SETUP = { match: 'setup', endpoint: { id: 'setup:com.netatmo.cloud', host: '', port: 0 } };
const STATION = 'station:70:ee:50:00:00:14';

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

/** A stand-in, a browser for link.authorize and a cloud link to both. */
async function setup(t, { browser: browserOptions, server: serverOptions, ...linkOptions } = {}) {
  const server = await netatmoServer(t, serverOptions);
  const browser = netatmoBrowser(server, browserOptions);
  const link = cloudLink({ servers: { [HOST]: server.port, 'prodvpn-eu-2.netatmo.net': server.port }, authorize: browser.authorize, ...linkOptions });
  return { server, browser, link };
}

/** An account the stand-in accepts: its refresh token is known, the access token is not. */
function account(server, extra = {}) {
  server.state.refresh.add('kept-refresh');
  return { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect: REDIRECT, token: { access_token: 'kept-access', refresh_token: 'kept-refresh', token_type: 'Bearer' }, ...extra };
}

const entityIds = (page) => page.data.groups.flatMap((group) => group.entities.map((entity) => entity.entityId));
const tap = (id) => ({ currentTarget: { dataset: { id } } });
const input = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } });

test('setup launch: signs in in the browser, keeps the account, lists rooms and stations and saves one', async (t) => {
  const { server, browser, link } = await setup(t);
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  assert.equal(page.data.redirect, REDIRECT);

  page.onInput(input('clientId', ` ${CLIENT_ID} `));
  page.onInput(input('clientSecret', CLIENT_SECRET));
  await page.onSignIn();
  await until(() => page.data.mode === 'devices' && page.data.items.length === 15, 'the list');
  assert.equal(browser.asked[0].redirect, REDIRECT, 'the app listens on the loopback redirect');
  assert.ok(new URL(browser.asked[0].url).searchParams.get('code_challenge'));
  const kept = link.values.get('account/account');
  assert.deepEqual([kept.clientId, kept.clientSecret, kept.redirect, kept.token.access_token, kept.token.refresh_token], [CLIENT_ID, CLIENT_SECRET, REDIRECT, 'access-1', 'refresh-1']);
  assert.ok(link.connections.every((connection) => connection.host === HOST && connection.tls === 'verify'));
  const listed = (id) => page.data.items.find((item) => item.id === id);
  assert.deepEqual(
    ['room:home1:r1', 'room:home1:r2', STATION, 'coach:coach1', 'module:home1:cam1', 'module:home1:bell1', 'module:home1:smoke1', 'module:home1:dim1', 'module:home1:blind1'].map((id) => [listed(id).name, listed(id).detail, listed(id).saved]),
    [
      ['Living room', 'Flat · Thermostat', false],
      ['Bedroom', 'Flat · Radiator valves', false],
      ['Weather', 'Flat · Weather station', false],
      ['Air', 'Flat · Home Coach', false],
      ['Welcome', 'Flat · Camera', false],
      ['Doorbell', 'Flat · Doorbell', false],
      ['Smoke alarm', 'Flat · Smoke alarm', false],
      ['Dimmer', 'Flat · Light', false],
      ['Blind', 'Flat · Shutter', false],
    ]
  );

  await page.onRemember(tap('room:home1:r2'));
  await until(() => listed('room:home1:r2').saved, 'the saved mark');
  assert.deepEqual(page.toasts, ['Added to my devices']);
  assert.equal(link.list.length, 1);
  assert.equal(link.list[0].via, 'cloud');
  assert.equal(link.list[0].room, 'Bedroom');
  assert.deepEqual(link.list[0].hints, { id: 'room:home1:r2', kind: 'room', home: 'home1', room: 'r2' });
  const text = JSON.stringify(link.list[0]);
  assert.ok(!text.includes(CLIENT_SECRET) && !text.includes('access-1') && !text.includes('refresh-1'), 'no credential in the record');
  assert.equal(server.state.issued, 1);
  page.onUnload();
});

test('setup launch: when the app cannot listen, the pasted address finishes the sign-in', async (t) => {
  const redirect = 'https://example.com/netatmo';
  const { browser, link } = await setup(t, { browser: { listening: false }, server: { redirect } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  page.setData({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect });
  await page.onSignIn();
  assert.equal(page.data.mode, 'login');
  assert.equal(page.data.listening, false);
  assert.equal(browser.asked[0].redirect, undefined, 'no listening on an address that is not loopback');
  assert.ok(page.data.loginUrl.startsWith('https://api.netatmo.com/oauth2/authorize?'));

  page.onInput(input('pasted', `${redirect}?code=code-1&state=someone-else`));
  await page.onPaste();
  assert.equal(page.data.status, 'This address is from another sign-in. Sign in again.');
  assert.equal(page.data.mode, 'login');
  page.onInput(input('pasted', ` ${browser.addresses[0]} `));
  await page.onPaste();
  await until(() => page.data.mode === 'devices' && page.data.items.length === 15, 'the list');
  const kept = link.values.get('account/account');
  assert.deepEqual([kept.redirect, kept.token.access_token], [redirect, 'access-1']);
  page.onUnload();
});

test('a room shown from the list is a climate entity, and its calls reach Netatmo', async (t) => {
  const { server, link } = await setup(t);
  link.values.set('account/account', account(server));
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.items.length === 15, 'the list');

  await page.onToggleShow(tap('room:home1:r1'));
  await until(() => entityIds(page).includes('climate.netatmo_room_home1_r1'), 'the climate entity');
  page.onEntityCall({ detail: { entityId: 'climate.netatmo_room_home1_r1', service: 'set_temperature', data: { temperature: 22 } } });
  await until(() => server.state.setpoints.length === 1, 'the setpoint');
  assert.deepEqual([server.state.setpoints[0].room_id, server.state.setpoints[0].mode, server.state.setpoints[0].temp], ['r1', 'manual', '22']);
  page.onEntityCall({ detail: { entityId: 'climate.netatmo_room_home1_r1', service: 'set_preset_mode', data: { preset_mode: 'away' } } });
  await until(() => server.state.modes.length === 1, 'the home mode');
  assert.equal(server.state.modes[0].mode, 'away');

  await page.onToggleShow(tap('room:home1:r1'));
  await until(() => entityIds(page).length === 0, 'the hidden room');
  page.onUnload();
});

test('the refreshed token replaces the kept one, with the rest of the account untouched', async (t) => {
  const { server, link } = await setup(t);
  link.values.set('account/account', account(server, { note: 'mine' }));
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.items.length === 15, 'the list');
  assert.equal(server.state.refreshes, 1);
  const kept = link.values.get('account/account');
  assert.deepEqual([kept.token.access_token, kept.token.refresh_token, kept.clientSecret, kept.note], ['access-1', 'refresh-1', CLIENT_SECRET, 'mine']);
  assert.equal(server.state.refresh.has('kept-refresh'), false, 'Netatmo dropped the old refresh token');
  page.onUnload();
});

test('a saved station opens alone, with the account named by its hints', async (t) => {
  const { server, link } = await setup(t, {
    device: 'r1',
    stored: [record('r1', { account: 'home', id: STATION, kind: 'station', station: '70:ee:50:00:00:14' }, { via: 'cloud', name: 'Weather' })],
  });
  link.values.set('account/account.home', account(server));
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => entityIds(page).includes('sensor.netatmo_station_70_ee_50_00_00_14_temperature'), 'the station');
  assert.equal(page.data.mode, 'device');
  assert.equal(page.data.status, '');
  assert.equal(page.data.items.length, 0, 'no list on a record launch');
  page.onUnload();
});

test('a saved room Netatmo no longer lists says so', async (t) => {
  const { server, link } = await setup(t, { device: 'r1', stored: [record('r1', { id: 'room:home1:gone', kind: 'room', home: 'home1', room: 'gone' }, { via: 'cloud' })] });
  link.values.set('account/account', account(server));
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => page.data.status === 'Netatmo no longer lists this.', 'the message');
  assert.deepEqual(entityIds(page), []);
  page.onUnload();
});

test('a saved room of an account that is not signed in asks for it and keeps the label', async (t) => {
  const { link } = await setup(t, { device: 'r1', stored: [record('r1', { account: 'home', id: 'room:home1:r1', kind: 'room', home: 'home1', room: 'r1' }, { via: 'cloud' })] });
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  assert.match(page.data.status, /not signed in/);

  page.setData({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  await page.onSignIn();
  await until(() => entityIds(page).includes('climate.netatmo_room_home1_r1'), 'the room');
  assert.equal(link.values.get('account/account.home').token.access_token, 'access-1');
  assert.equal(link.values.has('account/account'), false);
  page.onUnload();
});

test('a sign-in Netatmo no longer accepts goes back to the form; signing out forgets the account', async (t) => {
  const { server, link } = await setup(t);
  link.values.set('account/account', { ...account(server), token: { access_token: 'stale', refresh_token: 'unknown' } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  assert.equal(page.data.status, 'Netatmo no longer accepts this sign-in. Sign in again.');
  assert.equal(page.data.clientId, CLIENT_ID, 'the app details stay filled in');

  await page.onSignIn();
  await until(() => page.data.mode === 'devices' && page.data.items.length === 15, 'the list');
  await page.onForget();
  assert.equal(link.values.has('account/account'), false);
  assert.equal(page.data.mode, 'account');
  assert.equal(page.data.clientSecret, '');
  page.onUnload();
});

test('the form checks its fields; an app without link.authorize and a cancelled sign-in are handled', async (t) => {
  const old = cloudLink({ servers: {} });
  const first = open(old);
  await first.opened;
  await until(() => first.page.data.mode === 'account', 'the account form');
  await first.page.onSignIn();
  assert.equal(first.page.data.status, 'Enter the client ID, the client secret and the redirect URI.');
  first.page.setData({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect: 'netatmo' });
  await first.page.onSignIn();
  assert.equal(first.page.data.status, 'The redirect URI is an http or https address.');
  first.page.setData({ redirect: REDIRECT });
  await first.page.onSignIn();
  assert.equal(first.page.data.status, 'This app cannot open a sign-in page. Update the OpenIoTHub app.');
  first.page.onUnload();

  const { browser, link } = await setup(t, { browser: { listening: false } });
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.mode === 'account', 'the account form');
  page.setData({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  await page.onSignIn();
  assert.equal(page.data.mode, 'login');
  page.onCancelLogin();
  assert.equal(page.data.mode, 'account');
  await until(() => browser.cancelled() === 1, 'the cancelled sign-in');
  assert.equal(link.values.has('account/account'), false);
  page.onUnload();
});

test('a camera, the smoke alarm, a light and a shutter from the list, with the camera picture', async (t) => {
  const { server, link } = await setup(t);
  link.values.set('account/account', account(server));
  const { page, opened } = open(link);
  await opened;
  await until(() => page.data.items.length === 15, 'the list');

  await page.onToggleShow(tap('module:home1:cam1'));
  await until(() => page.data.shots.length === 1, 'the snapshot');
  assert.equal(page.data.shots[0].name, 'Welcome');
  assert.ok(page.data.shots[0].src.startsWith('data:image/jpeg;base64,'));
  await until(() => entityIds(page).includes('switch.netatmo_module_home1_cam1'), 'the camera switch');

  await page.onToggleShow(tap('module:home1:bell1'));
  await until(() => page.data.shots.length === 2, 'the doorbell picture from its latest event');
  assert.equal(server.state.pictures.some((path) => String(path).includes('getcamerapicture') || (path && path.image_id)), true);

  await page.onToggleShow(tap('module:home1:smoke1'));
  await until(() => entityIds(page).includes('binary_sensor.netatmo_module_home1_smoke1'), 'the smoke alarm');
  assert.equal(page.store.get('binary_sensor.netatmo_module_home1_smoke1').state, 'on');

  await page.onToggleShow(tap('module:home1:dim1'));
  await until(() => entityIds(page).includes('light.netatmo_module_home1_dim1'), 'the dimmer');
  page.onEntityCall({ detail: { entityId: 'light.netatmo_module_home1_dim1', service: 'turn_on', data: { brightness: 255 } } });
  await until(() => server.state.changes.length === 1, 'the brightness');
  assert.deepEqual([server.state.changes[0].id, server.state.changes[0].brightness, server.state.changes[0].bridge], ['dim1', 100, 'relay1']);

  await page.onRemember(tap('module:home1:cam1'));
  await until(() => page.data.items.find((item) => item.id === 'module:home1:cam1').saved, 'the saved camera');
  assert.deepEqual(link.list[0].hints, { id: 'module:home1:cam1', kind: 'camera', home: 'home1', module: 'cam1' });

  await page.onToggleShow(tap('module:home1:cam1'));
  await until(() => page.data.shots.length === 1, 'the hidden camera picture');
  page.onUnload();
});

test('a saved camera opens alone and shows its picture', async (t) => {
  const { server, link } = await setup(t, {
    device: 'r1',
    stored: [record('r1', { account: 'home', id: 'module:home1:cam1', kind: 'camera', home: 'home1', module: 'cam1' }, { via: 'cloud', name: 'Welcome' })],
  });
  link.values.set('account/account.home', account(server));
  const { page, opened } = open(link, { match: 'record', endpoint: { id: 'record:r1', host: '', port: 0 } });
  await opened;
  await until(() => page.data.shots.length === 1, 'the snapshot');
  assert.equal(page.data.mode, 'device');
  assert.equal(page.data.shots[0].src.startsWith('data:image/jpeg;base64,'), true);
  await until(() => entityIds(page).includes('switch.netatmo_module_home1_cam1'), 'the camera switch');
  page.onUnload();
});
