// X25519 (RFC 7748) and Ed25519 (RFC 8032).
//
// Ported from TweetNaCl-js 0.14.5 (Dmitry Chestnykh and Devi Mandiri, from
// TweetNaCl 20140427 by Bernstein, van Gastel, Janssen, Lange, Schwabe and
// Smetsers), which is in the public domain. Field elements are sixteen
// 16-bit limbs held in a Float64Array. The carry in modL uses Math.floor as
// in later TweetNaCl-js releases so that large intermediate values stay
// exact. Verification also rejects a signature whose S is not below the
// group order, as RFC 8032 requires.

'use strict';

var util = require('./util.js');
var hash = require('./hash.js');
var random = require('./random.js');

var CryptoError = util.CryptoError;
var sha512 = hash.sha512;

function gf(init) {
  var r = new Float64Array(16);
  if (init) for (var i = 0; i < init.length; i++) r[i] = init[i];
  return r;
}

var BASE_POINT = new Uint8Array(32);
BASE_POINT[0] = 9;

var gf0 = gf();
var gf1 = gf([1]);
var _121665 = gf([0xdb41, 1]);
var D = gf([0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070, 0xe898, 0x7779, 0x4079, 0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203]);
var D2 = gf([0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283, 0x149a, 0x00e0, 0xd130, 0xeef3, 0x80f2, 0x198e, 0xfce7, 0x56df, 0xd9dc, 0x2406]);
var X = gf([0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525, 0xc760, 0x692c, 0xdc5c, 0xfdd6, 0xe231, 0xc0a4, 0x53fe, 0xcd6e, 0x36d3, 0x2169]);
var Y = gf([0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666]);
var I = gf([0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43, 0xd7a7, 0x3dfb, 0x0099, 0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83]);

// --------------------------------------------------------- field arithmetic

function verify32(x, y) {
  var d = 0;
  for (var i = 0; i < 32; i++) d |= x[i] ^ y[i];
  return (1 & ((d - 1) >>> 8)) - 1;
}

function set25519(r, a) {
  for (var i = 0; i < 16; i++) r[i] = a[i] | 0;
}

function car25519(o) {
  var c = 1;
  for (var i = 0; i < 16; i++) {
    var v = o[i] + c + 65535;
    c = Math.floor(v / 65536);
    o[i] = v - c * 65536;
  }
  o[0] += c - 1 + 37 * (c - 1);
}

function sel25519(p, q, b) {
  var c = ~(b - 1);
  for (var i = 0; i < 16; i++) {
    var t = c & (p[i] ^ q[i]);
    p[i] ^= t;
    q[i] ^= t;
  }
}

function pack25519(o, n) {
  var i;
  var m = gf();
  var t = gf();
  for (i = 0; i < 16; i++) t[i] = n[i];
  car25519(t);
  car25519(t);
  car25519(t);
  for (var j = 0; j < 2; j++) {
    m[0] = t[0] - 0xffed;
    for (i = 1; i < 15; i++) {
      m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
      m[i - 1] &= 0xffff;
    }
    m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
    var b = (m[15] >> 16) & 1;
    m[14] &= 0xffff;
    sel25519(t, m, 1 - b);
  }
  for (i = 0; i < 16; i++) {
    o[2 * i] = t[i] & 0xff;
    o[2 * i + 1] = t[i] >> 8;
  }
}

function neq25519(a, b) {
  var c = new Uint8Array(32);
  var d = new Uint8Array(32);
  pack25519(c, a);
  pack25519(d, b);
  return verify32(c, d);
}

function par25519(a) {
  var d = new Uint8Array(32);
  pack25519(d, a);
  return d[0] & 1;
}

function unpack25519(o, n) {
  for (var i = 0; i < 16; i++) o[i] = n[2 * i] + (n[2 * i + 1] << 8);
  o[15] &= 0x7fff;
}

function A(o, a, b) {
  for (var i = 0; i < 16; i++) o[i] = a[i] + b[i];
}

function Z(o, a, b) {
  for (var i = 0; i < 16; i++) o[i] = a[i] - b[i];
}

var PRODUCT = new Float64Array(31);

function M(o, a, b) {
  var t = PRODUCT;
  var i;
  var j;
  for (i = 0; i < 31; i++) t[i] = 0;
  for (i = 0; i < 16; i++) {
    var ai = a[i];
    for (j = 0; j < 16; j++) t[i + j] += ai * b[j];
  }
  for (i = 0; i < 15; i++) t[i] += 38 * t[i + 16];
  for (i = 0; i < 16; i++) o[i] = t[i];
  car25519(o);
  car25519(o);
}

function S(o, a) {
  M(o, a, a);
}

function inv25519(o, i) {
  var c = gf();
  var a;
  for (a = 0; a < 16; a++) c[a] = i[a];
  for (a = 253; a >= 0; a--) {
    S(c, c);
    if (a !== 2 && a !== 4) M(c, c, i);
  }
  for (a = 0; a < 16; a++) o[a] = c[a];
}

function pow2523(o, i) {
  var c = gf();
  var a;
  for (a = 0; a < 16; a++) c[a] = i[a];
  for (a = 250; a >= 0; a--) {
    S(c, c);
    if (a !== 1) M(c, c, i);
  }
  for (a = 0; a < 16; a++) o[a] = c[a];
}

// ------------------------------------------------------------------ X25519

function scalarMultRaw(q, n, p) {
  var z = new Uint8Array(32);
  var x = new Float64Array(80);
  var r;
  var i;
  var a = gf();
  var b = gf();
  var c = gf();
  var d = gf();
  var e = gf();
  var f = gf();
  for (i = 0; i < 31; i++) z[i] = n[i];
  z[31] = (n[31] & 127) | 64;
  z[0] &= 248;
  unpack25519(x, p);
  for (i = 0; i < 16; i++) {
    b[i] = x[i];
    d[i] = a[i] = c[i] = 0;
  }
  a[0] = d[0] = 1;
  for (i = 254; i >= 0; --i) {
    r = (z[i >>> 3] >>> (i & 7)) & 1;
    sel25519(a, b, r);
    sel25519(c, d, r);
    A(e, a, c);
    Z(a, a, c);
    A(c, b, d);
    Z(b, b, d);
    S(d, e);
    S(f, a);
    M(a, c, a);
    M(c, b, e);
    A(e, a, c);
    Z(a, a, c);
    S(b, a);
    Z(c, d, f);
    M(a, c, _121665);
    A(a, a, d);
    M(c, c, a);
    M(a, d, f);
    M(d, b, x);
    S(b, e);
    sel25519(a, b, r);
    sel25519(c, d, r);
  }
  for (i = 0; i < 16; i++) {
    x[i + 16] = a[i];
    x[i + 32] = c[i];
    x[i + 48] = b[i];
    x[i + 64] = d[i];
  }
  var x32 = x.subarray(32);
  var x16 = x.subarray(16);
  inv25519(x32, x32);
  M(x16, x16, x32);
  pack25519(q, x16);
  z.fill(0);
}

/** X25519(scalar, u) of RFC 7748; both 32 bytes. */
function scalarMult(scalar, point) {
  scalar = util.toBytesOfLength(scalar, 32, 'the X25519 scalar');
  point = util.toBytesOfLength(point, 32, 'the X25519 point');
  var out = new Uint8Array(32);
  scalarMultRaw(out, scalar, point);
  return out;
}

function x25519PublicKey(secretKey) {
  return scalarMult(secretKey, BASE_POINT);
}

/**
 * The Diffie-Hellman shared secret. Throws a CryptoError with the code
 * `bad_public_key` when the result is all zeros (a low-order peer key).
 */
function x25519SharedKey(secretKey, publicKey) {
  var shared = scalarMult(secretKey, publicKey);
  var zero = 0;
  for (var i = 0; i < 32; i++) zero |= shared[i];
  if (zero === 0) throw CryptoError('bad_public_key', 'the X25519 public key has low order');
  return shared;
}

/** A key pair from the given 32-byte secret, or from a random one. */
function x25519KeyPair(secretKey) {
  var secret = secretKey === undefined ? random.bytes(32) : new Uint8Array(util.toBytesOfLength(secretKey, 32, 'the X25519 secret key'));
  return { secretKey: secret, publicKey: x25519PublicKey(secret) };
}

// ----------------------------------------------------------------- Ed25519

function add(p, q) {
  var a = gf();
  var b = gf();
  var c = gf();
  var d = gf();
  var e = gf();
  var f = gf();
  var g = gf();
  var h = gf();
  var t = gf();
  Z(a, p[1], p[0]);
  Z(t, q[1], q[0]);
  M(a, a, t);
  A(b, p[0], p[1]);
  A(t, q[0], q[1]);
  M(b, b, t);
  M(c, p[3], q[3]);
  M(c, c, D2);
  M(d, p[2], q[2]);
  A(d, d, d);
  Z(e, b, a);
  Z(f, d, c);
  A(g, d, c);
  A(h, b, a);
  M(p[0], e, f);
  M(p[1], h, g);
  M(p[2], g, f);
  M(p[3], e, h);
}

function cswap(p, q, b) {
  for (var i = 0; i < 4; i++) sel25519(p[i], q[i], b);
}

function pack(r, p) {
  var tx = gf();
  var ty = gf();
  var zi = gf();
  inv25519(zi, p[2]);
  M(tx, p[0], zi);
  M(ty, p[1], zi);
  pack25519(r, ty);
  r[31] ^= par25519(tx) << 7;
}

function scalarmult(p, q, s) {
  set25519(p[0], gf0);
  set25519(p[1], gf1);
  set25519(p[2], gf1);
  set25519(p[3], gf0);
  for (var i = 255; i >= 0; --i) {
    var b = (s[(i / 8) | 0] >> (i & 7)) & 1;
    cswap(p, q, b);
    add(q, p);
    add(p, p);
    cswap(p, q, b);
  }
}

function scalarbase(p, s) {
  var q = [gf(), gf(), gf(), gf()];
  set25519(q[0], X);
  set25519(q[1], Y);
  set25519(q[2], gf1);
  M(q[3], X, Y);
  scalarmult(p, q, s);
}

var L = new Float64Array([
  0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
]);

function modL(r, x) {
  var carry;
  var i;
  var j;
  var k;
  for (i = 63; i >= 32; --i) {
    carry = 0;
    for (j = i - 32, k = i - 12; j < k; ++j) {
      x[j] += carry - 16 * x[i] * L[j - (i - 32)];
      carry = Math.floor((x[j] + 128) / 256);
      x[j] -= carry * 256;
    }
    x[j] += carry;
    x[i] = 0;
  }
  carry = 0;
  for (j = 0; j < 32; j++) {
    x[j] += carry - (x[31] >> 4) * L[j];
    carry = x[j] >> 8;
    x[j] &= 255;
  }
  for (j = 0; j < 32; j++) x[j] -= carry * L[j];
  for (i = 0; i < 32; i++) {
    x[i + 1] += x[i] >> 8;
    r[i] = x[i] & 255;
  }
}

function reduce(r) {
  var x = new Float64Array(64);
  var i;
  for (i = 0; i < 64; i++) x[i] = r[i];
  for (i = 0; i < 64; i++) r[i] = 0;
  modL(r, x);
}

function unpackneg(r, p) {
  var t = gf();
  var chk = gf();
  var num = gf();
  var den = gf();
  var den2 = gf();
  var den4 = gf();
  var den6 = gf();
  set25519(r[2], gf1);
  unpack25519(r[1], p);
  S(num, r[1]);
  M(den, num, D);
  Z(num, num, r[2]);
  A(den, r[2], den);
  S(den2, den);
  S(den4, den2);
  M(den6, den4, den2);
  M(t, den6, num);
  M(t, t, den);
  pow2523(t, t);
  M(t, t, num);
  M(t, t, den);
  M(t, t, den);
  M(r[0], t, den);
  S(chk, r[0]);
  M(chk, chk, den);
  if (neq25519(chk, num)) M(r[0], r[0], I);
  S(chk, r[0]);
  M(chk, chk, den);
  if (neq25519(chk, num)) return -1;
  if (par25519(r[0]) === p[31] >> 7) Z(r[0], gf0, r[0]);
  M(r[3], r[0], r[1]);
  return 0;
}

/** The secret scalar and the nonce prefix of RFC 8032 5.1.5, from the 32-byte seed. */
function expandSeed(seed) {
  var d = sha512(seed);
  d[0] &= 248;
  d[31] &= 127;
  d[31] |= 64;
  return d;
}

function seedOf(secretKey) {
  var key = util.toBytes(secretKey, 'the Ed25519 secret key');
  if (key.length !== 32 && key.length !== 64) {
    throw CryptoError('bad_length', 'the Ed25519 secret key must be a 32-byte seed (or 64 bytes, seed then public key)');
  }
  return key.subarray(0, 32);
}

function publicKeyFromExpanded(d) {
  var p = [gf(), gf(), gf(), gf()];
  var pk = new Uint8Array(32);
  scalarbase(p, d);
  pack(pk, p);
  return pk;
}

/** The 32-byte public key of a 32-byte seed (or of a 64-byte seed-and-public-key). */
function ed25519PublicKey(secretKey) {
  var d = expandSeed(seedOf(secretKey));
  var pk = publicKeyFromExpanded(d);
  d.fill(0);
  return pk;
}

/** A key pair from the given 32-byte seed, or from a random one. secretKey is the seed. */
function ed25519KeyPair(seed) {
  var secret = seed === undefined ? random.bytes(32) : new Uint8Array(util.toBytesOfLength(seed, 32, 'the Ed25519 seed'));
  return { secretKey: secret, publicKey: ed25519PublicKey(secret) };
}

/**
 * Signs message; returns the 64-byte signature. secretKey is the 32-byte
 * seed. A 64-byte key is accepted too; the public key is always derived
 * from its first 32 bytes again.
 */
function ed25519Sign(secretKey, message) {
  message = util.toBytes(message);
  var d = expandSeed(seedOf(secretKey));
  var pk = publicKeyFromExpanded(d);
  var n = message.length;
  var sm = new Uint8Array(64 + n);
  var i;
  var j;
  sm.set(message, 64);
  sm.set(d.subarray(32, 64), 32);
  var r = sha512(sm.subarray(32));
  reduce(r);
  var p = [gf(), gf(), gf(), gf()];
  scalarbase(p, r);
  pack(sm, p);
  sm.set(pk, 32);
  var h = sha512(sm);
  reduce(h);
  var x = new Float64Array(64);
  for (i = 0; i < 32; i++) x[i] = r[i];
  for (i = 0; i < 32; i++) {
    for (j = 0; j < 32; j++) x[i + j] += h[i] * d[j];
  }
  modL(sm.subarray(32), x);
  d.fill(0);
  r.fill(0);
  return new Uint8Array(sm.subarray(0, 64));
}

function scalarBelowOrder(s) {
  for (var i = 31; i >= 0; i--) {
    if (s[i] < L[i]) return true;
    if (s[i] > L[i]) return false;
  }
  return false;
}

/** Returns true when signature is a valid Ed25519 signature of message under publicKey. */
function ed25519Verify(publicKey, message, signature) {
  publicKey = util.toBytes(publicKey, 'the Ed25519 public key');
  signature = util.toBytes(signature, 'the signature');
  message = util.toBytes(message);
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  if (!scalarBelowOrder(signature.subarray(32))) return false;
  var q = [gf(), gf(), gf(), gf()];
  if (unpackneg(q, publicKey)) return false;
  var m = new Uint8Array(64 + message.length);
  m.set(signature.subarray(0, 32));
  m.set(publicKey, 32);
  m.set(message, 64);
  var h = sha512(m);
  reduce(h);
  var p = [gf(), gf(), gf(), gf()];
  scalarmult(p, q, h);
  scalarbase(q, signature.subarray(32));
  add(p, q);
  var t = new Uint8Array(32);
  pack(t, p);
  return verify32(signature, t) === 0;
}

module.exports = {
  x25519: {
    scalarMult: scalarMult,
    publicKey: x25519PublicKey,
    sharedKey: x25519SharedKey,
    keyPair: x25519KeyPair,
  },
  ed25519: {
    publicKey: ed25519PublicKey,
    keyPair: ed25519KeyPair,
    sign: ed25519Sign,
    verify: ed25519Verify,
  },
};
