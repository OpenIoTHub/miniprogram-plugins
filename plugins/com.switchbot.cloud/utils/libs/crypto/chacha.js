// ChaCha20, Poly1305 and the ChaCha20-Poly1305 AEAD of RFC 8439.
//
// The Poly1305 arithmetic uses ten 13-bit limbs so that every product and
// every sum of products stays exact in a double, following the layout of
// poly1305-donna-16 as ported in TweetNaCl-js (public domain).

'use strict';

var util = require('./util.js');

var toBytes = util.toBytes;
var CryptoError = util.CryptoError;

// ---------------------------------------------------------------- ChaCha20

var SIGMA = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

function readLE32(data, offset) {
  return data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24);
}

function quarterRound(x, a, b, c, d) {
  var t;
  x[a] = (x[a] + x[b]) | 0;
  t = x[d] ^ x[a];
  x[d] = (t << 16) | (t >>> 16);
  x[c] = (x[c] + x[d]) | 0;
  t = x[b] ^ x[c];
  x[b] = (t << 12) | (t >>> 20);
  x[a] = (x[a] + x[b]) | 0;
  t = x[d] ^ x[a];
  x[d] = (t << 8) | (t >>> 24);
  x[c] = (x[c] + x[d]) | 0;
  t = x[b] ^ x[c];
  x[b] = (t << 7) | (t >>> 25);
}

var WORKING = new Int32Array(16);

/** Writes the 64-byte block for the given input state (16 words) into out. */
function chachaBlock(input, out) {
  var x = WORKING;
  var i;
  for (i = 0; i < 16; i++) x[i] = input[i];
  for (i = 0; i < 10; i++) {
    quarterRound(x, 0, 4, 8, 12);
    quarterRound(x, 1, 5, 9, 13);
    quarterRound(x, 2, 6, 10, 14);
    quarterRound(x, 3, 7, 11, 15);
    quarterRound(x, 0, 5, 10, 15);
    quarterRound(x, 1, 6, 11, 12);
    quarterRound(x, 2, 7, 8, 13);
    quarterRound(x, 3, 4, 9, 14);
  }
  for (i = 0; i < 16; i++) {
    var word = (x[i] + input[i]) | 0;
    out[4 * i] = word & 255;
    out[4 * i + 1] = (word >>> 8) & 255;
    out[4 * i + 2] = (word >>> 16) & 255;
    out[4 * i + 3] = (word >>> 24) & 255;
  }
}

function normalizeNonce(nonce) {
  nonce = toBytes(nonce, 'the nonce');
  if (nonce.length === 8) {
    var padded = new Uint8Array(12);
    padded.set(nonce, 4);
    return padded;
  }
  if (nonce.length !== 12) throw CryptoError('bad_length', 'the ChaCha20 nonce must be 12 (or 8) bytes');
  return nonce;
}

function initialState(key, nonce, counter) {
  key = util.toBytesOfLength(key, 32, 'the ChaCha20 key');
  nonce = normalizeNonce(nonce);
  var state = new Int32Array(16);
  var i;
  for (i = 0; i < 4; i++) state[i] = SIGMA[i];
  for (i = 0; i < 8; i++) state[4 + i] = readLE32(key, 4 * i);
  state[12] = counter;
  for (i = 0; i < 3; i++) state[13 + i] = readLE32(nonce, 4 * i);
  return state;
}

/**
 * XORs data with the ChaCha20 key stream (RFC 8439 section 2.4). The nonce
 * is 12 bytes; an 8-byte nonce is taken as 4 zero bytes followed by it. The
 * block counter starts at `counter` (default 0).
 */
function chacha20(key, nonce, data, counter) {
  data = toBytes(data);
  counter = counter === undefined ? 0 : counter;
  if (!(counter >= 0) || counter > 0xffffffff || Math.floor(counter) !== counter) {
    throw CryptoError('bad_input', 'the ChaCha20 counter must be a 32-bit unsigned integer');
  }
  if (counter + Math.ceil(data.length / 64) > 0x100000000) {
    throw CryptoError('bad_length', 'the message is too long for the ChaCha20 counter');
  }
  var state = initialState(key, nonce, counter | 0);
  var block = new Uint8Array(64);
  var out = new Uint8Array(data.length);
  for (var offset = 0; offset < data.length; offset += 64) {
    chachaBlock(state, block);
    var end = Math.min(64, data.length - offset);
    for (var i = 0; i < end; i++) out[offset + i] = data[offset + i] ^ block[i];
    state[12] = (state[12] + 1) | 0;
  }
  block.fill(0);
  state.fill(0);
  return out;
}

/** The raw 64-byte block function (RFC 8439 section 2.3). */
function chacha20Block(key, nonce, counter) {
  var state = initialState(key, nonce, counter | 0);
  var out = new Uint8Array(64);
  chachaBlock(state, out);
  state.fill(0);
  return out;
}

// ---------------------------------------------------------------- Poly1305

var LIMB = 8192;

/** Splits 16 little-endian bytes into ten 13-bit limbs; `top` is added to the last. */
function toLimbs(bytes, offset, out, top) {
  var t0 = bytes[offset] | (bytes[offset + 1] << 8);
  var t1 = bytes[offset + 2] | (bytes[offset + 3] << 8);
  var t2 = bytes[offset + 4] | (bytes[offset + 5] << 8);
  var t3 = bytes[offset + 6] | (bytes[offset + 7] << 8);
  var t4 = bytes[offset + 8] | (bytes[offset + 9] << 8);
  var t5 = bytes[offset + 10] | (bytes[offset + 11] << 8);
  var t6 = bytes[offset + 12] | (bytes[offset + 13] << 8);
  var t7 = bytes[offset + 14] | (bytes[offset + 15] << 8);
  out[0] = t0 & 0x1fff;
  out[1] = ((t0 >>> 13) | (t1 << 3)) & 0x1fff;
  out[2] = ((t1 >>> 10) | (t2 << 6)) & 0x1fff;
  out[3] = ((t2 >>> 7) | (t3 << 9)) & 0x1fff;
  out[4] = ((t3 >>> 4) | (t4 << 12)) & 0x1fff;
  out[5] = (t4 >>> 1) & 0x1fff;
  out[6] = ((t4 >>> 14) | (t5 << 2)) & 0x1fff;
  out[7] = ((t5 >>> 11) | (t6 << 5)) & 0x1fff;
  out[8] = ((t6 >>> 8) | (t7 << 8)) & 0x1fff;
  out[9] = (t7 >>> 5) | top;
}

/** Computes the 16-byte Poly1305 tag of message under a one-time 32-byte key. */
function poly1305(key, message) {
  key = util.toBytesOfLength(key, 32, 'the Poly1305 key');
  message = toBytes(message);
  var clamped = new Uint8Array(16);
  clamped.set(key.subarray(0, 16));
  clamped[3] &= 15;
  clamped[7] &= 15;
  clamped[11] &= 15;
  clamped[15] &= 15;
  clamped[4] &= 252;
  clamped[8] &= 252;
  clamped[12] &= 252;
  var r = new Float64Array(10);
  toLimbs(clamped, 0, r, 0);
  var h = new Float64Array(10);
  var m = new Float64Array(10);
  var d = new Float64Array(10);
  var last = new Uint8Array(16);
  var i;
  var j;
  var c;
  for (var offset = 0; offset < message.length; offset += 16) {
    var remaining = message.length - offset;
    if (remaining >= 16) {
      toLimbs(message, offset, m, 1 << 11);
    } else {
      last.fill(0);
      last.set(message.subarray(offset));
      last[remaining] = 1;
      toLimbs(last, 0, m, 0);
    }
    for (i = 0; i < 10; i++) h[i] += m[i];
    // h = h * r mod 2^130 - 5, using 2^130 = 5 for the wrapped products.
    for (i = 0; i < 10; i++) {
      var sum = 0;
      for (j = 0; j < 10; j++) {
        sum += h[j] * (j <= i ? r[i - j] : 5 * r[i + 10 - j]);
      }
      d[i] = sum;
    }
    c = 0;
    for (i = 0; i < 10; i++) {
      d[i] += c;
      c = Math.floor(d[i] / LIMB);
      d[i] -= c * LIMB;
    }
    d[0] += c * 5;
    c = Math.floor(d[0] / LIMB);
    d[0] -= c * LIMB;
    d[1] += c;
    for (i = 0; i < 10; i++) h[i] = d[i];
  }
  // Fully carry, then subtract p once if h >= p.
  for (j = 0; j < 2; j++) {
    c = 0;
    for (i = 0; i < 10; i++) {
      h[i] += c;
      c = Math.floor(h[i] / LIMB);
      h[i] -= c * LIMB;
    }
    h[0] += c * 5;
  }
  c = Math.floor(h[0] / LIMB);
  h[0] -= c * LIMB;
  h[1] += c;
  var g = new Float64Array(10);
  c = 5;
  for (i = 0; i < 10; i++) {
    g[i] = h[i] + c;
    c = Math.floor(g[i] / LIMB);
    g[i] -= c * LIMB;
  }
  // c is 1 exactly when h + 5 >= 2^130, that is h >= p.
  if (c === 1) {
    for (i = 0; i < 10; i++) h[i] = g[i];
  }
  var out = new Uint8Array(16);
  var acc = 0;
  var bits = 0;
  var k = 0;
  for (i = 0; i < 10 && k < 16; i++) {
    acc += h[i] * Math.pow(2, bits);
    bits += 13;
    while (bits >= 8 && k < 16) {
      out[k++] = acc & 255;
      acc = Math.floor(acc / 256);
      bits -= 8;
    }
  }
  c = 0;
  for (i = 0; i < 16; i++) {
    var v = out[i] + key[16 + i] + c;
    out[i] = v & 255;
    c = v >>> 8;
  }
  return out;
}

// ------------------------------------------------------ ChaCha20-Poly1305

function pad16(length) {
  return (16 - (length % 16)) % 16;
}

function writeLE64(out, offset, value) {
  var low = value % 4294967296;
  var high = Math.floor(value / 4294967296);
  for (var i = 0; i < 4; i++) {
    out[offset + i] = (low >>> (8 * i)) & 255;
    out[offset + 4 + i] = (high >>> (8 * i)) & 255;
  }
}

function aeadTag(key, nonce, aad, ciphertext) {
  var otk = chacha20Block(key, nonce, 0).subarray(0, 32);
  var macData = new Uint8Array(aad.length + pad16(aad.length) + ciphertext.length + pad16(ciphertext.length) + 16);
  var offset = 0;
  macData.set(aad, offset);
  offset += aad.length + pad16(aad.length);
  macData.set(ciphertext, offset);
  offset += ciphertext.length + pad16(ciphertext.length);
  writeLE64(macData, offset, aad.length);
  writeLE64(macData, offset + 8, ciphertext.length);
  var tag = poly1305(otk, macData);
  otk.fill(0);
  return tag;
}

/** Returns ciphertext followed by the 16-byte tag. */
function aeadEncrypt(key, nonce, plaintext, aad) {
  plaintext = toBytes(plaintext);
  aad = toBytes(aad);
  var ciphertext = chacha20(key, nonce, plaintext, 1);
  var tag = aeadTag(key, nonce, aad, ciphertext);
  var out = new Uint8Array(ciphertext.length + 16);
  out.set(ciphertext);
  out.set(tag, ciphertext.length);
  return out;
}

/** Takes ciphertext followed by the tag; returns the plaintext or null when the tag is wrong. */
function aeadDecrypt(key, nonce, sealed, aad) {
  sealed = toBytes(sealed);
  aad = toBytes(aad);
  if (sealed.length < 16) return null;
  var ciphertext = sealed.subarray(0, sealed.length - 16);
  var tag = aeadTag(key, nonce, aad, ciphertext);
  if (!util.equal(tag, sealed.subarray(sealed.length - 16))) return null;
  return chacha20(key, nonce, ciphertext, 1);
}

module.exports = {
  chacha20: chacha20,
  chacha20Block: chacha20Block,
  poly1305: poly1305,
  chacha20poly1305: {
    encrypt: aeadEncrypt,
    decrypt: aeadDecrypt,
  },
};
