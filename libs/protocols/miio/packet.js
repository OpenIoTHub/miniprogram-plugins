// miIO packets. Every packet starts with a 32-byte header, big-endian:
//
//   0  u16  magic 0x2131
//   2  u16  length of the whole packet, header included
//   4  u32  0 (0xffffffff in the hello)
//   8  u32  device id
//  12  u32  stamp: seconds the device counts from its start
//  16  16   checksum: MD5(header[0..16] ‖ token ‖ data)
//
// followed by the data, AES-128-CBC with PKCS#7 padding under
// key = MD5(token) and iv = MD5(key ‖ token). The hello is the header alone,
// every byte after the length 0xff; the device answers it with its id and
// stamp (and, before it was set up in the Mi Home app, its token in the
// checksum field).

'use strict';

var bytes = require('../../bytes/bytes.js');
var hash = require('../../crypto/hash.js');
var aes = require('../../crypto/aes.js');
var MiioError = require('./errors.js').MiioError;

var MAGIC = 0x2131;
var HEADER = 32;
var PORT = 54321;
var MAX_PACKET = 65535;

/** The token as 16 bytes: 32 hex digits (spaces and colons ignored) or 16 bytes. */
function tokenBytes(token) {
  if (token instanceof Uint8Array && token.length === 16) return token;
  if (typeof token === 'string') {
    var text = token.replace(/[\s:]/g, '');
    if (/^[0-9a-fA-F]{32}$/.test(text)) return bytes.fromHex(text.toLowerCase());
  }
  throw MiioError('bad_token', 'a token is 32 hexadecimal digits');
}

/** Whether `token` is a usable token: 32 hex digits, not all 0 and not all f. */
function isToken(token) {
  try {
    var value = bytes.toHex(tokenBytes(token));
    return value !== '00000000000000000000000000000000' && value !== 'ffffffffffffffffffffffffffffffff';
  } catch (error) {
    return false;
  }
}

/** `{ token, key, iv }` of a token, for encode() and decode(). */
function keys(token) {
  var value = tokenBytes(token);
  var key = hash.md5(value);
  return { token: value, key: key, iv: hash.md5(bytes.concat(key, value)) };
}

/** The 32 bytes of the hello. */
function hello() {
  var out = new Uint8Array(HEADER);
  for (var i = 4; i < HEADER; i++) out[i] = 0xff;
  bytes.setUint16(out, 0, MAGIC);
  bytes.setUint16(out, 2, HEADER);
  return out;
}

/**
 * The header of a packet: `{ length, unknown, deviceId, stamp, checksum }`
 * (`checksum` is 16 bytes), or null when `packet` is not a miIO packet.
 */
function parseHeader(packet) {
  var data = bytes.of(packet);
  if (data.length < HEADER || bytes.getUint16(data, 0) !== MAGIC) return null;
  var length = bytes.getUint16(data, 2);
  if (length < HEADER || length > data.length) return null;
  return {
    length: length,
    unknown: bytes.getUint32(data, 4),
    deviceId: bytes.getUint32(data, 8),
    stamp: bytes.getUint32(data, 12),
    checksum: data.slice(16, 32),
  };
}

/**
 * What a hello answer says: `{ deviceId, stamp, token }`, `token` being the
 * 32 hex digits a device that is not set up yet gives away, or null. Null
 * when `packet` is not a hello answer.
 */
function parseHello(packet) {
  var data = typeof packet === 'string' ? bytes.fromHex(packet) : bytes.of(packet);
  if (!data) return null;
  var header = parseHeader(data);
  if (!header || header.length !== HEADER) return null;
  var token = bytes.toHex(header.checksum);
  return {
    deviceId: header.deviceId,
    stamp: header.stamp,
    token: isToken(token) ? token : null,
  };
}

function checksum(packet) {
  return hash.md5(packet);
}

/**
 * A packet with `payload` (a string, bytes, or a value sent as JSON) for the
 * device `deviceId` at `stamp`. `k` is keys(token) or the token itself.
 */
function encode(k, deviceId, stamp, payload) {
  var secrets = k && k.key ? k : keys(k);
  var plain = typeof payload === 'string' || payload instanceof Uint8Array ? bytes.of(payload) : bytes.fromText(JSON.stringify(payload));
  var data = aes.cbc.encrypt(secrets.key, secrets.iv, plain);
  var length = HEADER + data.length;
  if (length > MAX_PACKET) throw MiioError('bad_request', 'a miIO packet is at most 64 KiB');
  var packet = new Uint8Array(length);
  bytes.setUint16(packet, 0, MAGIC);
  bytes.setUint16(packet, 2, length);
  bytes.setUint32(packet, 4, 0);
  bytes.setUint32(packet, 8, deviceId >>> 0);
  bytes.setUint32(packet, 12, stamp >>> 0);
  packet.set(secrets.token, 16);
  packet.set(data, HEADER);
  packet.set(checksum(packet), 16);
  return packet;
}

/**
 * Reads a packet: `{ header, data }`, `data` being the decrypted bytes (null
 * for a packet without data, such as a hello answer). Throws `protocol` for
 * what is not a miIO packet and `checksum` when the packet was not made with
 * this token.
 */
function decode(k, packet) {
  var raw = bytes.of(packet);
  var header = parseHeader(raw);
  if (!header) throw MiioError('protocol', 'not a miIO packet');
  if (header.length === HEADER) return { header: header, data: null };
  var secrets = k && k.key ? k : keys(k);
  var copy = raw.slice(0, header.length);
  copy.set(secrets.token, 16);
  if (!bytes.equal(checksum(copy), header.checksum)) {
    throw MiioError('checksum', 'the answer does not match the token');
  }
  var body = raw.subarray(HEADER, header.length);
  if (body.length % 16 !== 0) throw MiioError('protocol', 'the data is not whole AES blocks');
  var data;
  try {
    data = aes.cbc.decrypt(secrets.key, secrets.iv, body);
  } catch (error) {
    throw MiioError('protocol', 'the data cannot be decrypted: ' + error.message);
  }
  return { header: header, data: data };
}

/**
 * The JSON of decrypted data. Devices end their text with a 0 byte and some
 * firmwares write a JSON with empty values (`"a":,` or `,,`); both are
 * repaired before giving up with `protocol`.
 */
function parseJson(data) {
  var text = typeof data === 'string' ? data : bytes.decodeText(bytes.of(data));
  var end = text.indexOf('\u0000');
  if (end >= 0) text = text.slice(0, end);
  text = text.replace(/\s+$/, '');
  try {
    return JSON.parse(text);
  } catch (error) {
    var repaired = text.replace(/,\s*,/g, ',').replace(/:\s*,/g, ':null,').replace(/:\s*}/g, ':null}');
    try {
      return JSON.parse(repaired);
    } catch (again) {
      throw MiioError('protocol', 'the device answered something that is not JSON');
    }
  }
}

module.exports = {
  MAGIC: MAGIC,
  HEADER: HEADER,
  PORT: PORT,
  tokenBytes: tokenBytes,
  isToken: isToken,
  keys: keys,
  hello: hello,
  parseHeader: parseHeader,
  parseHello: parseHello,
  encode: encode,
  decode: decode,
  parseJson: parseJson,
};
