// Hashes, HMACs and random values for signing requests to vendor clouds,
// from libs/crypto. Text is UTF-8.

'use strict';

var bytes = require('../bytes/bytes.js');
var hash = require('../crypto/hash.js');
var random = require('../crypto/random.js');

function hmacSha256(key, message) {
  return hash.hmac(hash.sha256, key, message);
}

/**
 * Resolves with n secure random bytes: the container's generator, or the
 * link's (`link` is the object of sdk/link.js, optional) on a container
 * without one.
 */
function randomBytes(n, link) {
  var usable = !!(link && link.available && typeof link.random === 'function');
  return random.ready(usable ? link : undefined).then(function () {
    return random.bytes(n);
  });
}

/** Resolves with a random UUID (version 4), lower case. */
function uuid(link) {
  return randomBytes(16, link).then(function (value) {
    value[6] = (value[6] & 0x0f) | 0x40;
    value[8] = (value[8] & 0x3f) | 0x80;
    var hex = bytes.toHex(value);
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  });
}

module.exports = {
  hmacSha256: hmacSha256,
  hmacSha256Hex: function (key, message) {
    return bytes.toHex(hmacSha256(key, message));
  },
  hmacSha256Base64: function (key, message) {
    return bytes.toBase64(hmacSha256(key, message));
  },
  sha256: function (message) {
    return hash.sha256(message);
  },
  sha256Hex: function (message) {
    return bytes.toHex(hash.sha256(message));
  },
  md5Hex: function (message) {
    return bytes.toHex(hash.md5(message));
  },
  randomBytes: randomBytes,
  uuid: uuid,
};
