// libs/protocols/esphome: the mapping of ESPHome entities to libs/entities
// after HA's platforms (light, climate, cover, fan, status binary sensor,
// ids, sub-devices), and the device client against the fake device of
// tests/fixtures/esphome (plaintext, Noise, the errors that need the user).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { fakeDevice } from './fixtures/esphome/fake-device.mjs';
import { loadEsphome } from './fixtures/esphome/load.mjs';

const lib = loadEsphome();
const { esphome, mapping, protobuf, messages, entities } = lib;

/** A message as the library decodes it: every field with its default, then `fields`. */
function message(name, fields = {}) {
  return { ...protobuf.decode(messages.BY_NAME[name].fields, new Uint8Array(0), messages.TYPES), ...fields };
}

function api(major, minor) {
  return {
    apiVersion: { major, minor },
    atLeast: (a, b) => major > a || (major === a && minor >= b),
  };
}

function setup(list, version = api(1, 12), info = {}) {
  const store = entities.createStore();
  const mapper = new mapping.Mapper(store, { deviceId: 'd1', name: 'Kitchen' });
  mapper.setDevice(message('DeviceInfoResponse', { name: 'kitchen', friendlyName: 'Kitchen', ...info }));
  mapper.setEntities(
    list.map(([name, fields]) => ({ kind: messages.ENTITY_KINDS[name], info: message(name, fields) })),
    [],
    version,
  );
  const sent = [];
  const call = (entityId, service, data = {}) => {
    sent.length = 0;
    mapper.call({ entityId, service, data }, (name, fields) => sent.push([name, fields]));
    return sent.slice();
  };
  const state = (name, fields) => mapper.state(name, message(name, fields));
  return { store, mapper, call, state };
}

async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('colour modes as HA maps them', () => {
  const cases = { 0: 'unknown', 1: 'onoff', 2: 'brightness', 3: 'brightness', 7: 'white', 11: 'color_temp', 19: 'color_temp', 35: 'rgb', 39: 'rgbw', 47: 'rgbww', 51: 'rgbww', 63: 'rgbww' };
  for (const [mode, expected] of Object.entries(cases)) assert.equal(mapping.colorModeToHa(Number(mode)), expected, `mode ${mode}`);
  assert.deepEqual(mapping.haColorModes([1, 3, 35]), ['rgb']);
  assert.deepEqual(mapping.haColorModes([11]), ['color_temp']);
  assert.deepEqual(mapping.haColorModes([1]), ['onoff']);
});

test('a colour light: attributes, state and turn_on/turn_off commands', () => {
  const { store, call, state } = setup([
    ['ListEntitiesLightResponse', { key: 1, objectId: 'lamp', name: 'Lamp', supportedColorModes: [11, 35], minMireds: 153, maxMireds: 500, effects: ['Rainbow'] }],
  ]);
  const lamp = store.get('light.lamp');
  assert.deepEqual(lamp.attributes.supported_color_modes, ['color_temp', 'rgb']);
  assert.equal(lamp.attributes.supported_features, 4 | 8 | 32);
  assert.equal(lamp.attributes.min_color_temp_kelvin, 2000);
  assert.equal(lamp.attributes.max_color_temp_kelvin, 6536);
  assert.deepEqual(lamp.attributes.effect_list, ['Rainbow']);

  state('LightStateResponse', { key: 1, state: true, brightness: 0.5, colorMode: 35, red: 1, colorBrightness: 1, colorTemperature: 300 });
  const on = store.get('light.lamp');
  assert.equal(on.state, 'on');
  assert.equal(on.attributes.brightness, 128);
  assert.equal(on.attributes.color_mode, 'rgb');
  assert.deepEqual(on.attributes.rgb_color, [255, 0, 0]);
  assert.equal(on.attributes.color_temp_kelvin, 3333);

  let [[name, fields]] = call('light.lamp', 'turn_on', { rgb_color: [255, 128, 0] });
  assert.equal(name, 'LightCommandRequest');
  assert.equal(fields.state, true);
  assert.equal(fields.red, 1);
  assert.ok(Math.abs(fields.green - 128 / 255) < 1e-9);
  assert.equal(fields.colorBrightness, 1);
  assert.equal(fields.colorMode, 35);

  [[, fields]] = call('light.lamp', 'turn_on', { brightness: 51 });
  assert.ok(Math.abs(fields.brightness - 0.2) < 1e-9);
  assert.equal(fields.colorMode, 35, 'brightness alone keeps the current mode');

  [[, fields]] = call('light.lamp', 'turn_on', { color_temp_kelvin: 4000 });
  assert.equal(fields.colorTemperature, 250);
  assert.equal(fields.colorMode, 11);

  [[, fields]] = call('light.lamp', 'turn_off', { transition: 2, flash: 'short' });
  assert.equal(fields.state, false);
  assert.equal(fields.transitionLength, 2000);
  assert.equal(fields.flashLength, 2000);
});

test('a climate entity of API 1.13: features, state, turn_on and custom fan modes', () => {
  const { store, call, state } = setup(
    [
      ['ListEntitiesClimateResponse', {
        key: 2, objectId: 'ac', name: 'AC', featureFlags: 1 | 32, supportedModes: [0, 2, 3],
        supportedFanModes: [2, 3], supportedCustomFanModes: ['Turbo'], supportedPresets: [1, 5],
        visualMinTemperature: 16, visualMaxTemperature: 30, visualTargetTemperatureStep: 0.5,
      }],
    ],
    api(1, 13),
  );
  const ac = store.get('climate.ac');
  assert.deepEqual(ac.attributes.hvac_modes, ['off', 'cool', 'heat']);
  assert.deepEqual(ac.attributes.fan_modes, ['auto', 'low', 'Turbo']);
  assert.deepEqual(ac.attributes.preset_modes, ['home', 'eco']);
  assert.equal(ac.attributes.supported_features, 1 | 8 | 16 | 128 | 256);

  state('ClimateStateResponse', { key: 2, mode: 2, currentTemperature: 24.5, targetTemperature: 22, action: 2, fanMode: 3, preset: 5 });
  const cooling = store.get('climate.ac');
  assert.equal(cooling.state, 'cool');
  assert.equal(cooling.attributes.hvac_action, 'cooling');
  assert.equal(cooling.attributes.current_temperature, 24.5);
  assert.equal(cooling.attributes.temperature, 22);
  assert.equal(cooling.attributes.fan_mode, 'low');
  assert.equal(cooling.attributes.preset_mode, 'eco');

  assert.equal(call('climate.ac', 'turn_on')[0][1].mode, 3, 'heat, as HA picks after heat_cool');
  assert.equal(call('climate.ac', 'set_temperature', { temperature: 21 })[0][1].targetTemperature, 21);
  const fan = call('climate.ac', 'set_fan_mode', { fan_mode: 'Turbo' })[0][1];
  assert.equal(fan.hasCustomFanMode, true);
  assert.equal(fan.customFanMode, 'Turbo');
});

test('two-point climate: one temperature goes to the set point of the mode', () => {
  const { call, state } = setup([['ListEntitiesClimateResponse', { key: 2, objectId: 'ac', featureFlags: 2, supportedModes: [0, 1, 2, 3] }]], api(1, 13));
  state('ClimateStateResponse', { key: 2, mode: 3, targetTemperatureLow: 19, targetTemperatureHigh: 25 });
  const fields = call('climate.ac', 'set_temperature', { temperature: 20 })[0][1];
  assert.equal(fields.hasTargetTemperatureLow, true);
  assert.equal(fields.targetTemperatureLow, 20);
  assert.throws(() => call('climate.ac', 'set_temperature', { temperature: 20, hvac_mode: 'heat_cool' }), { code: 'bad_request' });
});

test('a cover: closed at position 0, toggle opens, and stops while moving', () => {
  const { store, call, state } = setup([['ListEntitiesCoverResponse', { key: 3, objectId: 'blind', supportsPosition: true, supportsStop: true }]]);
  assert.equal(store.get('cover.blind').attributes.supported_features, 1 | 2 | 4 | 8);
  state('CoverStateResponse', { key: 3, position: 0 });
  assert.equal(store.get('cover.blind').state, 'closed');
  assert.equal(store.get('cover.blind').attributes.current_position, 0);
  assert.deepEqual(call('cover.blind', 'toggle')[0][1], { key: 3, deviceId: 0, hasPosition: true, position: 1 });
  state('CoverStateResponse', { key: 3, position: 0.5, currentOperation: 1 });
  assert.equal(store.get('cover.blind').state, 'opening');
  assert.equal(call('cover.blind', 'toggle')[0][1].stop, true);
  assert.equal(call('cover.blind', 'set_cover_position', { position: 30 })[0][1].position, 0.3);
});

test('a fan with speed levels: percentage both ways, 0 turns it off', () => {
  const { store, call, state } = setup([['ListEntitiesFanResponse', { key: 4, objectId: 'fan', supportsSpeed: true, supportedSpeedCount: 3 }]]);
  assert.equal(store.get('fan.fan').attributes.supported_features, 1 | 16 | 32);
  state('FanStateResponse', { key: 4, state: true, speedLevel: 2 });
  assert.equal(store.get('fan.fan').attributes.percentage, 66);
  assert.equal(call('fan.fan', 'set_percentage', { percentage: 50 })[0][1].speedLevel, 2);
  assert.deepEqual(call('fan.fan', 'set_percentage', { percentage: 0 })[0][1], { key: 4, hasState: true, state: false, deviceId: 0 });
});

test('ids, clashes, disabled entities, the status sensor and sub-devices', () => {
  const { store, mapper } = setup(
    [
      ['ListEntitiesSwitchResponse', { key: 6, objectId: 'relay', name: 'Relay' }],
      ['ListEntitiesSwitchResponse', { key: 7, objectId: 'relay', name: 'Relay 2' }],
      ['ListEntitiesSwitchResponse', { key: 8, objectId: 'hidden', disabledByDefault: true }],
      ['ListEntitiesBinarySensorResponse', { key: 5, objectId: 'status', isStatusBinarySensor: true }],
      ['ListEntitiesSensorResponse', { key: 10, objectId: 'temp', name: 'Temperature', deviceId: 9, unitOfMeasurement: '°C', accuracyDecimals: 1, stateClass: 1 }],
      ['ListEntitiesCameraResponse', { key: 11, objectId: 'cam' }],
    ],
    api(1, 12),
    { devices: [{ deviceId: 9, name: 'Sub', areaId: 1, relation: 0 }], areas: [{ areaId: 1, name: 'Garage' }] },
  );
  assert.ok(store.get('switch.relay'));
  assert.ok(store.get('switch.relay_7'));
  assert.equal(store.get('switch.hidden'), null);
  assert.equal(store.list().some((entity) => entity.entityId.startsWith('camera')), false);
  const temperature = store.get('sensor.9_temp');
  assert.equal(temperature.deviceId, 'd1:9');
  assert.equal(temperature.attributes.state_class, 'measurement');
  assert.equal(temperature.attributes.suggested_display_precision, 1);
  assert.equal(store.device('d1:9').room, 'Garage');
  mapper.setAvailable(false);
  assert.equal(store.get('binary_sensor.status').available, true);
  assert.equal(store.get('binary_sensor.status').state, 'off');
  assert.equal(store.get('switch.relay').available, false);
});

test('read-only fallbacks: text sensor, date, event and update', () => {
  const { store, state } = setup([
    ['ListEntitiesTextSensorResponse', { key: 20, objectId: 'ip' }],
    ['ListEntitiesDateResponse', { key: 21, objectId: 'day' }],
    ['ListEntitiesEventResponse', { key: 22, objectId: 'press', eventTypes: ['single', 'double'] }],
    ['ListEntitiesUpdateResponse', { key: 23, objectId: 'firmware' }],
  ]);
  state('TextSensorStateResponse', { key: 20, state: '192.168.1.50' });
  state('DateStateResponse', { key: 21, year: 2026, month: 12, day: 9 });
  state('EventResponse', { key: 22, eventType: 'double' });
  state('UpdateStateResponse', { key: 23, currentVersion: '2026.11.0', latestVersion: '2026.12.0' });
  assert.equal(store.get('sensor.ip').state, '192.168.1.50');
  assert.equal(store.get('sensor.day').state, '2026-12-09');
  assert.equal(store.get('sensor.press').state, 'double');
  assert.deepEqual(store.get('sensor.press').attributes.options, ['single', 'double']);
  assert.equal(store.get('binary_sensor.firmware').state, 'on');
});

// ------------------------------------------------------------ the device

const SWITCH = [['ListEntitiesSwitchResponse', { objectId: 'relay', key: 6, name: 'Relay' }]];
const SWITCH_STATE = [['SwitchStateResponse', { key: 6, state: false }]];

async function run(fake, psk) {
  const store = entities.createStore();
  const device = new esphome.Device({ link: fake.link, store, deviceId: 'd1', host: '192.168.1.50', port: 6053, psk, name: 'kitchen', reconnect: false });
  const info = await device.start();
  assert.equal(info.name, 'kitchen');
  await until(() => store.get('switch.relay') && store.get('switch.relay').state === 'off', 'the first state');
  await store.call('switch.relay', 'turn_on');
  await until(() => store.get('switch.relay').state === 'on', 'the state after the command');
  const command = fake.received.find((item) => item.name === 'SwitchCommandRequest');
  assert.equal(command.message.key, 6);
  assert.equal(command.message.state, true);
  const hello = fake.received.find((item) => item.name === 'HelloRequest').message;
  assert.equal(hello.clientInfo, 'OpenIoTHub');
  assert.deepEqual([hello.apiVersionMajor, hello.apiVersionMinor], [1, 19]);
  await device.stop();
  assert.ok(fake.received.some((item) => item.name === 'DisconnectRequest'));
  assert.equal(store.get('switch.relay').available, false);
}

test('device: plaintext connection, entities, a command and its state, disconnect', async () => {
  await run(fakeDevice(lib, { entities: SWITCH, states: SWITCH_STATE }), null);
});

test('device: the same over Noise with the right key', async () => {
  const psk = Buffer.from(randomBytes(32)).toString('base64');
  await run(fakeDevice(lib, { psk, entities: SWITCH, states: SWITCH_STATE }), psk);
});

async function openWith(fake, psk, expectedName = 'kitchen') {
  const connection = new esphome.Connection({ link: fake.link, host: '192.168.1.50', port: 6053, psk, expectedName });
  try {
    await connection.open();
    return connection;
  } finally {
    connection.close(null);
  }
}

test('connection errors the user must fix', async () => {
  const psk = Buffer.from(randomBytes(32)).toString('base64');
  const other = Buffer.from(randomBytes(32)).toString('base64');
  await assert.rejects(openWith(fakeDevice(lib, { psk }), other), { code: 'invalid_key' });
  await assert.rejects(openWith(fakeDevice(lib, { psk }), null), { code: 'requires_encryption' });
  await assert.rejects(openWith(fakeDevice(lib, {}), psk), { code: 'plaintext' });
  await assert.rejects(openWith(fakeDevice(lib, {}), null, 'another'), { code: 'bad_name' });
  await assert.rejects(openWith(fakeDevice(lib, { api: [3, 0] }), null), { code: 'api_version' });
  for (const code of ['invalid_key', 'requires_encryption', 'plaintext', 'bad_name', 'api_version']) {
    assert.equal(esphome.isFatal({ code }), true, code);
  }
  assert.equal(esphome.isFatal({ code: 'timeout' }), false);
});

test('discover() describes what link.mdns finds', async () => {
  const psk = Buffer.from(randomBytes(32)).toString('base64');
  const found = await esphome.discover(fakeDevice(lib, { psk }).link);
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'kitchen');
  assert.equal(found[0].host, '192.168.1.50');
  assert.equal(found[0].encrypted, true);
});

test('a request whose send fails leaves no waiter behind', async () => {
  const connection = new esphome.Connection({ link: fakeDevice(lib, {}).link, host: '192.168.1.50', port: 6053, psk: null, expectedName: 'kitchen' });
  await connection.open();
  const broken = new Error('the socket is gone');
  connection.socket.write = () => {
    throw broken;
  };
  await assert.rejects(connection.deviceInfo(), (error) => error === broken);
  await assert.rejects(connection.listEntities(), (error) => error === broken);
  assert.equal(connection.waiters.length, 0);
  connection.close(null);
});

test('a device stopped while its address is looked up does not connect', async () => {
  const fake = fakeDevice(lib, { entities: SWITCH, states: SWITCH_STATE });
  let found;
  const device = new esphome.Device({
    link: fake.link,
    store: entities.createStore(),
    deviceId: 'd1',
    host: '192.168.1.50',
    port: 6053,
    name: 'kitchen',
    resolve: () => new Promise((resolve) => (found = resolve)),
  });
  device.tries = 1;
  const attempt = device.attempt();
  await device.stop();
  found({ host: '192.168.1.50' });
  await assert.rejects(attempt, { code: 'closed' });
  assert.equal(device.connection, null);
  assert.equal(fake.received.some((item) => item.name === 'HelloRequest'), false);
});
