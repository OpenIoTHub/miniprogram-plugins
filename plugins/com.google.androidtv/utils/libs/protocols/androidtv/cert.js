// A self-signed RSA certificate for the Android TV Remote client. The TV
// stores this certificate at pairing time and requires it on later
// connections. SHA-256 and PKCS#1 v1.5. No certificate library is copied.

'use strict';

var crypto = require('../../crypto/index.js');

var Big = typeof BigInt === 'function' ? BigInt : null;
var ZERO = Big ? Big(0) : null;
var ONE = Big ? Big(1) : null;
var TWO = Big ? Big(2) : null;
var THREE = Big ? Big(3) : null;
var E = Big ? Big(65537) : null;
var SERIAL_MASK = Big ? (ONE << Big(63)) - ONE : null;
var SHA256_INFO = Uint8Array.from([
  0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20,
]);
var OID_RSA = Uint8Array.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]);
var OID_SHA256_RSA = Uint8Array.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]);
var OID_CN = Uint8Array.from([0x55, 0x04, 0x03]);
var SMALL_PRIMES = [3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97];

function AtvError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function needBigInt() {
  if (typeof BigInt !== 'function') throw AtvError('unsupported', 'this runtime has no BigInt, so it cannot build the TV certificate');
}

function concat(parts) {
  return crypto.bytes.concat(parts);
}

function tlv(tag, body) {
  var content = body instanceof Uint8Array ? body : Uint8Array.from(body);
  var length = [];
  if (content.length < 128) length.push(content.length);
  else {
    var rest = content.length;
    var digits = [];
    while (rest > 0) {
      digits.unshift(rest & 255);
      rest = Math.floor(rest / 256);
    }
    length.push(0x80 | digits.length);
    for (var i = 0; i < digits.length; i++) length.push(digits[i]);
  }
  var out = new Uint8Array(1 + length.length + content.length);
  out[0] = tag;
  out.set(length, 1);
  out.set(content, 1 + length.length);
  return out;
}

function seq(parts) {
  return tlv(0x30, concat(parts));
}

function unsignedBytes(value) {
  if (value === ZERO) return new Uint8Array([0]);
  var hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  return crypto.bytes.fromHex(hex);
}

function asn1Integer(value) {
  var body = unsignedBytes(value);
  if (body[0] & 0x80) body = concat([new Uint8Array([0]), body]);
  return tlv(0x02, body);
}

function oid(body) {
  return tlv(0x06, body);
}

function bitString(body) {
  return tlv(0x03, concat([new Uint8Array([0]), body]));
}

function utf8(text) {
  return tlv(0x0c, crypto.bytes.fromText(text));
}

function nullValue() {
  return new Uint8Array([0x05, 0x00]);
}

function utcTime(date) {
  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }
  var text =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return tlv(0x17, crypto.bytes.fromText(text));
}

function pem(label, der) {
  var text = crypto.bytes.toBase64(der);
  var lines = [];
  for (var i = 0; i < text.length; i += 64) lines.push(text.slice(i, i + 64));
  return '-----BEGIN ' + label + '-----\n' + lines.join('\n') + '\n-----END ' + label + '-----\n';
}

function pemBody(text) {
  var lines = String(text).split(/\r?\n/);
  var body = '';
  var on = false;
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('-----BEGIN') === 0) {
      on = true;
      continue;
    }
    if (lines[i].indexOf('-----END') === 0) break;
    if (on) body += lines[i].trim();
  }
  if (!body) throw AtvError('bad_request', 'that is not a PEM certificate');
  return crypto.bytes.fromBase64(body);
}

function modPow(base, exp, mod) {
  var result = ONE;
  var value = base % mod;
  var e = exp;
  while (e > ZERO) {
    if (e & ONE) result = (result * value) % mod;
    e >>= ONE;
    value = (value * value) % mod;
  }
  return result;
}

function modInverse(value, mod) {
  var t = ZERO;
  var next = ONE;
  var r = mod;
  var nextR = value % mod;
  while (nextR !== ZERO) {
    var q = r / nextR;
    var saved = next;
    next = t - q * next;
    t = saved;
    saved = nextR;
    nextR = r - q * nextR;
    r = saved;
  }
  if (r !== ONE) throw AtvError('failed', 'the public exponent is not invertible');
  if (t < ZERO) t += mod;
  return t;
}

function randomOdd(bits) {
  var raw = crypto.random.bytes(bits / 8);
  raw = new Uint8Array(raw);
  raw[0] |= 0xc0;
  raw[raw.length - 1] |= 1;
  return BigInt('0x' + crypto.bytes.toHex(raw));
}

function trial(n) {
  for (var i = 0; i < SMALL_PRIMES.length; i++) {
    var p = BigInt(SMALL_PRIMES[i]);
    if (n === p) return true;
    if (n % p === ZERO) return false;
  }
  return true;
}

function isPrime(n) {
  if (n < TWO || n % TWO === ZERO) return n === TWO;
  if (!trial(n)) return false;
  var d = n - ONE;
  var s = 0;
  while ((d & ONE) === ZERO) {
    d >>= ONE;
    s++;
  }
  for (var round = 0; round < 12; round++) {
    var raw = crypto.random.bytes(16);
    var a = (BigInt('0x' + crypto.bytes.toHex(raw)) % (n - THREE)) + TWO;
    var x = modPow(a, d, n);
    if (x === ONE || x === n - ONE) continue;
    var passed = false;
    for (var r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - ONE) {
        passed = true;
        break;
      }
    }
    if (!passed) return false;
  }
  return true;
}

function findPrime(bits) {
  return new Promise(function (resolve) {
    function attempt() {
      var started = Date.now();
      while (Date.now() - started < 30) {
        var n = randomOdd(bits);
        if (isPrime(n)) {
          resolve(n);
          return;
        }
      }
      setTimeout(attempt, 0);
    }
    attempt();
  });
}

function signatureMatches(signature, hash, n) {
  var k = unsignedBytes(n).length;
  var encoded = modPow(BigInt('0x' + crypto.bytes.toHex(signature)), E, n);
  var body = unsignedBytes(encoded);
  if (body.length < k) {
    var padded = new Uint8Array(k);
    padded.set(body, k - body.length);
    body = padded;
  }
  var info = concat([SHA256_INFO, hash]);
  if (body.length !== k || body[0] !== 0x00 || body[1] !== 0x01) return false;
  var tail = body.subarray(k - info.length);
  for (var i = 0; i < info.length; i++) if (tail[i] !== info[i]) return false;
  return body[k - info.length - 1] === 0x00;
}

function directoryName(text) {
  return seq([tlv(0x31, seq([oid(OID_CN), utf8(text)]))]);
}

function publicKeyInfo(n, e) {
  var key = seq([asn1Integer(n), asn1Integer(e)]);
  return seq([seq([oid(OID_RSA), nullValue()]), bitString(key)]);
}

function sign(n, d, hash) {
  var k = unsignedBytes(n).length;
  var info = concat([SHA256_INFO, hash]);
  var padding = k - info.length - 3;
  if (padding < 8) throw AtvError('failed', 'the key is too short to sign');
  var em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x01;
  em.fill(0xff, 2, 2 + padding);
  em[2 + padding] = 0x00;
  em.set(info, 3 + padding);
  var signature = modPow(BigInt('0x' + crypto.bytes.toHex(em)), d, n);
  var body = unsignedBytes(signature);
  if (body.length < k) {
    var padded = new Uint8Array(k);
    padded.set(body, k - body.length);
    body = padded;
  }
  return body;
}

function buildIdentity(p, q, name) {
  if (q > p) {
    var swap = p;
    p = q;
    q = swap;
  }
  var n = p * q;
  var phi = (p - ONE) * (q - ONE);
  var d = modInverse(E, phi);
  var now = Date.now();
  var tbs = seq([
    tlv(0xa0, asn1Integer(TWO)),
    asn1Integer(BigInt('0x' + crypto.bytes.toHex(crypto.random.bytes(8))) & SERIAL_MASK | ONE),
    seq([oid(OID_SHA256_RSA), nullValue()]),
    directoryName(name),
    seq([utcTime(new Date(now - 86400000)), utcTime(new Date(now + 10 * 365 * 86400000))]),
    directoryName(name),
    publicKeyInfo(n, E),
  ]);
  var signature = sign(n, d, crypto.sha256(tbs));
  if (!signatureMatches(signature, crypto.sha256(tbs), n)) throw AtvError('failed', 'the certificate signature does not check');
  var cert = seq([tbs, seq([oid(OID_SHA256_RSA), nullValue()]), bitString(signature)]);
  var parsed = rsaPublicFromCert(cert);
  if (parsed.n !== n || parsed.e !== E) throw AtvError('failed', 'the certificate key does not match');
  var pkcs1 = seq([
    asn1Integer(ZERO),
    asn1Integer(n),
    asn1Integer(E),
    asn1Integer(d),
    asn1Integer(p),
    asn1Integer(q),
    asn1Integer(d % (p - ONE)),
    asn1Integer(d % (q - ONE)),
    asn1Integer(modInverse(q, p)),
  ]);
  var pkcs8 = seq([asn1Integer(ZERO), seq([oid(OID_RSA), nullValue()]), tlv(0x04, pkcs1)]);
  return { n: n, e: E, cert: pem('CERTIFICATE', cert), key: pem('PRIVATE KEY', pkcs8), der: cert };
}

/**
 * `{ cert, key, n, e }`. `options.bits` defaults to 2048 (two primes of half
 * that). `options.name` is the certificate's common name.
 */
function createIdentity(options) {
  needBigInt();
  var settings = options || {};
  var bits = settings.bits || 2048;
  if (bits < 512 || bits % 16 !== 0) return Promise.reject(AtvError('bad_request', 'the certificate key size is a multiple of 16, at least 512'));
  var name = settings.name || 'OpenIoTHub';
  return crypto.random.ready(settings.link).then(function () {
    return findPrime(bits / 2).then(function (p) {
      return findPrime(bits / 2).then(function (q) {
        if (p === q) return findPrime(bits / 2).then(function (other) {
          return buildIdentity(p, other, name);
        });
        return buildIdentity(p, q, name);
      });
    });
  });
}

function readTlv(data, cursor) {
  if (cursor.index >= data.length) throw AtvError('protocol', 'a certificate field is cut off');
  var tag = data[cursor.index++];
  if (cursor.index >= data.length) throw AtvError('protocol', 'a certificate field is cut off');
  var length = data[cursor.index++];
  if (length & 0x80) {
    var count = length & 0x7f;
    length = 0;
    for (var i = 0; i < count; i++) {
      if (cursor.index >= data.length) throw AtvError('protocol', 'a certificate field is cut off');
      length = length * 256 + data[cursor.index++];
    }
  }
  if (cursor.index + length > data.length) throw AtvError('protocol', 'a certificate field is cut off');
  var body = data.subarray(cursor.index, cursor.index + length);
  cursor.index += length;
  return { tag: tag, body: body };
}

function integerToBig(body) {
  var bytes = body[0] === 0 ? body.subarray(1) : body;
  if (bytes.length === 0) return ZERO;
  return BigInt('0x' + crypto.bytes.toHex(bytes));
}

/** `{ n, e }` from a DER (or PEM) X.509 certificate that holds an RSA key. */
function rsaPublicFromCert(data) {
  needBigInt();
  var der = typeof data === 'string' ? pemBody(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  var cursor = { index: 0 };
  var cert = readTlv(der, cursor);
  var tbsCursor = { index: 0 };
  var tbs = readTlv(cert.body, tbsCursor);
  var inner = { index: 0 };
  while (inner.index < tbs.body.length) {
    var field = readTlv(tbs.body, inner);
    if (field.tag !== 0x30) continue;
    var sub = { index: 0 };
    var first = readTlv(field.body, sub);
    if (first.tag !== 0x30 || sub.index >= field.body.length) continue;
    var second = readTlv(field.body, sub);
    if (second.tag !== 0x03 || second.body.length < 2) continue;
    var keyCursor = { index: 1 };
    var key = readTlv(second.body, keyCursor);
    var parts = { index: 0 };
    var modulus = readTlv(key.body, parts);
    var exponent = readTlv(key.body, parts);
    return { n: integerToBig(modulus.body), e: integerToBig(exponent.body) };
  }
  throw AtvError('protocol', 'the certificate has no RSA key');
}

module.exports = {
  createIdentity: createIdentity,
  rsaPublicFromCert: rsaPublicFromCert,
  pemBody: pemBody,
  AtvError: AtvError,
};
