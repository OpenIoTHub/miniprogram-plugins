'use strict';

const device = require('./device.js');

// Bytes on the wire are the UTF-8 of the text, same as the previous page.

function payload(text) {
  return device.encodeUtf8(text == null ? '' : String(text));
}

function textOf(data) {
  if (typeof data === 'string') return data;
  if (data == null) return '';
  if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') return device.decodeUtf8(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) return device.decodeUtf8(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return '';
}

module.exports = { payload, textOf };
