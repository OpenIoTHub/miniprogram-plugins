// A ZCL frame: frame control, an optional manufacturer code, the transaction
// sequence and the command. On/Off is cluster-specific. Attribute reports
// are the profile-wide command 0x0A. Written from the ZCL specification.
// No client library is copied.

'use strict';

var ON_OFF = 0x0006;
var LEVEL = 0x0008;
var COLOR = 0x0300;
var TEMPERATURE = 0x0402;
var HUMIDITY = 0x0405;
var OCCUPANCY = 0x0406;
var ZONE = 0x0500;
var POWER = 0x0b04;
var OFF = 0x00;
var ON = 0x01;
var TOGGLE = 0x02;
var READ = 0x00;
var READ_RESPONSE = 0x01;
var REPORT = 0x0a;

function encode(command, payload, sequence, control) {
  var body = payload && payload.length ? payload : new Uint8Array(0);
  var out = new Uint8Array(3 + body.length);
  out[0] = control === undefined ? 0x01 : control & 0xff;
  out[1] = (sequence || 0) & 0xff;
  out[2] = command & 0xff;
  if (body.length) out.set(body, 3);
  return out;
}

function onOff(command, sequence) {
  return encode(command, null, sequence, 0x01);
}

/** Profile-wide Read Attributes. `attributes` is a list of ids. */
function read(attributes, sequence) {
  var ids = attributes || [];
  var body = new Uint8Array(ids.length * 2);
  for (var i = 0; i < ids.length; i++) {
    body[i * 2] = ids[i] & 0xff;
    body[i * 2 + 1] = (ids[i] >> 8) & 0xff;
  }
  return encode(READ, body, sequence, 0x00);
}

/** Move to Level with On/Off. `level` is 0–254. Transition is zero. */
function moveToLevel(level, sequence) {
  return encode(0x04, new Uint8Array([level & 0xff, 0, 0]), sequence, 0x01);
}

/** Move to Hue and Saturation. Hue and saturation are 0–254. */
function moveToHueSat(hue, saturation, sequence) {
  return encode(0x06, new Uint8Array([hue & 0xff, saturation & 0xff, 0, 0]), sequence, 0x01);
}

function take(payload, index, type) {
  var size = type === 0x21 || type === 0x29 || type === 0x19 ? 2 : type === 0x10 || type === 0x18 || type === 0x20 ? 1 : 0;
  if (!size || index + size > payload.length) return null;
  var value = payload[index];
  if (size === 2) value |= payload[index + 1] << 8;
  if (type === 0x29 && value > 32767) value -= 65536;
  return { value: value, next: index + size };
}

function records(payload, statusByte) {
  var out = [];
  var i = 0;
  while (i + 2 <= payload.length) {
    var id = payload[i] | (payload[i + 1] << 8);
    i += 2;
    if (statusByte) {
      if (i >= payload.length) break;
      var status = payload[i++];
      if (status !== 0) continue;
    }
    if (i >= payload.length) break;
    var type = payload[i++];
    var readValue = take(payload, i, type);
    if (!readValue) break;
    i = readValue.next;
    out.push({ id: id, type: type, value: readValue.value });
  }
  return out;
}

/** `{ control, manufacturer, sequence, command, payload, clusterSpecific, fromServer }`. */
function decode(bytes) {
  if (!bytes || bytes.length < 3) return null;
  var control = bytes[0];
  var at = 1;
  var manufacturer = null;
  if (control & 0x04) {
    if (bytes.length < 5) return null;
    manufacturer = bytes[1] | (bytes[2] << 8);
    at = 3;
  }
  if (bytes.length < at + 2) return null;
  return {
    control: control,
    manufacturer: manufacturer,
    sequence: bytes[at],
    command: bytes[at + 1],
    payload: bytes.subarray(at + 2),
    clusterSpecific: (control & 0x03) === 1,
    fromServer: (control & 0x08) !== 0,
  };
}

/**
 * Attribute reports. Each item is `{ id, type, value }`. bool and uint8 stay
 * a byte, uint16 and int16 are numbers. Anything else stops the list.
 */
function reports(frame) {
  if (!frame || frame.clusterSpecific || frame.command !== REPORT) return [];
  return records(frame.payload, false);
}

/** Read Attributes Response records. A non-zero status is skipped. */
function readResponse(frame) {
  if (!frame || frame.clusterSpecific || frame.command !== READ_RESPONSE) return [];
  return records(frame.payload, true);
}

module.exports = {
  ON_OFF: ON_OFF,
  LEVEL: LEVEL,
  COLOR: COLOR,
  TEMPERATURE: TEMPERATURE,
  HUMIDITY: HUMIDITY,
  OCCUPANCY: OCCUPANCY,
  ZONE: ZONE,
  POWER: POWER,
  OFF: OFF,
  ON: ON,
  TOGGLE: TOGGLE,
  READ: READ,
  READ_RESPONSE: READ_RESPONSE,
  REPORT: REPORT,
  encode: encode,
  onOff: onOff,
  read: read,
  moveToLevel: moveToLevel,
  moveToHueSat: moveToHueSat,
  decode: decode,
  reports: reports,
  readResponse: readResponse,
};
