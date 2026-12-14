// Xiaomi MiBeacon objects (service UUID 0xfe95), after the public frame
// layout used by Home Assistant's xiaomi_ble. An encrypted v4/v5 payload is
// AES-CCM with a 4-byte tag and associated data 0x11: the nonce is the
// address as sent over the air (the printed address reversed), the product
// id, the frame counter and the 3-byte counter that sits in front of the
// tag. Encrypted v2/v3 frames carry no tag and are not opened. No upstream
// code is copied.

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

var ASSOCIATED = new Uint8Array([0x11]);

/**
 * Plain object bytes of a v4/v5 frame (the whole service data), or null when
 * the key does not open it. `airMac` is the address as sent over the air,
 * `offset` where the encrypted objects start.
 */
function decrypt(frame, offset, airMac, key) {
  if (!key || !airMac || airMac.length < 6 || frame.length < offset + 9) return null;
  var nonce = new Uint8Array(12);
  nonce.set(airMac.subarray(0, 6), 0);
  nonce.set(frame.subarray(2, 5), 6);
  nonce.set(frame.subarray(frame.length - 7, frame.length - 4), 9);
  var cipher = frame.subarray(offset, frame.length - 7);
  var sealed = new Uint8Array(cipher.length + 4);
  sealed.set(cipher, 0);
  sealed.set(frame.subarray(frame.length - 4), cipher.length);
  return aes.ccm.decrypt(key, nonce, sealed, ASSOCIATED, 4);
}

function reversed(bytes) {
  var out = new Uint8Array(bytes.length);
  for (var i = 0; i < bytes.length; i++) out[i] = bytes[bytes.length - 1 - i];
  return out;
}

/**
 * Null when the advertisement is not a MiBeacon. `mac` is the printed address
 * as 6 bytes (`AA:BB:…` in that order); `key` opens an encrypted frame.
 */
function parse(data, mac, key) {
  var services = ad.serviceData16(data);
  for (var i = 0; i < services.length; i++) {
    var service = services[i];
    var frame = service.data;
    if (service.uuid !== UUID || frame.length < 5) continue;
    var control = frame[0] | (frame[1] << 8);
    var product = frame[2] | (frame[3] << 8);
    var version = control >> 12;
    var offset = 5;
    var airMac = mac && mac.length >= 6 ? reversed(mac.subarray(0, 6)) : null;
    if (control & 0x10) {
      if (frame.length < offset + 6) continue;
      airMac = frame.slice(offset, offset + 6);
      offset += 6;
    }
    if (control & 0x20) {
      if (frame.length < offset + 1) continue;
      if (frame[offset] & 0x20) offset += 1;
      offset += 1;
    }
    if (offset > frame.length) continue;
    var encrypted = (control & 0x08) !== 0;
    var body = frame.subarray(offset);
    if (encrypted) {
      body = version >= 4 ? decrypt(frame, offset, airMac, key) : null;
      if (!body) return { product: product, encrypted: true, measurements: [] };
    }
    return { product: product, encrypted: encrypted, measurements: objectsFrom(body) };
  }
  return null;
}

module.exports = { parse: parse, decrypt: decrypt, UUID: UUID };
