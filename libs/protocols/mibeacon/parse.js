// Unencrypted Xiaomi MiBeacon objects (service UUID 0xfe95), after the
// public frame layout used by Home Assistant's xiaomi_ble. Encrypted
// objects need a bind key and are reported as `encrypted` without values.
// No upstream code is copied.

'use strict';

var ad = require('../ble-adv/ad.js');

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

/** Null when the advertisement is not a MiBeacon. */
function parse(data) {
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
    return {
      product: product,
      encrypted: encrypted,
      measurements: encrypted ? [] : objectsFrom(service.data.subarray(offset)),
    };
  }
  return null;
}

module.exports = { parse: parse, UUID: UUID };
