// BTHome v1 (UUID 0x181c) and v2 (UUID 0xfcd2), after bthome.io.
// No code of bthome-ble is copied.

'use strict';

var ad = require('../ble-adv/ad.js');
var aes = require('../../crypto/aes.js');

var UUID_V1 = 0x181c;
var UUID_V2 = 0xfcd2;

// id → { name, size, signed, factor, unit, deviceClass }
var OBJECTS = {
  0x00: { name: 'packet_id', size: 1 },
  0x01: { name: 'battery', size: 1, unit: '%', deviceClass: 'battery' },
  0x02: { name: 'temperature', size: 2, signed: true, factor: 0.01, unit: '°C', deviceClass: 'temperature' },
  0x03: { name: 'humidity', size: 2, factor: 0.01, unit: '%', deviceClass: 'humidity' },
  0x04: { name: 'pressure', size: 3, factor: 0.01, unit: 'hPa', deviceClass: 'pressure' },
  0x05: { name: 'illuminance', size: 3, factor: 0.01, unit: 'lx', deviceClass: 'illuminance' },
  0x0c: { name: 'voltage', size: 2, factor: 0.001, unit: 'V', deviceClass: 'voltage' },
  0x10: { name: 'co2', size: 2, unit: 'ppm', deviceClass: 'carbon_dioxide' },
  0x2e: { name: 'humidity', size: 1, unit: '%', deviceClass: 'humidity' },
  0x3a: { name: 'button', size: 1 },
};

function readUnsigned(data, offset, size) {
  var value = 0;
  for (var i = 0; i < size; i++) value += data[offset + i] * Math.pow(256, i);
  return value;
}

function readSigned(data, offset, size) {
  var value = readUnsigned(data, offset, size);
  var sign = Math.pow(256, size) / 2;
  return value >= sign ? value - sign * 2 : value;
}

function objectsFrom(body) {
  var out = [];
  var i = 0;
  while (i < body.length) {
    var spec = OBJECTS[body[i]];
    if (!spec || i + 1 + spec.size > body.length) break;
    var raw = spec.signed ? readSigned(body, i + 1, spec.size) : readUnsigned(body, i + 1, spec.size);
    out.push({
      id: body[i],
      name: spec.name,
      value: spec.factor ? Math.round(raw * spec.factor * 1000) / 1000 : raw,
      unit: spec.unit || '',
      deviceClass: spec.deviceClass || '',
    });
    i += 1 + spec.size;
  }
  return out;
}

/** `key` is 16 bytes. Returns the object bytes or null. */
function decryptV2(mac, info, payload, key) {
  if (!key || payload.length < 8) return null;
  var counter = payload.subarray(payload.length - 8, payload.length - 4);
  var sealed = new Uint8Array(payload.length - 4);
  sealed.set(payload.subarray(0, payload.length - 8));
  sealed.set(payload.subarray(payload.length - 4), payload.length - 8);
  var nonce = new Uint8Array(13);
  nonce.set(mac, 0);
  nonce[6] = UUID_V2 & 0xff;
  nonce[7] = UUID_V2 >> 8;
  nonce[8] = info;
  nonce.set(counter, 9);
  return aes.ccm.decrypt(key, nonce, sealed, new Uint8Array(0), 4);
}

/**
 * Readings from one advertisement. `mac` is 6 bytes. `key` decrypts v2.
 * Null when this advertisement is not BTHome.
 */
function parse(data, mac, key) {
  var services = ad.serviceData16(data);
  for (var i = 0; i < services.length; i++) {
    var service = services[i];
    if (service.uuid === UUID_V1) {
      return { version: 1, encrypted: false, measurements: objectsFrom(service.data) };
    }
    if (service.uuid !== UUID_V2 || service.data.length < 1) continue;
    var info = service.data[0];
    var version = info >> 5;
    var encrypted = (info & 1) === 1;
    var body = service.data.subarray(1);
    if (encrypted) {
      body = decryptV2(mac, info, body, key);
      if (!body) return { version: version, encrypted: true, measurements: [] };
    }
    return { version: version, encrypted: encrypted, measurements: objectsFrom(body) };
  }
  return null;
}

module.exports = { parse: parse, UUID_V2: UUID_V2, objectsFrom: objectsFrom };
