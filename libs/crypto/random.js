// Random bytes for keys and nonces.
//
// Sources, in this order: wx.getRandomValues (the container's platform
// generator), crypto.getRandomValues (Web Crypto), then the app's generator
// behind the link (GET /v1/random, through sdk/link.js). Without any of them
// the functions throw; there is no fallback to Math.random.
//
// wx.getRandomValues and the link only answer asynchronously. To serve
// synchronous requests, their bytes seed a ChaCha20 generator that rekeys
// itself after every request (fast key erasure) and asks for fresh bytes in
// the background. ready() resolves once synchronous requests can be served.
//
// The link is found by itself once the mini program has called
// require('link.js').of(oih.context) (link.js leaves its random function
// under a global name), or is given with ready(link) or useLink(link).

'use strict';

var util = require('./util.js');
var chacha = require('./chacha.js');
var hash = require('./hash.js');

var CryptoError = util.CryptoError;

var SEED_BYTES = 32;
var WEB_CRYPTO_LIMIT = 65536;
var LINK_LIMIT = 1024;
// The link is a request over loopback TCP: reseed from it at most this often.
var LINK_RESEED_MS = 1000;
var LINK_HOOK = '__oihLinkRandom';

var state = {
  source: null,
  link: null,
  key: null,
  counter: 0,
  pending: null,
  linkReseeded: 0,
};

function wxApi() {
  if (typeof wx === 'undefined' || wx === null) return null;
  return typeof wx.getRandomValues === 'function' ? wx : null;
}

function webCrypto() {
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') return crypto;
  return null;
}

/** fn(n) -> Promise of n bytes from the link, or null. */
function linkApi() {
  if (state.link) return state.link;
  var root =
    typeof globalThis !== 'undefined'
      ? globalThis
      : typeof self !== 'undefined'
        ? self
        : typeof global !== 'undefined'
          ? global
          : null;
  var hook = root ? root[LINK_HOOK] : null;
  return typeof hook === 'function' ? hook : null;
}

function noSource() {
  return CryptoError(
    'no_random',
    'the runtime has neither wx.getRandomValues nor crypto.getRandomValues, and there is no link'
  );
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

/** n bytes from the link, asked for in pieces of at most 1024 bytes. */
function fromLink(api, n) {
  var out = new Uint8Array(n);
  function next(offset) {
    if (offset >= n) return Promise.resolve(out);
    var size = Math.min(LINK_LIMIT, n - offset);
    var answer;
    try {
      answer = Promise.resolve(api(size));
    } catch (error) {
      answer = Promise.reject(error);
    }
    return answer.then(
      function (bytes) {
        var piece = bytes ? util.toBytes(bytes) : null;
        if (!piece || piece.length !== size) {
          throw CryptoError('no_random', 'the link returned the wrong number of random bytes');
        }
        out.set(piece, offset);
        return next(offset + size);
      },
      function (error) {
        if (error && error.name === 'CryptoError') throw error;
        throw CryptoError('no_random', 'the link gave no random bytes: ' + ((error && error.message) || error));
      }
    );
  }
  return next(0);
}

function absorb(seed) {
  var material = state.key ? util.concat(state.key, seed) : seed;
  state.key = hash.sha256(material);
  state.counter = 0;
}

/** Asks `fetch` for a seed and mixes it into the generator. */
function reseed(fetch) {
  if (state.pending) return state.pending;
  state.pending = fetch(SEED_BYTES).then(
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

/** Asks wx.getRandomValues, or else the link, for a seed. */
function refill() {
  var api = wxApi();
  if (api) {
    return reseed(function (n) {
      return fromWx(api, n);
    });
  }
  return refillFromLink();
}

function refillFromLink() {
  var link = linkApi();
  if (!link) return Promise.reject(noSource());
  state.linkReseeded = Date.now();
  return reseed(function (n) {
    return fromLink(link, n);
  });
}

/** Reseeds in the background after a synchronous request; failures are ignored. */
function refillLater() {
  if (!wxApi()) {
    if (!linkApi() || Date.now() - state.linkReseeded < LINK_RESEED_MS) return;
  }
  refill().then(null, function () {});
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
    refillLater();
    return out;
  }
  var web = webCrypto();
  if (web) return fromWebCrypto(web, n);
  if (wxApi() || linkApi()) {
    refill().then(null, function () {});
    throw CryptoError('no_random', 'the random source is not ready yet; wait for crypto.random.ready()');
  }
  throw noSource();
}

/**
 * Resolves once bytes() can answer synchronously; rejects when there is no
 * source. `link` (optional) is the object of require('link.js').of(…), as
 * with useLink().
 */
function ready(link) {
  if (link !== undefined) {
    try {
      useLink(link);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (state.source || state.key) return Promise.resolve();
  if (wxApi()) {
    return refill().then(null, function (error) {
      if (webCrypto()) return undefined;
      if (linkApi()) return refillFromLink();
      throw error;
    });
  }
  if (webCrypto()) return Promise.resolve();
  if (linkApi()) return refillFromLink();
  return Promise.reject(noSource());
}

/** Returns a Promise of n random bytes taken directly from a source. */
function bytesAsync(n) {
  if (state.source) {
    try {
      return Promise.resolve(bytes(n));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (!(n >= 0) || Math.floor(n) !== n) return Promise.reject(CryptoError('bad_length', 'bad byte count'));
  function others(error) {
    var web = webCrypto();
    if (web) return fromWebCrypto(web, n);
    var link = linkApi();
    if (link) return fromLink(link, n);
    throw error;
  }
  var api = wxApi();
  if (api) return fromWx(api, n).then(null, others);
  try {
    return Promise.resolve(others(noSource()));
  } catch (error) {
    return Promise.reject(error);
  }
}

/**
 * Replaces the sources with fn(n) -> Uint8Array of n bytes. fn must be a
 * cryptographically secure generator. Pass null to go back to the platform.
 */
function setSource(fn) {
  if (fn !== null && typeof fn !== 'function') throw CryptoError('bad_input', 'the source must be a function');
  state.source = fn;
}

/**
 * Uses this link when the platform has no generator: the object of
 * require('link.js').of(oih.context) (its random(n)), or a function
 * fn(n) -> Promise of n bytes. null goes back to the link link.js announced.
 */
function useLink(link) {
  if (link === null) {
    state.link = null;
    return;
  }
  if (typeof link === 'function') {
    state.link = link;
    return;
  }
  if (link && typeof link.random === 'function') {
    if (link.available === false) throw CryptoError('no_random', 'the app has no link; update the OpenIoTHub app');
    state.link = function (n) {
      return link.random(n);
    };
    return;
  }
  throw CryptoError('bad_input', 'the link must be the object of link.js or a function');
}

if (wxApi()) refill().then(null, function () {});

module.exports = {
  bytes: bytes,
  bytesAsync: bytesAsync,
  ready: ready,
  setSource: setSource,
  useLink: useLink,
};
