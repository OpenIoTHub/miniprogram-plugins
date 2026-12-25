// SwitchBot service data of UUID cba20d00-224d-11e6-9fb8-0002a5d5c51b.
// Meter temperature and humidity, and Bot commands. A password is four
// letters or digits. The protected command is 0x57 0x11, the CRC-32 of the
// password (big-endian), and the action when it is not a press. CRC-32 of
// "testpassword" is 0x9dcb7360. No code of PySwitchbot is copied.

'use strict';

var ad = require('../ble-adv/ad.js');

var UUID = [0x00, 0x0d, 0xa2, 0xcb, 0x4d, 0x22, 0xe6, 0x11, 0x9f, 0xb8, 0x00, 0x02, 0xa5, 0xd5, 0xc5, 0x1b];
var PRESS = new Uint8Array([0x57, 0x01, 0x00]);

/** CRC-32 (ISO-HDLC) of a text. */
function crc32(text) {
  var crc = 0xffffffff;
  var value = String(text);
  for (var i = 0; i < value.length; i++) {
    crc ^= value.charCodeAt(i);
    for (var bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A Bot action. `password` empty keeps the plaintext `57 01 action`.
 * A press (`action` 0) with a password is `57 11` and the checksum.
 * Any other action appends that byte after the checksum.
 */
function command(action, password) {
  var code = action & 0xff;
  if (password === undefined || password === null || password === '') {
    return new Uint8Array([0x57, 0x01, code]);
  }
  if (!/^[A-Za-z0-9]{4}$/.test(password)) {
    throw new Error('the SwitchBot password is 4 letters or digits');
  }
  var sum = crc32(password);
  var out = [0x57, 0x11, (sum >>> 24) & 0xff, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff];
  if (code !== 0) out.push(code);
  return new Uint8Array(out);
}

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

function parseBody(body) {
  if (!body || body.length < 3) return null;
  var kind = body[0] & 0x7f;
  var battery = body[2] & 0x7f;
  if (kind === 0x63 && body.length >= 4) {
    return { kind: 'curtain', battery: battery, position: body[3] & 0x7f };
  }
  if (kind === 0x54 || kind === 0x69 || kind === 0x77) {
    if (body.length < 6) return null;
    // Bit 7 of byte 4 is 1 for positive temperatures and 0 for negative (SwitchBot BLE spec).
    var positive = (body[4] & 0x80) !== 0;
    var temperature = (body[4] & 0x7f) + (body[3] & 0x0f) / 10;
    return {
      kind: 'meter',
      battery: battery,
      temperature: positive ? temperature : -temperature,
      humidity: body[5] & 0x7f,
    };
  }
  return { kind: kind === 0x48 ? 'bot' : 'other', battery: battery };
}

/** `{ kind, battery, temperature, humidity }` or null. */
function parse(data) {
  var services16 = ad.serviceData16(data);
  for (var j = 0; j < services16.length; j++) {
    if (services16[j].uuid !== 0xfd3d && services16[j].uuid !== 0x0d00) continue;
    var parsed16 = parseBody(services16[j].data);
    if (parsed16) return parsed16;
  }
  var services = ad.serviceData128(data);
  for (var i = 0; i < services.length; i++) {
    if (!sameUuid(services[i].uuid)) continue;
    var parsed128 = parseBody(services[i].data);
    if (parsed128) return parsed128;
  }
  return null;
}

module.exports = {
  parse: parse,
  PRESS: PRESS,
  command: command,
  crc32: crc32,
  positionCommand: positionCommand,
  WRITE_UUID: WRITE_UUID,
};
