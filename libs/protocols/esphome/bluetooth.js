// The Bluetooth proxy of an ESPHome device: advertisements, free connection
// slots, and GATT (connect, services, read, write, notify) on the messages
// of aioesphomeapi 46.30.0. A 128-bit UUID arrives as two little-endian
// uint64 halves.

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

var CONNECT = 0;
var DISCONNECT = 1;

/** "AA:BB:CC:DD:EE:FF" as the uint64 ESPHome uses (the first byte is the high one). */
function addressOf(mac) {
  var parts = String(mac).split(':');
  var value = 0;
  for (var i = 0; i < parts.length; i++) value = value * 256 + (parseInt(parts[i], 16) || 0);
  return value;
}

function waitFor(device, match, timeout) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      off();
      reject(errors.EspError('timeout', 'the Bluetooth proxy did not answer'));
    }, timeout || 10000);
    var off = device.on('message', function (event) {
      var result;
      try {
        result = match(event);
      } catch (error) {
        clearTimeout(timer);
        off();
        reject(error);
        return;
      }
      if (result === undefined) return;
      clearTimeout(timer);
      off();
      if (result instanceof Error) reject(result);
      else resolve(result);
    });
  });
}

function gattError(event, address) {
  if (event.name !== 'BluetoothGATTErrorResponse' || event.message.address !== address) return;
  return errors.EspError('gatt', 'GATT error ' + event.message.error);
}

var PROPERTY_NAMES = ['broadcast', 'read', 'writeWithoutResponse', 'write', 'notify', 'indicate'];

function propertyNames(bits) {
  var names = [];
  for (var i = 0; i < PROPERTY_NAMES.length; i++) {
    if (bits & (1 << i)) names.push(PROPERTY_NAMES[i]);
  }
  return names;
}

/**
 * A UUID from the proxy. A 16-bit or 32-bit value is exact. A 128-bit UUID
 * arrives as two uint64 halves, and JavaScript's number cannot hold every
 * uint64, so that text can be wrong; use the handle to read and write.
 */
function uuidText(uuid) {
  var parts = Array.isArray(uuid) ? uuid : [uuid];
  if (parts.length === 0) return '';
  if (parts.length === 1) {
    var hex = parts[0].toString(16);
    return parts[0] <= 0xffff ? ('0000' + hex).slice(-4) : ('00000000' + hex).slice(-8);
  }
  var raw = new Uint8Array(16);
  for (var half = 0; half < 2; half++) {
    var value = parts[half];
    for (var i = 0; i < 8; i++) {
      raw[half * 8 + i] = value % 256;
      value = Math.floor(value / 256);
    }
  }
  var text = '';
  for (var b = 15; b >= 0; b--) text += ('0' + raw[b].toString(16)).slice(-2);
  return text.slice(0, 8) + '-' + text.slice(8, 12) + '-' + text.slice(12, 16) + '-' + text.slice(16, 20) + '-' + text.slice(20);
}

function formatService(service) {
  var characteristics = service.characteristics || [];
  return {
    uuid: uuidText(service.uuid),
    handle: service.handle,
    characteristics: characteristics.map(function (item) {
      return {
        uuid: uuidText(item.uuid),
        handle: item.handle,
        properties: propertyNames(item.properties || 0),
        descriptors: (item.descriptors || []).map(function (descriptor) {
          return { uuid: uuidText(descriptor.uuid), handle: descriptor.handle };
        }),
      };
    }),
  };
}

/** connect(address, { addressType, timeout }) → `{ mtu }`. addressType is `public` or `random`. */
BluetoothProxy.prototype.connect = function (address, options) {
  if (!this.supported(FEATURES.ACTIVE_CONNECTIONS)) {
    return Promise.reject(errors.EspError('unsupported', 'the device cannot open Bluetooth connections'));
  }
  var settings = options || {};
  var addr = addressOf(address);
  var fields = { address: addr, requestType: CONNECT };
  if (settings.addressType) {
    fields.hasAddressType = true;
    fields.addressType = settings.addressType === 'random' ? 1 : 0;
  }
  this.device.send('BluetoothDeviceRequest', fields);
  return waitFor(this.device, function (event) {
    if (event.name !== 'BluetoothDeviceConnectionResponse' || event.message.address !== addr) return;
    if (event.message.error) return errors.EspError('failed', 'Bluetooth connect failed: ' + event.message.error);
    if (!event.message.connected) return errors.EspError('failed', 'the device did not connect');
    return { mtu: event.message.mtu || 23 };
  }, settings.timeout || 20000);
};

/** disconnect(address) */
BluetoothProxy.prototype.disconnect = function (address) {
  var addr = addressOf(address);
  this.device.send('BluetoothDeviceRequest', { address: addr, requestType: DISCONNECT });
  return waitFor(this.device, function (event) {
    if (event.name !== 'BluetoothDeviceConnectionResponse' || event.message.address !== addr) return;
    return {};
  }, 10000);
};

/** services(address) → `[{ uuid, handle, characteristics: [{ uuid, handle, properties, descriptors }] }]` */
BluetoothProxy.prototype.services = function (address) {
  var addr = addressOf(address);
  var services = [];
  this.device.send('BluetoothGATTGetServicesRequest', { address: addr });
  return waitFor(this.device, function (event) {
    var failed = gattError(event, addr);
    if (failed) return failed;
    if (event.message.address !== addr) return;
    if (event.name === 'BluetoothGATTGetServicesResponse') {
      var list = event.message.services || [];
      for (var i = 0; i < list.length; i++) services.push(formatService(list[i]));
      return;
    }
    if (event.name === 'BluetoothGATTGetServicesDoneResponse') return services;
  }, 15000);
};

/** read(address, handle) → Uint8Array */
BluetoothProxy.prototype.read = function (address, handle) {
  var addr = addressOf(address);
  this.device.send('BluetoothGATTReadRequest', { address: addr, handle: handle });
  return waitFor(this.device, function (event) {
    var failed = gattError(event, addr);
    if (failed && event.message.handle === handle) return failed;
    if (event.name === 'BluetoothGATTReadResponse' && event.message.address === addr && event.message.handle === handle) {
      return event.message.data || new Uint8Array(0);
    }
  });
};

/** write(address, handle, data, withResponse). `withResponse` defaults to true. */
BluetoothProxy.prototype.write = function (address, handle, data, withResponse) {
  var addr = addressOf(address);
  var response = withResponse !== false;
  this.device.send('BluetoothGATTWriteRequest', { address: addr, handle: handle, response: response, data: data });
  if (!response) return Promise.resolve();
  return waitFor(this.device, function (event) {
    var failed = gattError(event, addr);
    if (failed && event.message.handle === handle) return failed;
    if (event.name === 'BluetoothGATTWriteResponse' && event.message.address === addr && event.message.handle === handle) return {};
  });
};

/** readDescriptor(address, handle) → Uint8Array */
BluetoothProxy.prototype.readDescriptor = function (address, handle) {
  var addr = addressOf(address);
  this.device.send('BluetoothGATTReadDescriptorRequest', { address: addr, handle: handle });
  return waitFor(this.device, function (event) {
    var failed = gattError(event, addr);
    if (failed && event.message.handle === handle) return failed;
    if (event.name === 'BluetoothGATTReadResponse' && event.message.address === addr && event.message.handle === handle) {
      return event.message.data || new Uint8Array(0);
    }
  });
};

/** writeDescriptor(address, handle, data) */
BluetoothProxy.prototype.writeDescriptor = function (address, handle, data) {
  var addr = addressOf(address);
  this.device.send('BluetoothGATTWriteDescriptorRequest', { address: addr, handle: handle, data: data });
  return waitFor(this.device, function (event) {
    var failed = gattError(event, addr);
    if (failed && event.message.handle === handle) return failed;
    if (event.name === 'BluetoothGATTWriteResponse' && event.message.address === addr && event.message.handle === handle) return {};
  });
};

/** notify(address, handle, listener(data)) → a function that stops the notifications. */
BluetoothProxy.prototype.notify = function (address, handle, listener) {
  var addr = addressOf(address);
  var device = this.device;
  device.send('BluetoothGATTNotifyRequest', { address: addr, handle: handle, enable: true });
  return waitFor(device, function (event) {
    var failed = gattError(event, addr);
    if (failed && event.message.handle === handle) return failed;
    if (event.name === 'BluetoothGATTNotifyResponse' && event.message.address === addr && event.message.handle === handle) return {};
  }).then(function () {
    var off = device.on('message', function (event) {
      if (event.name !== 'BluetoothGATTNotifyDataResponse') return;
      if (event.message.address !== addr || event.message.handle !== handle) return;
      listener(event.message.data);
    });
    return function () {
      off();
      try {
        device.send('BluetoothGATTNotifyRequest', { address: addr, handle: handle, enable: false });
      } catch (error) {
        // The connection may already be gone.
      }
    };
  });
};

module.exports = {
  BluetoothProxy: BluetoothProxy,
  FEATURES: FEATURES,
  featuresOf: featuresOf,
  macOf: macOf,
  addressOf: addressOf,
  uuidText: uuidText,
};
