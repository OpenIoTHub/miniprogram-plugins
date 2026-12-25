// AES-128/192/256 (FIPS 197) and the modes ECB, CBC (NIST SP 800-38A, with
// PKCS#7 padding unless turned off), CTR, GCM (SP 800-38D) and CCM
// (SP 800-38C, RFC 3610).
//
// The S-boxes and the round tables are computed when the module loads.

'use strict';

var util = require('./util.js');

var toBytes = util.toBytes;
var CryptoError = util.CryptoError;

// ------------------------------------------------------------------ tables

var SBOX = new Uint8Array(256);
var INV_SBOX = new Uint8Array(256);
var TE0 = new Int32Array(256);
var TE1 = new Int32Array(256);
var TE2 = new Int32Array(256);
var TE3 = new Int32Array(256);
var TD0 = new Int32Array(256);
var TD1 = new Int32Array(256);
var TD2 = new Int32Array(256);
var TD3 = new Int32Array(256);

function xtime(a) {
  return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
}

function rotr8(word) {
  return (word >>> 8) | (word << 24);
}

(function buildTables() {
  var exp = new Uint8Array(256);
  var log = new Uint8Array(256);
  var x = 1;
  var i;
  // 3 generates the multiplicative group of GF(2^8).
  for (i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x ^= xtime(x);
  }
  function mul(a, b) {
    if (a === 0 || b === 0) return 0;
    return exp[(log[a] + log[b]) % 255];
  }
  for (i = 0; i < 256; i++) {
    var inv = i === 0 ? 0 : exp[(255 - log[i]) % 255];
    var s = inv;
    for (var k = 1; k <= 4; k++) s ^= ((inv << k) | (inv >>> (8 - k))) & 0xff;
    s ^= 0x63;
    SBOX[i] = s;
    INV_SBOX[s] = i;
  }
  for (i = 0; i < 256; i++) {
    var e = SBOX[i];
    var enc = (mul(e, 2) << 24) | (e << 16) | (e << 8) | mul(e, 3);
    TE0[i] = enc;
    TE1[i] = rotr8(enc);
    TE2[i] = rotr8(rotr8(enc));
    TE3[i] = rotr8(rotr8(rotr8(enc)));
    var d = INV_SBOX[i];
    var dec = (mul(d, 14) << 24) | (mul(d, 9) << 16) | (mul(d, 13) << 8) | mul(d, 11);
    TD0[i] = dec;
    TD1[i] = rotr8(dec);
    TD2[i] = rotr8(rotr8(dec));
    TD3[i] = rotr8(rotr8(rotr8(dec)));
  }
})();

function subWord(w) {
  return (SBOX[w >>> 24] << 24) | (SBOX[(w >>> 16) & 255] << 16) | (SBOX[(w >>> 8) & 255] << 8) | SBOX[w & 255];
}

function readBE32(data, offset) {
  return (data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3];
}

function writeBE32(out, offset, value) {
  out[offset] = value >>> 24;
  out[offset + 1] = (value >>> 16) & 255;
  out[offset + 2] = (value >>> 8) & 255;
  out[offset + 3] = value & 255;
}

// ------------------------------------------------------------------- a key

/** An expanded AES key. Create with aes.create(key) to reuse it across calls. */
function AesKey(key) {
  key = toBytes(key, 'the AES key');
  var nk = key.length / 4;
  if (key.length !== 16 && key.length !== 24 && key.length !== 32) {
    throw CryptoError('bad_length', 'the AES key must be 16, 24 or 32 bytes');
  }
  var rounds = nk + 6;
  var total = 4 * (rounds + 1);
  var enc = new Int32Array(total);
  var i;
  for (i = 0; i < nk; i++) enc[i] = readBE32(key, 4 * i);
  var rcon = 1;
  for (i = nk; i < total; i++) {
    var t = enc[i - 1];
    if (i % nk === 0) {
      t = subWord((t << 8) | (t >>> 24)) ^ (rcon << 24);
      rcon = xtime(rcon);
    } else if (nk > 6 && i % nk === 4) {
      t = subWord(t);
    }
    enc[i] = enc[i - nk] ^ t;
  }
  this.rounds = rounds;
  this.keySize = key.length;
  this.enc = enc;
  this.dec = null;
}

AesKey.prototype.decryptionKeys = function () {
  if (this.dec) return this.dec;
  var rounds = this.rounds;
  var enc = this.enc;
  var dec = new Int32Array(enc.length);
  for (var r = 0; r <= rounds; r++) {
    for (var j = 0; j < 4; j++) {
      var w = enc[4 * (rounds - r) + j];
      if (r > 0 && r < rounds) {
        w = TD0[SBOX[w >>> 24]] ^ TD1[SBOX[(w >>> 16) & 255]] ^ TD2[SBOX[(w >>> 8) & 255]] ^ TD3[SBOX[w & 255]];
      }
      dec[4 * r + j] = w;
    }
  }
  this.dec = dec;
  return dec;
};

/** Encrypts the 16 bytes at input[inOffset] into output[outOffset]. */
AesKey.prototype.encryptBlock = function (input, inOffset, output, outOffset) {
  var k = this.enc;
  var s0 = readBE32(input, inOffset) ^ k[0];
  var s1 = readBE32(input, inOffset + 4) ^ k[1];
  var s2 = readBE32(input, inOffset + 8) ^ k[2];
  var s3 = readBE32(input, inOffset + 12) ^ k[3];
  var t0;
  var t1;
  var t2;
  var t3;
  var p = 4;
  for (var r = 1; r < this.rounds; r++) {
    t0 = TE0[s0 >>> 24] ^ TE1[(s1 >>> 16) & 255] ^ TE2[(s2 >>> 8) & 255] ^ TE3[s3 & 255] ^ k[p];
    t1 = TE0[s1 >>> 24] ^ TE1[(s2 >>> 16) & 255] ^ TE2[(s3 >>> 8) & 255] ^ TE3[s0 & 255] ^ k[p + 1];
    t2 = TE0[s2 >>> 24] ^ TE1[(s3 >>> 16) & 255] ^ TE2[(s0 >>> 8) & 255] ^ TE3[s1 & 255] ^ k[p + 2];
    t3 = TE0[s3 >>> 24] ^ TE1[(s0 >>> 16) & 255] ^ TE2[(s1 >>> 8) & 255] ^ TE3[s2 & 255] ^ k[p + 3];
    s0 = t0;
    s1 = t1;
    s2 = t2;
    s3 = t3;
    p += 4;
  }
  t0 = ((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 255] << 16) | (SBOX[(s2 >>> 8) & 255] << 8) | SBOX[s3 & 255]) ^ k[p];
  t1 = ((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 255] << 16) | (SBOX[(s3 >>> 8) & 255] << 8) | SBOX[s0 & 255]) ^ k[p + 1];
  t2 = ((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 255] << 16) | (SBOX[(s0 >>> 8) & 255] << 8) | SBOX[s1 & 255]) ^ k[p + 2];
  t3 = ((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 255] << 16) | (SBOX[(s1 >>> 8) & 255] << 8) | SBOX[s2 & 255]) ^ k[p + 3];
  writeBE32(output, outOffset, t0);
  writeBE32(output, outOffset + 4, t1);
  writeBE32(output, outOffset + 8, t2);
  writeBE32(output, outOffset + 12, t3);
};

/** Decrypts the 16 bytes at input[inOffset] into output[outOffset]. */
AesKey.prototype.decryptBlock = function (input, inOffset, output, outOffset) {
  var k = this.decryptionKeys();
  var s0 = readBE32(input, inOffset) ^ k[0];
  var s1 = readBE32(input, inOffset + 4) ^ k[1];
  var s2 = readBE32(input, inOffset + 8) ^ k[2];
  var s3 = readBE32(input, inOffset + 12) ^ k[3];
  var t0;
  var t1;
  var t2;
  var t3;
  var p = 4;
  for (var r = 1; r < this.rounds; r++) {
    t0 = TD0[s0 >>> 24] ^ TD1[(s3 >>> 16) & 255] ^ TD2[(s2 >>> 8) & 255] ^ TD3[s1 & 255] ^ k[p];
    t1 = TD0[s1 >>> 24] ^ TD1[(s0 >>> 16) & 255] ^ TD2[(s3 >>> 8) & 255] ^ TD3[s2 & 255] ^ k[p + 1];
    t2 = TD0[s2 >>> 24] ^ TD1[(s1 >>> 16) & 255] ^ TD2[(s0 >>> 8) & 255] ^ TD3[s3 & 255] ^ k[p + 2];
    t3 = TD0[s3 >>> 24] ^ TD1[(s2 >>> 16) & 255] ^ TD2[(s1 >>> 8) & 255] ^ TD3[s0 & 255] ^ k[p + 3];
    s0 = t0;
    s1 = t1;
    s2 = t2;
    s3 = t3;
    p += 4;
  }
  t0 = ((INV_SBOX[s0 >>> 24] << 24) | (INV_SBOX[(s3 >>> 16) & 255] << 16) | (INV_SBOX[(s2 >>> 8) & 255] << 8) | INV_SBOX[s1 & 255]) ^ k[p];
  t1 = ((INV_SBOX[s1 >>> 24] << 24) | (INV_SBOX[(s0 >>> 16) & 255] << 16) | (INV_SBOX[(s3 >>> 8) & 255] << 8) | INV_SBOX[s2 & 255]) ^ k[p + 1];
  t2 = ((INV_SBOX[s2 >>> 24] << 24) | (INV_SBOX[(s1 >>> 16) & 255] << 16) | (INV_SBOX[(s0 >>> 8) & 255] << 8) | INV_SBOX[s3 & 255]) ^ k[p + 2];
  t3 = ((INV_SBOX[s3 >>> 24] << 24) | (INV_SBOX[(s2 >>> 16) & 255] << 16) | (INV_SBOX[(s1 >>> 8) & 255] << 8) | INV_SBOX[s0 & 255]) ^ k[p + 3];
  writeBE32(output, outOffset, t0);
  writeBE32(output, outOffset + 4, t1);
  writeBE32(output, outOffset + 8, t2);
  writeBE32(output, outOffset + 12, t3);
};

function keyOf(key) {
  return key instanceof AesKey ? key : new AesKey(key);
}

function create(key) {
  return new AesKey(key);
}

// ------------------------------------------------------------ ECB and CBC

function usePadding(options) {
  return !(options && options.padding === false);
}

function pkcs7Pad(data) {
  var pad = 16 - (data.length % 16);
  var out = new Uint8Array(data.length + pad);
  out.set(data);
  for (var i = data.length; i < out.length; i++) out[i] = pad;
  return out;
}

function pkcs7Unpad(data) {
  if (data.length === 0) throw CryptoError('bad_padding', 'the PKCS#7 padding is wrong');
  var pad = data[data.length - 1];
  var bad = pad === 0 || pad > 16 ? 1 : 0;
  for (var i = 1; i <= 16 && i <= data.length; i++) {
    if (i <= pad && data[data.length - i] !== pad) bad = 1;
  }
  if (bad || pad > data.length) throw CryptoError('bad_padding', 'the PKCS#7 padding is wrong');
  return data.subarray(0, data.length - pad);
}

function checkBlocks(data) {
  if (data.length % 16 !== 0) {
    throw CryptoError('bad_length', 'the data must be a multiple of 16 bytes');
  }
}

function ecbEncrypt(key, data, options) {
  var k = keyOf(key);
  data = toBytes(data);
  if (usePadding(options)) data = pkcs7Pad(data);
  else checkBlocks(data);
  var out = new Uint8Array(data.length);
  for (var i = 0; i < data.length; i += 16) k.encryptBlock(data, i, out, i);
  return out;
}

function ecbDecrypt(key, data, options) {
  var k = keyOf(key);
  data = toBytes(data);
  checkBlocks(data);
  var out = new Uint8Array(data.length);
  for (var i = 0; i < data.length; i += 16) k.decryptBlock(data, i, out, i);
  return usePadding(options) ? pkcs7Unpad(out) : out;
}

function cbcEncrypt(key, iv, data, options) {
  var k = keyOf(key);
  iv = util.toBytesOfLength(iv, 16, 'the CBC IV');
  data = toBytes(data);
  if (usePadding(options)) data = pkcs7Pad(data);
  else checkBlocks(data);
  var out = new Uint8Array(data.length);
  var block = new Uint8Array(iv);
  for (var i = 0; i < data.length; i += 16) {
    for (var j = 0; j < 16; j++) block[j] ^= data[i + j];
    k.encryptBlock(block, 0, out, i);
    block.set(out.subarray(i, i + 16));
  }
  return out;
}

function cbcDecrypt(key, iv, data, options) {
  var k = keyOf(key);
  iv = util.toBytesOfLength(iv, 16, 'the CBC IV');
  data = toBytes(data);
  checkBlocks(data);
  var out = new Uint8Array(data.length);
  for (var i = 0; i < data.length; i += 16) {
    k.decryptBlock(data, i, out, i);
    for (var j = 0; j < 16; j++) out[i + j] ^= i === 0 ? iv[j] : data[i - 16 + j];
  }
  return usePadding(options) ? pkcs7Unpad(out) : out;
}

// --------------------------------------------------------------------- CTR

function increment(counter, from) {
  for (var i = 15; i >= from; i--) {
    counter[i] = (counter[i] + 1) & 255;
    if (counter[i] !== 0) break;
  }
}

/** XORs data with the key stream that starts at `counter` and counts from byte `from` (0 = whole block). */
function ctrStream(k, counter, data, from) {
  var out = new Uint8Array(data.length);
  var stream = new Uint8Array(16);
  for (var i = 0; i < data.length; i += 16) {
    k.encryptBlock(counter, 0, stream, 0);
    var end = Math.min(16, data.length - i);
    for (var j = 0; j < end; j++) out[i + j] = data[i + j] ^ stream[j];
    increment(counter, from);
  }
  return out;
}

/**
 * CTR mode: XORs data with the key stream. The 16-byte initial counter block
 * is incremented as one 128-bit big-endian number. Encryption and decryption
 * are the same operation.
 */
function ctr(key, iv, data) {
  var k = keyOf(key);
  var counter = new Uint8Array(util.toBytesOfLength(iv, 16, 'the CTR counter block'));
  return ctrStream(k, counter, toBytes(data), 0);
}

// --------------------------------------------------------------------- GCM

/** Multiplies x by y in GF(2^128) as GCM defines it; both are 4 big-endian words. */
function gfMultiply(x, y, out) {
  var z0 = 0;
  var z1 = 0;
  var z2 = 0;
  var z3 = 0;
  var v0 = y[0];
  var v1 = y[1];
  var v2 = y[2];
  var v3 = y[3];
  for (var i = 0; i < 128; i++) {
    if ((x[i >>> 5] >>> (31 - (i & 31))) & 1) {
      z0 ^= v0;
      z1 ^= v1;
      z2 ^= v2;
      z3 ^= v3;
    }
    var lsb = v3 & 1;
    v3 = (v3 >>> 1) | (v2 << 31);
    v2 = (v2 >>> 1) | (v1 << 31);
    v1 = (v1 >>> 1) | (v0 << 31);
    v0 = v0 >>> 1;
    if (lsb) v0 ^= 0xe1000000;
  }
  out[0] = z0;
  out[1] = z1;
  out[2] = z2;
  out[3] = z3;
}

function Ghash(h) {
  this.h = [readBE32(h, 0), readBE32(h, 4), readBE32(h, 8), readBE32(h, 12)];
  this.y = [0, 0, 0, 0];
}

/** Absorbs data, zero-padded to whole blocks. */
Ghash.prototype.update = function (data) {
  var y = this.y;
  var block = new Uint8Array(16);
  for (var i = 0; i < data.length; i += 16) {
    block.fill(0);
    block.set(data.subarray(i, Math.min(i + 16, data.length)));
    y[0] ^= readBE32(block, 0);
    y[1] ^= readBE32(block, 4);
    y[2] ^= readBE32(block, 8);
    y[3] ^= readBE32(block, 12);
    gfMultiply(y, this.h, y);
  }
  return this;
};

Ghash.prototype.lengths = function (aadLength, textLength) {
  var block = new Uint8Array(16);
  writeBitLength(block, 0, aadLength);
  writeBitLength(block, 8, textLength);
  return this.update(block);
};

Ghash.prototype.digest = function () {
  var out = new Uint8Array(16);
  for (var i = 0; i < 4; i++) writeBE32(out, 4 * i, this.y[i]);
  return out;
};

function writeBitLength(out, offset, byteLength) {
  writeBE32(out, offset, Math.floor(byteLength / 0x20000000));
  writeBE32(out, offset + 4, (byteLength << 3) >>> 0);
}

function gcmTagLength(tagLength) {
  if (tagLength === undefined) return 16;
  if (tagLength < 4 || tagLength > 16 || Math.floor(tagLength) !== tagLength) {
    throw CryptoError('bad_length', 'the GCM tag must be 4 to 16 bytes');
  }
  return tagLength;
}

function gcmSetup(k, iv) {
  iv = toBytes(iv, 'the GCM IV');
  if (iv.length === 0) throw CryptoError('bad_length', 'the GCM IV must not be empty');
  var h = new Uint8Array(16);
  k.encryptBlock(h, 0, h, 0);
  var j0;
  if (iv.length === 12) {
    j0 = new Uint8Array(16);
    j0.set(iv);
    j0[15] = 1;
  } else {
    j0 = new Ghash(h).update(iv).lengths(0, iv.length).digest();
  }
  return { h: h, j0: j0 };
}

function gcmTag(k, setup, aad, ciphertext, tagLength) {
  var s = new Ghash(setup.h).update(aad).update(ciphertext).lengths(aad.length, ciphertext.length).digest();
  var tag = new Uint8Array(16);
  k.encryptBlock(setup.j0, 0, tag, 0);
  for (var i = 0; i < 16; i++) tag[i] ^= s[i];
  return tag.subarray(0, tagLength);
}

function gcmCounter(j0) {
  var counter = new Uint8Array(j0);
  increment(counter, 12);
  return counter;
}

/** Returns ciphertext followed by the tag (16 bytes unless tagLength says otherwise). */
function gcmEncrypt(key, iv, plaintext, aad, tagLength) {
  var k = keyOf(key);
  tagLength = gcmTagLength(tagLength);
  plaintext = toBytes(plaintext);
  aad = toBytes(aad);
  var setup = gcmSetup(k, iv);
  var ciphertext = ctrStream(k, gcmCounter(setup.j0), plaintext, 12);
  var tag = gcmTag(k, setup, aad, ciphertext, tagLength);
  var out = new Uint8Array(ciphertext.length + tagLength);
  out.set(ciphertext);
  out.set(tag, ciphertext.length);
  return out;
}

/** Takes ciphertext followed by the tag; returns the plaintext or null when the tag is wrong. */
function gcmDecrypt(key, iv, sealed, aad, tagLength) {
  var k = keyOf(key);
  tagLength = gcmTagLength(tagLength);
  sealed = toBytes(sealed);
  aad = toBytes(aad);
  if (sealed.length < tagLength) return null;
  var setup = gcmSetup(k, iv);
  var ciphertext = sealed.subarray(0, sealed.length - tagLength);
  var tag = gcmTag(k, setup, aad, ciphertext, tagLength);
  if (!util.equal(tag, sealed.subarray(sealed.length - tagLength))) return null;
  return ctrStream(k, gcmCounter(setup.j0), ciphertext, 12);
}

// --------------------------------------------------------------------- CCM

function ccmParameters(nonce, tagLength, textLength) {
  nonce = toBytes(nonce, 'the CCM nonce');
  if (nonce.length < 7 || nonce.length > 13) throw CryptoError('bad_length', 'the CCM nonce must be 7 to 13 bytes');
  if (tagLength === undefined) tagLength = 16;
  if (tagLength < 4 || tagLength > 16 || tagLength % 2 !== 0) {
    throw CryptoError('bad_length', 'the CCM tag must be 4, 6, 8, 10, 12, 14 or 16 bytes');
  }
  var lengthSize = 15 - nonce.length;
  if (lengthSize < 8 && textLength >= Math.pow(2, 8 * lengthSize)) {
    throw CryptoError('bad_length', 'the message is too long for this CCM nonce');
  }
  return { nonce: nonce, tagLength: tagLength, lengthSize: lengthSize };
}

function ccmMac(k, params, aad, plaintext) {
  var b0 = new Uint8Array(16);
  b0[0] = (aad.length > 0 ? 64 : 0) | (((params.tagLength - 2) / 2) << 3) | (params.lengthSize - 1);
  b0.set(params.nonce, 1);
  var length = plaintext.length;
  for (var i = 15; i > params.nonce.length; i--) {
    b0[i] = length % 256;
    length = Math.floor(length / 256);
  }
  var header;
  if (aad.length === 0) {
    header = new Uint8Array(0);
  } else if (aad.length < 0xff00) {
    header = new Uint8Array([aad.length >>> 8, aad.length & 255]);
  } else if (aad.length <= 0xffffffff) {
    header = new Uint8Array([0xff, 0xfe, 0, 0, 0, 0]);
    writeBE32(header, 2, aad.length);
  } else {
    header = new Uint8Array([0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]);
    writeBE32(header, 2, Math.floor(aad.length / 4294967296));
    writeBE32(header, 6, aad.length >>> 0);
  }
  var x = new Uint8Array(16);
  k.encryptBlock(b0, 0, x, 0);
  function absorb(data) {
    for (var offset = 0; offset < data.length; offset += 16) {
      var end = Math.min(16, data.length - offset);
      for (var j = 0; j < end; j++) x[j] ^= data[offset + j];
      k.encryptBlock(x, 0, x, 0);
    }
  }
  if (aad.length > 0) absorb(util.concat(header, aad));
  absorb(plaintext);
  return x;
}

function ccmCounter(params) {
  var a0 = new Uint8Array(16);
  a0[0] = params.lengthSize - 1;
  a0.set(params.nonce, 1);
  return a0;
}

/** Returns ciphertext followed by the tag (16 bytes unless tagLength says otherwise). */
function ccmEncrypt(key, nonce, plaintext, aad, tagLength) {
  var k = keyOf(key);
  plaintext = toBytes(plaintext);
  aad = toBytes(aad);
  var params = ccmParameters(nonce, tagLength, plaintext.length);
  var mac = ccmMac(k, params, aad, plaintext);
  var counter = ccmCounter(params);
  var s0 = new Uint8Array(16);
  k.encryptBlock(counter, 0, s0, 0);
  increment(counter, 1 + params.nonce.length);
  var ciphertext = ctrStream(k, counter, plaintext, 1 + params.nonce.length);
  var out = new Uint8Array(ciphertext.length + params.tagLength);
  out.set(ciphertext);
  for (var i = 0; i < params.tagLength; i++) out[ciphertext.length + i] = mac[i] ^ s0[i];
  return out;
}

/** Takes ciphertext followed by the tag; returns the plaintext or null when the tag is wrong. */
function ccmDecrypt(key, nonce, sealed, aad, tagLength) {
  var k = keyOf(key);
  sealed = toBytes(sealed);
  aad = toBytes(aad);
  var params = ccmParameters(nonce, tagLength, Math.max(0, sealed.length - (tagLength || 16)));
  if (sealed.length < params.tagLength) return null;
  var ciphertext = sealed.subarray(0, sealed.length - params.tagLength);
  var counter = ccmCounter(params);
  var s0 = new Uint8Array(16);
  k.encryptBlock(counter, 0, s0, 0);
  increment(counter, 1 + params.nonce.length);
  var plaintext = ctrStream(k, counter, ciphertext, 1 + params.nonce.length);
  var mac = ccmMac(k, params, aad, plaintext);
  var expected = new Uint8Array(params.tagLength);
  for (var i = 0; i < params.tagLength; i++) expected[i] = mac[i] ^ s0[i];
  if (!util.equal(expected, sealed.subarray(ciphertext.length))) {
    plaintext.fill(0);
    return null;
  }
  return plaintext;
}

module.exports = {
  create: create,
  AesKey: AesKey,
  ecb: { encrypt: ecbEncrypt, decrypt: ecbDecrypt },
  cbc: { encrypt: cbcEncrypt, decrypt: cbcDecrypt },
  ctr: ctr,
  gcm: { encrypt: gcmEncrypt, decrypt: gcmDecrypt },
  ccm: { encrypt: ccmEncrypt, decrypt: ccmDecrypt },
};
