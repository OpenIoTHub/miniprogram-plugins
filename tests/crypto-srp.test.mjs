// libs/crypto: the SRP-6a client against RFC 5054 appendix B, against a
// HomeKit accessory written here with BigInt the way aiohomekit's SrpServer
// computes it, and the modular arithmetic of both engines (native BigInt and
// the 26-bit limbs used when the runtime has no BigInt).

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIB = fileURLToPath(new URL('../libs/crypto/', import.meta.url));

/**
 * Loads libs/crypto as a mini program does: CommonJS files with relative
 * requires. With a context, the files run in that vm context instead.
 */
function loadCrypto(entry = 'index.js', context = null) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const wrapper = `(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`;
    const fn = context
      ? vm.runInContext(wrapper, context, { filename: file })
      : vm.runInThisContext(wrapper, { filename: file });
    fn((request) => load(path.resolve(path.dirname(file), request)), module, module.exports);
    return module.exports;
  }
  return load(path.join(LIB, entry));
}

const lib = loadCrypto();
const { srp, bignum } = lib;

const hex = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
const random = (length) => new Uint8Array(randomBytes(length));

const ZERO = BigInt(0);
const ONE = BigInt(1);
const big = (bytes) => (bytes.length ? BigInt('0x' + hex(bytes)) : ZERO);
const bytesOf = (value, length) => {
  let text = value.toString(16);
  if (text.length % 2) text = '0' + text;
  return new Uint8Array(Buffer.from(text.padStart(length * 2, '0'), 'hex'));
};
function modPow(base, exponent, modulus) {
  let result = ONE;
  base %= modulus;
  while (exponent > ZERO) {
    if (exponent & ONE) result = (result * base) % modulus;
    base = (base * base) % modulus;
    exponent >>= ONE;
  }
  return result;
}

// RFC 5054 appendix A (1024-bit group, g = 2) and appendix B.
const RFC5054 = {
  N: 'EEAF0AB9ADB38DD69C33F80AFA8FC5E86072618775FF3C0B9EA2314C9C256576D674DF7496EA81D3383B4813D692C6E0E0D5D8E250B98BE48E495C1D6089DAD15DC7D7B46154D6B6CE8EF4AD69B15D4982559B297BCF1885C529F566660E57EC68EDBC3C05726CC02FD4CBF4976EAA9AFD5138FE8376435B9FC61D2FC0EB06E3',
  g: 2,
  I: 'alice',
  P: 'password123',
  s: 'BEB25379D1A8581EB5A727673A2441EE',
  k: '7556AA045AEF2CDD07ABAF0F665C3E818913186F',
  x: '94B7555AABE9127CC58CCF4993DB6CF84D16C124',
  v: '7E273DE8696FFC4F4E337D05B4B375BEB0DDE1569E8FA00A9886D8129BADA1F1822223CA1A605B530E379BA4729FDC59F105B4787E5186F5C671085A1447B52A48CF1970B4FB6F8400BBF4CEBFBB168152E08AB5EA53D15C1AFF87B2B9DA6E04E058AD51CC72BFC9033B564E26480D78E955A5E29E7AB245DB2BE315E2099AFB',
  a: '60975527035CF2AD1989806F0407210BC81EDC04E2762A56AFD529DDDA2D4393',
  b: 'E487CB59D31AC550471E81F00F6928E01DDA08E974A004F49E61F5D105284D20',
  A: '61D5E490F6F1B79547B0704C436F523DD0E560F0C64115BB72557EC44352E8903211C04692272D8B2D1A5358A2CF1B6E0BFCF99F921530EC8E39356179EAE45E42BA92AEACED825171E1E8B9AF6D9C03E1327F44BE087EF06530E69F66615261EEF54073CA11CF5858F0EDFDFE15EFEAB349EF5D76988A3672FAC47B0769447B',
  B: 'BD0C61512C692C0CB6D041FA01BB152D4916A1E77AF46AE105393011BAF38964DC46A0670DD125B95A981652236F99D9B681CBF87837EC996C6DA04453728610D0C6DDB58B318885D7D82C7F8DEB75CE7BD4FBAA37089E6F9C6059F388838E7A00030B331EB76840910440B1B27AAEAEEB4012B7D7665238A8E3FB004B117B58',
  u: 'CE38B9593487DA98554ED47D70A7AE5F462EF019',
  S: 'B0DC82BABCF30674AE450C0287745E7990A3381F63B387AAF271A10D233861E359B48220F7C4693C9AE12B0A6F67809F0876E2D013800D6C41BB59B6D5979B5C00A172B4A2A5903A0BDCAF8A709585EB2AFAFA8F3499B200210DCC1F10EB33943CD67FC88A2F39A4BE5BEC4EC0A3212DC346D7E474B29EDE8A469FFECA686E5A',
};

const sha1 = (...parts) => createHash('sha1').update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
const sha512 = (...parts) => createHash('sha512').update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();

test('SRP: RFC 5054 appendix B (1024-bit group, SHA-1), with both engines', () => {
  const N = unhex(RFC5054.N);
  // The intermediate values of the appendix, as this test reads the formulas.
  assert.equal(hex(sha1(N, bytesOf(BigInt(2), 128))), RFC5054.k.toLowerCase());
  assert.equal(hex(sha1(unhex(RFC5054.s), sha1('alice:password123'))), RFC5054.x.toLowerCase());
  assert.equal(hex(sha1(unhex(RFC5054.A), unhex(RFC5054.B))), RFC5054.u.toLowerCase());
  assert.equal(hex(bytesOf(modPow(BigInt(2), big(unhex(RFC5054.x)), big(N)), 128)), RFC5054.v.toLowerCase());
  for (const engine of ['bigint', 'limbs']) {
    const client = srp.client({
      group: { N, g: RFC5054.g },
      hash: lib.sha1,
      username: RFC5054.I,
      password: RFC5054.P,
      salt: unhex(RFC5054.s),
      B: unhex(RFC5054.B),
      a: unhex(RFC5054.a),
      engine,
    });
    assert.equal(hex(client.A), RFC5054.A.toLowerCase(), `A with ${engine}`);
    assert.equal(hex(client.premasterSecret), RFC5054.S.toLowerCase(), `S with ${engine}`);
    assert.equal(hex(client.K), hex(sha1(unhex(RFC5054.S))));
  }
});

test('SRP: the HomeKit group gives aiohomekit\'s constant k', () => {
  const { N, g } = srp.GROUP_3072;
  assert.equal(N.length, 384);
  assert.equal(hex(g), '05');
  assert.equal(
    hex(sha512(N, bytesOf(BigInt(5), 384))),
    'a9c2e2559bf0ebb53f0cbbf62282906bede7f2182f00678211fbd5bde5b285033a4993503b87397f9be5ec02080fedbc0835587ad039060879b8621e8c3659e0',
  );
});

/** A HomeKit accessory as aiohomekit's SrpServer computes it (A, B and S padded to 384 bytes). */
function accessory({ password, salt, b, username = 'Pair-Setup' }) {
  const N = big(srp.GROUP_3072.N);
  const g = BigInt(5);
  const length = 384;
  const k = big(sha512(bytesOf(N, length), bytesOf(g, length)));
  const x = big(sha512(salt, sha512(`${username}:${password}`)));
  const v = modPow(g, x, N);
  const B = (k * v + modPow(g, big(b), N)) % N;
  return {
    B: bytesOf(B, length),
    finish(clientA, clientM1) {
      const A = big(clientA);
      const paddedA = bytesOf(A, length);
      const paddedB = bytesOf(B, length);
      const u = big(sha512(paddedA, paddedB));
      const S = modPow((A * modPow(v, u, N)) % N, big(b), N);
      const K = sha512(bytesOf(S, length));
      const hashN = sha512(bytesOf(N, length));
      const hashG = sha512(new Uint8Array([5]));
      const group = hashN.map((byte, i) => byte ^ hashG[i]);
      const expected = sha512(group, sha512(username), salt, paddedA, paddedB, K);
      return { accepted: expected.equals(Buffer.from(clientM1)), M2: sha512(paddedA, clientM1, K), K };
    },
  };
}

test('SRP: pair-setup against a HomeKit accessory, M1 and M2 both ways', () => {
  for (let round = 0; round < 3; round++) {
    const salt = random(16);
    const device = accessory({ password: '031-45-154', salt, b: random(32) });
    const client = srp.client({ password: '031-45-154', salt, B: device.B });
    assert.equal(client.A.length, 384);
    assert.notEqual(client.A[0], 0, 'a is drawn again while A starts with a zero byte');
    assert.notEqual(client.premasterSecret[0], 0, 'a is drawn again while S starts with a zero byte');
    const answer = device.finish(client.A, client.M1);
    assert.equal(answer.accepted, true, 'the accessory accepts M1');
    assert.equal(hex(client.K), hex(answer.K));
    assert.equal(client.verify(answer.M2), true, 'the client accepts M2');
    const wrong = new Uint8Array(answer.M2);
    wrong[0] ^= 1;
    assert.equal(client.verify(wrong), false);
    const otherCode = srp.client({ password: '031-45-155', salt, B: device.B });
    assert.equal(device.finish(otherCode.A, otherCode.M1).accepted, false, 'a wrong setup code is refused');
  }
});

test('SRP: a short salt is padded to 16 bytes and B may arrive without its leading zeros', () => {
  const salt = random(16);
  salt[0] = 0;
  let device;
  for (let tries = 0; tries < 4000; tries++) {
    device = accessory({ password: '111-22-333', salt, b: random(32) });
    if (device.B[0] === 0) break;
  }
  assert.equal(device.B[0], 0, 'found an accessory value B with a leading zero byte');
  const client = srp.client({ password: '111-22-333', salt: salt.subarray(1), B: device.B.subarray(1) });
  const answer = device.finish(client.A, client.M1);
  assert.equal(answer.accepted, true);
  assert.equal(client.verify(answer.M2), true);
});

test('SRP: both engines give the same result for the HomeKit group', () => {
  const salt = random(16);
  const device = accessory({ password: '123-45-678', salt, b: random(32) });
  const a = random(32);
  a[0] |= 0x80;
  const results = ['bigint', 'limbs'].map((engine) =>
    srp.client({ password: '123-45-678', salt, B: device.B, a, engine }),
  );
  assert.equal(hex(results[0].A), hex(results[1].A));
  assert.equal(hex(results[0].premasterSecret), hex(results[1].premasterSecret));
  assert.equal(hex(results[0].M1), hex(results[1].M1));
  assert.equal(device.finish(results[1].A, results[1].M1).accepted, true);
});

test('SRP: refuses bad server values and a missing password', () => {
  const salt = random(16);
  const N = srp.GROUP_3072.N;
  assert.throws(() => srp.client({ password: '1', salt, B: new Uint8Array(384) }), { code: 'bad_public_key' });
  assert.throws(() => srp.client({ password: '1', salt, B: N }), { code: 'bad_public_key' });
  assert.throws(() => srp.client({ password: '1', salt, B: new Uint8Array(385).fill(1) }), { code: 'bad_public_key' });
  assert.throws(() => srp.client({ salt, B: random(384) }), { code: 'bad_input' });
});

test('SRP and the limbs engine work in a runtime without BigInt', () => {
  const context = vm.createContext({});
  vm.runInContext('delete globalThis.BigInt;', context);
  const plain = loadCrypto('index.js', context);
  assert.equal(plain.bignum.hasBigInt, false);
  const options = {
    group: { N: unhex(RFC5054.N), g: 2 },
    hash: 'sha1',
    username: RFC5054.I,
    password: RFC5054.P,
    salt: unhex(RFC5054.s),
    B: unhex(RFC5054.B),
    a: unhex(RFC5054.a),
  };
  const client = plain.srp.client(options);
  assert.equal(hex(client.premasterSecret), RFC5054.S.toLowerCase());
  assert.throws(() => plain.srp.client({ ...options, engine: 'bigint' }), { code: 'unsupported' });
});

test('bignum: both engines agree with BigInt for many odd moduli', () => {
  for (const size of [1, 2, 3, 4, 7, 13, 26, 33, 64, 129]) {
    const modulusBytes = random(size);
    modulusBytes[0] |= 0x80;
    modulusBytes[size - 1] |= 1;
    if (size === 1 && modulusBytes[0] < 3) modulusBytes[0] = 3;
    const n = big(modulusBytes);
    for (const engine of ['bigint', 'limbs']) {
      const ring = bignum.modulus(modulusBytes, engine);
      for (let i = 0; i < 8; i++) {
        const aBytes = random(size);
        const bBytes = random(size);
        const exponent = random(1 + (i * 7) % 40);
        const a = ring.fromBytes(aBytes);
        const b = ring.fromBytes(bBytes);
        const A = big(aBytes) % n;
        const B = big(bBytes) % n;
        const label = `${engine} size ${size}`;
        assert.equal(hex(ring.toBytes(a)), hex(bytesOf(A, size)), label);
        assert.equal(hex(ring.toBytes(ring.mul(a, b))), hex(bytesOf((A * B) % n, size)), `${label} mul`);
        assert.equal(hex(ring.toBytes(ring.sub(a, b))), hex(bytesOf((((A - B) % n) + n) % n, size)), `${label} sub`);
        assert.equal(hex(ring.toBytes(ring.pow(a, exponent))), hex(bytesOf(modPow(A, big(exponent), n), size)), `${label} pow`);
        assert.equal(ring.isZero(ring.sub(a, a)), true);
      }
      assert.equal(hex(ring.toBytes(ring.pow(ring.fromBytes([2]), new Uint8Array(0)))), hex(bytesOf(ONE % n, size)));
    }
  }
  assert.throws(() => bignum.modulus(new Uint8Array([0x10, 0x00]), 'limbs'), { code: 'bad_input' });
  assert.throws(() => bignum.modulus(new Uint8Array([1])), { code: 'bad_input' });
});

test('bignum: plain multiplication and addition of byte strings', () => {
  for (let i = 0; i < 20; i++) {
    const a = random(1 + (i % 9) * 8);
    const b = random(1 + ((i * 5) % 11) * 6);
    assert.equal(big(bignum.multiply(a, b)), big(a) * big(b));
    assert.equal(big(bignum.add(a, b)), big(a) + big(b));
  }
  assert.equal(big(bignum.add(new Uint8Array([0xff, 0xff]), new Uint8Array([1]))), BigInt(0x10000));
});
