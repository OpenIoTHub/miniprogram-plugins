// libs/crypto: X25519 against RFC 7748 and Ed25519 against RFC 8032, plus
// cross-checks against node:crypto.

import assert from 'node:assert/strict';
import {
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
  sign as nodeSign,
  verify as nodeVerify,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIB = fileURLToPath(new URL('../libs/crypto/', import.meta.url));

/** Loads libs/crypto as a mini program does: CommonJS files with relative requires. */
function loadCrypto(entry = 'index.js') {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const source = readFileSync(file, 'utf8');
    vm.runInThisContext(`(function (require, module, exports) {${source}\n})`, { filename: file })(
      (request) => load(path.resolve(path.dirname(file), request)),
      module,
      module.exports,
    );
    return module.exports;
  }
  return load(path.join(LIB, entry));
}

const { x25519, ed25519 } = loadCrypto();

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
const random = (length) => new Uint8Array(randomBytes(length));

const PKCS8 = {
  x25519: Buffer.from('302e020100300506032b656e04220420', 'hex'),
  ed25519: Buffer.from('302e020100300506032b657004220420', 'hex'),
};
const SPKI = {
  x25519: Buffer.from('302a300506032b656e032100', 'hex'),
  ed25519: Buffer.from('302a300506032b6570032100', 'hex'),
};
const nodePrivate = (kind, secret) =>
  createPrivateKey({ key: Buffer.concat([PKCS8[kind], secret]), format: 'der', type: 'pkcs8' });
const nodePublic = (kind, publicKey) =>
  createPublicKey({ key: Buffer.concat([SPKI[kind], publicKey]), format: 'der', type: 'spki' });
const nodePublicOf = (kind, secret) =>
  createPublicKey(nodePrivate(kind, secret)).export({ format: 'der', type: 'spki' }).subarray(12);

test('X25519: the RFC 7748 section 5.2 vectors', () => {
  assert.equal(
    hex(
      x25519.scalarMult(
        unhex('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4'),
        unhex('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c'),
      ),
    ),
    'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552',
  );
  assert.equal(
    hex(
      x25519.scalarMult(
        unhex('4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d'),
        unhex('e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493'),
      ),
    ),
    '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957',
  );
});

test('X25519: the RFC 7748 iterated test, 1 and 1000 iterations', () => {
  let k = unhex('0900000000000000000000000000000000000000000000000000000000000000');
  let u = new Uint8Array(k);
  for (let i = 1; i <= 1000; i++) {
    const next = x25519.scalarMult(k, u);
    u = k;
    k = next;
    if (i === 1) assert.equal(hex(k), '422c8e7a6227d7bca1350b3e2bb7279f7897b87bb6854b783c60e80311ae3079');
  }
  assert.equal(hex(k), '684cf59ba83309552800ef566f2f4d3c1c3887c49360e3875f2eb94d99532c51');
});

test('X25519: the RFC 7748 section 6.1 Diffie-Hellman example', () => {
  const alice = x25519.keyPair(unhex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'));
  const bob = x25519.keyPair(unhex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb'));
  assert.equal(hex(alice.publicKey), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  assert.equal(hex(bob.publicKey), 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
  const shared = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';
  assert.equal(hex(x25519.sharedKey(alice.secretKey, bob.publicKey)), shared);
  assert.equal(hex(x25519.sharedKey(bob.secretKey, alice.publicKey)), shared);
});

test('X25519: a low-order peer key is refused by sharedKey', () => {
  const secret = random(32);
  assert.throws(() => x25519.sharedKey(secret, new Uint8Array(32)), { code: 'bad_public_key' });
  const one = new Uint8Array(32);
  one[0] = 1;
  assert.throws(() => x25519.sharedKey(secret, one), { code: 'bad_public_key' });
  assert.equal(hex(x25519.scalarMult(secret, new Uint8Array(32))), '00'.repeat(32));
  assert.throws(() => x25519.scalarMult(random(31), one), { code: 'bad_length' });
});

test('X25519 matches node:crypto for random keys, and keyPair() draws a random key', () => {
  for (let i = 0; i < 16; i++) {
    const a = random(32);
    const b = random(32);
    const publicA = x25519.publicKey(a);
    assert.equal(hex(publicA), hex(nodePublicOf('x25519', a)));
    const expected = diffieHellman({ privateKey: nodePrivate('x25519', b), publicKey: nodePublic('x25519', publicA) });
    assert.equal(hex(x25519.sharedKey(b, publicA)), hex(expected));
  }
  const pair = x25519.keyPair();
  assert.equal(pair.secretKey.length, 32);
  assert.equal(hex(pair.publicKey), hex(x25519.publicKey(pair.secretKey)));
  // The top bit of the peer's u-coordinate is ignored (RFC 7748 section 5).
  const peer = x25519.publicKey(random(32));
  const high = new Uint8Array(peer);
  high[31] |= 0x80;
  const secret = random(32);
  assert.equal(hex(x25519.scalarMult(secret, high)), hex(x25519.scalarMult(secret, peer)));
});

const ED25519_VECTORS = [
  {
    name: 'TEST 1',
    secret: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    public: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature:
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    name: 'TEST 2',
    secret: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
    public: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature:
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    name: 'TEST 3',
    secret: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
    public: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature:
      '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
  {
    name: 'TEST SHA(abc)',
    secret: '833fe62409237b9d62ec77587520911e9a759cec1d19755b7da901b96dca3d42',
    public: 'ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf',
    message:
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
    signature:
      'dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b58909351fc9ac90b3ecfdfbc7c66431e0303dca179c138ac17ad9bef1177331a704',
  },
];

test('Ed25519: the RFC 8032 section 7.1 vectors', () => {
  for (const item of ED25519_VECTORS) {
    const seed = unhex(item.secret);
    assert.equal(hex(ed25519.publicKey(seed)), item.public, item.name);
    assert.equal(hex(ed25519.sign(seed, unhex(item.message))), item.signature, item.name);
    const both = new Uint8Array(64);
    both.set(seed);
    both.set(unhex(item.public), 32);
    assert.equal(hex(ed25519.sign(both, unhex(item.message))), item.signature, `${item.name} with a 64-byte key`);
    assert.equal(ed25519.verify(unhex(item.public), unhex(item.message), unhex(item.signature)), true, item.name);
  }
});

test('Ed25519: verification refuses changed messages, signatures and keys', () => {
  const item = ED25519_VECTORS[2];
  const publicKey = unhex(item.public);
  const message = unhex(item.message);
  const signature = unhex(item.signature);
  assert.equal(ed25519.verify(publicKey, unhex('af83'), signature), false);
  for (const index of [0, 31, 32, 63]) {
    const bad = new Uint8Array(signature);
    bad[index] ^= 0x01;
    assert.equal(ed25519.verify(publicKey, message, bad), false, `signature byte ${index}`);
  }
  assert.equal(ed25519.verify(unhex(ED25519_VECTORS[1].public), message, signature), false);
  assert.equal(ed25519.verify(publicKey, message, signature.subarray(0, 63)), false);
  // S + L verifies the same equation but is not canonical (RFC 8032 5.1.7).
  const order = unhex('edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010');
  const malleable = new Uint8Array(signature);
  let carry = 0;
  for (let i = 0; i < 32; i++) {
    const sum = malleable[32 + i] + order[i] + carry;
    malleable[32 + i] = sum & 255;
    carry = sum >> 8;
  }
  assert.equal(ed25519.verify(publicKey, message, malleable), false);
  // y = 2 is not the y-coordinate of a curve point.
  const offCurve = new Uint8Array(32);
  offCurve[0] = 2;
  assert.equal(ed25519.verify(offCurve, message, signature), false);
  assert.throws(() => ed25519.sign(random(31), message), { code: 'bad_length' });
});

test('Ed25519 matches node:crypto for random seeds and message lengths', () => {
  for (const length of [0, 1, 31, 32, 33, 64, 127, 128, 129, 1023]) {
    const seed = random(32);
    const message = random(length);
    const publicKey = ed25519.publicKey(seed);
    assert.equal(hex(publicKey), hex(nodePublicOf('ed25519', seed)), `public key, length ${length}`);
    const signature = ed25519.sign(seed, message);
    assert.equal(hex(signature), hex(nodeSign(null, message, nodePrivate('ed25519', seed))), `signature, length ${length}`);
    assert.equal(nodeVerify(null, message, nodePublic('ed25519', publicKey), signature), true);
    assert.equal(ed25519.verify(publicKey, message, signature), true);
  }
  const pair = ed25519.keyPair();
  assert.equal(pair.secretKey.length, 32);
  assert.equal(ed25519.verify(pair.publicKey, 'hello', ed25519.sign(pair.secretKey, 'hello')), true);
});
