// libs/protocols/switchbot-cloud against a local stand-in for the SwitchBot
// Open API v1.1 that checks every signature: the device list, status,
// commands, error codes, and the entities a hub makes of each device type.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { cloudLink, cloudServer } from './helpers/cloud-link.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const cloud = requireLibrary('cloud/index.js', globals);
const switchbot = requireLibrary('protocols/switchbot-cloud/index.js', globals);
const entities = requireLibrary('entities/index.js', globals);

const TOKEN = 'token-of-the-app';
const SECRET = 'secret-of-the-app';
const expectedSign = (t, nonce) => createHmac('sha256', SECRET).update(TOKEN + t + nonce).digest('base64').toUpperCase();

const DEVICES = {
  deviceList: [
    { deviceId: 'PLUG1', deviceName: 'Desk plug', deviceType: 'Plug Mini (US)', enableCloudService: true, hubDeviceId: '' },
    { deviceId: 'CURT1', deviceName: 'Living curtain', deviceType: 'Curtain3', enableCloudService: true, hubDeviceId: 'HUB1' },
    { deviceId: 'ROLL1', deviceName: 'Office shade', deviceType: 'Roller Shade', enableCloudService: true, hubDeviceId: 'HUB1' },
    { deviceId: 'BULB1', deviceName: 'Bulb', deviceType: 'Color Bulb', enableCloudService: true, hubDeviceId: '' },
    { deviceId: 'METER1', deviceName: 'Bedroom meter', deviceType: 'MeterPro(CO2)', enableCloudService: true, hubDeviceId: 'HUB1' },
    { deviceId: 'LOCK1', deviceName: 'Front door', deviceType: 'Smart Lock Pro', enableCloudService: true, hubDeviceId: 'HUB1' },
    { deviceId: 'RELAY1', deviceName: 'Fan relay', deviceType: 'Relay Switch 1PM', enableCloudService: true, hubDeviceId: '' },
    { deviceId: 'OFFLINE1', deviceName: 'No cloud', deviceType: 'Bot', enableCloudService: false, hubDeviceId: 'HUB1' },
  ],
  infraredRemoteList: [
    { deviceId: '02-TV', deviceName: 'Living TV', remoteType: 'TV', hubDeviceId: 'HUB1' },
    { deviceId: '02-DIY', deviceName: 'Learned', remoteType: 'Others', hubDeviceId: 'HUB1' },
  ],
};

const STATUS = {
  PLUG1: { deviceId: 'PLUG1', deviceType: 'Plug Mini (US)', power: 'on', voltage: 120.5, electricCurrent: 310, version: 'V1.4-1.4' },
  CURT1: { deviceId: 'CURT1', deviceType: 'Curtain3', slidePosition: 30, moving: false, battery: 80, calibrate: true },
  ROLL1: { deviceId: 'ROLL1', deviceType: 'Roller Shade', slidePosition: 100, battery: 60 },
  BULB1: { deviceId: 'BULB1', deviceType: 'Color Bulb', power: 'off', brightness: 50, color: '255:120:0', colorTemperature: 4000 },
  METER1: { deviceId: 'METER1', deviceType: 'MeterPro(CO2)', temperature: 21.5, humidity: 45, CO2: 812, battery: 100 },
  LOCK1: { deviceId: 'LOCK1', deviceType: 'Smart Lock Pro', lockState: 'locked', doorState: 'closed', battery: 90 },
  RELAY1: { deviceId: 'RELAY1', deviceType: 'Relay Switch 1PM', switchStatus: 1, power: 35.2, voltage: 230.1, electricCurrent: 150 },
};

/** The stand-in API. `fail` maps a device id to a statusCode its status and commands answer. */
async function switchbotServer(t, { fail = {}, unauthorized = false } = {}) {
  const commands = [];
  const server = await cloudServer(t, (request) => {
    if (unauthorized) return { status: 401, json: { message: 'Unauthorized' } };
    const { authorization, sign, nonce, t: time } = request.headers;
    if (authorization !== TOKEN || sign !== expectedSign(time, nonce) || !/^\d{13}$/.test(time) || !/^[0-9a-f-]{36}$/.test(nonce)) {
      return { status: 401, json: { message: 'Unauthorized' } };
    }
    const match = /^\/v1\.1\/devices(?:\/([^/]+)\/(status|commands))?$/.exec(request.path);
    if (!match) return { status: 404, json: { message: 'not found' } };
    const [, id, what] = match;
    if (!id) return { json: { statusCode: 100, message: 'success', body: DEVICES } };
    if (fail[id]) return { json: { statusCode: fail[id], message: 'error', body: {} } };
    if (what === 'status') {
      if (!STATUS[id]) return { json: { statusCode: 152, message: 'device not found', body: {} } };
      return { json: { statusCode: 100, message: 'success', body: STATUS[id] } };
    }
    assert.equal(request.method, 'POST');
    assert.match(request.headers['content-type'], /^application\/json/);
    commands.push({ id, ...request.json });
    return { json: { statusCode: 100, message: 'success', body: {} } };
  });
  const link = cloudLink({ servers: { 'api.switch-bot.com': server.port } });
  const client = cloud.client(link);
  t.after(() => client.close());
  const api = switchbot.api(client, { token: ` ${TOKEN} `, secret: SECRET, link });
  return { ...server, commands, api, link };
}

test('sign: base64 of HMAC-SHA256(secret, token + t + nonce) in upper case', () => {
  assert.equal(switchbot.signOf(TOKEN, SECRET, '1661927531000', 'requestID'), expectedSign('1661927531000', 'requestID'));
  assert.equal(switchbot.signOf('T', 'S', 1, 'n'), createHmac('sha256', 'S').update('T1n').digest('base64').toUpperCase());
  assert.throws(() => switchbot.api(cloud.client(null), { token: 't' }), { code: 'bad_request' });
});

test('api: signed requests over the link to api.switch-bot.com; the list of devices and remotes', async (t) => {
  const { api, link, requests } = await switchbotServer(t);
  const list = plain(await api.devices());
  assert.equal(list.length, 10);
  assert.deepEqual(list[0], { id: 'PLUG1', name: 'Desk plug', type: 'Plug Mini (US)', remote: false, hub: '', cloud: true });
  assert.deepEqual(list[8], { id: '02-TV', name: 'Living TV', type: 'TV', remote: true, hub: 'HUB1', cloud: true });
  assert.equal(list[7].cloud, false);
  assert.deepEqual(link.connections[0], { host: 'api.switch-bot.com', port: 443, tls: 'verify' });
  assert.equal(requests[0].path, '/v1.1/devices');
  assert.deepEqual(plain(await api.status('METER1')), STATUS.METER1);
  await api.command('PLUG1', 'turnOff');
  await api.command('02-DIY', 'Fan', undefined, 'customize');
  assert.deepEqual(requests.at(-2).json, { command: 'turnOff', parameter: 'default', commandType: 'command' });
  assert.deepEqual(requests.at(-1).json, { command: 'Fan', parameter: 'default', commandType: 'customize' });
});

test('api: statusCode errors and 401 have their own codes', async (t) => {
  const { api } = await switchbotServer(t, { fail: { PLUG1: 161, CURT1: 171, BULB1: 160, LOCK1: 190, METER1: 999 } });
  await assert.rejects(api.command('PLUG1', 'turnOn'), { code: 'offline', statusCode: 161 });
  await assert.rejects(api.status('CURT1'), { code: 'offline', statusCode: 171 });
  await assert.rejects(api.command('BULB1', 'turnOn'), { code: 'unsupported' });
  await assert.rejects(api.command('LOCK1', 'lock'), { code: 'device_error' });
  await assert.rejects(api.status('METER1'), { code: 'failed', statusCode: 999 });
  await assert.rejects(api.status('NOPE'), { code: 'not_found' });
  const denied = await switchbotServer(t, { unauthorized: true });
  await assert.rejects(denied.api.devices(), { code: 'unauthorized' });
  const wrong = switchbot.api(cloud.client(denied.link), { token: TOKEN, secret: 'another secret', link: denied.link });
  await assert.rejects(wrong.devices(), { code: 'unauthorized' });
});

test('kinds of the device types', () => {
  const kind = (type, remote = false) => switchbot.devices.kindOf({ type, remote });
  assert.equal(kind('Bot'), 'bot');
  assert.equal(kind('Plug'), 'plug');
  assert.equal(kind('Plug Mini (JP)'), 'plug');
  assert.equal(kind('Relay Switch 1'), 'relay');
  assert.equal(kind('Curtain'), 'curtain');
  assert.equal(kind('Curtain3'), 'curtain');
  assert.equal(kind('Roller Shade'), 'roller');
  assert.equal(kind('Strip Light'), 'light');
  assert.equal(kind('Ceiling Light Pro'), 'light');
  assert.equal(kind('Smart Lock'), 'lock');
  assert.equal(kind('Humidifier'), 'humidifier');
  assert.equal(kind('Contact Sensor'), 'contact');
  assert.equal(kind('Motion Sensor'), 'motion');
  assert.equal(kind('Water Detector'), 'leak');
  assert.equal(kind('WoIOSensor'), 'meter');
  assert.equal(kind('Hub 2'), 'meter');
  assert.equal(kind('Robot Vacuum Cleaner S1'), 'other');
  assert.equal(kind('Air Conditioner', true), 'remote');
  assert.equal(kind('Others', true), 'custom');
  assert.equal(kind('DIY TV', true), 'custom');
});

async function hubOf(t, options) {
  const server = await switchbotServer(t, options);
  const store = entities.createStore({ optimistic: true });
  const errors = [];
  const hub = switchbot.createHub({ api: server.api, store, poll: 0, settle: 0, onError: (error) => errors.push(error.code) });
  t.after(() => hub.close());
  const list = await server.api.devices();
  const byId = Object.fromEntries(list.map((item) => [item.id, item]));
  return { ...server, store, hub, byId, errors };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test('hub: a plug and a relay are switches with their readings; toggle and turn_on send turnOff and turnOn', async (t) => {
  const { hub, store, byId, commands } = await hubOf(t);
  const plug = plain(await hub.add(byId.PLUG1));
  assert.deepEqual(plug.entities, ['switch.switchbot_plug1', 'sensor.switchbot_plug1_voltage', 'sensor.switchbot_plug1_electriccurrent']);
  assert.equal(store.get('switch.switchbot_plug1').state, 'on');
  assert.equal(store.get('switch.switchbot_plug1').attributes.device_class, 'outlet');
  assert.equal(store.get('sensor.switchbot_plug1_voltage').state, 120.5);
  assert.equal(store.get('sensor.switchbot_plug1_electriccurrent').attributes.unit_of_measurement, 'mA');
  assert.equal(store.device('switchbot_plug1').swVersion, 'V1.4-1.4');
  await store.call('switch.switchbot_plug1', 'toggle', {});
  const relay = plain(await hub.add(byId.RELAY1));
  assert.ok(relay.entities.includes('sensor.switchbot_relay1_power'));
  assert.equal(store.get('switch.switchbot_relay1').state, 'on');
  await store.call('switch.switchbot_relay1', 'turn_off', {});
  await store.call('switch.switchbot_relay1', 'turn_on', {});
  assert.deepEqual(
    commands.map((item) => [item.id, item.command]),
    [
      ['PLUG1', 'turnOff'],
      ['RELAY1', 'turnOff'],
      ['RELAY1', 'turnOn'],
    ]
  );
});

test('hub: curtains and shades are covers with HA positions (100 open); positions become setPosition', async (t) => {
  const { hub, store, byId, commands } = await hubOf(t);
  await hub.add(byId.CURT1);
  await hub.add(byId.ROLL1);
  const curtain = store.get('cover.switchbot_curt1');
  assert.equal(curtain.state, 'open');
  assert.equal(curtain.attributes.current_position, 70);
  assert.equal(curtain.attributes.supported_features, 15);
  assert.equal(store.get('sensor.switchbot_curt1_battery').state, 80);
  assert.equal(store.get('cover.switchbot_roll1').state, 'closed');
  assert.equal(store.get('cover.switchbot_roll1').attributes.supported_features, 7);
  await store.call('cover.switchbot_curt1', 'set_cover_position', { position: 20 });
  await store.call('cover.switchbot_curt1', 'open_cover', {});
  await store.call('cover.switchbot_curt1', 'close_cover', {});
  await store.call('cover.switchbot_curt1', 'stop_cover', {});
  await store.call('cover.switchbot_roll1', 'set_cover_position', { position: 25 });
  await store.call('cover.switchbot_roll1', 'open_cover', {});
  assert.deepEqual(
    commands.map((item) => [item.id, item.command, item.parameter]),
    [
      ['CURT1', 'setPosition', '0,ff,80'],
      ['CURT1', 'turnOn', 'default'],
      ['CURT1', 'turnOff', 'default'],
      ['CURT1', 'pause', 'default'],
      ['ROLL1', 'setPosition', 75],
      ['ROLL1', 'setPosition', 0],
    ]
  );
  await assert.rejects(store.call('cover.switchbot_roll1', 'stop_cover', {}), { code: 'unsupported' });
});

test('hub: a colour bulb in HA units; turn_on sends turnOn, then brightness, colour or temperature', async (t) => {
  const { hub, store, byId, commands } = await hubOf(t);
  await hub.add(byId.BULB1);
  const bulb = store.get('light.switchbot_bulb1');
  assert.equal(bulb.state, 'off');
  assert.deepEqual(plain(bulb.attributes.supported_color_modes), ['color_temp', 'rgb']);
  assert.equal(bulb.attributes.brightness, 128);
  assert.deepEqual(plain(bulb.attributes.rgb_color), [255, 120, 0]);
  assert.equal(bulb.attributes.color_temp_kelvin, 4000);
  await store.call('light.switchbot_bulb1', 'turn_on', { brightness: 255, rgb_color: [10, 20, 30] });
  await store.call('light.switchbot_bulb1', 'turn_on', { color_temp_kelvin: 9000 });
  await store.call('light.switchbot_bulb1', 'turn_off', {});
  assert.deepEqual(
    commands.map((item) => [item.command, item.parameter]),
    [
      ['turnOn', 'default'],
      ['setBrightness', 100],
      ['setColor', '10:20:30'],
      ['setColorTemperature', 6500],
      ['turnOff', 'default'],
    ]
  );
});

test('hub: a meter has sensors only; a lock has its door; remotes are buttons; learned remotes have nothing to list', async (t) => {
  const { hub, store, byId, commands } = await hubOf(t);
  const meter = plain(await hub.add(byId.METER1));
  assert.deepEqual(meter.entities, ['sensor.switchbot_meter1_temperature', 'sensor.switchbot_meter1_humidity', 'sensor.switchbot_meter1_co2', 'sensor.switchbot_meter1_battery']);
  assert.equal(store.get('sensor.switchbot_meter1_co2').state, 812);
  assert.equal(store.get('sensor.switchbot_meter1_co2').attributes.device_class, 'carbon_dioxide');
  await hub.add(byId.LOCK1);
  assert.equal(store.get('lock.switchbot_lock1').state, 'locked');
  assert.equal(store.get('binary_sensor.switchbot_lock1_door').state, 'off');
  await store.call('lock.switchbot_lock1', 'unlock', {});
  const tv = plain(await hub.add(byId['02-TV']));
  assert.deepEqual(tv.entities, [
    'button.switchbot_02_tv_on',
    'button.switchbot_02_tv_off',
    'button.switchbot_02_tv_volumeadd',
    'button.switchbot_02_tv_volumesub',
    'button.switchbot_02_tv_channeladd',
    'button.switchbot_02_tv_channelsub',
  ]);
  await store.call('button.switchbot_02_tv_volumeadd', 'press', {});
  const learned = plain(await hub.add(byId['02-DIY']));
  assert.deepEqual(learned.entities, []);
  assert.deepEqual(
    commands.map((item) => [item.id, item.command]),
    [
      ['LOCK1', 'unlock'],
      ['02-TV', 'volumeAdd'],
    ]
  );
});

test('hub: an offline device is unavailable; one without cloud service is never read; a read follows a command', async (t) => {
  const { hub, store, byId, requests, errors } = await hubOf(t, { fail: { CURT1: 161 } });
  await hub.add(byId.CURT1);
  assert.equal(store.get('cover.switchbot_curt1').available, false);
  assert.deepEqual(errors, ['offline']);
  const before = requests.length;
  await hub.add(byId.OFFLINE1);
  assert.equal(requests.length, before);
  assert.equal(store.get('switch.switchbot_offline1').state, null);
  await hub.add(byId.PLUG1);
  const reads = () => requests.filter((request) => request.path === '/v1.1/devices/PLUG1/status').length;
  assert.equal(reads(), 1);
  await store.call('switch.switchbot_plug1', 'turn_off', {});
  await settle();
  assert.equal(reads(), 2);
  assert.equal(hub.interval(), 2 * 17280);
  const busy = switchbot.createHub({ api: hub.api, store: entities.createStore(), poll: 60000 });
  for (let i = 0; i < 5; i++) busy.devices[`d${i}`] = { reads: () => true };
  assert.equal(busy.interval(), 86400);
  busy.close();
});

test('devices: Plug Mini weight maps to power sensor and Strip Light 3 supports color_temp + rgb', () => {
  const plug = { id: 'P1', name: 'Plug Mini', type: 'Plug Mini (US)', remote: false, cloud: true };
  const list = switchbot.devices.entitiesOf(plug, 'switchbot_p1', { power: 'on', weight: 42.5, voltage: 120.0 });
  const power = list.find((e) => e.key === 'weight');
  assert.ok(power);
  assert.equal(power.attributes.device_class, 'power');
  assert.equal(power.attributes.unit_of_measurement, 'W');
  assert.equal(switchbot.devices.stateOf(power, { weight: 42.5 }).state, 42.5);

  assert.deepEqual(plain(switchbot.devices.colorModesOf({ type: 'Strip Light' })), ['rgb']);
  assert.deepEqual(plain(switchbot.devices.colorModesOf({ type: 'Strip Light 3' })), ['color_temp', 'rgb']);
});
