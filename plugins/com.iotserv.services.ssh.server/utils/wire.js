'use strict';

function concat(chunks) {
  let length = 0;
  for (let i = 0; i < chunks.length; i++) length += chunks[i].length;
  const out = new Uint8Array(length);
  let at = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], at);
    at += chunks[i].length;
  }
  return out;
}

function utf8(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return Uint8Array.from(out);
}

function latin1(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return text;
}

function decodeUtf8(bytes) {
  if (!bytes || !bytes.length) return '';
  let out = '';
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if (b0 >= 0xc2 && b0 <= 0xdf && i < len) {
      const b1 = bytes[i++];
      if ((b1 & 0xc0) === 0x80) {
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      } else {
        out += '\ufffd';
        i -= 1;
      }
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 1 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      } else {
        out += '\ufffd';
        i -= 2;
      }
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 2 < len) {
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
        const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        const offset = cp - 0x10000;
        out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      } else {
        out += '\ufffd';
        i -= 3;
      }
    } else {
      out += '\ufffd';
    }
  }
  return out;
}

function u32bytes(value) {
  const out = new Uint8Array(4);
  const view = new DataView(out.buffer);
  view.setUint32(0, value >>> 0);
  return out;
}

function readU32(bytes, offset) {
  return ((bytes[offset] * 16777216) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function Writer() {
  this.parts = [];
}

Writer.prototype.u8 = function (value) {
  this.parts.push(new Uint8Array([value & 0xff]));
  return this;
};

Writer.prototype.bool = function (value) {
  return this.u8(value ? 1 : 0);
};

Writer.prototype.raw = function (bytes) {
  this.parts.push(bytes);
  return this;
};

Writer.prototype.u32 = function (value) {
  this.parts.push(u32bytes(value));
  return this;
};

Writer.prototype.u64 = function (value) {
  const v = Math.max(0, Math.floor(Number(value) || 0));
  const hi = Math.floor(v / 4294967296);
  const lo = v >>> 0;
  this.u32(hi);
  this.u32(lo);
  return this;
};

Writer.prototype.string = function (bytes) {
  const data = typeof bytes === 'string' ? utf8(bytes) : bytes;
  this.u32(data.length);
  this.raw(data);
  return this;
};

Writer.prototype.mpint = function (bytes) {
  return this.string(bytes);
};

Writer.prototype.names = function (list) {
  return this.string(list.join(','));
};

Writer.prototype.bytes = function () {
  return concat(this.parts);
};

function Reader(bytes) {
  this.bytes = bytes;
  this.offset = 0;
}

Reader.prototype.rest = function () {
  return this.bytes.length - this.offset;
};

Reader.prototype.u8 = function () {
  return this.bytes[this.offset++];
};

Reader.prototype.bool = function () {
  return this.u8() !== 0;
};

Reader.prototype.u32 = function () {
  const value = readU32(this.bytes, this.offset);
  this.offset += 4;
  return value;
};

Reader.prototype.u64 = function () {
  const hi = this.u32();
  const lo = this.u32();
  return hi * 4294967296 + lo;
};

Reader.prototype.string = function () {
  const length = this.u32();
  const out = this.bytes.subarray(this.offset, this.offset + length);
  this.offset += length;
  return out;
};

Reader.prototype.utf8 = function () {
  return decodeUtf8(this.string());
};

Reader.prototype.mpint = function () {
  return this.string();
};

function mpint(unsigned) {
  let start = 0;
  while (start < unsigned.length - 1 && unsigned[start] === 0) start += 1;
  let mag = unsigned.subarray(start);
  if (mag.length === 1 && mag[0] === 0) return new Uint8Array(0);
  if (mag[0] & 0x80) {
    const padded = new Uint8Array(mag.length + 1);
    padded.set(mag, 1);
    mag = padded;
  }
  return mag;
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

module.exports = {
  Writer,
  Reader,
  concat,
  utf8,
  decodeUtf8,
  latin1,
  u32bytes,
  readU32,
  mpint,
  equal,
};
