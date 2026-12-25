// KNXnet/IP tunnelling frames and the common data point types. Written
// after the KNXnet/IP specification and xknx 4.1; no code of xknx is copied.
// Routing (multicast) is not implemented.

'use strict';

var CONNECT = 0x0205;
var CONNECT_RESPONSE = 0x0206;
var STATE = 0x0207;
var STATE_RESPONSE = 0x0208;
var DISCONNECT = 0x0209;
var TUNNEL = 0x0420;
var TUNNEL_ACK = 0x0421;

function KnxError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function u16(value) {
  return [(value >> 8) & 0xff, value & 0xff];
}

function readU16(data, offset) {
  return ((data[offset] << 8) | data[offset + 1]) >>> 0;
}

/** `1/2/3` (three-level) or `1/2` (two-level) to the 16-bit group address. */
function parseGroup(text) {
  var parts = String(text).split('/').map(Number);
  if (parts.length === 3 && parts.every(function (n) { return n >= 0; })) {
    return ((parts[0] & 0x1f) << 11) | ((parts[1] & 0x7) << 8) | (parts[2] & 0xff);
  }
  if (parts.length === 2) return ((parts[0] & 0x1f) << 11) | (parts[1] & 0x7ff);
  throw KnxError('bad_request', 'a group address looks like 1/2/3');
}

function formatGroup(value) {
  return (value >> 11) + '/' + ((value >> 8) & 0x7) + '/' + (value & 0xff);
}

function header(service, bodyLength) {
  var total = 6 + bodyLength;
  return [0x06, 0x10].concat(u16(service), u16(total));
}

function hpai() {
  return [0x08, 0x01, 0, 0, 0, 0, 0, 0];
}

function connectRequest() {
  var body = hpai().concat(hpai(), [0x04, 0x04, 0x02, 0x00]);
  return new Uint8Array(header(CONNECT, body.length).concat(body));
}

function stateRequest(channel) {
  var body = [channel, 0].concat(hpai());
  return new Uint8Array(header(STATE, body.length).concat(body));
}

function disconnectRequest(channel) {
  var body = [channel, 0].concat(hpai());
  return new Uint8Array(header(DISCONNECT, body.length).concat(body));
}

/**
 * A group write or read. `data` is the DPT payload, empty for a read.
 * `short` (true for 1–6 bit DPTs like 1.001, false for 1+ byte DPTs like
 * 5.001 / 9.001) controls whether 1-byte data is packed into the APCI low 6 bits.
 */
function tunnelRequest(channel, sequence, group, data, read, short) {
  var apci = read ? 0x00 : 0x80;
  var tpdu;
  if (read || !data || data.length === 0) {
    tpdu = [0x00, apci];
  } else if ((short === true || (short === undefined && data.length === 1 && data[0] < 64)) && data.length === 1) {
    tpdu = [0x00, apci | (data[0] & 0x3f)];
  } else {
    tpdu = [0x00, apci].concat(Array.prototype.slice.call(data));
  }
  var npduLength = tpdu.length - 1;
  var cemi = [0x11, 0x00, 0xbc, 0xe0, 0x00, 0x00].concat(u16(group), [npduLength], tpdu);
  var body = [0x04, channel, sequence, 0].concat(cemi);
  return new Uint8Array(header(TUNNEL, body.length).concat(body));
}

function tunnelAck(channel, sequence) {
  return new Uint8Array(header(TUNNEL_ACK, 4).concat([0x04, channel, sequence, 0]));
}

function serviceOf(frame) {
  if (!frame || frame.length < 6 || frame[0] !== 6) return 0;
  return readU16(frame, 2);
}

/** The data endpoint from a connect response, and the channel. */
function connectResult(frame) {
  if (serviceOf(frame) !== CONNECT_RESPONSE) throw KnxError('failed', 'the gateway did not accept the tunnel');
  var status = frame[7];
  if (status !== 0) throw KnxError('refused', 'the gateway refused the tunnel, status ' + status);
  var ip = frame[10] + '.' + frame[11] + '.' + frame[12] + '.' + frame[13];
  var port = readU16(frame, 14);
  return { channel: frame[6], host: ip === '0.0.0.0' ? null : ip, port: port };
}

/**
 * A group telegram inside a tunnelling request: `{ sequence, group, read,
 * data }`. Data is the bytes after the APCI; a short write keeps its low
 * 6 bits in `data`.
 */
function telegramOf(frame) {
  if (serviceOf(frame) !== TUNNEL || frame.length < 16) return null;
  var sequence = frame[8];
  var cemi = 10;
  if (frame[cemi] !== 0x29 && frame[cemi] !== 0x11) return null;
  var extra = frame[cemi + 1];
  var start = cemi + 2 + extra;
  if (frame.length < start + 9) return null;
  var dest = readU16(frame, start + 4);
  var length = frame[start + 6];
  var tpci = frame[start + 7];
  if ((tpci & 0xfc) !== 0) return null;
  var second = frame[start + 8];
  var apci = ((tpci & 0x03) << 8) | (second & 0xc0);
  var rest = length > 1 ? frame.subarray(start + 9, Math.min(frame.length, start + 8 + length)) : new Uint8Array(0);
  var data = rest.length === 0 ? new Uint8Array([second & 0x3f]) : rest;
  return { sequence: sequence, group: dest, read: apci === 0x00, response: apci === 0x40, write: apci === 0x80, data: data };
}

function encodeDpt(dpt, value) {
  if (dpt === '1.001') return new Uint8Array([value ? 1 : 0]);
  if (dpt === '5.001') return new Uint8Array([Math.round((Number(value) * 255) / 100) & 0xff]);
  if (dpt === '9.001') {
    var scaled = Number(value) * 100;
    var exp = 0;
    var mantissa = Math.round(scaled);
    while ((mantissa > 2047 || mantissa < -2048) && exp < 15) {
      exp++;
      mantissa = Math.round(scaled / Math.pow(2, exp));
    }
    if (mantissa > 2047 || mantissa < -2048 || isNaN(mantissa)) throw KnxError('bad_request', value + ' is out of range for 9.001');
    var raw = (mantissa < 0 ? 0x8000 : 0) | (exp << 11) | (mantissa & 0x7ff);
    return new Uint8Array([(raw >> 8) & 0xff, raw & 0xff]);
  }
  throw KnxError('unsupported', 'data point type ' + dpt + ' is not supported');
}

function decodeDpt(dpt, data) {
  if (dpt === '1.001') return (data[0] & 1) === 1;
  if (dpt === '5.001') return Math.round((data[0] * 100) / 255);
  if (dpt === '9.001') {
    var raw = (data[0] << 8) | data[1];
    var mantissa = raw & 0x7ff;
    if (raw & 0x8000) mantissa -= 2048;
    return mantissa * 0.01 * Math.pow(2, (raw >> 11) & 0x0f);
  }
  throw KnxError('unsupported', 'data point type ' + dpt + ' is not supported');
}

/** Lines `group,name,dpt`. `dpt` is 1.001, 5.001 or 9.001. */
function parseTable(text) {
  var rows = [];
  var lines = String(text || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line === '' || line.charAt(0) === '#') continue;
    var parts = line.split(',');
    var dpt = (parts[2] || '1.001').trim();
    rows.push({
      group: (parts[0] || '').trim(),
      address: parseGroup((parts[0] || '').trim()),
      name: (parts[1] || '').trim() || (parts[0] || '').trim(),
      dpt: dpt,
      writable: (parts[3] || '').trim() !== 'ro',
    });
  }
  return rows;
}

module.exports = {
  KnxError: KnxError,
  CONNECT: CONNECT,
  CONNECT_RESPONSE: CONNECT_RESPONSE,
  STATE: STATE,
  STATE_RESPONSE: STATE_RESPONSE,
  TUNNEL: TUNNEL,
  TUNNEL_ACK: TUNNEL_ACK,
  parseGroup: parseGroup,
  formatGroup: formatGroup,
  connectRequest: connectRequest,
  stateRequest: stateRequest,
  disconnectRequest: disconnectRequest,
  tunnelRequest: tunnelRequest,
  tunnelAck: tunnelAck,
  serviceOf: serviceOf,
  connectResult: connectResult,
  telegramOf: telegramOf,
  encodeDpt: encodeDpt,
  decodeDpt: decodeDpt,
  parseTable: parseTable,
};
