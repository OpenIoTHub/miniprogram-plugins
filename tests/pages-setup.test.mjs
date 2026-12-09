// Mini programs that can be opened without a device (setup: ["local"]) and
// keep what the user entered with the device's record: KNX, Modbus, the
// Bluetooth sensors, the Zigbee gateway and Z-Wave JS, with fake protocol
// libraries and the in-memory link.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadPage, openPage, settle } from './helpers/page.mjs';
import { record, recordsLink } from './helpers/records-link.mjs';

const plugin = (id) => new URL(`../plugins/${id}`, import.meta.url).pathname;
const adds = (link) => link.calls.filter((call) => call[0] === 'add');
const accountWrites = (link) => link.calls.filter((call) => call[0] === 'set' && call[1] === 'account');

const endpoint = (extra = {}) => ({
  id: 'e',
  name: 'Device',
  model: null,
  mdnsType: null,
  origin: 'lan',
  protocol: 'tcp',
  host: '',
  port: 0,
  remoteHost: null,
  remotePort: null,
  txt: {},
  ...extra,
});
const setupEndpoint = (id, name) => endpoint({ id: `setup:${id}`, name });

/** A hub of KNX or Modbus that opens unless `fails`. */
function fakeHubs({ fails = false } = {}) {
  const hubs = [];
  return {
    hubs,
    createHub(options) {
      const hub = {
        options,
        settings: null,
        configure: (settings) => (hub.settings = JSON.parse(JSON.stringify(settings))),
        start: () => (fails ? Promise.reject(new Error('no answer')) : Promise.resolve()),
        close() {},
      };
      hubs.push(hub);
      return hub;
    },
  };
}

// ----------------------------------------------------------------- KNX

function openKnx(link, context, hubs = fakeHubs()) {
  const page = loadPage(plugin('org.knx.tunnel'), {
    modules: { 'utils/link.js': { of: () => link }, 'utils/libs/protocols/knx/index.js': hubs },
  });
  return openPage(page, context).then(() => ({ page, hubs }));
}

test('KNX: a setup launch adds the interface once the tunnel opens, with its table in the record', async () => {
  const link = recordsLink();
  const { page, hubs } = await openKnx(link, { endpoint: setupEndpoint('org.knx.tunnel', 'KNX'), match: 'setup' });
  assert.equal(page.data.host, '');
  page.setData({ host: '192.168.1.80', table: '1/0/1,Light,1.001' });
  page.onSave();
  await settle();
  assert.deepEqual(hubs.hubs[0].settings, { host: '192.168.1.80', port: 3671, table: '1/0/1,Light,1.001' });
  assert.deepEqual(adds(link), [['add', { name: 'KNX 192.168.1.80', hints: { host: '192.168.1.80', port: 3671 } }]]);
  assert.deepEqual(link.values.get('device:r1/connection'), { host: '192.168.1.80', port: 3671, table: '1/0/1,Light,1.001' });
  assert.deepEqual(accountWrites(link), []);
  assert.deepEqual(page.toasts, ['Added to my devices']);
});

test('KNX: nothing is added when the tunnel does not open; a discovered interface fills in its address', async () => {
  const link = recordsLink();
  const { page } = await openKnx(link, { endpoint: endpoint({ host: '192.168.1.81', port: 3671, protocol: 'udp' }), match: 'openWith' }, fakeHubs({ fails: true }));
  assert.equal(page.data.host, '192.168.1.81');
  page.setData({ table: '1/0/1,Light,1.001' });
  page.onSave();
  await settle();
  assert.equal(page.data.error, 'no answer');
  assert.deepEqual(link.calls, []);
});

test('KNX: a record behind a gateway connects with its own table at once', async () => {
  const link = recordsLink({
    gateway: 'gw1',
    device: 'r1',
    stored: [record('r1', { host: '10.0.0.5', port: 3671 }, { gateway: 'gw1' })],
    values: { 'device:r1/connection': { host: '10.0.0.5', port: 3671, table: 'x' } },
  });
  const tunnel = endpoint({ origin: 'tunnel', host: '127.0.0.1', port: 0, remoteHost: '10.0.0.5', remotePort: 3671, protocol: 'udp' });
  const { page, hubs } = await openKnx(link, { endpoint: tunnel, match: 'manual' });
  assert.equal(page.data.table, 'x');
  assert.deepEqual(hubs.hubs[0].settings, { host: '10.0.0.5', port: 3671, table: 'x' });
  assert.deepEqual(adds(link), []);
  assert.deepEqual(accountWrites(link), []);
});

test('KNX: the account connection of an older version opens and becomes a record', async () => {
  const link = recordsLink({ values: { 'account/connection': { host: '192.168.1.80', port: 3671, table: 'old' } } });
  const { hubs } = await openKnx(link, { endpoint: setupEndpoint('org.knx.tunnel', 'KNX'), match: 'setup' });
  assert.equal(hubs.hubs[0].settings.table, 'old');
  assert.equal(adds(link).length, 1);
  assert.deepEqual(link.values.get('device:r1/connection'), { host: '192.168.1.80', port: 3671, table: 'old' });
});

// -------------------------------------------------------------- Modbus

function openModbus(link, context) {
  const hubs = fakeHubs();
  const page = loadPage(plugin('org.modbus.devices'), {
    modules: { 'utils/link.js': { of: () => link }, 'utils/libs/protocols/modbus/index.js': hubs },
  });
  return openPage(page, context).then(() => ({ page, hubs }));
}

test('Modbus: each unit is a record of its own; an RTU unit is found by its serial port', async () => {
  const link = recordsLink({ gateway: 'gw1' });
  const { page } = await openModbus(link, { endpoint: setupEndpoint('org.modbus.devices', 'Modbus'), match: 'setup' });
  page.setData({ host: '10.0.0.9', unit: '1', table: 'a,0,holding,uint16,1,' });
  page.onSave();
  await settle();
  page.setData({ unit: '2' });
  page.onSave();
  await settle();
  page.setData({ host: '', serial: '/dev/ttyUSB0', unit: '3' });
  page.onSave();
  await settle();
  page.onSave();
  await settle();
  assert.deepEqual(
    adds(link).map((call) => call[1]),
    [
      { name: 'Modbus 10.0.0.9 · 1', hints: { host: '10.0.0.9', port: 502, unit: 1 } },
      { name: 'Modbus 10.0.0.9 · 2', hints: { host: '10.0.0.9', port: 502, unit: 2 } },
      { name: 'Modbus /dev/ttyUSB0 · 3', hints: { serial: '/dev/ttyUSB0', unit: 3 } },
    ],
  );
  assert.ok(link.list.every((item) => item.gateway === 'gw1'));
  assert.equal(link.values.get('device:r3/connection').serial, '/dev/ttyUSB0');
});

// ---------------------------------------------------- Bluetooth sensors

function openBle(link, context) {
  const hubs = [];
  const scan = {
    Hub: class {
      constructor() {
        this.keys = {};
        this.passwords = {};
        this.onlyAddress = '';
        hubs.push(this);
      }
      setKeys(keys) {
        this.keys = { ...keys };
      }
      setPasswords(passwords) {
        this.passwords = { ...passwords };
      }
      only(address) {
        this.onlyAddress = address;
      }
      start() {
        return Promise.resolve();
      }
      close() {}
    },
  };
  const page = loadPage(plugin('org.bluetooth.sensors'), { modules: { 'utils/link.js': { of: () => link }, 'utils/scan.js': scan } });
  return openPage(page, context).then(() => ({ page, hub: hubs[0] }));
}

const sensor = 'a4:c1:38:00:11:22';

test('Bluetooth: a heard sensor is added with its key moved to the record', async () => {
  const link = recordsLink({ values: { 'account/bindkeys': { [sensor]: 'k'.repeat(32) } } });
  const { page, hub } = await openBle(link, { endpoint: setupEndpoint('org.bluetooth.sensors', 'Bluetooth sensors'), match: 'setup' });
  assert.equal(hub.keys[sensor], 'k'.repeat(32));
  hub.onSensor({ address: sensor, name: 'BTHome 00:11:22' });
  assert.deepEqual(page.data.sensors, [{ address: sensor, name: 'BTHome 00:11:22', saved: false }]);

  page.onRemember({ currentTarget: { dataset: { address: sensor } } });
  await settle();
  assert.deepEqual(adds(link), [['add', { name: 'BTHome 00:11:22', hints: { ble: sensor } }]]);
  assert.equal(link.values.get('device:r1/bindkey'), 'k'.repeat(32));
  assert.equal(page.data.sensors[0].saved, true);
});

test('Bluetooth: a record launch listens to its sensor only; its key goes to the record, other keys to the account', async () => {
  const link = recordsLink({
    device: 'r1',
    stored: [record('r1', { ble: 'A4:C1:38:00:11:22' })],
    values: { 'account/bindkeys': { [sensor]: 'old' }, 'device:r1/bindkey': 'own' },
  });
  const { page, hub } = await openBle(link, { endpoint: endpoint({ name: 'Kitchen sensor' }), match: 'manual' });
  assert.equal(hub.onlyAddress, 'A4:C1:38:00:11:22');
  assert.equal(hub.keys[sensor], 'own');
  assert.equal(page.data.address, sensor);

  page.setData({ bindkey: 'new' });
  page.onSaveKey();
  await settle();
  assert.equal(link.values.get('device:r1/bindkey'), 'new');
  page.setData({ address: 'aa:bb:cc:dd:ee:ff', bindkey: 'other' });
  page.onSaveKey();
  await settle();
  assert.deepEqual(accountWrites(link), [['set', 'account', 'bindkeys', { [sensor]: 'old', 'aa:bb:cc:dd:ee:ff': 'other' }]]);
});

// ------------------------------------------------------- Zigbee gateway

function zigbeeLink(options) {
  const link = recordsLink(options);
  link.opened = [];
  link.serial = {
    list: async () => [{ name: '/dev/ttyUSB0', vid: '10c4', pid: 'ea60', description: 'Sonoff Zigbee 3.0 USB Dongle Plus' }],
    open: async (name, settings) => {
      link.opened.push([name, settings.baudRate]);
      return { onMessage() {}, onClose() {}, write() {}, close() {} };
    },
  };
  return link;
}

function openZigbee(link, context) {
  const page = loadPage(plugin('org.zigbee.gateway'), { modules: { 'utils/link.js': { of: () => link } } });
  return openPage(page, context).then(() => page);
}

const zigbeeDevices = [{ eui: '00124b0001020304', nwk: 4660, on: true }];

test('Zigbee: a coordinator that answered is added with the device list it showed, and claims the account list', async () => {
  const link = zigbeeLink({ gateway: 'gw1', values: { 'account/devices': zigbeeDevices } });
  const page = await openZigbee(link, { endpoint: setupEndpoint('org.zigbee.gateway', 'Zigbee gateway'), match: 'setup' });
  assert.equal(page.data.ports.length, 1);
  page.onPort({ currentTarget: { dataset: { name: '/dev/ttyUSB0', baud: 115200 } } });
  await settle();
  assert.equal(page.data.canRemember, false);
  page.markAnswered();
  assert.equal(page.data.canRemember, true);

  page.onRemember();
  await settle();
  assert.deepEqual(adds(link), [['add', { name: 'Zigbee /dev/ttyUSB0', hints: { serial: '/dev/ttyUSB0', vid: '10c4', pid: 'ea60' } }]]);
  assert.equal(link.values.get('device:r1/devices')[0].eui, '00124b0001020304');
  assert.equal(link.values.get('account/devicesRecord'), 'r1');
  assert.equal(page.data.remembered, true);
  page.save();
  await settle();
  assert.equal(accountWrites(link).filter((call) => call[2] === 'devices').length, 0, 'the list is kept with the record now');
  page.onUnload();
});

test('Zigbee: a record launch reopens its port; the account list goes to the first record only', async () => {
  const stored = [record('r1', { serial: '/dev/ttyUSB0' }, { gateway: 'gw1' }), record('r2', { serial: '/dev/ttyACM0' }, { gateway: 'gw1' })];
  const first = zigbeeLink({ gateway: 'gw1', device: 'r1', stored, values: { 'account/devices': zigbeeDevices } });
  const page = await openZigbee(first, { endpoint: endpoint({ name: 'Zigbee' }), match: 'manual' });
  assert.deepEqual(first.opened, [['/dev/ttyUSB0', 115200]]);
  assert.equal(page.data.remembered, true);
  assert.equal(first.values.get('device:r1/devices')[0].eui, '00124b0001020304');
  assert.equal(first.values.get('account/devicesRecord'), 'r1');
  page.onUnload();

  const second = zigbeeLink({ gateway: 'gw1', device: 'r2', stored, values: { 'account/devices': zigbeeDevices, 'account/devicesRecord': 'r1' } });
  const other = await openZigbee(second, { endpoint: endpoint({ name: 'Zigbee' }), match: 'manual' });
  assert.equal(second.values.get('device:r2/devices'), undefined);
  other.onUnload();
});

// ----------------------------------------------------------- Z-Wave JS

test('Z-Wave JS: a setup launch asks for the server address instead of trying the phone itself', async () => {
  const link = recordsLink();
  const page = loadPage(plugin('io.zwave-js.server'), { modules: { 'utils/link.js': { of: () => link } } });
  await openPage(page, { endpoint: setupEndpoint('io.zwave-js.server', 'Z-Wave JS'), match: 'setup' });
  assert.equal(page.data.editServer, true);
  assert.equal(page.data.serverPort, '3000');
  assert.equal(page.data.error, '');
});
