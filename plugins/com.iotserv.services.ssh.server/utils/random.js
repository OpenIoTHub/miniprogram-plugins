'use strict';

// @noble refuses to run unless globalThis.crypto.getRandomValues exists.
// The mini program logic runtime has no Web Crypto. This installs one.
// A container that already has the real function is left alone. When the
// container can answer wx.getRandomValues, those bytes are mixed in as soon
// as they arrive.

function rotl(value, shift) {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function quarter(state, a, b, c, d) {
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotl(state[d] ^ state[a], 16);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotl(state[b] ^ state[c], 12);
  state[a] = (state[a] + state[b]) >>> 0;
  state[d] = rotl(state[d] ^ state[a], 8);
  state[c] = (state[c] + state[d]) >>> 0;
  state[b] = rotl(state[b] ^ state[c], 7);
}

function readU32(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function chachaBlock(key, counter, nonce) {
  var state = new Uint32Array(16);
  state[0] = 0x61707865;
  state[1] = 0x3320646e;
  state[2] = 0x79622d32;
  state[3] = 0x6b206574;
  var i;
  for (i = 0; i < 8; i++) state[4 + i] = readU32(key, i * 4);
  state[12] = counter >>> 0;
  state[13] = readU32(nonce, 0);
  state[14] = readU32(nonce, 4);
  state[15] = readU32(nonce, 8);
  var work = new Uint32Array(state);
  for (i = 0; i < 10; i++) {
    quarter(work, 0, 4, 8, 12);
    quarter(work, 1, 5, 9, 13);
    quarter(work, 2, 6, 10, 14);
    quarter(work, 3, 7, 11, 15);
    quarter(work, 0, 5, 10, 15);
    quarter(work, 1, 6, 11, 12);
    quarter(work, 2, 7, 8, 13);
    quarter(work, 3, 4, 9, 14);
  }
  var out = new Uint8Array(64);
  for (i = 0; i < 16; i++) {
    var word = (work[i] + state[i]) >>> 0;
    out[i * 4] = word & 255;
    out[i * 4 + 1] = (word >>> 8) & 255;
    out[i * 4 + 2] = (word >>> 16) & 255;
    out[i * 4 + 3] = (word >>> 24) & 255;
  }
  return out;
}

function seedBytes() {
  var seed = new Uint8Array(32);
  var time = Date.now();
  var i;
  for (i = 0; i < 8; i++) {
    seed[i] = time & 255;
    time = Math.floor(time / 256);
  }
  var clock = 0;
  if (typeof performance !== 'undefined' && performance && performance.now) {
    clock = Math.floor(performance.now() * 1000);
  }
  for (i = 0; i < 4; i++) seed[8 + i] = (clock >>> (i * 8)) & 255;
  for (i = 0; i < 32; i++) seed[i] ^= Math.floor(Math.random() * 256);
  return seed;
}

function createGenerator(keyBytes, nonceBytes) {
  var key = new Uint8Array(32);
  var nonce = new Uint8Array(12);
  if (keyBytes) key.set(keyBytes.subarray(0, 32));
  if (nonceBytes) nonce.set(nonceBytes.subarray(0, 12));
  var counter = 1;
  var spare = new Uint8Array(0);
  var used = 0;

  function refill() {
    spare = chachaBlock(key, counter, nonce);
    used = 0;
    counter = (counter + 1) >>> 0;
    if (counter === 0) {
      nonce[0] = (nonce[0] + 1) & 255;
      counter = 1;
    }
  }

  return {
    fill: function (array) {
      var offset = 0;
      while (offset < array.length) {
        if (used >= spare.length) refill();
        array[offset] = spare[used];
        offset += 1;
        used += 1;
      }
      return array;
    },
    reseed: function (bytes) {
      var i;
      for (i = 0; i < bytes.length; i++) key[i % 32] ^= bytes[i];
      counter = 1;
      spare = new Uint8Array(0);
      used = 0;
    },
  };
}

function absorbPlatform(generator) {
  var api = typeof wx !== 'undefined' ? wx : null;
  if (!api || typeof api.getRandomValues !== 'function') return;
  try {
    api.getRandomValues({
      length: 32,
      success: function (result) {
        var bytes = result && result.randomValues;
        if (!bytes) return;
        generator.reseed(new Uint8Array(bytes));
      },
    });
  } catch (error) {
    // The container has no platform random source. The generator still runs.
  }
}

function installCrypto(root) {
  var host = root || globalThis;
  if (host.crypto && typeof host.crypto.getRandomValues === 'function') return host.crypto;
  var generator = createGenerator(seedBytes(), seedBytes());
  var cryptoApi = host.crypto && typeof host.crypto === 'object' ? host.crypto : {};
  cryptoApi.getRandomValues = function (array) {
    if (!array || typeof array.length !== 'number') {
      throw new TypeError('Expected an integer-indexed byte array');
    }
    return generator.fill(array);
  };
  host.crypto = cryptoApi;
  absorbPlatform(generator);
  return cryptoApi;
}

installCrypto();

module.exports = {
  chachaBlock: chachaBlock,
  createGenerator: createGenerator,
  installCrypto: installCrypto,
};
