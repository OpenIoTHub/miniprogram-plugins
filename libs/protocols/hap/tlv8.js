// TLV8 of the HomeKit Accessory Protocol (HAP specification, appendix
// "TLV8"): one type byte, one length byte, up to 255 value bytes. A longer
// value is split into items of the same type that follow each other; a
// separator (type 0xff, length 0) parts two items of the same type in a list.

'use strict';

var bytes = require('../../bytes/bytes.js');
var HapError = require('./errors.js').HapError;

/** Item types of pairing (HAP table 5-6). */
var TYPE = {
  method: 0x00,
  identifier: 0x01,
  salt: 0x02,
  publicKey: 0x03,
  proof: 0x04,
  encryptedData: 0x05,
  state: 0x06,
  error: 0x07,
  retryDelay: 0x08,
  certificate: 0x09,
  signature: 0x0a,
  permissions: 0x0b,
  fragmentData: 0x0c,
  fragmentLast: 0x0d,
  sessionId: 0x0e,
  flags: 0x13,
  separator: 0xff,
};

/** Pairing methods (HAP table 5-3). */
var METHOD = {
  pairSetup: 0,
  pairSetupWithAuth: 1,
  pairVerify: 2,
  addPairing: 3,
  removePairing: 4,
  listPairings: 5,
};

/** Error values (HAP table 5-5), as the codes of HapError. */
var ERROR = {
  1: 'unknown',
  2: 'authentication',
  3: 'backoff',
  4: 'max_peers',
  5: 'max_tries',
  6: 'unavailable',
  7: 'busy',
};

/** The bytes of an item value: bytes, a string (UTF-8) or an unsigned integer (little-endian, as short as it goes). */
function valueBytes(value) {
  if (typeof value === 'number') {
    if (value < 0 || value % 1 !== 0 || value > 0xffffffff) throw HapError('bad_request', 'a TLV number is an unsigned integer');
    var out = [value & 0xff];
    var rest = Math.floor(value / 256);
    while (rest > 0) {
      out.push(rest & 0xff);
      rest = Math.floor(rest / 256);
    }
    return new Uint8Array(out);
  }
  if (typeof value === 'string') return bytes.fromText(value);
  return bytes.of(value);
}

/**
 * Encodes `items`, a list of `[type, value]`. A value longer than 255 bytes
 * is split; `[TYPE.separator]` (or a value of null) writes a separator.
 */
function encode(items) {
  var parts = [];
  for (var i = 0; i < items.length; i++) {
    var type = items[i][0];
    if (typeof type !== 'number' || type < 0 || type > 255 || type % 1 !== 0) {
      throw HapError('bad_request', 'a TLV type is a byte');
    }
    var raw = items[i][1];
    if (type === TYPE.separator || raw === undefined || raw === null) {
      parts.push(new Uint8Array([type, 0]));
      continue;
    }
    var value = valueBytes(raw);
    if (value.length === 0) {
      parts.push(new Uint8Array([type, 0]));
      continue;
    }
    for (var offset = 0; offset < value.length; offset += 255) {
      var piece = value.subarray(offset, Math.min(value.length, offset + 255));
      var item = new Uint8Array(2 + piece.length);
      item[0] = type;
      item[1] = piece.length;
      item.set(piece, 2);
      parts.push(item);
    }
  }
  return bytes.concat(parts);
}

/**
 * Decodes TLV8 into a list of `[type, Uint8Array]`. Items of the same type
 * that follow each other are joined (fragments of one long value); a
 * separator ends a value and is kept as `[0xff, empty]`.
 */
function decode(data) {
  var input = bytes.of(data);
  var out = [];
  var offset = 0;
  var lastType = -1;
  while (offset < input.length) {
    if (offset + 2 > input.length) throw HapError('protocol', 'a TLV8 item is cut after its type');
    var type = input[offset];
    var length = input[offset + 1];
    if (offset + 2 + length > input.length) throw HapError('protocol', 'a TLV8 item is shorter than its length');
    var value = input.subarray(offset + 2, offset + 2 + length);
    offset += 2 + length;
    if (type === lastType && type !== TYPE.separator) {
      var previous = out[out.length - 1];
      previous[1] = bytes.concat(previous[1], value);
    } else {
      out.push([type, new Uint8Array(value)]);
    }
    lastType = type;
  }
  return out;
}

/** The first value of every type: `{ <type>: Uint8Array }`. */
function toMap(list) {
  var map = {};
  for (var i = 0; i < list.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(map, list[i][0])) map[list[i][0]] = list[i][1];
  }
  return map;
}

/** A value as an unsigned little-endian integer. */
function toNumber(value) {
  var out = 0;
  for (var i = value.length - 1; i >= 0; i--) out = out * 256 + value[i];
  return out;
}

/**
 * The error of a pairing answer as a HapError, or null. `kTLVError_Backoff`
 * carries `retryDelay` (seconds) when the accessory sent one.
 */
function errorOf(map, stage) {
  if (!Object.prototype.hasOwnProperty.call(map, TYPE.error)) return null;
  var value = toNumber(map[TYPE.error]);
  var code = ERROR[value] || 'unknown';
  var extra = { hapError: value, stage: stage };
  if (map[TYPE.retryDelay]) extra.retryDelay = toNumber(map[TYPE.retryDelay]);
  return HapError(code, 'the accessory answered ' + stage + ' with the error ' + code, extra);
}

module.exports = {
  TYPE: TYPE,
  METHOD: METHOD,
  ERROR: ERROR,
  encode: encode,
  decode: decode,
  toMap: toMap,
  toNumber: toNumber,
  errorOf: errorOf,
};
