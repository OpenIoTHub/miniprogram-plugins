// The Bluetooth proxy of an ESPHome device, as an interface for the
// Bluetooth tasks (C1): the device's proxy features, the advertisements it
// hears and its free connection slots. The GATT side (connect, services,
// read, write, notify) is declared here with the shape it will have and
// rejects `unsupported` until C1 implements it on these messages
// (messages.js has them all, after aioesphomeapi 46.30.0 and bleak-esphome
// 4.0.0).

'use strict';

var errors = require('./errors.js');

/** BluetoothProxyFeature of aioesphomeapi model.py. */
var FEATURES = {
  PASSIVE_SCAN: 1,
  ACTIVE_CONNECTIONS: 2,
  REMOTE_CACHING: 4,
  PAIRING: 8,
  CACHE_CLEARING: 16,
  RAW_ADVERTISEMENTS: 32,
  STATE_AND_MODE: 64,
  CONNECTION_PARAMS: 128,
};
var RAW_FLAG = 1;

/** The proxy features of a DeviceInfoResponse, also from the legacy version number of old firmware. */
function featuresOf(info) {
  if (!info) return 0;
  if (info.bluetoothProxyFeatureFlags) return info.bluetoothProxyFeatureFlags;
  var version = info.legacyBluetoothProxyVersion;
  var order = [FEATURES.PASSIVE_SCAN, FEATURES.ACTIVE_CONNECTIONS, FEATURES.REMOTE_CACHING, FEATURES.PAIRING, FEATURES.CACHE_CLEARING];
  var flags = 0;
  for (var i = 0; i < order.length && i < version; i++) flags |= order[i];
  return flags;
}

/** A 48-bit address as "AA:BB:CC:DD:EE:FF". */
function macOf(address) {
  var parts = [];
  var value = address;
  for (var i = 0; i < 6; i++) {
    var byte = value % 256;
    value = Math.floor(value / 256);
    parts.unshift((byte < 16 ? '0' : '') + byte.toString(16).toUpperCase());
  }
  return parts.join(':');
}

/**
 * The proxy of a device of device.js. `features` is 0 until the device has
 * connected; `supported(bit)` tells whether it has one of FEATURES.
 */
function BluetoothProxy(device) {
  this.device = device;
}

BluetoothProxy.prototype.features = function () {
  return featuresOf(this.device.info);
};

BluetoothProxy.prototype.supported = function (bit) {
  return (this.features() & bit) !== 0;
};

/**
 * Listens to the advertisements the device hears: `listener({ address, mac,
 * rssi, addressType, data })` per advertisement (raw: `data` is the
 * advertisement's bytes). Returns a function that stops listening. The
 * subscription is sent again after a reconnect.
 */
BluetoothProxy.prototype.advertisements = function (listener) {
  var device = this.device;
  if (!this.supported(FEATURES.RAW_ADVERTISEMENTS)) {
    throw errors.EspError('unsupported', 'the device does not proxy raw Bluetooth advertisements');
  }
  function subscribe() {
    device.send('SubscribeBluetoothLEAdvertisementsRequest', { flags: RAW_FLAG });
  }
  var offMessage = device.on('message', function (event) {
    if (event.name !== 'BluetoothLERawAdvertisementsResponse') return;
    var list = event.message.advertisements;
    for (var i = 0; i < list.length; i++) {
      listener({ address: list[i].address, mac: macOf(list[i].address), rssi: list[i].rssi, addressType: list[i].addressType, data: list[i].data });
    }
  });
  var offInfo = device.on('info', subscribe);
  if (device.status === 'online') subscribe();
  return function () {
    offMessage();
    offInfo();
    if (device.status === 'online') device.send('UnsubscribeBluetoothLEAdvertisementsRequest', {});
  };
};

/** Listens to the free connection slots: `listener({ free, limit, allocated })`. */
BluetoothProxy.prototype.connectionsFree = function (listener) {
  var device = this.device;
  function subscribe() {
    device.send('SubscribeBluetoothConnectionsFreeRequest', {});
  }
  var offMessage = device.on('message', function (event) {
    if (event.name === 'BluetoothConnectionsFreeResponse') listener(event.message);
  });
  var offInfo = device.on('info', subscribe);
  if (device.status === 'online') subscribe();
  return function () {
    offMessage();
    offInfo();
  };
};

function notYet(name) {
  return function () {
    return Promise.reject(errors.EspError('unsupported', 'Bluetooth ' + name + ' through the ESPHome proxy comes with the Bluetooth task (C1)'));
  };
}

/** connect(address, { addressType, cache }) → `{ mtu }` */
BluetoothProxy.prototype.connect = notYet('connections');
/** disconnect(address) */
BluetoothProxy.prototype.disconnect = notYet('connections');
/** services(address) → [BluetoothGATTService] */
BluetoothProxy.prototype.services = notYet('GATT services');
/** read(address, handle) → Uint8Array */
BluetoothProxy.prototype.read = notYet('GATT reads');
/** write(address, handle, data, withResponse) */
BluetoothProxy.prototype.write = notYet('GATT writes');
/** readDescriptor(address, handle) → Uint8Array */
BluetoothProxy.prototype.readDescriptor = notYet('GATT descriptors');
/** writeDescriptor(address, handle, data) */
BluetoothProxy.prototype.writeDescriptor = notYet('GATT descriptors');
/** notify(address, handle, listener(data)) → a function that stops it */
BluetoothProxy.prototype.notify = notYet('GATT notifications');

module.exports = {
  BluetoothProxy: BluetoothProxy,
  FEATURES: FEATURES,
  featuresOf: featuresOf,
  macOf: macOf,
};
