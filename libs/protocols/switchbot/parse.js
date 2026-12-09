// SwitchBot service data of UUID cba20d00-224d-11e6-9fb8-0002a5d5c51b.
// Meter temperature and humidity, and the Bot's plaintext press command.
// No code of PySwitchbot is copied.

'use strict';

var ad = require('../ble-adv/ad.js');

var UUID = [0x00, 0x0d, 0xa2, 0xcb, 0x4d, 0x22, 0xe6, 0x11, 0x9f, 0xb8, 0x00, 0x02, 0xa5, 0xd5, 0xc5, 0x1b];
var PRESS = new Uint8Array([0x57, 0x01, 0x00]);

/** A curtain position from 0 (open) to 100 (closed), as the plaintext command. */
function positionCommand(position) {
  var value = Math.round(position);
  if (value < 0) value = 0;
  if (value > 100) value = 100;
  return new Uint8Array([0x57, 0x0f, 0x45, 0x01, 0x05, 0xff, value]);
}
var WRITE_UUID = 'cba20002-224d-11e6-9fb8-0002a5d5c51b';

function sameUuid(bytes) {
  if (bytes.length < 16) return false;
  for (var i = 0; i < 16; i++) if (bytes[i] !== UUID[i]) return false;
  return true;
}

/** `{ kind, battery, temperature, humidity }` or null. */
function parse(data) {
  var services = ad.serviceData128(data);
  for (var i = 0; i < services.length; i++) {
    if (!sameUuid(services[i].uuid) || services[i].data.length < 6) continue;
    var body = services[i].data;
    var kind = body[0] & 0x7f;
    var battery = body[2] & 0x7f;
    if (kind === 0x63 && body.length >= 4) {
      return { kind: 'curtain', battery: battery, position: body[3] & 0x7f };
    }
    if (kind !== 0x54 && kind !== 0x69 && kind !== 0x77) {
      return { kind: kind === 0x48 ? 'bot' : 'other', battery: battery };
    }
    var sign = body[4] & 0x80;
    var temperature = (body[4] & 0x7f) + (body[3] & 0x0f) / 10;
    return {
      kind: 'meter',
      battery: battery,
      temperature: sign ? -temperature : temperature,
      humidity: body[5] & 0x7f,
    };
  }
  return null;
}

module.exports = { parse: parse, PRESS: PRESS, positionCommand: positionCommand, WRITE_UUID: WRITE_UUID };
