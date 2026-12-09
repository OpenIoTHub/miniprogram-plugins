// The Midea local protocol (after midea-local 15.4.0).
//
// Discovery: a fixed 72-byte packet to UDP 6445 and 20086 (broadcast); a
// device answers with a 5a5a packet (protocol 2) or the same inside an 8370
// frame (protocol 3) whose encrypted part names its TCP port, serial number,
// model, Wi-Fi name (with the appliance type) and MAC.
//
// Control is TCP (port 6444). Every message is a 5a5a packet: a 40-byte
// header with the device id and the time, the AA frame encrypted with
// AES-128-ECB under a fixed key, and md5(packet + salt). Protocol 3 devices
// first need a handshake with the token and key of the appliance (from the
// Midea cloud; here typed in by the user) and then wrap every packet in an
// 8370 frame: AES-256-CBC under the session key, signed with SHA-256.
//
// The AA frame: 0xAA, length, appliance type, zeros, protocol version,
// message type, the body and a checksum. Appliance bodies end with a
// message id and a CRC-8 (Dallas/Maxim).

'use strict';

var bytes = require('../../bytes/bytes.js');
var aes = require('../../crypto/aes.js');
var hash = require('../../crypto/hash.js');

var DISCOVERY_PORTS = [6445, 20086];
var TCP_PORT = 6444;
var KEY = bytes.fromHex('6a92ef406bad2f0359baad994171ea6d');
var SALT = bytes.fromText('xhdiwjnchekd4d512chdjx5d8e4c394D2D7S');
var ZERO_IV = new Uint8Array(16);
var BROADCAST =
  '5a5a011148009200000000000000000000000000000000000000000000000000000000000000000000' +
  '7f75bd6b3e4f8b762e849c6e578d6590036e9d4342a50f1f569eb8ec918e92e5';

var MESSAGE = { set: 0x02, query: 0x03, notify1: 0x04, notify2: 0x05, exception: 0x06, queryAppliance: 0xa0 };

function MideaError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function encrypt(data) {
  return aes.ecb.encrypt(KEY, bytes.of(data));
}

/** The plain bytes, or null when the padding is wrong. */
function decrypt(data) {
  try {
    return aes.ecb.decrypt(KEY, bytes.of(data));
  } catch (error) {
    return null;
  }
}

function sign(data) {
  return hash.md5(bytes.concat(bytes.of(data), SALT));
}

// --------------------------------------------------------------- discovery

function broadcastPayload() {
  return bytes.fromHex(BROADCAST);
}

function readUintLE(data, offset, length) {
  var value = 0;
  for (var i = length - 1; i >= 0; i--) value = value * 256 + data[offset + i];
  return value;
}

/** The device id (a number below 2^48) as a decimal text, the way the Midea app shows it. */
function idText(data, offset) {
  return String(readUintLE(data, offset, 6));
}

function ascii(data) {
  var text = '';
  for (var i = 0; i < data.length; i++) text += String.fromCharCode(data[i]);
  return text;
}

/**
 * A discovery answer: `{ deviceId, protocol, host, port (TCP), type (hex,
 * 'ac' or 'a1' …), model, sn, ssid, mac, subtype }`, or null.
 */
function parseDiscovery(data, host) {
  var message = bytes.of(data);
  if (message.length < 104) return null;
  var protocol;
  if (message[0] === 0x5a && message[1] === 0x5a) protocol = 2;
  else if (message[0] === 0x83 && message[1] === 0x70 && message[8] === 0x5a && message[9] === 0x5a) {
    protocol = 3;
    message = message.subarray(8, message.length - 16);
  } else return null;
  var reply = decrypt(message.subarray(40, message.length - 16));
  if (!reply || reply.length <= 41 || reply[40] + 41 > reply.length) return null;
  var ssidLength = reply[40];
  var ssid = ascii(reply.subarray(41, 41 + ssidLength));
  var parts = ssid.split('_');
  if (parts.length < 2 || !/^[0-9a-fA-F]{2}$/.test(parts[1])) return null;
  var sn = ascii(reply.subarray(8, 40));
  var mac = null;
  if (reply.length >= 63 + ssidLength + 6) mac = bytes.toHex(reply.subarray(63 + ssidLength, 69 + ssidLength)).toLowerCase();
  else if (sn.length === 32) mac = sn.slice(16, 28).toLowerCase();
  if (mac && !/^[0-9a-f]{12}$/.test(mac)) mac = null;
  return {
    deviceId: idText(message, 20),
    protocol: protocol,
    host: host,
    port: readUintLE(reply, 4, 4) || TCP_PORT,
    type: parts[1].toLowerCase(),
    model: ascii(reply.subarray(17, 25)),
    sn: sn,
    ssid: ssid,
    mac: mac,
    subtype: reply.length > 57 + ssidLength + 1 ? reply[57 + ssidLength] | (reply[58 + ssidLength] << 8) : 0
  };
}

// --------------------------------------------------------------- 5a5a packets

function timeBytes(date) {
  var d = date || new Date();
  function two(n) {
    return (n < 10 ? '0' : '') + n;
  }
  var text =
    d.getUTCFullYear() +
    two(d.getUTCMonth() + 1) +
    two(d.getUTCDate()) +
    two(d.getUTCHours()) +
    two(d.getUTCMinutes()) +
    two(d.getUTCSeconds()) +
    two(Math.floor(d.getUTCMilliseconds() / 10));
  var out = new Uint8Array(8);
  for (var i = 0; i < 8; i++) out[7 - i] = parseInt(text.substr(i * 2, 2), 10);
  return out;
}

/** The device id (decimal text or number) as 8 bytes, little endian. */
function idBytes(deviceId) {
  var value = Number(deviceId);
  if (!(value >= 0) || value >= 281474976710656 || value % 1 !== 0) throw MideaError('bad_request', 'a Midea device id is a whole number below 2^48');
  var out = new Uint8Array(8);
  for (var i = 0; i < 6; i++) {
    out[i] = value % 256;
    value = Math.floor(value / 256);
  }
  return out;
}

/** A 5a5a packet around an AA frame, or a heartbeat when `frame` is null. */
function packet(deviceId, frame, date) {
  var header = new Uint8Array(40);
  header[0] = 0x5a;
  header[1] = 0x5a;
  header[2] = 0x01;
  header[3] = 0x11;
  header[6] = 0x20;
  header.set(timeBytes(date), 12);
  header.set(idBytes(deviceId), 20);
  var body;
  if (frame) body = encrypt(frame);
  else {
    header[3] = 0x10;
    header[6] = 0x7b;
    body = new Uint8Array(0);
  }
  var whole = bytes.concat(header, body);
  var length = whole.length + 16;
  whole[4] = length & 0xff;
  whole[5] = (length >> 8) & 0xff;
  return bytes.concat(whole, sign(whole));
}

/** Splits a protocol 2 stream: `{ packets, rest }`. */
function splitPackets(buffer) {
  var packets = [];
  var data = buffer;
  while (data.length >= 6) {
    var length = data[4] | (data[5] << 8);
    if (length < 56) throw MideaError('protocol', 'a packet is shorter than its header');
    if (data.length < length) break;
    packets.push(data.subarray(0, length));
    data = data.subarray(length);
  }
  return { packets: packets, rest: data };
}

/** The AA frame inside a 5a5a packet, or null for a heartbeat or what does not decrypt. */
function frameOf(message) {
  if (message.length <= 56) return null;
  var type = message[2] | (message[3] << 8);
  if (type === 0x1001 || type === 0x0001) return null;
  var payloadLength = (message[4] | (message[5] << 8)) - 56;
  if (payloadLength % 16 !== 0) return null;
  var plain = decrypt(message.subarray(40, message.length - 16));
  return plain && plain.length > 10 && plain[0] === 0xaa ? plain : null;
}

// --------------------------------------------------------------- 8370 (protocol 3)

/** The state of one protocol 3 connection. */
function Session3() {
  this.tcpKey = null;
  this.requestCount = 0;
}

/** An 8370 frame: type 0 (handshake) as it is, type 6 encrypted. */
Session3.prototype.encode = function (data, type) {
  var body = bytes.of(data);
  var size = body.length;
  var padding = 0;
  var encrypted = type === 3 || type === 6;
  if (encrypted && (size + 2) % 16 !== 0) {
    padding = 16 - ((size + 2) & 0xf);
    size += padding + 32;
    body = bytes.concat(body, bytes.random(padding));
  } else if (encrypted) {
    size += 32;
  }
  var header = new Uint8Array([0x83, 0x70, (size >> 8) & 0xff, size & 0xff, 0x20, (padding << 4) | type]);
  var counted = bytes.concat(new Uint8Array([(this.requestCount >> 8) & 0xff, this.requestCount & 0xff]), body);
  this.requestCount = (this.requestCount + 1) & 0xffff;
  if (!encrypted) return bytes.concat(header, counted);
  var signature = hash.sha256(bytes.concat(header, counted));
  return bytes.concat(header, aes.cbc.encrypt(this.tcpKey, ZERO_IV, counted, { padding: false }), signature);
};

/** Splits and opens an 8370 stream: `{ messages, rest }`; `ERROR` arrives as the text. */
Session3.prototype.decode = function (buffer) {
  var messages = [];
  var data = buffer;
  while (data.length >= 6) {
    if (data[0] !== 0x83 || data[1] !== 0x70) throw MideaError('protocol', 'not an 8370 frame');
    var size = ((data[2] << 8) | data[3]) + 8;
    if (data.length < size) break;
    var frame = data.subarray(0, size);
    data = data.subarray(size);
    if (frame[4] !== 0x20) throw MideaError('protocol', 'an 8370 frame without its fourth byte');
    var padding = frame[5] >> 4;
    var type = frame[5] & 0xf;
    var body = frame.subarray(6);
    if (type === 3 || type === 6) {
      var signature = body.subarray(body.length - 32);
      var plain = aes.cbc.decrypt(this.tcpKey, ZERO_IV, body.subarray(0, body.length - 32), { padding: false });
      if (!bytes.equal(hash.sha256(bytes.concat(frame.subarray(0, 6), plain)), signature)) {
        throw MideaError('protocol', 'the signature of an 8370 frame does not match');
      }
      body = padding ? plain.subarray(0, plain.length - padding) : plain;
    }
    messages.push(body.subarray(2));
  }
  return { messages: messages, rest: data };
};

/** The handshake request for a token (64 bytes, hex). */
Session3.prototype.handshake = function (token) {
  var value = bytes.fromHex(token || '');
  if (!value || value.length !== 64) throw MideaError('bad_request', 'the token is 128 hexadecimal digits');
  this.requestCount = 0;
  return this.encode(value, 0);
};

/** Takes the 64 bytes after the 8-byte answer header and the key (32 bytes, hex); sets the session key. */
Session3.prototype.accept = function (response, key) {
  var k = bytes.fromHex(key || '');
  if (!k || k.length !== 32) throw MideaError('bad_request', 'the key is 64 hexadecimal digits');
  if (response.length !== 64) throw MideaError('auth', 'the handshake answer has the wrong length');
  var plain = aes.cbc.decrypt(k, ZERO_IV, response.subarray(0, 32), { padding: false });
  if (!bytes.equal(hash.sha256(plain), response.subarray(32, 64))) throw MideaError('auth', 'the token or the key is wrong');
  var tcpKey = new Uint8Array(32);
  for (var i = 0; i < 32; i++) tcpKey[i] = plain[i] ^ k[i];
  this.tcpKey = tcpKey;
  this.requestCount = 0;
  return tcpKey;
};

// --------------------------------------------------------------- AA frames

var CRC8_TABLE = (function () {
  var table = new Uint8Array(256);
  for (var i = 0; i < 256; i++) {
    var crc = i;
    for (var bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >> 1) ^ 0x8c : crc >> 1;
    table[i] = crc;
  }
  return table;
})();

function crc8(data) {
  var crc = 0;
  for (var i = 0; i < data.length; i++) crc = CRC8_TABLE[crc ^ data[i]];
  return crc;
}

/** An AA frame: `type` the appliance (0xac …), `version` its protocol version, `messageType`, `body`. */
function frame(type, version, messageType, body) {
  var content = bytes.of(body);
  var header = new Uint8Array([0xaa, Math.min(10 + content.length, 0xff), type, 0, 0, 0, 0, 0, version || 0, messageType]);
  var stream = bytes.concat(header, content);
  var sum = 0;
  for (var i = 1; i < stream.length; i++) sum += stream[i];
  return bytes.concat(stream, new Uint8Array([(~sum + 1) & 0xff]));
}

/** `{ type, version, messageType, body }` of an AA frame. */
function parseFrame(data) {
  if (data.length < 11 || data[0] !== 0xaa) return null;
  return { type: data[2], version: data[8], messageType: data[9], body: data.subarray(10, data.length - 1) };
}

/** An appliance body: the body type, the fields, the message id and the CRC-8. */
function applianceBody(bodyType, fields, messageId) {
  var body = bytes.concat(new Uint8Array([bodyType]), bytes.of(fields), new Uint8Array([messageId]));
  return bytes.concat(body, new Uint8Array([crc8(body)]));
}

module.exports = {
  DISCOVERY_PORTS: DISCOVERY_PORTS,
  TCP_PORT: TCP_PORT,
  MESSAGE: MESSAGE,
  MideaError: MideaError,
  encrypt: encrypt,
  decrypt: decrypt,
  sign: sign,
  broadcastPayload: broadcastPayload,
  parseDiscovery: parseDiscovery,
  idBytes: idBytes,
  timeBytes: timeBytes,
  packet: packet,
  splitPackets: splitPackets,
  frameOf: frameOf,
  Session3: Session3,
  crc8: crc8,
  frame: frame,
  parseFrame: parseFrame,
  applianceBody: applianceBody
};
