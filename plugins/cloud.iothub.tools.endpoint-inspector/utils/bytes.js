'use strict';

// Conversions between what the user types and the bytes that go over the
// wire. Plain JavaScript: a mini program container need not have
// TextEncoder or TextDecoder.

/** UTF-8 bytes of `text`. */
function fromText(text) {
  const bytes = [];
  for (const character of String(text)) {
    const code = character.codePointAt(0);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

/** The text of UTF-8 `bytes`, or null when they are not valid UTF-8. */
function toText(bytes) {
  let text = '';
  let i = 0;
  while (i < bytes.length) {
    const byte = bytes[i];
    let length;
    let code;
    let min;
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
      return null;
    }
    if (i + length > bytes.length) return null;
    for (let j = 1; j < length; j++) {
      const next = bytes[i + j];
      if ((next & 0xc0) !== 0x80) return null;
      code = (code << 6) | (next & 0x3f);
    }
    if (code < min || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
    text += String.fromCodePoint(code);
    i += length;
  }
  return text;
}

/** Parses "48 65 6c 6c 6f", "48656c6c6f" or "0x48,0x65"; null when it is not hex. */
function fromHex(text) {
  const digits = String(text).replace(/0x/gi, '').replace(/[\s,:-]/g, '');
  if (digits.length === 0 || digits.length % 2 !== 0 || /[^0-9a-f]/i.test(digits)) return null;
  const bytes = new Uint8Array(digits.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(digits.substr(i * 2, 2), 16);
  }
  return bytes;
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

/** Bytes of what a container hands over: ArrayBuffer, typed array or string. */
function of(data) {
  if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return fromText(data);
  return new Uint8Array(0);
}

/** An ArrayBuffer holding exactly `bytes`, as wx socket APIs take it. */
function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** Text when the bytes are printable UTF-8, otherwise hex. */
function describe(bytes) {
  const text = toText(bytes);
  // Control characters other than tab, line feed and carriage return mean binary data.
  if (text === null || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return toHex(bytes);
  return text;
}

module.exports = { fromText, toText, fromHex, toHex, of, toArrayBuffer, describe };
