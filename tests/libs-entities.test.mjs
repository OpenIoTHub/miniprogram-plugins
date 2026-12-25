// libs/entities: the store, the checks of service calls, the optimistic
// display, attach() with a fake page, and the views of the components.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const entities = requireLibrary('entities/index.js');
const { FEATURES } = entities;
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function lamp(extra = {}) {
  return {
    entityId: 'light.desk',
    deviceId: 'd1',
    name: { en: 'Desk', zh: '台灯' },
    state: true,
    attributes: { supported_color_modes: ['color_temp', 'hs'], color_mode: 'hs', brightness: 128, hs_color: [30, 50] },
    ...extra,
  };
}

test('entities are normalized: the domain from the id, booleans as on/off', () => {
  const store = entities.createStore();
  const added = plain(store.add(lamp()));
  assert.equal(added.domain, 'light');
  assert.equal(added.state, 'on');
  assert.equal(added.available, true);
  assert.equal(plain(store.add({ entityId: 'number.level', state: '12.5' })).state, 12.5);
  assert.equal(store.add({ entityId: 'sensor.t', state: 21.5 }).state, 21.5);
  assert.throws(() => store.add({ entityId: 'thing.x' }), { code: 'bad_request' });
  assert.throws(() => store.add({ entityId: 'a b', domain: 'switch' }), { code: 'bad_request' });
  assert.throws(() => store.add({ entityId: 'switch.x', name: 5 }), { code: 'bad_request' });
  assert.throws(() => store.add({ entityId: 'switch.x', attributes: [] }), { code: 'bad_request' });
  assert.equal(entities.slug('Kitchen Lamp #2'), 'kitchen_lamp_2');
});

test('a platform the library does not have can be registered', async () => {
  entities.register('water_heater', {
    features: { TARGET_TEMPERATURE: 1 },
    services: {
      set_temperature: {
        requires: 1,
        fields: { temperature: (value, name) => (typeof value === 'number' ? null : `${name} is a number`) },
        required: ['temperature'],
      },
    },
    view: (entity) => ({ entityId: entity.entityId, available: true, name: 'boiler', stateText: String(entity.state) }),
  });
  assert.throws(() => entities.register('light', {}), { code: 'bad_request' });
  assert.equal(entities.FEATURES.water_heater.TARGET_TEMPERATURE, 1);
  const store = entities.createStore();
  store.handle((call) => call.data.temperature);
  store.add({ entityId: 'water_heater.boiler', state: 'eco', attributes: { supported_features: 1 } });
  assert.equal(await store.call('water_heater.boiler', 'set_temperature', { temperature: 60 }), 60);
  await assert.rejects(store.call('water_heater.boiler', 'set_temperature', { temperature: 'hot' }), { code: 'bad_request' });
  assert.equal(entities.viewOf(store.get('water_heater.boiler'), 'en').stateText, 'eco');
});

test('changes merge into the entity and are announced once', () => {
  const store = entities.createStore();
  const events = [];
  store.subscribe((event) => events.push(event.type + ':' + (event.entityId || event.deviceId)));
  store.setDevice({ deviceId: 'd1', name: 'Lamp', model: 'L1' });
  store.add(lamp());
  assert.equal(store.update({ entityId: 'light.desk', attributes: { brightness: 255, effect: 'rainbow' } }), true);
  assert.equal(store.update({ entityId: 'light.desk', attributes: { brightness: 255 } }), false);
  assert.equal(store.update({ entityId: 'light.desk', attributes: { effect: undefined }, state: 'off' }), true);
  const entity = plain(store.get('light.desk'));
  assert.equal(entity.state, 'off');
  assert.equal(entity.attributes.brightness, 255);
  assert.ok(!('effect' in entity.attributes));
  assert.deepEqual(entity.attributes.hs_color, [30, 50]);
  assert.equal(store.update({ entityId: 'light.desk', available: false }), true);
  assert.equal(store.get('light.desk').available, false);
  assert.equal(store.update({ entityId: 'unknown_thing' }), false);
  assert.equal(store.update({ entityId: 'sensor.new', state: 3 }), true);
  assert.deepEqual(events, [
    'device:d1',
    'add:light.desk',
    'update:light.desk',
    'update:light.desk',
    'update:light.desk',
    'add:sensor.new',
  ]);
});

test('groups follow the devices, then the entities without one', () => {
  const store = entities.createStore();
  store.add({ entityId: 'sensor.loose', state: 1 });
  store.setDevice({ deviceId: 'b', name: 'B' });
  store.setDevice({ deviceId: 'a', name: 'A' });
  store.add({ entityId: 'switch.a1', deviceId: 'a' });
  store.add({ entityId: 'switch.b1', deviceId: 'b' });
  store.add({ entityId: 'switch.a2', deviceId: 'a' });
  store.add({ entityId: 'switch.ghost', deviceId: 'missing' });
  const groups = store.groups().map((group) => [group.device && group.device.deviceId, group.entities.map((e) => e.entityId)]);
  assert.deepEqual(plain(groups), [
    ['b', ['switch.b1']],
    ['a', ['switch.a1', 'switch.a2']],
    [null, ['sensor.loose', 'switch.ghost']],
  ]);
  assert.equal(store.removeDevice('a'), true);
  assert.equal(store.get('switch.a1'), null);
  assert.deepEqual(plain(store.list({ domain: 'switch' }).map((e) => e.entityId)), ['switch.b1', 'switch.ghost']);
});

test('calls are checked against the platform before they reach the handler', async () => {
  const store = entities.createStore();
  const calls = [];
  store.handle((call) => {
    calls.push([call.entityId, call.service, plain(call.data)]);
    return 'done';
  });
  store.add(lamp());
  store.add({ entityId: 'cover.blind', state: 'open', attributes: { supported_features: FEATURES.cover.OPEN | FEATURES.cover.CLOSE } });
  store.add({ entityId: 'climate.ac', state: 'cool', attributes: { supported_features: FEATURES.climate.TARGET_TEMPERATURE, hvac_modes: ['off', 'cool'] } });
  store.add({ entityId: 'select.mode', state: 'a', attributes: { options: ['a', 'b'] } });

  assert.equal(await store.call('light.desk', 'turn_on', { brightness: 10, hs_color: [200, 80] }), 'done');
  await assert.rejects(store.call('light.nothing', 'turn_on'), { code: 'not_found' });
  await assert.rejects(store.call('light.desk', 'open_cover'), { code: 'unsupported' });
  await assert.rejects(store.call('light.desk', 'turn_on', { brightness: 300 }), { code: 'bad_request' });
  await assert.rejects(store.call('light.desk', 'turn_on', { colour: 1 }), { code: 'bad_request' });
  await assert.rejects(store.call('cover.blind', 'set_cover_position', { position: 50 }), { code: 'unsupported' });
  assert.equal(await store.call('cover.blind', 'open_cover'), 'done');
  await assert.rejects(store.call('climate.ac', 'set_temperature', {}), { code: 'bad_request' });
  await assert.rejects(store.call('climate.ac', 'set_hvac_mode', { hvac_mode: 'heat' }), { code: 'bad_request' });
  await store.call('climate.ac', 'set_temperature', { temperature: 24 });
  await assert.rejects(store.call('climate.ac', 'set_fan_mode', { fan_mode: 'low' }), { code: 'unsupported' });
  await assert.rejects(store.call('select.mode', 'select_option', { option: 'c' }), { code: 'bad_request' });
  await assert.rejects(store.call('select.mode', 'select_option', {}), { code: 'bad_request' });
  store.update({ entityId: 'select.mode', available: false });
  await assert.rejects(store.call('select.mode', 'select_option', { option: 'b' }), { code: 'unavailable' });
  assert.deepEqual(calls, [
    ['light.desk', 'turn_on', { brightness: 10, hs_color: [200, 80] }],
    ['cover.blind', 'open_cover', {}],
    ['climate.ac', 'set_temperature', { temperature: 24 }],
  ]);
});

test('optimistic calls show the outcome and take it back when the call fails', async () => {
  const store = entities.createStore({ optimistic: true });
  let fail = true;
  store.handle(() => (fail ? Promise.reject(new Error('no answer')) : Promise.resolve()));
  store.add({ entityId: 'switch.plug', state: 'off' });
  const pending = store.call('switch.plug', 'turn_on');
  assert.equal(store.get('switch.plug').state, 'on');
  await assert.rejects(pending, /no answer/);
  assert.equal(store.get('switch.plug').state, 'off');

  // A state pushed by the device while the call runs is kept.
  let reject;
  store.handle(() => new Promise((_, no) => (reject = no)));
  const racing = store.call('switch.plug', 'toggle');
  assert.equal(store.get('switch.plug').state, 'on');
  store.update({ entityId: 'switch.plug', state: 'on' });
  reject(new Error('late'));
  await assert.rejects(racing, /late/);
  assert.equal(store.get('switch.plug').state, 'on');

  fail = false;
  store.handle(() => Promise.resolve());
  store.add({ entityId: 'number.level', state: 1, attributes: { min: 0, max: 10 } });
  await store.call('number.level', 'set_value', { value: 7 });
  assert.equal(store.get('number.level').state, 7);
});

test('attach keeps the page data and sends only the entities that changed', async () => {
  const store = entities.createStore();
  store.setDevice({ deviceId: 'd1', name: { en: 'Lamp', zh: '灯' }, manufacturer: 'Acme', model: 'L1', room: 'Office' });
  store.add(lamp());
  const patches = [];
  const page = { data: {}, setData: (patch) => patches.push(plain(patch)) };
  const view = entities.attach(page, store, { locale: 'zh', delay: 0 });
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].groups.map((group) => [group.key, group.title, group.subtitle]), [['d1', '灯', 'Office · Acme L1']]);

  store.update({ entityId: 'light.desk', state: 'off' });
  store.update({ entityId: 'light.desk', attributes: { brightness: 1 } });
  await tick();
  assert.equal(patches.length, 2);
  assert.deepEqual(Object.keys(patches[1]), ['groups[0].entities[0]']);
  assert.equal(patches[1]['groups[0].entities[0]'].state, 'off');

  store.add({ entityId: 'sensor.loose', state: 4 });
  await tick();
  assert.deepEqual(patches[2].groups.map((group) => group.title), ['灯', '其他']);
  view.detach();
  store.update({ entityId: 'sensor.loose', state: 5 });
  await tick();
  assert.equal(patches.length, 3);

  const called = [];
  store.handle((call) => called.push(call.service));
  await entities.handleCall(store, { detail: { entityId: 'light.desk', service: 'toggle', data: {} } });
  assert.deepEqual(called, ['toggle']);
});

test('views: what the components show', () => {
  const store = entities.createStore();
  const light = plain(entities.viewOf(store.add(lamp()), 'zh'));
  assert.equal(light.name, '台灯');
  assert.equal(light.on, true);
  assert.equal(light.dimmable, true);
  assert.equal(light.hasTemp, true);
  assert.equal(light.hasColor, true);
  assert.equal(light.brightness, 128);
  assert.equal(light.brightnessText, '50%');
  const dim = plain(entities.viewOf(store.add({ entityId: 'light.dim', state: 'on', attributes: { supported_color_modes: ['brightness'], brightness: 3 } }), 'en'));
  assert.equal(dim.brightness, 3, 'a dim value is kept, not rounded to a percent');
  assert.equal(dim.brightnessText, '1%');
  assert.deepEqual([light.hue, light.saturation], [30, 50]);
  assert.equal(light.t.brightness, '亮度');

  const climate = plain(
    entities.viewOf(
      store.add({
        entityId: 'climate.ac',
        state: 'cool',
        attributes: {
          supported_features: FEATURES.climate.TARGET_TEMPERATURE | FEATURES.climate.FAN_MODE,
          hvac_modes: ['off', 'cool', 'heat'],
          fan_modes: ['auto', 'low'],
          fan_mode: 'low',
          temperature: 24,
          current_temperature: 26.04,
          hvac_action: 'cooling',
        },
      }),
      'en',
    ),
  );
  assert.equal(climate.stateText, 'Cool');
  assert.equal(climate.action, 'Cooling');
  assert.equal(climate.single, true);
  assert.equal(climate.targetText, '24.0');
  assert.equal(climate.current, '26.0 °C');
  assert.deepEqual(climate.modes.map((mode) => mode.active), [false, true, false]);
  assert.deepEqual([climate.fan.labels, climate.fan.index], [['Auto', 'Low'], 1]);

  const cover = plain(
    entities.viewOf(
      store.add({ entityId: 'cover.blind', state: 'open', attributes: { supported_features: 15, current_position: 40 } }),
      'en',
    ),
  );
  assert.equal(cover.stateText, 'Open · 40%');
  assert.deepEqual([cover.canOpen, cover.canClose, cover.canStop, cover.hasPosition, cover.hasTilt], [true, true, true, true, false]);

  const door = plain(entities.viewOf(store.add({ entityId: 'binary_sensor.door', state: 'on', attributes: { device_class: 'door' } }), 'zh-TW'));
  assert.equal(door.stateText, '开');
  const wide = plain(entities.viewOf(store.add({ entityId: 'number.wide', state: 5, attributes: { min: 0, max: 10000, step: 1 } }), 'en'));
  assert.equal(wide.slider, false);
  const sensor = plain(
    entities.viewOf(store.add({ entityId: 'sensor.power', state: 12.3456, attributes: { unit_of_measurement: 'W', suggested_display_precision: 1 } }), 'en'),
  );
  assert.deepEqual([sensor.value, sensor.unit], ['12.3', 'W']);
  const gone = plain(entities.viewOf(store.add({ entityId: 'switch.gone', state: 'on', available: false }), 'en'));
  assert.equal(gone.stateText, 'Unavailable');
  assert.equal(entities.localize({ en: 'Hi', 'zh-Hant': '嗨' }, 'zh-TW'), '嗨');
  assert.deepEqual(plain(entities.colors.hsToRgb(0, 100)), [255, 0, 0]);
  assert.deepEqual(plain(entities.colors.rgbToHs([0, 0, 255])), [240, 100]);

  const rgbww = plain(
    entities.viewOf(
      store.add({
        entityId: 'light.strip',
        state: 'on',
        attributes: {
          supported_color_modes: ['rgbww'],
          color_mode: 'rgbww',
          rgbww_color: [0, 255, 0, 10, 20],
        },
      }),
      'en',
    ),
  );
  assert.equal(rgbww.hue, 120);
  assert.equal(rgbww.saturation, 100);
  assert.equal(rgbww.swatch, 'rgb(0,255,0)');
});
