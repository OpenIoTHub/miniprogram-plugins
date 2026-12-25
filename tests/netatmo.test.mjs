// libs/protocols/netatmo against a local stand-in for api.netatmo.com: the
// sign-in in the browser (coming back to the app, or pasted), the token
// that changes on every refresh and is written back, Netatmo's 403 for an
// expired token, errors, the rooms, stations, coaches and modules of an
// account, their entities, and calls as setpoints, home modes and module
// changes.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { cloudLink } from './helpers/cloud-link.mjs';
import { CLIENT_ID, CLIENT_SECRET, HOST, PICTURE, REDIRECT, netatmoBrowser, netatmoServer } from './helpers/netatmo-server.mjs';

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
  const link = cloudLink({ servers: { [HOST]: server.port, 'prodvpn-eu-2.netatmo.net': server.port }, authorize: browser.authorize });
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
  assert.equal(url.searchParams.get('scope'), netatmo.SCOPES.join(' '));
  assert.ok(netatmo.SCOPES.includes('read_smokedetector') && netatmo.SCOPES.includes('write_magellan') && netatmo.SCOPES.includes('read_homecoach'));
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
    items.filter((item) => item.kind === 'room' || item.kind === 'station').map((item) => [item.kind, item.id, item.name, item.place, item.types, item.valves]),
    [
      ['room', 'room:home1:r1', 'Living room', 'Flat', ['NATherm1'], false],
      ['room', 'room:home1:r2', 'Bedroom', 'Flat', ['NRV'], true],
      ['station', 'station:70:ee:50:00:00:14', 'Weather', 'Flat', ['NAMain', 'NAModule1', 'NAModule3'], undefined],
    ]
  );
  assert.deepEqual(items[1].modules, ['valve1', 'valve2']);

  const partial = await signedIn(t, { noStations: true });
  assert.deepEqual(
    plain(await partial.api.list())
      .filter((item) => item.kind === 'room' || item.kind === 'station')
      .map((item) => item.id),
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
  assert.deepEqual(paths.sort(), ['/api/getevents', '/api/gethomecoachsdata', '/api/getstationsdata', '/api/homestatus']);
  assert.equal(store.get('climate.netatmo_room_home1_r1').attributes.current_temperature, 22);
  assert.deepEqual(errors, []);

  hub.remove('room:home1:r1');
  assert.equal(store.get('climate.netatmo_room_home1_r1'), null);
  await assert.rejects(hub.add({ kind: 'station', id: 'station:gone', station: 'gone', name: 'Gone' }), { code: 'not_found' });
  assert.equal(hub.byItemId('station:gone'), null);
});

test('Api.list: cameras, alarms and Legrand modules are items; a missing coach scope leaves them out', async (t) => {
  const { api } = await signedIn(t);
  const items = plain(await api.list());
  const of = (kind) => items.filter((item) => item.kind === kind).map((item) => [item.id, item.name, item.types[0], item.dimmer || false]);
  assert.deepEqual(of('camera'), [
    ['module:home1:cam1', 'Welcome', 'NACamera', false],
    ['module:home1:noc1', 'Presence', 'NOC', false],
    ['module:home1:bell1', 'Doorbell', 'NDB', false],
  ]);
  assert.deepEqual(of('door'), [['module:home1:tag1', 'Front door', 'NACamDoorTag', false]]);
  assert.deepEqual(of('siren'), [['module:home1:siren1', 'Siren', 'NIS', false]]);
  assert.deepEqual(of('smoke'), [['module:home1:smoke1', 'Smoke alarm', 'NSD', false]]);
  assert.deepEqual(of('co'), [['module:home1:co1', 'CO alarm', 'NCO', false]]);
  assert.deepEqual(of('light'), [['module:home1:dim1', 'Dimmer', 'NLF', true]]);
  assert.deepEqual(of('switch'), [['module:home1:plug1', 'Plug', 'NLP', false]]);
  assert.deepEqual(of('cover'), [['module:home1:blind1', 'Blind', 'NLV', false]]);
  assert.deepEqual(of('fan'), [['module:home1:fan1', 'Fan', 'NLLF', false]]);
  assert.deepEqual(of('coach'), [['coach:coach1', 'Air', 'NHC', false]]);
  assert.equal(items.find((item) => item.id === 'module:home1:noc1').hls, true);
  assert.equal(items.find((item) => item.id === 'module:home1:bell1').hls, false);
  assert.equal(items.find((item) => item.id === 'module:home1:dim1').bridge, 'relay1');

  const partial = await signedIn(t, { noCoaches: true });
  assert.equal(plain(await partial.api.list()).some((item) => item.kind === 'coach'), false);
  assert.equal(plain(await partial.api.list()).some((item) => item.kind === 'camera'), true, 'the home half stays');
});

test('hub: cameras, the door tag and the siren read their status; calls change monitoring and the floodlight', async (t) => {
  const { api, server } = await signedIn(t);
  const items = plain(await api.list());
  const store = entities.createStore({ optimistic: true });
  const hub = netatmo.createHub({ api, store, poll: 0, settle: 5 });
  t.after(() => hub.close());
  const item = (id) => items.find((candidate) => candidate.id === id);
  await hub.add(item('module:home1:cam1'));
  await hub.add(item('module:home1:noc1'));
  await hub.add(item('module:home1:bell1'));
  await hub.add(item('module:home1:tag1'));
  await hub.add(item('module:home1:siren1'));
  const read = (id) => plain(store.get(id));
  assert.equal(read('switch.netatmo_module_home1_cam1').state, 'on');
  assert.equal(read('switch.netatmo_module_home1_noc1').state, 'off');
  assert.equal(read('select.netatmo_module_home1_noc1_floodlight').state, 'auto');
  assert.deepEqual(read('select.netatmo_module_home1_noc1_floodlight').attributes.options, ['on', 'off', 'auto']);
  assert.equal(read('switch.netatmo_module_home1_bell1').state, 'off', 'a doorbell has no monitoring');
  assert.equal(read('binary_sensor.netatmo_module_home1_tag1').state, 'off', 'closed');
  assert.equal(read('sensor.netatmo_module_home1_tag1_battery').state, 64);
  assert.equal(read('sensor.netatmo_module_home1_siren1').state, 'no_sound');

  await store.call('switch.netatmo_module_home1_cam1', 'turn_off', {});
  await store.call('select.netatmo_module_home1_noc1_floodlight', 'select_option', { option: 'on' });
  assert.deepEqual(
    server.state.changes.map((change) => [change.id, change.monitoring, change.floodlight]),
    [
      ['cam1', 'off', undefined],
      ['noc1', undefined, 'on'],
    ]
  );
  await delay(60);
  assert.equal(read('switch.netatmo_module_home1_cam1').state, 'off');
  assert.equal(read('select.netatmo_module_home1_noc1_floodlight').state, 'on');

  server.state.status.modules.find((module) => module.id === 'tag1').status = 'open';
  server.state.status.modules.find((module) => module.id === 'bell1').alim_status = 1;
  delete server.state.status.modules.find((module) => module.id === 'bell1').vpn_url;
  await hub.refresh();
  assert.equal(read('binary_sensor.netatmo_module_home1_tag1').state, 'on');
  assert.equal(read('switch.netatmo_module_home1_bell1').available, false, 'a doorbell without power is unavailable');
  await assert.rejects(store.call('sensor.netatmo_module_home1_siren1', 'turn_on', {}), { code: 'unsupported' }, 'the siren is read only');
});

test('hub: snapshots come from the vpn address, the local address when reported, or nowhere', async (t) => {
  const { api } = await signedIn(t);
  const items = plain(await api.list());
  const home = await api.homeStatus('home1');
  const shot = (id) => netatmo.devices.snapshotOf(items.find((candidate) => candidate.id === id), home);
  assert.equal(shot('module:home1:cam1'), 'https://prodvpn-eu-2.netatmo.net/cam1/live/snapshot_720.jpg');
  assert.equal(shot('module:home1:noc1'), 'https://prodvpn-eu-2.netatmo.net/noc1/local/live/snapshot_720.jpg', 'the local address wins');
  assert.equal(shot('module:home1:bell1'), null, 'a restricted token reports no vpn address');
  assert.equal(shot('module:home1:tag1'), null, 'a door tag has no picture');

  const bytes = await api.picture(shot('module:home1:cam1'));
  assert.deepEqual(bytes, PICTURE);
  assert.equal(await api.picture('https://netatmocameraimage.blob.core.windows.net/production/x'), null, 'pictures outside netatmo.net are not fetched');
  assert.equal(await api.picture('http://prodvpn-eu-2.netatmo.net/cam1/live/snapshot_720.jpg'), null);
});

test('api: a signed picture address keeps its query', async (t) => {
  const { api, server } = await signedIn(t);
  assert.deepEqual(await api.picture('https://prodvpn-eu-2.netatmo.net/events/e2.jpg?sig=abc&exp=9'), PICTURE);
  assert.deepEqual(plain(server.state.pictures.at(-1)), { path: '/events/e2.jpg', query: { sig: 'abc', exp: '9' } });
});

test('hub: smoke and CO alarms follow their latest event; camera events carry their picture', async (t) => {
  const { api, server } = await signedIn(t);
  const items = plain(await api.list());
  const store = entities.createStore();
  const hub = netatmo.createHub({ api, store, poll: 0 });
  t.after(() => hub.close());
  await hub.add(items.find((item) => item.id === 'module:home1:smoke1'));
  await hub.add(items.find((item) => item.id === 'module:home1:co1'));
  const read = (id) => plain(store.get(id));
  assert.equal(read('binary_sensor.netatmo_module_home1_smoke1').state, 'on');
  assert.equal(read('sensor.netatmo_module_home1_smoke1_event').state, 'Smoke detected');
  assert.equal(read('binary_sensor.netatmo_module_home1_co1').state, 'on');
  assert.equal(read('binary_sensor.netatmo_module_home1_co1').attributes.device_class, 'carbon_monoxide');

  server.state.events.push({ id: 'e5', type: 'smoke', time: 1765000500, module_id: 'smoke1', sub_type: 0, message: 'Smoke cleared' });
  await hub.refresh();
  assert.equal(read('binary_sensor.netatmo_module_home1_smoke1').state, 'off');
  assert.equal(read('sensor.netatmo_module_home1_smoke1_event').state, 'Smoke cleared');

  const events = await api.events('home1');
  const motion = netatmo.devices.latestEvent(events, 'cam1');
  assert.equal(motion.picture.url, 'https://prodvpn-eu-2.netatmo.net/events/e1.jpg');
  const person = netatmo.devices.latestEvent(events, 'noc1');
  assert.deepEqual([person.sub, person.message, person.picture.id, person.picture.key], ['human', 'Person seen', 'shot2', 'k2']);
  const fetched = await api.cameraPicture(person.picture.id, person.picture.key);
  assert.deepEqual(fetched, PICTURE);
  assert.deepEqual(server.state.pictures.at(-1), { image_id: 'shot2', key: 'k2' });
  assert.equal(netatmo.devices.latestEvent(events, 'nobody'), null);
});

test('hub: lights, switches, shutters and fans, and the Home Coach', async (t) => {
  const { api, server } = await signedIn(t);
  const items = plain(await api.list());
  const store = entities.createStore({ optimistic: true });
  const hub = netatmo.createHub({ api, store, poll: 0, settle: 5 });
  t.after(() => hub.close());
  const item = (id) => items.find((candidate) => candidate.id === id);
  for (const id of ['module:home1:dim1', 'module:home1:plug1', 'module:home1:blind1', 'module:home1:fan1', 'coach:coach1']) await hub.add(item(id));
  const read = (id) => plain(store.get(id));
  const dimmer = 'light.netatmo_module_home1_dim1';
  assert.equal(read(dimmer).state, 'off');
  assert.deepEqual(read(dimmer).attributes.supported_color_modes, ['brightness']);
  assert.equal(read('switch.netatmo_module_home1_plug1').state, 'on');
  assert.deepEqual([read('cover.netatmo_module_home1_blind1').state, read('cover.netatmo_module_home1_blind1').attributes.current_position], ['open', 40]);
  assert.equal(read('fan.netatmo_module_home1_fan1').state, 'on');
  assert.equal(read('fan.netatmo_module_home1_fan1').attributes.preset_mode, 'speed_1');
  const coach = 'sensor.netatmo_coach_coach1';
  assert.deepEqual([read(`${coach}_temperature`).state, read(`${coach}_co2`).state, read(`${coach}_health_idx`).state], [22.1, 740, 1]);

  await store.call(dimmer, 'turn_on', { brightness: 128 });
  await store.call('switch.netatmo_module_home1_plug1', 'turn_off', {});
  await store.call('switch.netatmo_module_home1_plug1', 'toggle', {});
  await store.call('cover.netatmo_module_home1_blind1', 'set_cover_position', { position: 100 });
  await store.call('cover.netatmo_module_home1_blind1', 'stop_cover', {});
  await store.call('fan.netatmo_module_home1_fan1', 'set_preset_mode', { preset_mode: 'speed_2' });
  await store.call('fan.netatmo_module_home1_fan1', 'turn_off', {});
  assert.deepEqual(
    server.state.changes.map((change) => [change.id, change.bridge, change.brightness, change.on, change.target_position, change.fan_speed]),
    [
      ['dim1', 'relay1', 50, undefined, undefined, undefined],
      ['plug1', 'relay1', undefined, false, undefined, undefined],
      ['plug1', 'relay1', undefined, true, undefined, undefined],
      ['blind1', 'relay1', undefined, undefined, 100, undefined],
      ['blind1', 'relay1', undefined, undefined, -1, undefined],
      ['fan1', 'relay1', undefined, undefined, undefined, 2],
      ['fan1', 'relay1', undefined, undefined, undefined, 0],
    ]
  );
  await delay(60);
  assert.equal(read(dimmer).state, 'on');
  assert.equal(read(dimmer).attributes.brightness, 128);
  assert.equal(read('switch.netatmo_module_home1_plug1').state, 'on');
  assert.deepEqual([read('cover.netatmo_module_home1_blind1').state, read('cover.netatmo_module_home1_blind1').attributes.current_position], ['open', 100]);
  assert.equal(read('fan.netatmo_module_home1_fan1').attributes.preset_mode, null, 'a stopped fan has no speed');

  await store.call(dimmer, 'turn_off', {});
  await store.call('cover.netatmo_module_home1_blind1', 'close_cover', {});
  await store.call('cover.netatmo_module_home1_blind1', 'open_cover', {});
  await store.call('fan.netatmo_module_home1_fan1', 'turn_on', {});
  assert.deepEqual(server.state.changes.slice(-4).map((change) => [change.brightness, change.target_position, change.fan_speed]), [
    [0, undefined, undefined],
    [undefined, 0, undefined],
    [undefined, 100, undefined],
    [undefined, undefined, 1],
  ]);
  assert.equal(netatmo.devices.commandOf(item('module:home1:dim1'), { service: 'turn_on', data: { hs_color: [0, 100] } }).module.brightness, 100);
});

test('devices: dimmer respects explicit on=false and toggle/brightness_pct work across modules', () => {
  const dimmer = { kind: 'light', module: 'dim1', bridge: 'relay1', dimmer: true };
  const plug = { kind: 'switch', module: 'plug1', bridge: 'relay1' };
  const blind = { kind: 'cover', module: 'blind1', bridge: 'relay1' };
  const fan = { kind: 'fan', module: 'fan1', bridge: 'relay1' };
  const cam = { kind: 'camera', module: 'cam1' };

  assert.equal(netatmo.devices.stateOf(dimmer, { entityId: 'light.d' }, { modules: [{ id: 'dim1', on: false, brightness: 50 }] }).state, 'off');
  assert.equal(netatmo.devices.stateOf(dimmer, { entityId: 'light.d' }, { modules: [{ id: 'dim1', brightness: 50 }] }).state, 'on');

  assert.deepEqual(plain(netatmo.devices.commandOf(plug, { service: 'toggle', data: {}, entity: { state: 'on' } })), {
    module: { id: 'plug1', bridge: 'relay1', on: false },
  });
  assert.deepEqual(plain(netatmo.devices.commandOf(dimmer, { service: 'turn_on', data: { brightness_pct: 40 } })), {
    module: { id: 'dim1', bridge: 'relay1', brightness: 40 },
  });
  assert.deepEqual(plain(netatmo.devices.commandOf(dimmer, { service: 'toggle', data: {}, entity: { state: 'on' } })), {
    module: { id: 'dim1', bridge: 'relay1', brightness: 0 },
  });
  assert.deepEqual(plain(netatmo.devices.commandOf(blind, { service: 'toggle', data: {}, entity: { state: 'open', attributes: { current_position: 60 } } })), {
    module: { id: 'blind1', bridge: 'relay1', target_position: 0 },
  });
  assert.deepEqual(plain(netatmo.devices.commandOf(fan, { service: 'toggle', data: {}, entity: { state: 'on' } })), {
    module: { id: 'fan1', bridge: 'relay1', fan_speed: 0 },
  });
  assert.deepEqual(plain(netatmo.devices.commandOf(cam, { entityId: 'switch.c', service: 'toggle', data: {}, entity: { state: 'on' } })), {
    module: { id: 'cam1', monitoring: 'off' },
  });
});
