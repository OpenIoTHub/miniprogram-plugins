// libs/protocols/hap: HomeKit services as libs/entities entities (after Home
// Assistant's homekit_controller) and the characteristic writes of calls,
// through the bridge with a controller stand-in.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const globals = { crypto: globalThis.crypto };
const hap = requireLibrary('protocols/hap/index.js', globals);
const lib = requireLibrary('entities/index.js');

const plain = (value) => JSON.parse(JSON.stringify(value));

const info = (aid, name) => ({
  iid: 1,
  type: '3E',
  characteristics: [
    { iid: 2, type: '23', format: 'string', value: name, perms: ['pr'] },
    { iid: 3, type: '20', format: 'string', value: 'Acme', perms: ['pr'] },
    { iid: 4, type: '21', format: 'string', value: 'K1', perms: ['pr'] },
    { iid: 5, type: '14', format: 'bool', perms: ['pw'] },
  ],
});

const ACCESSORIES = [
  {
    aid: 1,
    services: [
      info(1, 'Bridge'),
      {
        iid: 10,
        type: '43',
        characteristics: [
          { iid: 11, type: '25', format: 'bool', value: true, perms: ['pr', 'pw', 'ev'] },
          { iid: 12, type: '8', format: 'int', value: 50, minValue: 0, maxValue: 100, minStep: 1, perms: ['pr', 'pw', 'ev'] },
          { iid: 13, type: 'CE', format: 'uint32', value: 250, minValue: 140, maxValue: 500, perms: ['pr', 'pw', 'ev'] },
        ],
      },
      {
        iid: 20,
        type: '4A',
        characteristics: [
          { iid: 21, type: 'F', format: 'uint8', value: 1, perms: ['pr', 'ev'] },
          { iid: 22, type: '33', format: 'uint8', value: 3, minValue: 0, maxValue: 3, perms: ['pr', 'pw', 'ev'] },
          { iid: 23, type: '11', format: 'float', value: 20.5, perms: ['pr', 'ev'] },
          { iid: 24, type: '35', format: 'float', value: 21, minValue: 10, maxValue: 38, minStep: 0.5, perms: ['pr', 'pw', 'ev'] },
          { iid: 25, type: 'D', format: 'float', value: 25, minValue: 10, maxValue: 35, perms: ['pr', 'pw', 'ev'] },
          { iid: 26, type: '12', format: 'float', value: 18, minValue: 0, maxValue: 25, perms: ['pr', 'pw', 'ev'] },
          { iid: 27, type: '36', format: 'uint8', value: 0, perms: ['pr', 'pw', 'ev'] },
        ],
      },
    ],
  },
  {
    aid: 2,
    services: [
      info(2, 'Front door'),
      {
        iid: 10,
        type: '80',
        characteristics: [{ iid: 11, type: '6A', format: 'uint8', value: 1, perms: ['pr', 'ev'] }],
      },
      {
        iid: 30,
        type: '45',
        characteristics: [
          { iid: 31, type: '1D', format: 'uint8', value: 1, perms: ['pr', 'ev'] },
          { iid: 32, type: '1E', format: 'uint8', value: 0, perms: ['pr', 'pw', 'ev'] },
        ],
      },
      {
        iid: 40,
        type: '96',
        characteristics: [
          { iid: 41, type: '68', format: 'uint8', value: 80, perms: ['pr', 'ev'] },
          { iid: 42, type: '79', format: 'uint8', value: 0, perms: ['pr', 'ev'] },
        ],
      },
    ],
  },
];

function fakeController() {
  const listeners = { state: [], model: [], values: [] };
  const writes = [];
  const controller = {
    values: {},
    model: null,
    state: 'connecting',
    writes,
    on(name, listener) {
      listeners[name].push(listener);
      return () => listeners[name].splice(listeners[name].indexOf(listener), 1);
    },
    emit(name, value) {
      listeners[name].forEach((listener) => listener(value));
    },
    write(list) {
      writes.push(list);
      return Promise.resolve();
    },
  };
  return controller;
}

test('entities of a bridge: devices per accessory, platforms, states and attributes as HA has them', () => {
  const db = hap.model.parse(ACCESSORIES);
  const built = hap.entities.build(db, {}, { id: 'AA:BB:CC:DD:EE:FF' });
  assert.deepEqual(plain(built.devices.map((device) => device.name)), ['Bridge', 'Front door']);
  const byId = Object.fromEntries(built.entities.map((entry) => [entry.entityId, entry]));
  const light = byId['light.hk_aa_bb_cc_dd_ee_ff_1_10'];
  const read = hap.entities.read(light);
  assert.equal(read.state, 'on');
  assert.equal(read.attributes.brightness, Math.round((50 * 255) / 100));
  assert.equal(read.attributes.color_temp_kelvin, 4000);
  assert.deepEqual(plain(read.attributes.supported_color_modes), ['color_temp']);
  assert.equal(read.attributes.min_color_temp_kelvin, 2000);
  assert.equal(read.attributes.max_color_temp_kelvin, 7143);

  const climate = hap.entities.read(byId['climate.hk_aa_bb_cc_dd_ee_ff_1_20']);
  assert.equal(climate.state, 'heat_cool');
  assert.equal(climate.attributes.hvac_action, 'heating');
  assert.equal(climate.attributes.target_temp_low, 18);
  assert.equal(climate.attributes.target_temp_high, 25);
  assert.equal(climate.attributes.temperature, null);
  assert.deepEqual(plain(climate.attributes.hvac_modes), ['off', 'heat', 'cool', 'heat_cool']);

  assert.equal(hap.entities.read(byId['binary_sensor.hk_aa_bb_cc_dd_ee_ff_2_10']).state, 'on');
  assert.equal(hap.entities.read(byId['binary_sensor.hk_aa_bb_cc_dd_ee_ff_2_10']).attributes.device_class, 'opening');
  assert.equal(hap.entities.read(byId['lock.hk_aa_bb_cc_dd_ee_ff_2_30']).state, 'unlocking');
  assert.equal(hap.entities.read(byId['sensor.hk_aa_bb_cc_dd_ee_ff_2_40']).state, 80);
  assert.equal(byId['binary_sensor.hk_aa_bb_cc_dd_ee_ff_2_40'], undefined, 'a battery with a level is a sensor, as in HA');
  assert.ok(byId['binary_sensor.hk_aa_bb_cc_dd_ee_ff_2_42'], 'low battery as a characteristic entity');
  assert.ok(byId['button.hk_aa_bb_cc_dd_ee_ff_1_5'], 'identify');
  assert.ok(byId['select.hk_aa_bb_cc_dd_ee_ff_1_27'], 'temperature display units');
  assert.equal(byId['sensor.hk_aa_bb_cc_dd_ee_ff_1_23'], undefined, 'the thermostat shows its own temperature');
});

test('calls become characteristic writes with HA conversions', () => {
  const db = hap.model.parse(ACCESSORIES);
  const built = hap.entities.build(db, {}, { id: 'AA:BB:CC:DD:EE:FF' });
  const byId = Object.fromEntries(built.entities.map((entry) => [entry.entityId, entry]));
  const light = byId['light.hk_aa_bb_cc_dd_ee_ff_1_10'];
  const writes = (entry, service, data, entity = { state: 'on', attributes: {} }) =>
    Object.fromEntries(hap.entities.writesFor(entry, db, service, data, entity).map((w) => [w.key, w.value]));
  assert.deepEqual(writes(light, 'turn_on', { brightness: 1 }), { '1.11': true, '1.12': 1 });
  assert.deepEqual(writes(light, 'turn_on', { brightness: 128, color_temp_kelvin: 2700 }), { '1.11': true, '1.12': 50, '1.13': 370 });
  assert.deepEqual(writes(light, 'turn_off', {}), { '1.11': false });
  const climate = byId['climate.hk_aa_bb_cc_dd_ee_ff_1_20'];
  assert.deepEqual(writes(climate, 'set_temperature', { target_temp_low: 19, target_temp_high: 24 }), {
    '1.24': 21.5,
    '1.25': 24,
    '1.26': 19,
  });
  assert.deepEqual(writes(climate, 'set_hvac_mode', { hvac_mode: 'cool' }), { '1.22': 2 });
  assert.deepEqual(writes(byId['lock.hk_aa_bb_cc_dd_ee_ff_2_30'], 'lock', {}), { '2.32': 1 });
  assert.deepEqual(writes(byId['button.hk_aa_bb_cc_dd_ee_ff_1_5'], 'press', {}), { '1.5': true });
  const select = byId['select.hk_aa_bb_cc_dd_ee_ff_1_27'];
  assert.deepEqual(writes(select, 'select_option', { option: 'fahrenheit' }), { '1.27': 1 });
});

test('bridge: entities in the store, values as updates, availability, calls written through the controller', async () => {
  const store = lib.createStore();
  const bridge = hap.bridge.create(store);
  const controller = fakeController();
  bridge.add(controller, { id: 'AA:BB:CC:DD:EE:FF', name: 'Bridge' });
  controller.model = hap.model.parse(ACCESSORIES);
  controller.emit('model', controller.model);
  assert.equal(store.listDevices().length, 2);
  assert.equal(store.get('light.hk_aa_bb_cc_dd_ee_ff_1_10').state, 'on');

  controller.values['1.11'] = false;
  controller.emit('values', { '1.11': false });
  assert.equal(store.get('light.hk_aa_bb_cc_dd_ee_ff_1_10').state, 'off');

  await store.call('light.hk_aa_bb_cc_dd_ee_ff_1_10', 'turn_on', { brightness_pct: 100 });
  const last = plain(controller.writes.at(-1)).sort((a, b) => (a.key < b.key ? -1 : 1));
  assert.deepEqual(last, [
    { key: '1.11', value: true },
    { key: '1.12', value: 100 },
  ]);

  controller.emit('state', { state: 'disconnected' });
  assert.equal(store.get('light.hk_aa_bb_cc_dd_ee_ff_1_10').available, false);
  bridge.remove('AA:BB:CC:DD:EE:FF');
  assert.equal(store.list().length, 0);
});

test('heater-cooler preserves minValue of 0 instead of falling back to DEFAULT_MIN_TEMP', () => {
  const db = hap.model.parse([
    {
      aid: 1,
      services: [
        info(1, 'AC'),
        {
          iid: 10,
          type: 'BC',
          characteristics: [
            { iid: 11, type: 'B0', format: 'uint8', value: 1, perms: ['pr', 'pw', 'ev'] },
            { iid: 12, type: 'B1', format: 'uint8', value: 2, perms: ['pr', 'ev'] },
            { iid: 13, type: 'B2', format: 'uint8', value: 1, minValue: 0, maxValue: 2, perms: ['pr', 'pw', 'ev'] },
            { iid: 14, type: '11', format: 'float', value: 19, perms: ['pr', 'ev'] },
            { iid: 15, type: '12', format: 'float', value: 20, minValue: 0, maxValue: 25, minStep: 0.5, perms: ['pr', 'pw', 'ev'] },
          ],
        },
      ],
    },
  ]);
  const built = hap.entities.build(db, {}, { id: '11:22:33:44:55:66' });
  const climate = built.entities.find((e) => e.domain === 'climate');
  const read = hap.entities.read(climate);
  assert.equal(read.attributes.min_temp, 0);
  assert.equal(read.attributes.max_temp, 25);
});
