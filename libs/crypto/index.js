// OpenIoTHub shared library "crypto": pure JavaScript cryptography for mini
// programs. See README.md for the API, sources and licenses.
//
// Copy the whole directory to utils/libs/crypto/ and require this file, or
// require a single module (hash.js, aes.js, ...) to load less code.

'use strict';

var util = require('./util.js');
var random = require('./random.js');
var hash = require('./hash.js');
var aes = require('./aes.js');
var chacha = require('./chacha.js');
var curve25519 = require('./curve25519.js');
var bignum = require('./bignum.js');
var srp = require('./srp.js');
var noise = require('./noise.js');

module.exports = {
  version: '1.0.0',
  CryptoError: util.CryptoError,
  bytes: {
    fromHex: util.fromHex,
    toHex: util.toHex,
    fromBase64: util.fromBase64,
    toBase64: util.toBase64,
    fromText: util.fromText,
    toText: util.toText,
    concat: util.concat,
    equal: util.equal,
    wipe: util.wipe,
  },
  random: random,
  randomBytes: random.bytes,
  md5: hash.md5,
  sha1: hash.sha1,
  sha256: hash.sha256,
  sha512: hash.sha512,
  hmac: hash.hmac,
  hkdf: hash.hkdf,
  pbkdf2: hash.pbkdf2,
  aes: aes,
  chacha20: chacha.chacha20,
  poly1305: chacha.poly1305,
  chacha20poly1305: chacha.chacha20poly1305,
  x25519: curve25519.x25519,
  ed25519: curve25519.ed25519,
  bignum: bignum,
  srp: srp,
  noise: noise,
};
