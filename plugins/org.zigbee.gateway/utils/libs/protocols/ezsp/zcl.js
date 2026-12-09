// A ZCL frame: frame control, an optional manufacturer code, the transaction
// sequence and the command. On/Off is cluster-specific. Attribute reports
// are the profile-wide command 0x0A. Written from the ZCL specification.
// No client library is copied.

'use strict';

var ON_OFF = 0x0006;
var OFF = 0x00;
var ON = 0x01;
var TOGGLE = 0x02;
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
  var payload = frame.payload;
  var out = [];
  var i = 0;
  while (i + 3 <= payload.length) {
    var id = payload[i] | (payload[i + 1] << 8);
    var type = payload[i + 2];
    i += 3;
    var value;
    if (type === 0x10 || type === 0x20) {
      if (i >= payload.length) break;
      value = payload[i];
      i += 1;
    } else if (type === 0x21 || type === 0x29) {
      if (i + 1 >= payload.length) break;
      value = payload[i] | (payload[i + 1] << 8);
      if (type === 0x29 && value > 32767) value -= 65536;
      i += 2;
    } else break;
    out.push({ id: id, type: type, value: value });
  }
  return out;
}

module.exports = {
  ON_OFF: ON_OFF,
  OFF: OFF,
  ON: ON,
  TOGGLE: TOGGLE,
  REPORT: REPORT,
  encode: encode,
  onOff: onOff,
  decode: decode,
  reports: reports,
};
