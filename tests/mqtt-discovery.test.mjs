// libs/protocols/mqtt: Home Assistant MQTT discovery (Zigbee2MQTT-shaped
// fixtures) and Tasmota discovery into a libs/entities store, with a fake
// client: entities, devices, availability, state and the commands published.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { FakeClient, loadMqtt, plain, tick } from './fixtures/mqtt/fakes.mjs';

const { mqtt, entities } = loadMqtt();
const z2m = JSON.parse(readFileSync(new URL('./fixtures/mqtt/zigbee2mqtt.json', import.meta.url), 'utf8'));
const tasmota = JSON.parse(readFileSync(new URL('./fixtures/mqtt/tasmota.json', import.meta.url), 'utf8'));

function haSetup() {
  const client = new FakeClient(mqtt.topic);
  const store = entities.createStore();
  const attached = mqtt.attach(client, store, { ha: true, tasmota: false });
  for (const message of z2m.messages) client.deliver(message.topic, JSON.stringify(message.payload));
  return { client, store, attached };
}

test('discovery makes entities, grouped by device, with expanded abbreviations', () => {
  const { store, attached } = haSetup();
  const ids = store.list().map((entity) => entity.entityId).sort();
  assert.deepEqual(plain(ids), [
    'binary_sensor.bedroom_sensor_battery_low',
    'cover.blind',
    'light.kitchen_lamp',
    'sensor.bedroom_sensor_temperature',
    'sensor.uses_states',
    'switch.plug',
  ]);
  const temperature = store.get('sensor.bedroom_sensor_temperature');
  assert.equal(temperature.deviceId, 'mqtt:zigbee2mqtt_0x00158d0000000002');
  assert.equal(temperature.attributes.unit_of_measurement, '°C');
  assert.equal(temperature.attributes.device_class, 'temperature');
  assert.equal(temperature.name, 'Temperature');
  assert.equal(store.get('light.kitchen_lamp').name, 'Kitchen lamp');
  const device = store.device('mqtt:zigbee2mqtt_0x00158d0000000002');
  assert.equal(device.manufacturer, 'Aqara');
  const skipped = plain(attached.skipped()).map((item) => item.reason).sort();
  assert.deepEqual(skipped, ['disabled by default', 'unsupported component']);
  const devices = plain(attached.devices());
  assert.equal(devices.length, 4);
  assert.deepEqual(devices.find((item) => item.deviceId === 'mqtt:zigbee2mqtt_0x00158d0000000002').entities.sort(), [
    'binary_sensor.bedroom_sensor_battery_low',
    'sensor.bedroom_sensor_temperature',
  ]);
});

test('availability follows the bridge state, and states follow value templates', () => {
  const { client, store } = haSetup();
  assert.equal(store.get('switch.plug').available, false);
  client.deliver(z2m.bridge.topic, z2m.bridge.payload);
  assert.equal(store.get('switch.plug').available, true);
  assert.equal(store.get('sensor.uses_states').available, true);
  client.deliver('zigbee2mqtt/Bedroom sensor', '{"temperature":21.5,"battery_low":false,"linkquality":120}');
  assert.equal(Number(store.get('sensor.bedroom_sensor_temperature').state), 21.5);
  assert.equal(store.get('binary_sensor.bedroom_sensor_battery_low').state, 'off');
  client.deliver('zigbee2mqtt/Plug', '{"state":"ON"}');
  assert.equal(store.get('switch.plug').state, 'on');
  client.deliver('zigbee2mqtt/bridge/state', '{"state":"offline"}');
  assert.equal(store.get('switch.plug').available, false);
  client.setConnected(false);
  client.deliver('zigbee2mqtt/bridge/state', '{"state":"online"}');
  assert.equal(store.get('switch.plug').available, false);
  client.setConnected(true);
  assert.equal(store.get('switch.plug').available, true);
});

test('an unsupported template is listed on the entity', () => {
  const { store } = haSetup();
  assert.deepEqual(plain(store.get('sensor.uses_states').attributes.unsupported_templates), ['value_template']);
});

test('the json light reads state and sends JSON commands with scaled brightness', async () => {
  const { client, store } = haSetup();
  client.deliver(z2m.bridge.topic, z2m.bridge.payload);
  client.deliver('zigbee2mqtt/Kitchen lamp', '{"state":"ON","brightness":254,"color_mode":"color_temp","color_temp":370}');
  const lamp = store.get('light.kitchen_lamp');
  assert.equal(lamp.state, 'on');
  assert.equal(lamp.attributes.brightness, 255);
  assert.equal(lamp.attributes.color_mode, 'color_temp');
  assert.equal(lamp.attributes.color_temp_kelvin, 2703);
  assert.deepEqual(plain(lamp.attributes.supported_color_modes), ['xy', 'color_temp']);
  client.take();
  await store.call('light.kitchen_lamp', 'turn_on', { brightness: 128 });
  assert.deepEqual(client.take(), [{ topic: 'zigbee2mqtt/Kitchen lamp/set', payload: '{"state":"ON","brightness":127}', qos: 0, retain: false }]);
  await store.call('light.kitchen_lamp', 'turn_on', { color_temp_kelvin: 4000 });
  assert.equal(JSON.parse(client.take()[0].payload).color_temp, 250);
  await store.call('light.kitchen_lamp', 'turn_off', {});
  assert.equal(client.take()[0].payload, '{"state":"OFF"}');
});

test('switch and cover commands go to their topics', async () => {
  const { client, store } = haSetup();
  client.deliver(z2m.bridge.topic, z2m.bridge.payload);
  client.take();
  await store.call('switch.plug', 'turn_off', {});
  assert.deepEqual(client.take(), [{ topic: 'zigbee2mqtt/Plug/set', payload: 'OFF', qos: 0, retain: false }]);
  await store.call('cover.blind', 'set_cover_position', { position: 40 });
  assert.deepEqual(client.take(), [{ topic: 'zigbee2mqtt/Blind/set', payload: '{ "position": 40 }', qos: 0, retain: false }]);
  client.deliver('zigbee2mqtt/Blind', '{"position":40,"state":"OPEN"}');
  assert.equal(store.get('cover.blind').attributes.current_position, 40);
});

test('an empty config removes the entity, and the device with its last entity', () => {
  const { client, store } = haSetup();
  client.deliver('homeassistant/switch/0x0017880100000003/switch/config', '');
  assert.equal(store.get('switch.plug'), null);
  assert.equal(store.device('mqtt:zigbee2mqtt_0x0017880100000003'), null);
});

test('device discovery with components, ~ and shared options', () => {
  const client = new FakeClient(mqtt.topic);
  const store = entities.createStore();
  mqtt.attach(client, store, { ha: true });
  client.deliver(
    'homeassistant/device/node1/config',
    JSON.stringify({
      dev: { ids: 'node1', name: 'Node one', mf: 'ESPHome' },
      o: { name: 'test' },
      '~': 'node1',
      avty_t: '~/status',
      cmps: {
        relay: { p: 'switch', name: 'Relay', cmd_t: '~/relay/set', stat_t: '~/relay/state' },
        temp: { p: 'sensor', name: 'Temperature', stat_t: '~/temp', unit_of_meas: '°C' },
      },
    }),
  );
  const ids = store.list().map((entity) => entity.entityId).sort();
  assert.equal(ids.length, 2);
  const relay = store.list({ domain: 'switch' })[0];
  assert.equal(relay.deviceId, 'mqtt:node1');
  assert.equal(relay.available, false);
  client.deliver('node1/status', 'online');
  assert.equal(store.get(relay.entityId).available, true);
  client.deliver('node1/relay/state', 'ON');
  assert.equal(store.get(relay.entityId).state, 'on');
  client.deliver('homeassistant/device/node1/config', '');
  assert.equal(store.list().length, 0);
});

function tasmotaSetup() {
  const client = new FakeClient(mqtt.topic);
  const store = entities.createStore();
  const attached = mqtt.attach(client, store, { ha: false, tasmota: true });
  for (const device of [tasmota.plug, tasmota.bulb]) {
    client.deliver(device.config.topic, JSON.stringify(device.config.payload));
    if (device.sensors) client.deliver(device.sensors.topic, JSON.stringify(device.sensors.payload));
  }
  return { client, store, attached };
}

test('Tasmota: relays, lights and sensors become entities, available with the LWT', () => {
  const { client, store, attached } = tasmotaSetup();
  const ids = store.list().map((entity) => entity.entityId).sort();
  assert.deepEqual(plain(ids), [
    'light.desk_bulb',
    'sensor.garden_pump_am2301_dewpoint',
    'sensor.garden_pump_am2301_humidity',
    'sensor.garden_pump_am2301_temperature',
    'switch.garden_pump',
  ]);
  assert.equal(store.get('switch.garden_pump').available, false);
  client.deliver('tele/pump/LWT', 'Online');
  assert.equal(store.get('switch.garden_pump').available, true);
  const polls = client.take().map((item) => item.topic + ' ' + item.payload);
  assert.ok(polls.includes('cmnd/pump/STATUS 11'));
  assert.ok(polls.includes('cmnd/pump/STATUS 10'));
  const temperature = store.get('sensor.garden_pump_am2301_temperature');
  assert.equal(temperature.attributes.unit_of_measurement, '°C');
  assert.equal(temperature.attributes.device_class, 'temperature');
  const devices = plain(attached.devices());
  assert.equal(devices.find((item) => item.deviceId === 'tasmota:dc4f22000001').configuration_url, 'http://192.168.1.51/');
});

test('Tasmota: state from RESULT, STATE and SENSOR, and POWER commands', async () => {
  const { client, store } = tasmotaSetup();
  client.deliver('tele/pump/LWT', 'Online');
  client.deliver('stat/pump/RESULT', '{"POWER":"ON"}');
  assert.equal(store.get('switch.garden_pump').state, 'on');
  client.deliver('stat/pump/POWER', 'OFF');
  assert.equal(store.get('switch.garden_pump').state, 'off');
  client.deliver('tele/pump/SENSOR', '{"Time":"2026-12-09T12:00:00","AM2301":{"Temperature":22.0,"Humidity":50.0,"DewPoint":11.0},"TempUnit":"C"}');
  assert.equal(Number(store.get('sensor.garden_pump_am2301_temperature').state), 22);
  client.deliver('stat/pump/STATUS10', '{"StatusSNS":{"AM2301":{"Temperature":23.5,"Humidity":51.0,"DewPoint":12.0}}}');
  assert.equal(Number(store.get('sensor.garden_pump_am2301_temperature').state), 23.5);
  client.take();
  await store.call('switch.garden_pump', 'turn_on', {});
  assert.deepEqual(client.take().map((item) => [item.topic, item.payload]), [['cmnd/pump/POWER1', 'ON']]);
});

test('Tasmota: the RGBCW light reads Dimmer, CT and HSBColor and sends a Backlog', async () => {
  const { client, store } = tasmotaSetup();
  client.deliver('tele/desk/LWT', 'Online');
  const light = store.get('light.desk_bulb');
  assert.deepEqual(plain(light.attributes.supported_color_modes), ['hs', 'color_temp']);
  client.deliver('stat/desk/RESULT', '{"POWER":"ON","Dimmer":50,"Color":"000000FF80","HSBColor":"0,0,0","CT":250,"Scheme":0}');
  const lit = store.get('light.desk_bulb');
  assert.equal(lit.state, 'on');
  assert.equal(lit.attributes.brightness, 128);
  assert.equal(lit.attributes.color_temp_kelvin, 4000);
  assert.equal(lit.attributes.color_mode, 'color_temp');
  client.take();
  await store.call('light.desk_bulb', 'turn_on', { hs_color: [120, 100], brightness: 255 });
  assert.deepEqual(client.take().map((item) => [item.topic, item.payload]), [
    ['cmnd/desk/Backlog', 'NoDelay;Power1 ON;NoDelay;HsbColor1 120;NoDelay;HsbColor2 100;NoDelay;Dimmer 100'],
  ]);
  await store.call('light.desk_bulb', 'turn_off', {});
  assert.deepEqual(client.take().map((item) => [item.topic, item.payload]), [['cmnd/desk/Power1', 'OFF']]);
});

test('Tasmota: an empty config removes the device', async () => {
  const { client, store } = tasmotaSetup();
  client.deliver(tasmota.plug.config.topic, '');
  await tick(0);
  assert.equal(store.get('switch.garden_pump'), null);
  assert.equal(store.device('tasmota:dc4f22000001'), null);
  assert.ok(store.get('light.desk_bulb'));
});
