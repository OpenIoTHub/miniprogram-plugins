// Random bytes for keys and nonces.
//
// Sources, in this order: wx.getRandomValues (the container's platform
// generator), then crypto.getRandomValues (Web Crypto). Without either the
// functions throw; there is no fallback to Math.random.
//
// wx.getRandomValues only answers through a callback. To serve synchronous
// requests, its bytes seed a ChaCha20 generator that rekeys itself after
// every request (fast key erasure) and asks the platform for fresh bytes in
// the background. ready() resolves once synchronous requests can be served.

'use strict';

var util = require('./util.js');
var chacha = require('./chacha.js');
var hash = require('./hash.js');

var CryptoError = util.CryptoError;

var SEED_BYTES = 32;
var WEB_CRYPTO_LIMIT = 65536;

var state = {
  source: null,
  key: null,
  counter: 0,
  pending: null,
};

function wxApi() {
  if (typeof wx === 'undefined' || wx === null) return null;
  return typeof wx.getRandomValues === 'function' ? wx : null;
}

function webCrypto() {
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') return crypto;
  return null;
}

function fromWebCrypto(api, n) {
  var out = new Uint8Array(n);
  for (var offset = 0; offset < n; offset += WEB_CRYPTO_LIMIT) {
    api.getRandomValues(out.subarray(offset, Math.min(n, offset + WEB_CRYPTO_LIMIT)));
  }
  return out;
}

function fromWx(api, n) {
  return new Promise(function (resolve, reject) {
    try {
      api.getRandomValues({
        length: n,
        success: function (result) {
          var bytes = result && result.randomValues ? util.toBytes(result.randomValues) : null;
          if (!bytes || bytes.length < n) {
            reject(CryptoError('no_random', 'wx.getRandomValues returned too few bytes'));
            return;
          }
          resolve(new Uint8Array(bytes.subarray(0, n)));
        },
        fail: function (error) {
          reject(CryptoError('no_random', 'wx.getRandomValues failed: ' + ((error && error.errMsg) || error)));
        },
      });
    } catch (error) {
      reject(CryptoError('no_random', 'wx.getRandomValues failed: ' + (error && error.message)));
    }
  });
}

function absorb(seed) {
  var material = state.key ? util.concat(state.key, seed) : seed;
  state.key = hash.sha256(material);
  state.counter = 0;
}

/** Asks the platform for bytes and mixes them into the generator. */
function refill() {
  var api = wxApi();
  if (!api) return Promise.reject(CryptoError('no_random', 'wx.getRandomValues is not available'));
  if (state.pending) return state.pending;
  state.pending = fromWx(api, SEED_BYTES).then(
    function (seed) {
      state.pending = null;
      absorb(seed);
    },
    function (error) {
      state.pending = null;
      throw error;
    }
  );
  return state.pending;
}

function fromGenerator(n) {
  var nonce = new Uint8Array(12);
  var counter = state.counter++;
  nonce[8] = counter & 255;
  nonce[9] = (counter >>> 8) & 255;
  nonce[10] = (counter >>> 16) & 255;
  nonce[11] = (counter >>> 24) & 255;
  var stream = chacha.chacha20(state.key, nonce, new Uint8Array(n + 32), 0);
  util.wipe(state.key);
  state.key = new Uint8Array(stream.subarray(n, n + 32));
  util.wipe(stream.subarray(n));
  return new Uint8Array(stream.subarray(0, n));
}

/**
 * Returns n random bytes synchronously. Throws a CryptoError with the code
 * `no_random` when no source is ready (see ready()).
 */
function bytes(n) {
  if (!(n >= 0) || Math.floor(n) !== n) throw CryptoError('bad_length', 'bad byte count');
  if (state.source) {
    var custom = util.toBytes(state.source(n));
    if (custom.length !== n) throw CryptoError('no_random', 'the random source returned ' + custom.length + ' bytes');
    return custom;
  }
  if (state.key) {
    var out = fromGenerator(n);
    refill().then(null, function () {});
    return out;
  }
  var web = webCrypto();
  if (web) return fromWebCrypto(web, n);
  if (wxApi()) {
    refill().then(null, function () {});
    throw CryptoError('no_random', 'the random source is not ready yet; wait for crypto.random.ready()');
  }
  throw CryptoError('no_random', 'the runtime has neither wx.getRandomValues nor crypto.getRandomValues');
}

/** Resolves once bytes() can answer synchronously; rejects when there is no source. */
function ready() {
  if (state.source || state.key) return Promise.resolve();
  if (wxApi()) {
    return refill().then(null, function (error) {
      if (webCrypto()) return undefined;
      throw error;
    });
  }
  if (webCrypto()) return Promise.resolve();
  return Promise.reject(CryptoError('no_random', 'the runtime has neither wx.getRandomValues nor crypto.getRandomValues'));
}

/** Returns a Promise of n random bytes taken directly from the platform. */
function bytesAsync(n) {
  if (state.source) {
    try {
      return Promise.resolve(bytes(n));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  var api = wxApi();
  if (api) {
    return fromWx(api, n).then(null, function (error) {
      var web = webCrypto();
      if (web) return fromWebCrypto(web, n);
      throw error;
    });
  }
  var web = webCrypto();
  if (web) return Promise.resolve(fromWebCrypto(web, n));
  return Promise.reject(CryptoError('no_random', 'the runtime has neither wx.getRandomValues nor crypto.getRandomValues'));
}

/**
 * Replaces the sources with fn(n) -> Uint8Array of n bytes. fn must be a
 * cryptographically secure generator. Pass null to go back to the platform.
 */
function setSource(fn) {
  if (fn !== null && typeof fn !== 'function') throw CryptoError('bad_input', 'the source must be a function');
  state.source = fn;
}

if (wxApi()) refill().then(null, function () {});

module.exports = {
  bytes: bytes,
  bytesAsync: bytesAsync,
  ready: ready,
  setSource: setSource,
};
