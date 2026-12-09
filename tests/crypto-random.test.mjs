// libs/crypto: the random sources. Each case loads the library in its own vm
// context with a fake wx.getRandomValues and/or crypto.getRandomValues, the
// way a mini program runtime would offer them.

import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIB = fileURLToPath(new URL('../libs/crypto/', import.meta.url));

/** Loads libs/crypto into a fresh vm context that has the given globals. */
function loadInContext(globals) {
  const context = vm.createContext({ ...globals });
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const wrapper = `(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`;
    vm.runInContext(wrapper, context, { filename: file })(
      (request) => load(path.resolve(path.dirname(file), request)),
      module,
      module.exports,
    );
    return module.exports;
  }
  return load(path.join(LIB, 'index.js'));
}

const hex = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');

function fakeWx({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    wx: {
      getRandomValues(options) {
        calls.push(options.length);
        setTimeout(() => {
          if (fail) {
            options.fail({ errMsg: 'getRandomValues:fail' });
            return;
          }
          const bytes = new Uint8Array(options.length);
          randomFillSync(bytes);
          options.success({ randomValues: bytes.buffer });
        }, 1);
      },
    },
  };
}

function fakeCrypto() {
  const sizes = [];
  return {
    sizes,
    crypto: {
      getRandomValues(array) {
        sizes.push(array.length);
        if (array.length > 65536) throw new Error('QuotaExceededError');
        randomFillSync(array);
        return array;
      },
    },
  };
}

test('without any source: bytes() throws no_random, ready() and bytesAsync() reject', async () => {
  const lib = loadInContext({});
  assert.throws(() => lib.random.bytes(16), { code: 'no_random' });
  await assert.rejects(lib.random.ready(), { code: 'no_random' });
  await assert.rejects(lib.random.bytesAsync(16), { code: 'no_random' });
  assert.throws(() => lib.x25519.keyPair(), { code: 'no_random' });
});

test('crypto.getRandomValues alone, in chunks of at most 65536 bytes', async () => {
  const source = fakeCrypto();
  const lib = loadInContext({ crypto: source.crypto });
  await lib.random.ready();
  assert.equal(lib.random.bytes(32).length, 32);
  assert.equal(lib.random.bytes(70000).length, 70000);
  assert.deepEqual(source.sizes.slice(-2), [65536, 70000 - 65536]);
  assert.equal((await lib.random.bytesAsync(8)).length, 8);
});

test('wx.getRandomValues seeds the generator; bytes() works once ready() resolves', async () => {
  const platform = fakeWx();
  const lib = loadInContext({ wx: platform.wx });
  assert.equal(platform.calls.length, 1, 'the library asks for a seed when it loads');
  assert.throws(() => lib.random.bytes(16), { code: 'no_random' });
  await lib.random.ready();
  const first = lib.random.bytes(32);
  const second = lib.random.bytes(32);
  assert.equal(first.length, 32);
  assert.notEqual(hex(first), hex(second));
  assert.notEqual(hex(first), '00'.repeat(32));
  const direct = await lib.random.bytesAsync(24);
  assert.equal(direct.length, 24);
  assert.equal(platform.calls.includes(24), true, 'bytesAsync asks the platform directly');
  const pair = lib.ed25519.keyPair();
  assert.equal(lib.ed25519.verify(pair.publicKey, 'm', lib.ed25519.sign(pair.secretKey, 'm')), true);
});

test('wx.getRandomValues first, crypto.getRandomValues until the seed arrives or when wx fails', async () => {
  const source = fakeCrypto();
  const failing = fakeWx({ fail: true });
  const lib = loadInContext({ wx: failing.wx, crypto: source.crypto });
  assert.equal(lib.random.bytes(16).length, 16);
  await lib.random.ready();
  assert.equal((await lib.random.bytesAsync(10)).length, 10);
  assert.equal(source.sizes.includes(10), true, 'bytesAsync falls back to Web Crypto when wx fails');

  const both = fakeCrypto();
  const platform = fakeWx();
  const second = loadInContext({ wx: platform.wx, crypto: both.crypto });
  await second.random.ready();
  const before = both.sizes.length;
  second.random.bytes(16);
  assert.equal(both.sizes.length, before, 'once seeded, the wx generator answers');
});

function fakeLink({ fail = false } = {}) {
  const sizes = [];
  return {
    sizes,
    random(n) {
      sizes.push(n);
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (fail) {
            reject(Object.assign(new Error('the link answered 502'), { code: 'gateway' }));
            return;
          }
          const bytes = new Uint8Array(n);
          randomFillSync(bytes);
          resolve(bytes);
        }, 1);
      });
    },
  };
}

test('the link that link.js announced seeds the generator when there is no platform source', async () => {
  const link = fakeLink();
  const lib = loadInContext({ __oihLinkRandom: link.random });
  assert.deepEqual(link.sizes, [], 'nothing is asked for before it is needed');
  assert.throws(() => lib.random.bytes(16), { code: 'no_random' });
  await lib.random.ready();
  assert.equal(link.sizes[0], 32);
  const first = lib.random.bytes(32);
  const second = lib.random.bytes(32);
  assert.notEqual(hex(first), hex(second));
  const pair = lib.x25519.keyPair();
  assert.equal(pair.publicKey.length, 32);
  const direct = await lib.random.bytesAsync(2500);
  assert.equal(direct.length, 2500);
  assert.deepEqual(link.sizes.slice(-3), [1024, 1024, 452], 'bytesAsync asks in pieces of 1024');
});

test('ready(link) and useLink take the object of link.js or a function', async () => {
  const link = fakeLink();
  const lib = loadInContext({});
  await lib.random.ready({ available: true, random: link.random });
  assert.equal(lib.random.bytes(8).length, 8);

  const other = loadInContext({});
  other.random.useLink((n) => Promise.resolve(new Uint8Array(n).fill(1)));
  await other.random.ready();
  assert.equal(other.random.bytes(4).length, 4);

  const old = loadInContext({});
  await assert.rejects(old.random.ready({ available: false, random: link.random }), { code: 'no_random' });
  assert.throws(() => old.random.useLink(42), { code: 'bad_input' });
});

test('a failing or short link leaves no_random; wx and Web Crypto still come first', async () => {
  const failing = loadInContext({ __oihLinkRandom: fakeLink({ fail: true }).random });
  await assert.rejects(failing.random.ready(), { code: 'no_random' });
  await assert.rejects(failing.random.bytesAsync(8), { code: 'no_random' });

  const short = loadInContext({ __oihLinkRandom: (n) => Promise.resolve(new Uint8Array(n - 1)) });
  await assert.rejects(short.random.ready(), { code: 'no_random' });

  const link = fakeLink();
  const web = fakeCrypto();
  const both = loadInContext({ crypto: web.crypto, __oihLinkRandom: link.random });
  await both.random.ready();
  both.random.bytes(16);
  assert.deepEqual(link.sizes, [], 'Web Crypto answers before the link');

  const platform = fakeWx({ fail: true });
  const fallback = fakeLink();
  const third = loadInContext({ wx: platform.wx, __oihLinkRandom: fallback.random });
  await third.random.ready();
  assert.equal(fallback.sizes.includes(32), true, 'a failing wx.getRandomValues falls back to the link');
  assert.equal(third.random.bytes(16).length, 16);
});

test('setSource replaces the platform; null restores it', () => {
  const lib = loadInContext({});
  lib.random.setSource((n) => new Uint8Array(n).fill(7));
  assert.equal(hex(lib.random.bytes(3)), '070707');
  lib.random.setSource((n) => new Uint8Array(n - 1));
  assert.throws(() => lib.random.bytes(4), { code: 'no_random' });
  lib.random.setSource(null);
  assert.throws(() => lib.random.bytes(4), { code: 'no_random' });
  assert.throws(() => lib.random.setSource(42), { code: 'bad_input' });
});
