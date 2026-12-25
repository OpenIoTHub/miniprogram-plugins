'use strict';

const noble = require('./noble.js');
const wire = require('./wire.js');

const DIGEST_INFO = Uint8Array.from([
  0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20,
]);

const ZERO = BigInt(0);
const ONE = BigInt(1);
const EIGHT = BigInt(8);
const BYTE_MASK = BigInt(0xff);

function big(bytes) {
  let value = ZERO;
  for (let i = 0; i < bytes.length; i++) value = (value << EIGHT) | BigInt(bytes[i]);
  return value;
}

function bytesOf(value, width) {
  const out = new Uint8Array(width);
  let rest = value;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = Number(rest & BYTE_MASK);
    rest >>= EIGHT;
  }
  return out;
}

/** PKCS#1 v1.5 SHA-256 verification of an SSH rsa-sha2-256 signature. */
function verifySha256(modulus, exponent, signature, message) {
  let mod = modulus;
  while (mod.length > 1 && mod[0] === 0) mod = mod.subarray(1);
  if (!mod.length || !exponent.length || signature.length !== mod.length) return false;
  const n = big(mod);
  const e = big(exponent);
  const s = big(signature);
  if (s >= n) return false;
  const encoded = bytesOf(modPow(s, e, n), mod.length);
  const digest = wire.concat([DIGEST_INFO, noble.sha256(message)]);
  if (encoded[0] !== 0x00 || encoded[1] !== 0x01) return false;
  let at = 2;
  let padding = 0;
  while (at < encoded.length && encoded[at] === 0xff) {
    padding += 1;
    at += 1;
  }
  if (padding < 8 || encoded[at] !== 0x00) return false;
  return wire.equal(encoded.subarray(at + 1), digest);
}

function modPow(base, exp, mod) {
  let result = ONE;
  let value = base % mod;
  let power = exp;
  while (power > ZERO) {
    if (power & ONE) result = (result * value) % mod;
    value = (value * value) % mod;
    power >>= ONE;
  }
  return result;
}

module.exports = { verifySha256 };
