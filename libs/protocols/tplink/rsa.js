// RSA for the handshake of TP-Link's AES transport: a 1024-bit key pair, its
// public key as a PEM SubjectPublicKeyInfo, and PKCS#1 v1.5 decryption of the
// session key the device sends back. Numbers are native BigInts made only
// with BigInt() calls (no literals, no **); without BigInt every call fails
// with `unsupported`.

'use strict';

var util = require('../../crypto/util.js');
var random = require('../../crypto/random.js');

function RsaError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

var Big = (function () {
  if (typeof BigInt !== 'function') return null;
  try {
    var big = BigInt;
    if ((big(3) * big(5) % big(7)).toString() !== '1') return null;
    return big;
  } catch (error) {
    return null;
  }
})();

var SMALL_PRIMES = (function () {
  var primes = [];
  for (var n = 3; primes.length < 300; n += 2) {
    var prime = true;
    for (var i = 0; i < primes.length && primes[i] * primes[i] <= n; i++) {
      if (n % primes[i] === 0) {
        prime = false;
        break;
      }
    }
    if (prime) primes.push(n);
  }
  return primes;
})();

function available() {
  return Big !== null;
}

function need() {
  if (!Big) throw RsaError('unsupported', 'this runtime has no BigInt, which the RSA handshake needs');
}

function fromBytes(data) {
  return data.length === 0 ? Big(0) : Big('0x' + util.toHex(data));
}

function toBytes(value, length) {
  var hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  var out = util.fromHex(hex);
  return length === undefined ? out : util.padLeft(out, length);
}

function modPow(base, exponent, modulus) {
  var zero = Big(0);
  var one = Big(1);
  var two = Big(2);
  var result = one;
  base %= modulus;
  while (exponent > zero) {
    if (exponent % two === one) result = (result * base) % modulus;
    exponent /= two;
    base = (base * base) % modulus;
  }
  return result;
}

/** a^-1 mod m, by the extended Euclidean algorithm. */
function inverse(a, m) {
  var zero = Big(0);
  var oldR = a % m;
  var r = m;
  var oldS = Big(1);
  var s = zero;
  while (r !== zero) {
    var q = oldR / r;
    var nextR = oldR - q * r;
    oldR = r;
    r = nextR;
    var nextS = oldS - q * s;
    oldS = s;
    s = nextS;
  }
  if (oldR !== Big(1)) return null;
  return ((oldS % m) + m) % m;
}

function gcd(a, b) {
  var zero = Big(0);
  while (b !== zero) {
    var t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** Miller-Rabin with `rounds` random bases. */
function probablyPrime(n, rounds) {
  var one = Big(1);
  var two = Big(2);
  var minusOne = n - one;
  var d = minusOne;
  var s = 0;
  while (d % two === Big(0)) {
    d /= two;
    s += 1;
  }
  var size = toBytes(n).length;
  for (var round = 0; round < rounds; round++) {
    var a = (fromBytes(random.bytes(size)) % (n - Big(3))) + two;
    var x = modPow(a, d, n);
    if (x === one || x === minusOne) continue;
    var witness = true;
    for (var i = 1; i < s; i++) {
      x = (x * x) % n;
      if (x === minusOne) {
        witness = false;
        break;
      }
    }
    if (witness) return false;
  }
  return true;
}

/** A random prime of `bits` bits (a multiple of 8) with the top two bits set. */
function randomPrime(bits, exponent) {
  var size = bits / 8;
  var one = Big(1);
  for (;;) {
    var candidate = random.bytes(size);
    candidate[0] |= 0xc0;
    candidate[size - 1] |= 1;
    var n = fromBytes(candidate);
    // Walk up to the next number no small prime divides.
    for (var step = 0; step < 2048; step += 2) {
      var m = n + Big(step);
      var composite = false;
      for (var i = 0; i < SMALL_PRIMES.length; i++) {
        if (m % Big(SMALL_PRIMES[i]) === Big(0)) {
          composite = true;
          break;
        }
      }
      if (composite) continue;
      if (gcd(m - one, exponent) !== one) continue;
      if (probablyPrime(m, 24)) return m;
    }
  }
}

/**
 * A key pair `{ n, e, d, p, q, dp, dq, qInverse, size }` (BigInts; size in
 * bytes). Needs `random` to be ready (crypto.random.ready(link)).
 */
function generate(bits) {
  need();
  bits = bits || 1024;
  var e = Big(65537);
  var one = Big(1);
  for (;;) {
    var p = randomPrime(bits / 2, e);
    var q = randomPrime(bits / 2, e);
    if (p === q) continue;
    if (p < q) {
      var t = p;
      p = q;
      q = t;
    }
    var n = p * q;
    if (toBytes(n).length !== bits / 8) continue;
    var d = inverse(e, (p - one) * (q - one));
    if (d === null) continue;
    return {
      n: n,
      e: e,
      d: d,
      p: p,
      q: q,
      dp: d % (p - one),
      dq: d % (q - one),
      qInverse: inverse(q, p),
      size: bits / 8,
    };
  }
}

// ---------------------------------------------------------------- DER, PEM

function derLength(length) {
  if (length < 0x80) return [length];
  var out = [];
  while (length > 0) {
    out.unshift(length & 0xff);
    length >>>= 8;
  }
  return [0x80 | out.length].concat(out);
}

function der(tag, content) {
  return util.concat(Uint8Array.from([tag].concat(derLength(content.length))), content);
}

function derInteger(value) {
  var data = toBytes(value);
  if (data[0] & 0x80) data = util.concat(Uint8Array.from([0]), data);
  return der(0x02, data);
}

// SEQUENCE { OID 1.2.840.113549.1.1.1 (rsaEncryption), NULL }
var RSA_ALGORITHM = util.fromHex('300d06092a864886f70d0101010500');

/** The SubjectPublicKeyInfo of the key, DER. */
function publicKeyDer(key) {
  var rsaKey = der(0x30, util.concat(derInteger(key.n), derInteger(key.e)));
  var bitString = der(0x03, util.concat(Uint8Array.from([0]), rsaKey));
  return der(0x30, util.concat(RSA_ALGORITHM, bitString));
}

/** The PEM TP-Link expects: the base64 on one line. */
function publicKeyPem(key) {
  return '-----BEGIN PUBLIC KEY-----\n' + util.toBase64(publicKeyDer(key)) + '\n-----END PUBLIC KEY-----\n';
}

/** PKCS#1 v1.5 decryption (with the CRT); fails with `failed` on a bad padding. */
function decrypt(key, cipher) {
  need();
  cipher = util.toBytes(cipher);
  if (cipher.length !== key.size) throw RsaError('failed', 'the RSA message has ' + cipher.length + ' bytes, not ' + key.size);
  var c = fromBytes(cipher);
  if (c >= key.n) throw RsaError('failed', 'the RSA message is out of range');
  var m1 = modPow(c, key.dp, key.p);
  var m2 = modPow(c, key.dq, key.q);
  var h = (key.qInverse * (((m1 - m2) % key.p) + key.p)) % key.p;
  var block = toBytes(m2 + h * key.q, key.size);
  if (block[0] !== 0 || block[1] !== 2) throw RsaError('failed', 'the RSA message has no PKCS#1 v1.5 padding');
  var end = 2;
  while (end < block.length && block[end] !== 0) end++;
  if (end >= block.length || end < 10) throw RsaError('failed', 'the RSA message has no PKCS#1 v1.5 padding');
  return block.subarray(end + 1);
}

/** PKCS#1 v1.5 encryption with the public key (for tests and simulators). */
function encrypt(key, message) {
  need();
  message = util.toBytes(message);
  if (message.length > key.size - 11) throw RsaError('bad_request', 'the message is too long for the key');
  var padding = random.bytes(key.size - 3 - message.length);
  for (var i = 0; i < padding.length; i++) while (padding[i] === 0) padding[i] = random.bytes(1)[0];
  var block = util.concat(Uint8Array.from([0, 2]), padding, Uint8Array.from([0]), message);
  return toBytes(modPow(fromBytes(block), key.e, key.n), key.size);
}

module.exports = {
  available: available,
  generate: generate,
  publicKeyDer: publicKeyDer,
  publicKeyPem: publicKeyPem,
  decrypt: decrypt,
  encrypt: encrypt,
  RsaError: RsaError,
};
