// Bytes for mini programs and protocol libraries (libs/bytes, docs/LIBS.md).
//
// Everything takes and returns Uint8Array. Plain JavaScript: a mini program
// container need not have Buffer, TextEncoder or TextDecoder.

'use strict';

function BytesError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

// ------------------------------------------------------------ conversions

/**
 * Bytes of a value: a string (UTF-8), an ArrayBuffer, a typed array or
 * DataView, or an array of numbers. A Uint8Array is returned as it is.
 */
function of(data) {
  if (data === undefined || data === null) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return fromText(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer || Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
    return new Uint8Array(data);
  }
  if (Array.isArray(data)) return new Uint8Array(data);
  throw BytesError('bad_request', 'expected a string, an ArrayBuffer, a typed array or an array of bytes');
}

/** An ArrayBuffer holding exactly `bytes`, as the wx socket APIs take it. */
function toArrayBuffer(bytes) {
  var view = of(bytes);
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

/** One Uint8Array of all arguments (or of the one array of parts given). */
function concat() {
  var parts = arguments.length === 1 && Array.isArray(arguments[0]) ? arguments[0] : arguments;
  var total = 0;
  var list = [];
  for (var i = 0; i < parts.length; i++) {
    var part = of(parts[i]);
    list.push(part);
    total += part.length;
  }
  var out = new Uint8Array(total);
  var offset = 0;
  for (var j = 0; j < list.length; j++) {
    out.set(list[j], offset);
    offset += list[j].length;
  }
  return out;
}

function equal(a, b) {
  var x = of(a);
  var y = of(b);
  if (x.length !== y.length) return false;
  for (var i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return false;
  }
  return true;
}

/** Index of `needle` (bytes) in `haystack` from `from`, or -1. */
function indexOf(haystack, needle, from) {
  var h = of(haystack);
  var n = of(needle);
  var start = from > 0 ? from : 0;
  if (n.length === 0) return start <= h.length ? start : -1;
  outer: for (var i = start; i <= h.length - n.length; i++) {
    for (var j = 0; j < n.length; j++) {
      if (h[i + j] !== n[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * `count` random bytes from crypto.getRandomValues when the runtime has it,
 * otherwise from Math.random. Good for nonces and WebSocket masks, not for
 * keys: libs/crypto has the strict source.
 */
function random(count) {
  var out = new Uint8Array(count);
  var source = typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function' ? crypto : null;
  if (source) {
    try {
      source.getRandomValues(out);
      return out;
    } catch (error) {
      // Fall back below.
    }
  }
  for (var i = 0; i < count; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

// ------------------------------------------------------------------ UTF-8

/** UTF-8 bytes of `text`. A lone surrogate becomes U+FFFD. */
function fromText(text) {
  var value = String(text);
  var out = [];
  for (var i = 0; i < value.length; i++) {
    var code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      var next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(out);
}

/**
 * Decodes UTF-8. With `strict`, returns null at the first invalid sequence;
 * otherwise every invalid byte becomes U+FFFD.
 */
function decode(bytes, strict) {
  var view = of(bytes);
  var parts = [];
  var chunk = [];
  var i = 0;
  while (i < view.length) {
    var byte = view[i];
    var length;
    var code;
    var min;
    if (byte < 0x80) {
      length = 1;
      code = byte;
      min = 0;
    } else if (byte >= 0xc2 && byte < 0xe0) {
      length = 2;
      code = byte & 0x1f;
      min = 0x80;
    } else if (byte >= 0xe0 && byte < 0xf0) {
      length = 3;
      code = byte & 0x0f;
      min = 0x800;
    } else if (byte >= 0xf0 && byte < 0xf5) {
      length = 4;
      code = byte & 0x07;
      min = 0x10000;
    } else {
      length = 0;
    }
    var valid = length > 0 && i + length <= view.length;
    for (var j = 1; valid && j < length; j++) {
      var next = view[i + j];
      if ((next & 0xc0) !== 0x80) valid = false;
      else code = (code << 6) | (next & 0x3f);
    }
    if (valid && (code < min || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))) valid = false;
    if (!valid) {
      if (strict) return null;
      chunk.push(0xfffd);
      i += 1;
    } else {
      if (code >= 0x10000) {
        code -= 0x10000;
        chunk.push(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      } else {
        chunk.push(code);
      }
      i += length;
    }
    if (chunk.length >= 4096) {
      parts.push(String.fromCharCode.apply(null, chunk));
      chunk = [];
    }
  }
  if (chunk.length > 0) parts.push(String.fromCharCode.apply(null, chunk));
  return parts.join('');
}

/** The text of UTF-8 `bytes`, or null when they are not valid UTF-8. */
function toText(bytes) {
  return decode(bytes, true);
}

/** The text of UTF-8 `bytes`; invalid bytes become U+FFFD. */
function decodeText(bytes) {
  return decode(bytes, false);
}

/** Text when the bytes are printable UTF-8, otherwise hex with spaces. */
function describe(bytes) {
  var text = toText(bytes);
  // Control characters other than tab, line feed and carriage return mean binary data.
  if (text === null || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return toHex(bytes, ' ');
  return text;
}

// -------------------------------------------------------------------- hex

var HEX = '0123456789abcdef';

/** Lower-case hex, with `separator` (default none) between the bytes. */
function toHex(bytes, separator) {
  var view = of(bytes);
  var out = [];
  for (var i = 0; i < view.length; i++) out.push(HEX.charAt(view[i] >> 4) + HEX.charAt(view[i] & 15));
  return out.join(separator === undefined ? '' : separator);
}

/**
 * Parses "48656c6c6f", "48 65 6c", "48:65", "0x48,0x65"; null when it is not
 * hex. An empty text is no bytes.
 */
function fromHex(text) {
  var digits = String(text).replace(/0x/gi, '').replace(/[\s,:-]/g, '');
  if (digits.length % 2 !== 0 || /[^0-9a-f]/i.test(digits)) return null;
  var out = new Uint8Array(digits.length / 2);
  for (var i = 0; i < out.length; i++) out[i] = parseInt(digits.substr(i * 2, 2), 16);
  return out;
}

// ----------------------------------------------------------------- base64

var BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
var BASE64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
var BASE64_VALUES = (function () {
  var table = {};
  for (var i = 0; i < 64; i++) {
    table[BASE64.charAt(i)] = i;
    table[BASE64_URL.charAt(i)] = i;
  }
  return table;
})();

function encodeBase64(bytes, alphabet, pad) {
  var view = of(bytes);
  var out = [];
  for (var i = 0; i < view.length; i += 3) {
    var rest = view.length - i;
    var chunk = (view[i] << 16) | ((rest > 1 ? view[i + 1] : 0) << 8) | (rest > 2 ? view[i + 2] : 0);
    out.push(alphabet.charAt((chunk >> 18) & 63), alphabet.charAt((chunk >> 12) & 63));
    if (rest > 1) out.push(alphabet.charAt((chunk >> 6) & 63));
    else if (pad) out.push('=');
    if (rest > 2) out.push(alphabet.charAt(chunk & 63));
    else if (pad) out.push('=');
  }
  return out.join('');
}

/** Standard base64 with padding (RFC 4648 4). */
function toBase64(bytes) {
  return encodeBase64(bytes, BASE64, true);
}

/** base64url without padding (RFC 4648 5). */
function toBase64Url(bytes) {
  return encodeBase64(bytes, BASE64_URL, false);
}

/** Decodes base64 or base64url, with or without padding and white space; null when invalid. */
function fromBase64(text) {
  var value = String(text).replace(/\s+/g, '');
  var padding = /=*$/.exec(value)[0].length;
  if (padding > 2) return null;
  value = value.slice(0, value.length - padding);
  if (value.length % 4 === 1) return null;
  if (padding > 0 && (value.length + padding) % 4 !== 0) return null;
  var out = new Uint8Array(Math.floor((value.length * 3) / 4));
  var buffer = 0;
  var bits = 0;
  var index = 0;
  for (var i = 0; i < value.length; i++) {
    var digit = BASE64_VALUES[value.charAt(i)];
    if (digit === undefined) return null;
    buffer = ((buffer << 6) | digit) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
}

// ---------------------------------------------------------------- numbers

var TWO_32 = 4294967296;

function dataView(bytes) {
  var data = of(bytes);
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function checkRange(bytes, offset, size) {
  if (!(offset >= 0) || offset % 1 !== 0 || offset + size > bytes.length) {
    throw BytesError('short', 'reading ' + size + ' bytes at ' + offset + ' of ' + bytes.length);
  }
}

function getUint8(bytes, offset) {
  checkRange(bytes, offset, 1);
  return bytes[offset];
}

function getInt8(bytes, offset) {
  checkRange(bytes, offset, 1);
  return (bytes[offset] << 24) >> 24;
}

function getUint16(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 2);
  return littleEndian ? bytes[offset] | (bytes[offset + 1] << 8) : (bytes[offset] << 8) | bytes[offset + 1];
}

function getInt16(bytes, offset, littleEndian) {
  return (getUint16(bytes, offset, littleEndian) << 16) >> 16;
}

function getUint24(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 3);
  return littleEndian
    ? bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)
    : (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
}

function getUint32(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 4);
  return dataView(bytes).getUint32(offset, !!littleEndian);
}

function getInt32(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 4);
  return dataView(bytes).getInt32(offset, !!littleEndian);
}

/** An unsigned 64-bit integer as a Number; throws `range` above 2^53 - 1. */
function getUint64(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 8);
  var high = getUint32(bytes, littleEndian ? offset + 4 : offset, littleEndian);
  var low = getUint32(bytes, littleEndian ? offset : offset + 4, littleEndian);
  if (high >= 0x200000) throw BytesError('range', 'a 64-bit value above 2^53 - 1');
  return high * TWO_32 + low;
}

/** A signed 64-bit integer as a Number; throws `range` beyond ±(2^53 - 1). */
function getInt64(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 8);
  var high = getInt32(bytes, littleEndian ? offset + 4 : offset, littleEndian);
  var low = getUint32(bytes, littleEndian ? offset : offset + 4, littleEndian);
  if (high >= 0x200000 || high < -0x200000 || (high === -0x200000 && low === 0)) {
    throw BytesError('range', 'a 64-bit value beyond 2^53 - 1');
  }
  return high * TWO_32 + low;
}

function getFloat32(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 4);
  return dataView(bytes).getFloat32(offset, !!littleEndian);
}

function getFloat64(bytes, offset, littleEndian) {
  checkRange(bytes, offset, 8);
  return dataView(bytes).getFloat64(offset, !!littleEndian);
}

function setUint8(bytes, offset, value) {
  checkRange(bytes, offset, 1);
  bytes[offset] = value & 0xff;
}

function setUint16(bytes, offset, value, littleEndian) {
  checkRange(bytes, offset, 2);
  dataView(bytes).setUint16(offset, value & 0xffff, !!littleEndian);
}

function setUint24(bytes, offset, value, littleEndian) {
  checkRange(bytes, offset, 3);
  var v = value & 0xffffff;
  bytes[offset + (littleEndian ? 0 : 2)] = v & 0xff;
  bytes[offset + 1] = (v >> 8) & 0xff;
  bytes[offset + (littleEndian ? 2 : 0)] = (v >> 16) & 0xff;
}

function setUint32(bytes, offset, value, littleEndian) {
  checkRange(bytes, offset, 4);
  dataView(bytes).setUint32(offset, value >>> 0, !!littleEndian);
}

function setInt16(bytes, offset, value, littleEndian) {
  setUint16(bytes, offset, value & 0xffff, littleEndian);
}

function setInt32(bytes, offset, value, littleEndian) {
  setUint32(bytes, offset, value >>> 0, littleEndian);
}

/** Writes an integer of at most ±(2^53 - 1) as 64 bits (two's complement when negative). */
function setUint64(bytes, offset, value, littleEndian) {
  checkRange(bytes, offset, 8);
  if (value % 1 !== 0 || Math.abs(value) > 9007199254740991) {
    throw BytesError('range', 'a 64-bit value is an integer of at most 2^53 - 1');
  }
  var high = Math.floor(value / TWO_32);
  var low = value - high * TWO_32;
  setUint32(bytes, littleEndian ? offset + 4 : offset, high >>> 0, littleEndian);
  setUint32(bytes, littleEndian ? offset : offset + 4, low >>> 0, littleEndian);
}

function setFloat32(bytes, offset, value, littleEndian) {
  checkRange(bytes, offset, 4);
  dataView(bytes).setFloat32(offset, value, !!littleEndian);
}

function setFloat64(bytes, offset, value, littleEndian) {
  checkRange(bytes, offset, 8);
  dataView(bytes).setFloat64(offset, value, !!littleEndian);
}

// ---------------------------------------------------------------- varints

/**
 * Unsigned LEB128, as protobuf varints and the MQTT remaining length use it.
 * Values up to 2^53 - 1.
 */
function encodeVarint(value) {
  if (typeof value !== 'number' || value < 0 || value % 1 !== 0 || value > 9007199254740991) {
    throw BytesError('range', 'a varint is an integer from 0 to 2^53 - 1');
  }
  var out = [];
  var rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return new Uint8Array(out);
}

/**
 * Reads a varint at `offset`: `{ value, length }`, or null when the bytes end
 * first. Throws `range` for more than `maxLength` bytes (default 10) or a
 * value above 2^53 - 1.
 */
function decodeVarint(bytes, offset, maxLength) {
  var data = of(bytes);
  var start = offset || 0;
  var limit = maxLength || 10;
  var value = 0;
  var scale = 1;
  for (var i = 0; i < limit; i++) {
    if (start + i >= data.length) return null;
    var byte = data[start + i];
    value += (byte & 0x7f) * scale;
    if (value > 9007199254740991) throw BytesError('range', 'a varint above 2^53 - 1');
    if ((byte & 0x80) === 0) return { value: value, length: i + 1 };
    scale *= 0x80;
  }
  throw BytesError('range', 'a varint longer than ' + limit + ' bytes');
}

/** Protobuf zigzag encoding of a signed integer (|n| < 2^52). */
function zigzagEncode(value) {
  return value >= 0 ? value * 2 : -value * 2 - 1;
}

function zigzagDecode(value) {
  return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
}

// ----------------------------------------------------------------- reader

/**
 * Reads numbers and bytes from `bytes` in order; big-endian unless
 * `littleEndian`. Reading past the end throws an error with the code `short`.
 */
function Reader(bytes, littleEndian) {
  this.bytes = of(bytes);
  this.offset = 0;
  this.littleEndian = !!littleEndian;
}

Reader.prototype.remaining = function () {
  return this.bytes.length - this.offset;
};

Reader.prototype.eof = function () {
  return this.offset >= this.bytes.length;
};

Reader.prototype.take = function (size, read) {
  var value = read(this.bytes, this.offset, this.littleEndian);
  this.offset += size;
  return value;
};

Reader.prototype.u8 = function () {
  return this.take(1, getUint8);
};
Reader.prototype.i8 = function () {
  return this.take(1, getInt8);
};
Reader.prototype.u16 = function () {
  return this.take(2, getUint16);
};
Reader.prototype.i16 = function () {
  return this.take(2, getInt16);
};
Reader.prototype.u24 = function () {
  return this.take(3, getUint24);
};
Reader.prototype.u32 = function () {
  return this.take(4, getUint32);
};
Reader.prototype.i32 = function () {
  return this.take(4, getInt32);
};
Reader.prototype.u64 = function () {
  return this.take(8, getUint64);
};
Reader.prototype.i64 = function () {
  return this.take(8, getInt64);
};
Reader.prototype.f32 = function () {
  return this.take(4, getFloat32);
};
Reader.prototype.f64 = function () {
  return this.take(8, getFloat64);
};

Reader.prototype.varint = function () {
  var result = decodeVarint(this.bytes, this.offset);
  if (!result) throw BytesError('short', 'a varint runs past the end');
  this.offset += result.length;
  return result.value;
};

/** The next `count` bytes (a view, not a copy). */
Reader.prototype.read = function (count) {
  checkRange(this.bytes, this.offset, count);
  var out = this.bytes.subarray(this.offset, this.offset + count);
  this.offset += count;
  return out;
};

/** The next `count` bytes as UTF-8 text. */
Reader.prototype.text = function (count) {
  return decodeText(this.read(count));
};

Reader.prototype.skip = function (count) {
  this.read(count);
  return this;
};

/** Everything not read yet. */
Reader.prototype.rest = function () {
  return this.read(this.remaining());
};

// ----------------------------------------------------------------- writer

/** Builds bytes in order; big-endian unless `littleEndian`. Every method returns the writer. */
function Writer(littleEndian) {
  this.buffer = new Uint8Array(64);
  this.length = 0;
  this.littleEndian = !!littleEndian;
}

Writer.prototype.reserve = function (size) {
  if (this.length + size <= this.buffer.length) return;
  var capacity = this.buffer.length * 2;
  while (capacity < this.length + size) capacity *= 2;
  var next = new Uint8Array(capacity);
  next.set(this.buffer.subarray(0, this.length));
  this.buffer = next;
};

Writer.prototype.put = function (size, write, value) {
  this.reserve(size);
  write(this.buffer, this.length, value, this.littleEndian);
  this.length += size;
  return this;
};

Writer.prototype.u8 = function (value) {
  return this.put(1, setUint8, value);
};
Writer.prototype.i8 = function (value) {
  return this.put(1, setUint8, value & 0xff);
};
Writer.prototype.u16 = function (value) {
  return this.put(2, setUint16, value);
};
Writer.prototype.i16 = function (value) {
  return this.put(2, setInt16, value);
};
Writer.prototype.u24 = function (value) {
  return this.put(3, setUint24, value);
};
Writer.prototype.u32 = function (value) {
  return this.put(4, setUint32, value);
};
Writer.prototype.i32 = function (value) {
  return this.put(4, setInt32, value);
};
Writer.prototype.u64 = function (value) {
  return this.put(8, setUint64, value);
};
Writer.prototype.i64 = function (value) {
  return this.put(8, setUint64, value);
};
Writer.prototype.f32 = function (value) {
  return this.put(4, setFloat32, value);
};
Writer.prototype.f64 = function (value) {
  return this.put(8, setFloat64, value);
};

Writer.prototype.varint = function (value) {
  return this.write(encodeVarint(value));
};

/** Appends bytes (anything `of` takes). */
Writer.prototype.write = function (data) {
  var bytes = of(data);
  this.reserve(bytes.length);
  this.buffer.set(bytes, this.length);
  this.length += bytes.length;
  return this;
};

/** Appends the UTF-8 bytes of `text`. */
Writer.prototype.text = function (text) {
  return this.write(fromText(text));
};

/** The bytes written so far (a copy). */
Writer.prototype.finish = function () {
  return this.buffer.slice(0, this.length);
};

module.exports = {
  BytesError: BytesError,
  of: of,
  toArrayBuffer: toArrayBuffer,
  concat: concat,
  equal: equal,
  indexOf: indexOf,
  random: random,
  fromText: fromText,
  toText: toText,
  decodeText: decodeText,
  describe: describe,
  toHex: toHex,
  fromHex: fromHex,
  toBase64: toBase64,
  toBase64Url: toBase64Url,
  fromBase64: fromBase64,
  getUint8: getUint8,
  getInt8: getInt8,
  getUint16: getUint16,
  getInt16: getInt16,
  getUint24: getUint24,
  getUint32: getUint32,
  getInt32: getInt32,
  getUint64: getUint64,
  getInt64: getInt64,
  getFloat32: getFloat32,
  getFloat64: getFloat64,
  setUint8: setUint8,
  setUint16: setUint16,
  setInt16: setInt16,
  setUint24: setUint24,
  setUint32: setUint32,
  setInt32: setInt32,
  setUint64: setUint64,
  setFloat32: setFloat32,
  setFloat64: setFloat64,
  encodeVarint: encodeVarint,
  decodeVarint: decodeVarint,
  zigzagEncode: zigzagEncode,
  zigzagDecode: zigzagDecode,
  Reader: Reader,
  Writer: Writer,
};
