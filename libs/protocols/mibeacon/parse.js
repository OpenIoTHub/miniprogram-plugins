// Xiaomi MiBeacon objects (service UUID 0xfe95), after the public frame
// layout used by Home Assistant's xiaomi_ble. An encrypted payload is
// AES-CCM with a 4-byte tag: the nonce is the 6-byte address, the product
// id, the frame counter and the 3-byte token that sits in front of the tag.
// No upstream code is copied.

'use strict';

var ad = require('../ble-adv/ad.js');
var aes = require('../../crypto/aes.js');

var UUID = 0xfe95;

var OBJECTS = {
  0x1004: { name: 'temperature', size: 2, signed: true, factor: 0.1, unit: '°C', deviceClass: 'temperature' },
  0x1006: { name: 'humidity', size: 2, factor: 0.1, unit: '%', deviceClass: 'humidity' },
  0x1007: { name: 'illuminance', size: 3, unit: 'lx', deviceClass: 'illuminance' },
  0x100a: { name: 'battery', size: 1, unit: '%', deviceClass: 'battery' },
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

function objectsFrom(payload) {
  var out = [];
  var i = 0;
  while (i + 3 <= payload.length) {
    var type = payload[i] | (payload[i + 1] << 8);
    var length = payload[i + 2];
    if (i + 3 + length > payload.length) break;
    if (type === 0x100d && length >= 4) {
      out.push({ name: 'temperature', value: readSigned(payload, i + 3, 2) * 0.1, unit: '°C', deviceClass: 'temperature' });
      out.push({ name: 'humidity', value: readUnsigned(payload, i + 5, 2) * 0.1, unit: '%', deviceClass: 'humidity' });
    } else if (OBJECTS[type] && OBJECTS[type].size === length) {
      var spec = OBJECTS[type];
      var raw = spec.signed ? readSigned(payload, i + 3, length) : readUnsigned(payload, i + 3, length);
      out.push({ name: spec.name, value: spec.factor ? raw * spec.factor : raw, unit: spec.unit, deviceClass: spec.deviceClass });
    }
    i += 3 + length;
  }
  return out;
}

/** Plain object bytes, or null when the key does not open the payload. */
function decrypt(mac, product, frameCnt, payload, key) {
  if (!key || !mac || mac.length < 6 || payload.length < 8) return null;
  var token = payload.subarray(payload.length - 7, payload.length - 4);
  var sealed = new Uint8Array(payload.length - 3);
  sealed.set(payload.subarray(0, payload.length - 7));
  sealed.set(payload.subarray(payload.length - 4), payload.length - 7);
  var nonce = new Uint8Array(12);
  nonce.set(mac.subarray(0, 6), 0);
  nonce[6] = product & 0xff;
  nonce[7] = (product >> 8) & 0xff;
  nonce[8] = frameCnt & 0xff;
  nonce.set(token, 9);
  return aes.ccm.decrypt(key, nonce, sealed, new Uint8Array(0), 4);
}

/** Null when the advertisement is not a MiBeacon. `key` opens an encrypted frame. */
function parse(data, mac, key) {
  var services = ad.serviceData16(data);
  for (var i = 0; i < services.length; i++) {
    var service = services[i];
    if (service.uuid !== UUID || service.data.length < 5) continue;
    var control = service.data[0] | (service.data[1] << 8);
    var product = service.data[2] | (service.data[3] << 8);
    var offset = 5;
    if (control & 0x10) offset += 6;
    if (control & 0x20) offset += 1;
    if (offset > service.data.length) continue;
    var encrypted = (control & 0x08) !== 0;
    var payload = service.data.subarray(offset);
    var body = payload;
    if (encrypted) {
      body = decrypt(mac, product, service.data[4], payload, key);
      if (!body) return { product: product, encrypted: true, measurements: [] };
    }
    return { product: product, encrypted: encrypted, measurements: objectsFrom(body) };
  }
  return null;
}

module.exports = { parse: parse, decrypt: decrypt, UUID: UUID };
