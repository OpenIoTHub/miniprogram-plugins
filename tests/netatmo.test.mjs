// libs/protocols/netatmo against a local stand-in for api.netatmo.com: the
// sign-in in the browser (coming back to the app, or pasted), the token
// that changes on every refresh and is written back, Netatmo's 403 for an
// expired token, errors, the rooms and stations of an account, climate and
// sensor entities, and climate calls as setpoints and home modes.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { cloudLink } from './helpers/cloud-link.mjs';
import { CLIENT_ID, CLIENT_SECRET, HOST, REDIRECT, netatmoBrowser, netatmoServer } from './helpers/netatmo-server.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const cloud = requireLibrary('cloud/index.js', globals);
const netatmo = requireLibrary('protocols/netatmo/index.js', globals);
const entities = requireLibrary('entities/index.js', globals);

const NOW = 1_765_000_000_000;
const now = () => NOW;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function setup(t, options = {}, browserOptions = {}) {
  const server = await netatmoServer(t, options);
  const browser = netatmoBrowser(server, browserOptions);
  const link = cloudLink({ servers: { [HOST]: server.port }, authorize: browser.authorize });
  const http = cloud.client(link);
  t.after(() => http.close());
  return { server, browser, link, http };
}

/** An Api signed in with the stand-in's first token; `saved` lists what save() got. */
async function signedIn(t, options = {}) {
  const context = await setup(t, options);
  const login = await netatmo.login(context.link, context.http, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect: REDIRECT, now });
  const token = await login.wait();
  const saved = [];
  const api = netatmo.api(context.http, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, token, save: (value) => saved.push(plain(value)), now });
  return { ...context, api, token, saved };
}

test('login: the sign-in page asks for the scopes with PKCE, and the app comes back with the code', async (t) => {
  const { browser, link, http, server } = await setup(t);
  const login = await netatmo.login(link, http, { clientId: ` ${CLIENT_ID} `, clientSecret: CLIENT_SECRET, redirect: REDIRECT, now });
  const url = new URL(login.url);
  assert.equal(url.origin + url.pathname, 'https://api.netatmo.com/oauth2/authorize');
  assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(url.searchParams.get('scope'), 'read_station read_thermostat write_thermostat');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(browser.asked[0].redirect, REDIRECT, 'the app listens on the loopback address');
  assert.equal(login.listening, true);
  const token = plain(await login.wait());
  assert.equal(token.access_token, 'access-1');
  assert.equal(token.refresh_token, 'refresh-1');
  assert.equal(token.expires_at, NOW + 10800 * 1000);
  assert.equal(server.state.codes.size, 0, 'the code was used');
});

test('login: when the app cannot listen, the pasted address finishes the sign-in', async (t) => {
  const { browser, link, http } = await setup(t, {}, { listening: false });
  const login = await netatmo.login(link, http, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect: REDIRECT, now });
  assert.equal(login.listening, false);
  assert.equal(await login.wait(), null);
  await assert.rejects(login.paste(`${REDIRECT}?code=code-1&state=someone-else`), { code: 'bad_state' });
  const token = plain(await login.paste(browser.addresses[0]));
  assert.equal(token.access_token, 'access-1');
});

test('login: a refusal in the browser, a wrong secret, and an app without link.authorize', async (t) => {
  const refused = await setup(t, {}, { error: 'access_denied' });
  const login = await netatmo.login(refused.link, refused.http, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect: REDIRECT });
  await assert.rejects(login.wait(), { code: 'denied' });

  const wrong = await setup(t);
  const other = await netatmo.login(wrong.link, wrong.http, { clientId: CLIENT_ID, clientSecret: 'wrong', redirect: REDIRECT });
  await assert.rejects(other.wait(), { code: 'login_required' });

  const old = cloudLink({ servers: {} });
  await assert.rejects(netatmo.login(old, cloud.client(old), { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirect: REDIRECT }), { code: 'unsupported' });
  assert.throws(() => netatmo.api(wrong.http, { clientId: CLIENT_ID }), { code: 'bad_request' });
});

test('Api: an expired token (403, code 3) is refreshed once, and the new refresh token is written back', async (t) => {
  const { api, saved, server } = await signedIn(t, { expired: true });
  const homes = plain(await api.homes());
  assert.equal(homes[0].id, 'home1');
  assert.equal(server.state.refreshes, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].access_token, 'access-2');
  assert.equal(saved[0].refresh_token, 'refresh-2', 'Netatmo changes the refresh token on every refresh');
  await api.homeStatus('home1');
  assert.equal(server.state.refreshes, 1, 'the new token is kept');
  const bearers = server.requests.filter((request) => request.path.startsWith('/api/')).map((request) => request.headers.authorization);
  assert.deepEqual(bearers, ['Bearer access-1', 'Bearer access-2', 'Bearer access-2']);
});

test('Api: a token that is no longer accepted asks to sign in again; Netatmo errors keep their code', async (t) => {
  const { http, api } = await signedIn(t);
  const gone = netatmo.api(http, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, token: { access_token: 'stale', refresh_token: 'gone' } });
  await assert.rejects(gone.homes(), { code: 'login_required' });
  const none = netatmo.api(http, { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  await assert.rejects(none.homes(), { code: 'login_required' });
  await assert.rejects(api.homeStatus('elsewhere'), (error) => {
    assert.equal(error.code, 'not_found');
    assert.equal(error.netatmoCode, 9);
    assert.equal(error.status, 400);
    return true;
  });
  await assert.rejects(api.call('GET', '/nothing'), { code: 'http_404' });
});

test('Api.list: rooms with a thermostat or valves and the weather stations; a missing scope leaves its half out', async (t) => {
  const { api } = await signedIn(t);
  const items = plain(await api.list());
  assert.deepEqual(
    items.map((item) => [item.kind, item.id, item.name, item.place, item.types, item.valves]),
    [
      ['room', 'room:home1:r1', 'Living room', 'Flat', ['NATherm1'], false],
      ['room', 'room:home1:r2', 'Bedroom', 'Flat', ['NRV'], true],
      ['station', 'station:70:ee:50:00:00:14', 'Weather', 'Flat', ['NAMain', 'NAModule1', 'NAModule3'], undefined],
    ]
  );
  assert.deepEqual(items[1].modules, ['valve1', 'valve2']);

  const partial = await signedIn(t, { noStations: true });
  assert.deepEqual(
    plain(await partial.api.list()).map((item) => item.id),
    ['room:home1:r1', 'room:home1:r2']
  );
  await assert.rejects(partial.api.stations(), { code: 'permission_denied' });
});

test('hub: a room is a climate entity with its setpoint, preset and whether it heats', async (t) => {
  const { api } = await signedIn(t);
  const [living, bedroom] = plain(await api.list());
  const store = entities.createStore();
  const hub = netatmo.createHub({ api, store, poll: 0 });
  t.after(() => hub.close());
  const info = plain(await hub.add(living));
  assert.deepEqual(info, { id: 'netatmo_room_home1_r1', itemId: 'room:home1:r1', entities: ['climate.netatmo_room_home1_r1'] });
  const climate = plain(store.get('climate.netatmo_room_home1_r1'));
  assert.equal(climate.state, 'auto');
  assert.equal(climate.available, true);
  assert.deepEqual(
    [climate.attributes.current_temperature, climate.attributes.temperature, climate.attributes.preset_mode, climate.attributes.hvac_action],
    [19.5, 20, 'schedule', 'idle']
  );
  assert.deepEqual(climate.attributes.preset_modes, ['schedule', 'away', 'frost_guard', 'boost']);
  assert.deepEqual(climate.attributes.hvac_modes, ['auto', 'heat', 'off']);
  const device = plain(store.listDevices().find((item) => item.deviceId === info.id));
  assert.equal(device.manufacturer, 'Netatmo');
  assert.equal(device.model, 'NATherm1');

  await hub.add(bedroom);
  assert.equal(store.get('climate.netatmo_room_home1_r2').attributes.hvac_action, 'heating', 'the valves ask for heat');
  assert.deepEqual(plain(await hub.add(living)), info, 'adding again keeps the device');
});

test('hub: climate calls become setpoints of the room or modes of the home; valves have no off or max', async (t) => {
  const { api, server } = await signedIn(t);
  const [living, bedroom] = plain(await api.list());
  const store = entities.createStore({ optimistic: true });
  const hub = netatmo.createHub({ api, store, poll: 0, settle: 5 });
  t.after(() => hub.close());
  await hub.add(living);
  await hub.add(bedroom);
  const room = 'climate.netatmo_room_home1_r1';
  const valves = 'climate.netatmo_room_home1_r2';

  await store.call(room, 'set_temperature', { temperature: 21.5 });
  await store.call(room, 'set_temperature', { temperature: 35 });
  await store.call(room, 'set_preset_mode', { preset_mode: 'boost' });
  await store.call(valves, 'set_preset_mode', { preset_mode: 'boost' });
  await store.call(room, 'set_hvac_mode', { hvac_mode: 'off' });
  await store.call(valves, 'turn_off', {});
  await store.call(room, 'set_hvac_mode', { hvac_mode: 'auto' });
  await store.call(valves, 'turn_on', {});
  assert.deepEqual(
    server.state.setpoints.map((form) => [form.room_id, form.mode, form.temp]),
    [
      ['r1', 'manual', '21.5'],
      ['r1', 'manual', '30'],
      ['r1', 'max', undefined],
      ['r2', 'manual', '30'],
      ['r1', 'off', undefined],
      ['r2', 'manual', '7'],
      ['r1', 'home', undefined],
      ['r2', 'home', undefined],
    ]
  );
  assert.ok(server.state.setpoints.every((form) => form.home_id === 'home1' && form.endtime === undefined), 'the home default duration applies');

  const reads = () => server.requests.filter((request) => request.path === '/api/homestatus').length;
  const before = reads();
  await store.call(room, 'set_preset_mode', { preset_mode: 'away' });
  assert.deepEqual(plain(server.state.modes), [{ home_id: 'home1', mode: 'away' }]);
  await delay(60);
  assert.equal(reads(), before + 1, 'one read of the home after the command settles');
  for (const id of [room, valves]) {
    const entity = plain(store.get(id));
    assert.deepEqual([entity.state, entity.attributes.preset_mode, entity.attributes.temperature], ['auto', 'away', 12]);
  }
  await store.call(room, 'set_preset_mode', { preset_mode: 'frost_guard' });
  assert.equal(server.state.modes[1].mode, 'hg');
  assert.equal(netatmo.devices.commandOf(living, { service: 'set_preset_mode', data: { preset_mode: 'manual' } }), null);
  assert.equal(netatmo.devices.commandOf(living, { service: 'set_hvac_mode', data: { hvac_mode: 'cool' } }), null);
});

test('hub: the room states of each setpoint mode', () => {
  const item = { kind: 'room', room: 'r', modules: ['t'] };
  const entity = { entityId: 'climate.x' };
  const stateOf = (room, modules = []) => plain(netatmo.devices.stateOf(item, entity, { rooms: [{ id: 'r', therm_measured_temperature: 18, therm_setpoint_temperature: 19, ...room }], modules }));
  assert.deepEqual(
    ['schedule', 'home', 'away', 'hg', 'manual', 'max', 'off'].map((mode) => {
      const state = stateOf({ therm_setpoint_mode: mode });
      return [state.state, state.attributes.preset_mode, state.attributes.temperature, state.attributes.hvac_action];
    }),
    [
      ['auto', 'schedule', 19, 'idle'],
      ['auto', 'schedule', 19, 'idle'],
      ['auto', 'away', 19, 'idle'],
      ['auto', 'frost_guard', 19, 'idle'],
      ['heat', 'manual', 19, 'idle'],
      ['heat', 'boost', 30, 'idle'],
      ['off', 'off', null, 'off'],
    ]
  );
  assert.equal(stateOf({}, [{ id: 't', boiler_status: true }]).attributes.hvac_action, 'heating', 'the boiler of the thermostat is on');
  assert.equal(stateOf({ reachable: false }).available, false);
  assert.equal(netatmo.devices.stateOf(item, entity, { rooms: [] }), null);
});

test('hub: a station and its modules are sensors; an unreachable module is unavailable', async (t) => {
  const { api } = await signedIn(t);
  const station = plain(await api.list()).find((item) => item.kind === 'station');
  const store = entities.createStore();
  const hub = netatmo.createHub({ api, store, poll: 0 });
  t.after(() => hub.close());
  const info = plain(await hub.add(station));
  const base = 'sensor.netatmo_station_70_ee_50_00_00_14';
  const outdoor = `${base}_02_00_00_00_00_14`;
  const rain = `${base}_05_00_00_00_00_14`;
  assert.deepEqual(info.entities, [
    `${base}_temperature`,
    `${base}_co2`,
    `${base}_humidity`,
    `${base}_noise`,
    `${base}_pressure`,
    `${outdoor}_temperature`,
    `${outdoor}_humidity`,
    `${outdoor}_battery`,
    `${rain}_rain`,
    `${rain}_rain_last_hour`,
    `${rain}_rain_today`,
    `${rain}_battery`,
  ]);
  const read = (id) => plain(store.get(id));
  assert.deepEqual([read(`${base}_temperature`).state, read(`${base}_temperature`).attributes], [21.3, { unit_of_measurement: '°C', state_class: 'measurement', device_class: 'temperature' }]);
  assert.equal(read(`${base}_co2`).attributes.device_class, 'carbon_dioxide');
  assert.equal(read(`${base}_pressure`).state, 1012.4);
  assert.equal(read(`${outdoor}_temperature`).state, 3.2);
  assert.deepEqual(read(`${outdoor}_temperature`).name, { en: 'Outdoor temperature', zh: 'Outdoor 温度' });
  assert.equal(read(`${outdoor}_battery`).state, 76);
  assert.equal(read(`${rain}_rain`).available, false);
  assert.equal(read(`${rain}_battery`).available, false);
  assert.equal(read(`${rain}_rain_today`).attributes.state_class, 'total_increasing');
  await assert.rejects(store.call(`${base}_temperature`, 'turn_on', {}));
});

test('hub.refresh: one status read per home and one stations read, whatever the number of rooms', async (t) => {
  const { api, server } = await signedIn(t);
  const items = plain(await api.list());
  const store = entities.createStore();
  const errors = [];
  const hub = netatmo.createHub({ api, store, poll: 0, onError: (error) => errors.push(error) });
  t.after(() => hub.close());
  for (const item of items) await hub.add(item);
  const before = server.requests.length;
  server.state.status.rooms[0].therm_measured_temperature = 22;
  await hub.refresh();
  const paths = server.requests.slice(before).map((request) => request.path);
  assert.deepEqual(paths.sort(), ['/api/getstationsdata', '/api/homestatus']);
  assert.equal(store.get('climate.netatmo_room_home1_r1').attributes.current_temperature, 22);
  assert.deepEqual(errors, []);

  hub.remove('room:home1:r1');
  assert.equal(store.get('climate.netatmo_room_home1_r1'), null);
  await assert.rejects(hub.add({ kind: 'station', id: 'station:gone', station: 'gone', name: 'Gone' }), { code: 'not_found' });
  assert.equal(hub.byItemId('station:gone'), null);
});
