// libs/protocols/tuya-cloud: the signature against the samples of Tuya's
// documentation, then a local stand-in for the cloud API that checks every
// signature (tokens, refresh, the linked accounts' devices, specifications,
// status, commands and error codes), and the entities made of data points.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { cloudLink } from './helpers/cloud-link.mjs';
import { CLIENT_ID, CURTAIN_SPEC, HOST, LIGHT_SPEC, SECRET, SENSOR_SPEC, SOCKET_SPEC, STATUS, THERMOSTAT_SPEC, tuyaServer } from './helpers/tuya-server.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const cloud = requireLibrary('cloud/index.js', globals);
const tuya = requireLibrary('protocols/tuya-cloud/index.js', globals);
const api = requireLibrary('protocols/tuya-cloud/api.js', globals);
const entities = requireLibrary('entities/index.js', globals);

test('the signature matches the samples of "Sign Requests for Cloud Authorization"', () => {
  const sample = {
    clientId: '1KAD46OrT9HafiKdsXeg',
    secret: '4OHBOnWOqaEC1mWXOpVL3yV50s0qGSRC',
    t: '1588925778000',
    nonce: '5138cc3a9033d69856923fd07b491173',
    method: 'GET',
    body: '',
    headers: [
      ['area_id', '29a33e8796834b1efa6'],
      ['call_id', '8afdb70ab2ed11eb85290242ac130003'],
    ],
  };
  assert.equal(api.signOf({ ...sample, url: api.signedUrl('/v1.0/token', { grant_type: 1 }) }), '9E48A3E93B302EEECC803C7241985D0A34EB944F40FB573C7B5C2A82158AF13E');
  assert.equal(
    api.signOf({ ...sample, accessToken: '3f4eda2bdec17232f67c0b188af3eec1', url: api.signedUrl('/v2.0/apps/schema/users', { page_size: 50, page_no: 1 }) }),
    'AE4481C692AA80B25F3A7E12C3A5FD9BBF6251539DD78E565A1A72A508A88784'
  );
  assert.equal(api.signedUrl('/v1.0/x', {}), '/v1.0/x');
  assert.equal(api.stringToSign('POST', '{}', [], '/p'), `POST\n${createHash('sha256').update('{}').digest('hex')}\n\n/p`);
});

async function setup(t, options = {}, apiOptions = {}) {
  const server = await tuyaServer(t, options);
  const link = cloudLink({ servers: { [HOST]: server.port } });
  const client = cloud.client(link);
  const instance = tuya.api(client, { clientId: ` ${CLIENT_ID} `, secret: SECRET, region: 'eu', link, ...apiOptions });
  return { server, link, client, api: instance };
}

test('regions are the data centres of the documentation, and an unknown one is refused', () => {
  assert.deepEqual(
    plain(tuya.REGIONS.map((region) => [region.id, region.host])),
    [
      ['cn', 'openapi.tuyacn.com'],
      ['us', 'openapi.tuyaus.com'],
      ['us-e', 'openapi-ueaz.tuyaus.com'],
      ['eu', 'openapi.tuyaeu.com'],
      ['eu-w', 'openapi-weaz.tuyaeu.com'],
      ['in', 'openapi.tuyain.com'],
      ['sg', 'openapi-sg.iotbing.com'],
    ]
  );
  assert.throws(() => tuya.api({}, { clientId: 'a', secret: 'b', region: 'mars' }), { code: 'bad_request' });
  assert.throws(() => tuya.api({}, { clientId: 'a', region: 'eu' }), { code: 'bad_request' });
});

test('one token for concurrent calls, devices of every page, over TLS to the data centre', async (t) => {
  const { server, link, api: instance } = await setup(t);
  const [list] = await Promise.all([instance.devices(), instance.specification('bf_plug_1')]);
  assert.equal(server.state.tokens, 1);
  assert.deepEqual(plain(list.map((item) => [item.id, item.name, item.category, item.product, item.online])), [
    ['bf_light_1', 'Desk lamp', 'dj', 'Smart bulb', true],
    ['bf_plug_1', 'Kettle plug', 'cz', 'Smart plug', true],
    ['bf_curtain_1', 'Living curtain', 'cl', 'Curtain motor', false],
  ]);
  assert.deepEqual(
    server.requests.filter((request) => request.path.endsWith('/devices')).map((request) => request.query.last_row_key ?? ''),
    ['', '2']
  );
  assert.ok(link.connections.every((connection) => connection.host === HOST && connection.port === 443 && connection.tls === 'verify'));
});

test('an expired token is refreshed once and the request repeated; a failed refresh gets a new token', async (t) => {
  const first = await setup(t, { expired: ['A0'] });
  const spec = await first.api.specification('bf_light_1');
  assert.equal(spec.category, 'dj');
  assert.equal(first.server.state.refreshes, 1);
  assert.ok(first.server.requests.some((request) => request.path === '/v1.0/token/R0'));

  const second = await setup(t, { expired: ['A0'], refreshFails: true });
  await second.api.specification('bf_light_1');
  assert.equal(second.server.state.tokens, 2);

  let now = 1_765_000_000_000;
  const third = await setup(t, {}, { now: () => now });
  await third.api.specification('bf_light_1');
  now += 7200 * 1000 - 30_000;
  await third.api.specification('bf_light_1');
  assert.equal(third.server.state.refreshes, 1, 'a token within a minute of its end is refreshed first');
});

test('error codes of the cloud become error codes of the library', async (t) => {
  const wrong = await setup(t, {}, { secret: 'not-the-secret' });
  await assert.rejects(wrong.api.devices(), { code: 'unauthorized' });

  const region = await setup(t, { fail: { '/v1.0/iot-01/associated-users/devices': 2007 } });
  await assert.rejects(region.api.devices(), { code: 'wrong_region' });

  const plan = await setup(t, { fail: { '/v1.0/iot-03/devices/bf_plug_1/specification': 28841101 } });
  await assert.rejects(plan.api.specification('bf_plug_1'), { code: 'not_subscribed' });

  const other = await setup(t, { fail: { '/v1.0/iot-03/devices/x/specification': 9999 } });
  await assert.rejects(other.api.specification('x'), (error) => error.code === 'failed' && /9999/.test(error.message));
});

test('status is read 20 devices a request', async (t) => {
  const { server, api: instance } = await setup(t);
  const ids = Array.from({ length: 25 }, (_, i) => (i === 0 ? 'bf_plug_1' : `other_${i}`));
  const found = await instance.statuses(ids);
  assert.deepEqual(
    server.state.statusBatches.map((batch) => batch.length),
    [20, 5]
  );
  assert.equal(plain(found).bf_plug_1.length, 7);
});

const dp = tuya.dp;
const byId = (list) => Object.fromEntries(list.map((entity) => [entity.entityId, entity]));

test('a light of the v2 points: colour modes, brightness, colour temperature and colour', () => {
  const list = dp.entitiesOf({ category: 'dj' }, 'tuya_l', LIGHT_SPEC);
  assert.deepEqual(plain(list.map((entity) => entity.entityId)), ['light.tuya_l']);
  const light = list[0];
  assert.deepEqual(plain(light.attributes), { supported_color_modes: ['color_temp', 'hs'], color_mode: 'color_temp', min_color_temp_kelvin: 2700, max_color_temp_kelvin: 6500 });

  const white = dp.stateOf(light, dp.valuesOf(STATUS.bf_light_1));
  assert.deepEqual(plain(white), { state: 'on', attributes: { hs_color: [120, 50], brightness: 128, color_temp_kelvin: 4600, color_mode: 'color_temp' } });
  const colour = dp.stateOf(light, { switch_led: true, work_mode: 'colour', colour_data_v2: '{"h":240,"s":1000,"v":500}', bright_value_v2: 1000 });
  assert.deepEqual(plain(colour), { state: 'on', attributes: { hs_color: [240, 100], color_mode: 'hs', brightness: 128 } });

  const current = { state: 'on', attributes: plain(white.attributes) };
  const run = (service, data, entity = current) => plain(dp.commandsOf(light, { service, data }, entity));
  assert.deepEqual(run('turn_off', {}), [{ code: 'switch_led', value: false }]);
  assert.deepEqual(run('toggle', {}), [{ code: 'switch_led', value: false }]);
  assert.deepEqual(run('turn_on', { brightness: 255 }), [
    { code: 'switch_led', value: true },
    { code: 'bright_value_v2', value: 1000 },
  ]);
  assert.deepEqual(run('turn_on', { color_temp_kelvin: 9000 }), [
    { code: 'switch_led', value: true },
    { code: 'work_mode', value: 'white' },
    { code: 'temp_value_v2', value: 1000 },
  ]);
  assert.deepEqual(run('turn_on', { hs_color: [30, 40] }), [
    { code: 'switch_led', value: true },
    { code: 'work_mode', value: 'colour' },
    { code: 'colour_data_v2', value: { h: 30, s: 400, v: 502 } },
  ]);
  assert.deepEqual(run('turn_on', { rgb_color: [255, 0, 0], brightness: 255 }), [
    { code: 'switch_led', value: true },
    { code: 'work_mode', value: 'colour' },
    { code: 'colour_data_v2', value: { h: 0, s: 1000, v: 1000 } },
  ]);
  const inColour = { state: 'on', attributes: plain(colour.attributes) };
  assert.deepEqual(run('turn_on', { brightness_pct: 100 }, inColour), [
    { code: 'switch_led', value: true },
    { code: 'work_mode', value: 'colour' },
    { code: 'colour_data_v2', value: { h: 240, s: 1000, v: 1000 } },
  ]);
  assert.deepEqual(run('turn_on', { brightness: 0 }), [{ code: 'switch_led', value: false }]);
});

test('a light of the v1 points scales to 25-255 and 0-255', () => {
  const spec = {
    category: 'dj',
    functions: [
      { code: 'switch_led', type: 'Boolean', values: '{}' },
      { code: 'bright_value', type: 'Integer', values: '{"min":25,"max":255,"scale":0,"step":1}' },
      { code: 'colour_data', type: 'Json', values: '{}' },
    ],
    status: [],
  };
  const [light] = dp.entitiesOf({}, 'tuya_v1', spec);
  assert.deepEqual(plain(light.attributes.supported_color_modes), ['hs']);
  assert.deepEqual(plain(dp.commandsOf(light, { service: 'turn_on', data: { brightness: 1 } }, null)), [
    { code: 'switch_led', value: true },
    { code: 'bright_value', value: 25 },
  ]);
  assert.deepEqual(plain(dp.commandsOf(light, { service: 'turn_on', data: { hs_color: [0, 100] } }, null))[1], { code: 'colour_data', value: { h: 0, s: 255, v: 255 } });
});

test('a socket: switch, select and switch, sensors scaled with units; countdowns left out', () => {
  const list = byId(dp.entitiesOf({ category: 'cz' }, 'tuya_p', SOCKET_SPEC));
  assert.deepEqual(Object.keys(list).sort(), [
    'select.tuya_p_relay_status',
    'sensor.tuya_p_add_ele',
    'sensor.tuya_p_cur_current',
    'sensor.tuya_p_cur_power',
    'sensor.tuya_p_cur_voltage',
    'switch.tuya_p_child_lock',
    'switch.tuya_p_switch_1',
  ]);
  assert.equal(list['switch.tuya_p_switch_1'].attributes.device_class, 'outlet');
  assert.deepEqual(plain(list['switch.tuya_p_switch_1'].name), { en: 'Switch 1', zh: '开关 1' });
  assert.deepEqual(plain(list['select.tuya_p_relay_status'].attributes.options), ['power_off', 'power_on', 'last']);
  assert.deepEqual(plain(list['sensor.tuya_p_add_ele'].attributes), { state_class: 'total_increasing', device_class: 'energy', unit_of_measurement: 'kWh' });
  const values = dp.valuesOf(STATUS.bf_plug_1);
  assert.equal(dp.stateOf(list['sensor.tuya_p_cur_power'], values).state, 12.3);
  assert.equal(dp.stateOf(list['sensor.tuya_p_cur_voltage'], values).state, 230.1);
  assert.equal(dp.stateOf(list['sensor.tuya_p_add_ele'], values).state, 1.5);
  assert.equal(dp.stateOf(list['select.tuya_p_relay_status'], values).state, 'last');
  assert.deepEqual(plain(dp.commandsOf(list['switch.tuya_p_switch_1'], { service: 'toggle', data: {} }, { state: 'off' })), [{ code: 'switch_1', value: true }]);
  assert.deepEqual(plain(dp.commandsOf(list['select.tuya_p_relay_status'], { service: 'select_option', data: { option: 'power_on' } }, null)), [
    { code: 'relay_status', value: 'power_on' },
  ]);
});

test('a curtain: open, close, stop and position from the percent points', () => {
  const [cover] = dp.entitiesOf({ category: 'cl' }, 'tuya_c', CURTAIN_SPEC);
  assert.equal(cover.entityId, 'cover.tuya_c');
  assert.deepEqual(plain(cover.attributes), { device_class: 'curtain', supported_features: 15 });
  assert.deepEqual(plain(dp.stateOf(cover, dp.valuesOf(STATUS.bf_curtain_1))), { state: 'open', attributes: { current_position: 35 } });
  assert.deepEqual(plain(dp.stateOf(cover, { percent_state: 0 })), { state: 'closed', attributes: { current_position: 0 } });
  const run = (service, data = {}, current = null) => plain(dp.commandsOf(cover, { service, data }, current));
  assert.deepEqual(run('open_cover'), [{ code: 'control', value: 'open' }]);
  assert.deepEqual(run('close_cover'), [{ code: 'control', value: 'close' }]);
  assert.deepEqual(run('stop_cover'), [{ code: 'control', value: 'stop' }]);
  assert.deepEqual(run('set_cover_position', { position: 30 }), [{ code: 'percent_control', value: 30 }]);
  assert.deepEqual(run('toggle', {}, { state: 'open' }), [{ code: 'control', value: 'close' }]);
});

test('sensors: temperature and humidity with units, motion and door as binary sensors, enum text', () => {
  const list = byId(dp.entitiesOf({ category: 'wsdcg' }, 'tuya_s', SENSOR_SPEC));
  assert.deepEqual(plain(list['sensor.tuya_s_va_temperature'].attributes), { state_class: 'measurement', device_class: 'temperature', unit_of_measurement: '°C' });
  assert.equal(list['binary_sensor.tuya_s_pir'].attributes.device_class, 'motion');
  assert.equal(list['binary_sensor.tuya_s_doorcontact_state'].attributes.device_class, 'door');
  assert.deepEqual(plain(list['sensor.tuya_s_battery_state'].attributes), { device_class: 'enum', options: ['low', 'middle', 'high'] });
  const values = { va_temperature: 215, va_humidity: 48, pir: 'pir', doorcontact_state: false, battery_state: 'high' };
  assert.equal(dp.stateOf(list['sensor.tuya_s_va_temperature'], values).state, 21.5);
  assert.equal(dp.stateOf(list['binary_sensor.tuya_s_pir'], values).state, 'on');
  assert.equal(dp.stateOf(list['binary_sensor.tuya_s_pir'], { pir: 'none' }).state, 'off');
  assert.equal(dp.stateOf(list['binary_sensor.tuya_s_doorcontact_state'], values).state, 'off');
  assert.equal(dp.stateOf(list['sensor.tuya_s_battery_state'], values).state, 'high');
  assert.equal(dp.stateOf(list['sensor.tuya_s_va_humidity'], {}), null);
});

test('a thermostat without a climate synthesis: power, target temperature on its steps, mode, temperature', () => {
  const list = byId(dp.entitiesOf({ category: 'wk' }, 'tuya_t', THERMOSTAT_SPEC));
  assert.deepEqual(Object.keys(list).sort(), ['number.tuya_t_temp_set', 'select.tuya_t_mode', 'sensor.tuya_t_temp_current', 'switch.tuya_t_switch']);
  const target = list['number.tuya_t_temp_set'];
  assert.deepEqual(plain(target.attributes), { min: 5, max: 35, step: 0.5, mode: 'slider', unit_of_measurement: '°C' });
  assert.equal(dp.stateOf(target, { temp_set: 215 }).state, 21.5);
  assert.deepEqual(plain(dp.commandsOf(target, { service: 'set_value', data: { value: 21.7 } }, null)), [{ code: 'temp_set', value: 215 }]);
  assert.deepEqual(plain(dp.commandsOf(target, { service: 'set_value', data: { value: 99 } }, null)), [{ code: 'temp_set', value: 350 }]);
});

test('a hub: entities from specifications, one status read for all, commands in one request', async (t) => {
  const { server, api: instance } = await setup(t);
  const store = entities.createStore({ optimistic: true });
  const errors = [];
  const hub = tuya.createHub({ api: instance, store, poll: 0, settle: 100, onError: (error) => errors.push(error) });
  t.after(() => hub.close());
  const list = await instance.devices();

  const plug = await hub.add(list[1]);
  assert.equal(plug.id, 'tuya_bf_plug_1');
  assert.equal(store.get('switch.tuya_bf_plug_1_switch_1').state, 'off');
  assert.equal(store.get('sensor.tuya_bf_plug_1_cur_power').state, 12.3);
  await hub.add(list[0]);
  assert.equal(store.get('light.tuya_bf_light_1').state, 'on', 'the status that came with the list');
  const curtain = await hub.add(list[2]);
  assert.equal(store.get('cover.tuya_bf_curtain_1').available, false, 'offline in the list');
  assert.deepEqual(plain(curtain.entities), ['cover.tuya_bf_curtain_1']);

  await store.call('switch.tuya_bf_plug_1_switch_1', 'turn_on', {});
  await store.call('light.tuya_bf_light_1', 'turn_on', { color_temp_kelvin: 2700, brightness: 128 });
  assert.deepEqual(plain(server.state.commands), [
    { id: 'bf_plug_1', commands: [{ code: 'switch_1', value: true }] },
    {
      id: 'bf_light_1',
      commands: [
        { code: 'switch_led', value: true },
        { code: 'work_mode', value: 'white' },
        { code: 'temp_value_v2', value: 0 },
        { code: 'bright_value_v2', value: 505 },
      ],
    },
  ]);
  const before = server.state.statusBatches.length;
  for (const deadline = Date.now() + 2000; server.state.statusBatches.length === before && Date.now() < deadline; ) await new Promise((done) => setTimeout(done, 10));
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(server.state.statusBatches.length, before + 1, 'one read after the commands settle');
  assert.equal(server.state.statusBatches.at(-1).length, 3);

  hub.remove('bf_plug_1');
  assert.equal(store.get('switch.tuya_bf_plug_1_switch_1'), null);
  assert.deepEqual(errors, []);
});

test('a hub marks a device unavailable when a command finds it offline', async (t) => {
  const { api: instance } = await setup(t, { fail: { '/v1.0/iot-03/devices/bf_plug_1/commands': 2001 } });
  const store = entities.createStore();
  const hub = tuya.createHub({ api: instance, store, poll: 0 });
  t.after(() => hub.close());
  await hub.add((await instance.devices())[1]);
  await assert.rejects(store.call('switch.tuya_bf_plug_1_switch_1', 'turn_on', {}), { code: 'offline' });
  assert.equal(store.get('switch.tuya_bf_plug_1_switch_1').available, false);
});

test('a device the project may not read is not kept', async (t) => {
  const { api: instance } = await setup(t);
  const store = entities.createStore();
  const hub = tuya.createHub({ api: instance, store, poll: 0 });
  t.after(() => hub.close());
  await assert.rejects(hub.add({ id: 'stranger', name: 'Not linked', category: 'kg' }), { code: 'permission_denied' });
  assert.equal(hub.byCloudId('stranger'), null);
});
