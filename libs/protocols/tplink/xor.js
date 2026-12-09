// The legacy Kasa protocol: JSON with TP-Link's autokey XOR cipher (key 171,
// each ciphertext byte is the next key). UDP datagrams on port 9999 carry the
// bare ciphertext, the TCP stream on port 9999 a 4-byte big-endian length
// before each message.

'use strict';

var bytes = require('../../bytes/bytes.js');

var PORT = 9999;
var KEY = 171;

function encrypt(text) {
  var plain = bytes.fromText(text);
  var out = new Uint8Array(plain.length);
  var key = KEY;
  for (var i = 0; i < plain.length; i++) {
    key ^= plain[i];
    out[i] = key;
  }
  return out;
}

function decrypt(data) {
  var cipher = bytes.of(data);
  var out = new Uint8Array(cipher.length);
  var key = KEY;
  for (var i = 0; i < cipher.length; i++) {
    out[i] = key ^ cipher[i];
    key = cipher[i];
  }
  return bytes.toText(out);
}

/** A TCP message: the length, then the ciphertext. */
function frame(text) {
  var cipher = encrypt(text);
  var out = new Uint8Array(4 + cipher.length);
  var length = cipher.length;
  out[0] = (length >>> 24) & 0xff;
  out[1] = (length >>> 16) & 0xff;
  out[2] = (length >>> 8) & 0xff;
  out[3] = length & 0xff;
  out.set(cipher, 4);
  return out;
}

/** The length of the first TCP message in `buffer`, or -1 to wait for more. */
function measure(buffer) {
  if (buffer.length < 4) return -1;
  return 4 + (((buffer[0] << 24) >>> 0) + (buffer[1] << 16) + (buffer[2] << 8) + buffer[3]);
}

/** The JSON of a TCP message (with its length). */
function unframe(message) {
  return JSON.parse(decrypt(message.subarray(4)));
}

module.exports = {
  PORT: PORT,
  encrypt: encrypt,
  decrypt: decrypt,
  frame: frame,
  measure: measure,
  unframe: unframe,
};
