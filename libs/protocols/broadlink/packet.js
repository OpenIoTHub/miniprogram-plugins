// The Broadlink local protocol (after broadlink-async 1.4.1): UDP port 80.
// Discovery is a 0x30-byte hello sent to the broadcast address; a device
// answers with its type, MAC, name and lock flag. Commands are frames with a
// 0x38-byte header and a payload encrypted with AES-128-CBC: first with the
// protocol's initial key to authenticate (0x65), then with the session key
// and id the device answered. Checksums are the byte sum plus 0xBEAF, low
// 16 bits, little endian.

'use strict';

var bytes = require('../../bytes/bytes.js');
var aes = require('../../crypto/aes.js');

var PORT = 80;
var INITIAL_KEY = bytes.fromHex('097628343fe99e23765c1513accf8b02');
var IV = bytes.fromHex('562e17996d093d28ddb3ba695a2e6f58');
var MAGIC = bytes.fromHex('5aa5aa555aa5aa55');

var ERRORS = {
  '-1': 'Authentication failed',
  '-2': 'You have been logged out',
  '-3': 'The device is offline',
  '-4': 'Command not supported',
  '-5': 'The device storage is full',
  '-6': 'Structure is abnormal',
  '-7': 'Control key is expired',
  '-8': 'Send error',
  '-9': 'Write error',
  '-10': 'Read error',
  '-11': 'SSID could not be found in AP configuration'
};

/** The codes after which a new authentication is worth one more try. */
var REAUTH = [-2, -7, -4012];

function BroadlinkError(code, message, deviceCode) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (deviceCode !== undefined) error.deviceCode = deviceCode;
  return error;
}

function checksum(data, from, to) {
  var sum = 0xbeaf;
  for (var i = from || 0; i < (to === undefined ? data.length : to); i++) sum += data[i];
  return sum & 0xffff;
}

function setUint16(target, offset, value) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >> 8) & 0xff;
}

function getUint16(data, offset) {
  return data[offset] | (data[offset + 1] << 8);
}

function getInt16(data, offset) {
  var value = getUint16(data, offset);
  return value & 0x8000 ? value - 0x10000 : value;
}

/** `aa:bb:…` as 6 bytes, or a 6-byte array as it is. */
function macBytes(mac) {
  if (mac instanceof Uint8Array) return mac;
  var hex = String(mac || '').replace(/[:.\-]/g, '');
  var value = /^[0-9a-fA-F]{12}$/.test(hex) ? bytes.fromHex(hex) : null;
  if (!value) throw BroadlinkError('bad_request', 'a MAC has 6 bytes');
  return value;
}

/** The MAC in lower case without separators. */
function macText(mac) {
  return bytes.toHex(macBytes(mac)).toLowerCase();
}

/**
 * The hello: `options.date` (a Date, now by default; read in UTC with an
 * offset of 0), `options.host` and `options.port` (the address answers go to;
 * 0.0.0.0:0 lets the device answer the sender).
 */
function hello(options) {
  var settings = options || {};
  var date = settings.date || new Date();
  var packet = new Uint8Array(0x30);
  setUint16(packet, 0x0c, date.getUTCFullYear());
  packet[0x0e] = date.getUTCMinutes();
  packet[0x0f] = date.getUTCHours();
  packet[0x10] = date.getUTCFullYear() % 100;
  packet[0x11] = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  packet[0x12] = date.getUTCDate();
  packet[0x13] = date.getUTCMonth() + 1;
  var parts = String(settings.host || '0.0.0.0').split('.');
  for (var i = 0; i < 4; i++) packet[0x18 + i] = Number(parts[3 - i]) & 0xff;
  setUint16(packet, 0x1c, settings.port || 0);
  packet[0x26] = 6;
  setUint16(packet, 0x20, checksum(packet));
  return packet;
}

/** A hello answer: `{ devtype, mac, name, locked, host, port }`, or null. */
function parseHello(data, host, port) {
  var answer = bytes.of(data);
  if (answer.length < 0x80) return null;
  var mac = new Uint8Array(6);
  for (var i = 0; i < 6; i++) mac[i] = answer[0x3f - i];
  var end = 0x40;
  while (end < answer.length && answer[end] !== 0) end++;
  var name = bytes.decodeText(answer.subarray(0x40, end));
  return {
    devtype: getUint16(answer, 0x34),
    mac: bytes.toHex(mac).toLowerCase(),
    name: name,
    locked: answer[0x7f] !== 0,
    host: host,
    port: port || PORT
  };
}

/** A session: the key and id a frame is encrypted and addressed with. */
function Session(devtype, mac) {
  this.devtype = devtype;
  this.mac = macBytes(mac);
  this.key = INITIAL_KEY;
  this.id = 0;
  this.count = Math.floor(Math.random() * 0x8000);
}

Session.prototype.reset = function () {
  this.key = INITIAL_KEY;
  this.id = 0;
};

Session.prototype.encrypt = function (data) {
  return aes.cbc.encrypt(this.key, IV, data, { padding: false });
};

Session.prototype.decrypt = function (data) {
  var whole = data.length - (data.length % 16);
  return aes.cbc.decrypt(this.key, IV, data.subarray(0, whole), { padding: false });
};

/** A frame of `packetType` around `payload`; resolves `{ packet, count }`. */
Session.prototype.frame = function (packetType, payload) {
  this.count = ((this.count + 1) | 0x8000) & 0xffff;
  var plain = bytes.of(payload);
  var header = new Uint8Array(0x38);
  header.set(MAGIC, 0);
  setUint16(header, 0x24, this.devtype);
  setUint16(header, 0x26, packetType);
  setUint16(header, 0x28, this.count);
  for (var i = 0; i < 6; i++) header[0x2a + i] = this.mac[5 - i];
  header[0x30] = this.id & 0xff;
  header[0x31] = (this.id >>> 8) & 0xff;
  header[0x32] = (this.id >>> 16) & 0xff;
  header[0x33] = (this.id >>> 24) & 0xff;
  setUint16(header, 0x34, checksum(plain));
  var padded = new Uint8Array(plain.length + ((16 - (plain.length % 16)) % 16));
  padded.set(plain, 0);
  var packet = bytes.concat(header, this.encrypt(padded));
  setUint16(packet, 0x20, checksum(packet));
  return { packet: packet, count: this.count };
};

/** The payload of the authentication request (packet type 0x65). */
function authPayload() {
  var payload = new Uint8Array(0x50);
  for (var i = 0x04; i < 0x14; i++) payload[i] = 0x31;
  payload[0x1e] = 1;
  payload[0x2d] = 1;
  payload.set(bytes.fromText('Test 1'), 0x30);
  return payload;
}

/**
 * Checks an answer frame: `{ count, error, encrypted }` (error is the
 * device's code, 0 when none; encrypted is the payload as received), or null
 * when it is not a valid frame.
 */
function parseFrame(data) {
  var answer = bytes.of(data);
  if (answer.length < 0x30) return null;
  if (getUint16(answer, 0x20) !== ((checksum(answer) - answer[0x20] - answer[0x21]) & 0xffff)) return null;
  return {
    count: getUint16(answer, 0x28),
    error: answer.length >= 0x24 ? getInt16(answer, 0x22) : 0,
    encrypted: answer.subarray(0x38)
  };
}

/** The error for a device code. */
function deviceError(code) {
  var message = ERRORS[String(code)] || 'The device answered error ' + code;
  var kind = code === -1 || code === -2 || code === -7 ? 'auth' : code === -4 ? 'unsupported' : 'device';
  return BroadlinkError(kind, message, code);
}

module.exports = {
  PORT: PORT,
  INITIAL_KEY: INITIAL_KEY,
  IV: IV,
  ERRORS: ERRORS,
  REAUTH: REAUTH,
  BroadlinkError: BroadlinkError,
  checksum: checksum,
  getUint16: getUint16,
  getInt16: getInt16,
  macBytes: macBytes,
  macText: macText,
  hello: hello,
  parseHello: parseHello,
  Session: Session,
  authPayload: authPayload,
  parseFrame: parseFrame,
  deviceError: deviceError
};
