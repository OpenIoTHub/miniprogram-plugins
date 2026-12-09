import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../libs/', import.meta.url));
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
    (request) => load(path.resolve(path.dirname(file), request)),
    module,
    module.exports,
  );
  return module.exports;
}
const bluetooth = load(path.join(LIBS, 'protocols/esphome/bluetooth.js'));

function fakeDevice() {
  const device = {
    info: { bluetoothProxyFeatureFlags: bluetooth.FEATURES.ACTIVE_CONNECTIONS | bluetooth.FEATURES.RAW_ADVERTISEMENTS },
    status: 'online',
    sent: [],
    listeners: { message: [], info: [], status: [] },
  };
  device.send = (name, fields) => device.sent.push({ name, fields });
  device.on = (name, listener) => {
    device.listeners[name].push(listener);
    return () => {
      const index = device.listeners[name].indexOf(listener);
      if (index >= 0) device.listeners[name].splice(index, 1);
    };
  };
  device.emit = (name, value) => device.listeners[name].forEach((listener) => listener(value));
  return device;
}

test('a connection answer becomes the MTU, and services are collected until done', async () => {
  const device = fakeDevice();
  const proxy = new bluetooth.BluetoothProxy(device);
  const opening = proxy.connect('AA:BB:CC:DD:EE:FF');
  assert.equal(device.sent[0].name, 'BluetoothDeviceRequest');
  assert.equal(device.sent[0].fields.requestType, 0);
  assert.equal(device.sent[0].fields.address, bluetooth.addressOf('AA:BB:CC:DD:EE:FF'));
  device.emit('message', {
    name: 'BluetoothDeviceConnectionResponse',
    message: { address: device.sent[0].fields.address, connected: true, mtu: 128, error: 0 },
  });
  assert.deepEqual(await opening, { mtu: 128 });

  const listing = proxy.services('AA:BB:CC:DD:EE:FF');
  const address = bluetooth.addressOf('AA:BB:CC:DD:EE:FF');
  device.emit('message', {
    name: 'BluetoothGATTGetServicesResponse',
    message: {
      address,
      services: [{ uuid: [0x2a19], handle: 10, characteristics: [{ uuid: [0x2a19], handle: 12, properties: 0x12, descriptors: [] }] }],
    },
  });
  device.emit('message', { name: 'BluetoothGATTGetServicesDoneResponse', message: { address } });
  const services = await listing;
  assert.equal(services[0].characteristics[0].uuid, '2a19');
  assert.deepEqual(services[0].characteristics[0].properties, ['read', 'notify']);
});

test('a 16-bit UUID is four hex digits', () => {
  assert.equal(bluetooth.uuidText([0x2a19]), '2a19');
});
