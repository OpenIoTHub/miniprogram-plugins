// Byte helpers and the error type of the crypto library.
//
// Every function of the library takes and returns Uint8Array. Where a byte
// string is expected, an ArrayBuffer, any ArrayBuffer view, a plain array of
// byte values or a string (encoded as UTF-8) is accepted as well.

'use strict';

function CryptoError(code, message) {
  var error = new Error(message || code);
  error.name = 'CryptoError';
  error.code = code;
  return error;
}

function encodeUtf8(text) {
  var out = [];
  var i;
  for (i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) {
      var low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low < 0xe000) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (code >= 0xd800 && code < 0xe000) code = 0xfffd;
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

/** Decodes UTF-8; malformed sequences become U+FFFD. */
function decodeUtf8(bytes) {
  bytes = toBytes(bytes);
  var out = '';
  var i = 0;
  while (i < bytes.length) {
    var byte = bytes[i++];
    var code = 0xfffd;
    var need = 0;
    var min = 0;
    if (byte < 0x80) {
      code = byte;
    } else if (byte >= 0xc2 && byte < 0xe0) {
      code = byte & 0x1f;
      need = 1;
      min = 0x80;
    } else if (byte >= 0xe0 && byte < 0xf0) {
      code = byte & 0x0f;
      need = 2;
      min = 0x800;
    } else if (byte >= 0xf0 && byte < 0xf5) {
      code = byte & 0x07;
      need = 3;
      min = 0x10000;
    }
    if (need > 0) {
      var ok = i + need <= bytes.length;
      var j;
      for (j = 0; ok && j < need; j++) {
        if ((bytes[i + j] & 0xc0) !== 0x80) ok = false;
        else code = (code << 6) | (bytes[i + j] & 0x3f);
      }
      if (!ok || code < min || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) {
        code = 0xfffd;
      } else {
        i += need;
      }
    }
    if (code >= 0x10000) {
      code -= 0x10000;
      out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
    } else {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

/**
 * Normalizes a byte string argument to a Uint8Array (a view, not a copy).
 * `instanceof` misses an ArrayBuffer from another realm, which is how
 * wx.getRandomValues hands `randomValues` to a library loaded beside it.
 */
function toBytes(value, what) {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') return encodeUtf8(value);
  if (value === undefined || value === null) return new Uint8Array(0);
  var kind = Object.prototype.toString.call(value);
  if (kind === '[object ArrayBuffer]') return new Uint8Array(value);
  if (
    kind === '[object Uint8Array]' ||
    kind === '[object Uint8ClampedArray]' ||
    kind === '[object Int8Array]' ||
    kind === '[object Uint16Array]' ||
    kind === '[object Int16Array]' ||
    kind === '[object Uint32Array]' ||
    kind === '[object Int32Array]' ||
    kind === '[object Float32Array]' ||
    kind === '[object Float64Array]' ||
    kind === '[object DataView]'
  ) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (kind === '[object Array]') {
    var out = new Uint8Array(value.length);
    for (var i = 0; i < value.length; i++) out[i] = value[i];
    return out;
  }
  throw CryptoError('bad_input', (what || 'the input') + ' is not a byte string');
}

/** Like toBytes, and checks the length. */
function toBytesOfLength(value, length, what) {
  var bytes = toBytes(value, what);
  if (bytes.length !== length) {
    throw CryptoError('bad_length', (what || 'the input') + ' must be ' + length + ' bytes');
  }
  return bytes;
}

var HEX = '0123456789abcdef';

function toHex(bytes) {
  bytes = toBytes(bytes);
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    out += HEX.charAt(bytes[i] >> 4) + HEX.charAt(bytes[i] & 15);
  }
  return out;
}

/** Parses hex; whitespace is ignored. Throws on anything else. */
function fromHex(text) {
  var clean = String(text).replace(/\s+/g, '').toLowerCase();
  if (clean.length % 2 !== 0 || /[^0-9a-f]/.test(clean)) {
    throw CryptoError('bad_input', 'not a hex string');
  }
  var out = new Uint8Array(clean.length / 2);
  for (var i = 0; i < out.length; i++) {
    out[i] = (HEX.indexOf(clean.charAt(2 * i)) << 4) | HEX.indexOf(clean.charAt(2 * i + 1));
  }
  return out;
}

var BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes) {
  bytes = toBytes(bytes);
  var out = '';
  var i;
  for (i = 0; i + 2 < bytes.length; i += 3) {
    var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += BASE64.charAt(n >> 18) + BASE64.charAt((n >> 12) & 63) +
      BASE64.charAt((n >> 6) & 63) + BASE64.charAt(n & 63);
  }
  var rest = bytes.length - i;
  if (rest === 1) {
    out += BASE64.charAt(bytes[i] >> 2) + BASE64.charAt((bytes[i] & 3) << 4) + '==';
  } else if (rest === 2) {
    var m = (bytes[i] << 8) | bytes[i + 1];
    out += BASE64.charAt(m >> 10) + BASE64.charAt((m >> 4) & 63) + BASE64.charAt((m & 15) << 2) + '=';
  }
  return out;
}

/**
 * Decodes standard or URL-safe base64. Characters outside the alphabet are
 * skipped and decoding stops at the first '=', like Python's a2b_base64.
 */
function fromBase64(text) {
  var str = String(text);
  var out = [];
  var buffer = 0;
  var bits = 0;
  for (var i = 0; i < str.length; i++) {
    var ch = str.charAt(i);
    if (ch === '=') break;
    if (ch === '-') ch = '+';
    else if (ch === '_') ch = '/';
    var value = BASE64.indexOf(ch);
    if (value < 0) continue;
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

/** Concatenates byte strings, given as arguments or as one array. */
function concat() {
  var parts = arguments.length === 1 && Object.prototype.toString.call(arguments[0]) === '[object Array]'
    ? arguments[0]
    : arguments;
  var list = [];
  var total = 0;
  var i;
  for (i = 0; i < parts.length; i++) {
    var part = toBytes(parts[i]);
    list.push(part);
    total += part.length;
  }
  var out = new Uint8Array(total);
  var offset = 0;
  for (i = 0; i < list.length; i++) {
    out.set(list[i], offset);
    offset += list[i].length;
  }
  return out;
}

/** Compares in time that depends only on the lengths. */
function equal(a, b) {
  a = toBytes(a);
  b = toBytes(b);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function wipe(bytes) {
  if (bytes && typeof bytes.fill === 'function') bytes.fill(0);
}

/** Left-pads with zero bytes to the given length (never truncates). */
function padLeft(bytes, length) {
  bytes = toBytes(bytes);
  if (bytes.length >= length) return bytes;
  var out = new Uint8Array(length);
  out.set(bytes, length - bytes.length);
  return out;
}

module.exports = {
  CryptoError: CryptoError,
  toBytes: toBytes,
  toBytesOfLength: toBytesOfLength,
  fromText: encodeUtf8,
  toText: decodeUtf8,
  fromHex: fromHex,
  toHex: toHex,
  fromBase64: fromBase64,
  toBase64: toBase64,
  concat: concat,
  equal: equal,
  wipe: wipe,
  padLeft: padLeft,
};
