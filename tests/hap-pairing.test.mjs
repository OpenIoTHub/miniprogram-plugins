// libs/protocols/hap: Pair Setup (M1–M6) and Pair Verify (M1–M4) against an
// accessory written here with node:crypto (SRP-6a 3072/SHA-512 with BigInt,
// Ed25519, X25519, HKDF-SHA512, ChaCha20-Poly1305), then the session keys
// both sides derive, and an encrypted request over a fake TCP socket.

import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const webCrypto = { crypto: globalThis.crypto };
const crypto = requireLibrary('crypto/index.js', webCrypto);
const hap = requireLibrary('protocols/hap/index.js', webCrypto);
const { tlv8, pairing, session } = hap;
const T = tlv8.TYPE;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const big = (bytes) => (bytes.length ? BigInt('0x' + hex(bytes)) : ZERO);
const pad = (value, length) => {
  let text = value.toString(16);
  if (text.length % 2) text = '0' + text;
  return Buffer.from(text.padStart(length * 2, '0'), 'hex');
};
const sha512 = (...parts) => createHash('sha512').update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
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
const hkdf = (key, salt, info) => Buffer.from(hkdfSync('sha512', key, salt, info, 32));
const nonceOf = (label) => Buffer.concat([Buffer.alloc(4), Buffer.from(label)]);
function seal(key, label, plain) {
  const cipher = createCipheriv('chacha20-poly1305', key, nonceOf(label), { authTagLength: 16 });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}
function open(key, label, sealed) {
  const decipher = createDecipheriv('chacha20-poly1305', key, nonceOf(label), { authTagLength: 16 });
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
}

const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const rawPublic = (key) => key.export({ format: 'der', type: 'spki' }).subarray(-32);
/** HAP kTLVError_Authentication. tlv8.ERROR maps this number onto the name. */
const AUTHENTICATION = 2;
const edPublic = (raw) => createPublicKey({ key: Buffer.concat([ED_SPKI, raw]), format: 'der', type: 'spki' });
const xPublic = (raw) => createPublicKey({ key: Buffer.concat([X_SPKI, raw]), format: 'der', type: 'spki' });

/** An accessory: Pair Setup and Pair Verify as the HAP specification describes them. */
function accessory(pin, id = 'AA:BB:CC:DD:EE:FF') {
  const N = big(crypto.srp.GROUP_3072.N);
  const g = BigInt(5);
  const L = 384;
  const longTerm = generateKeyPairSync('ed25519');
  const salt = randomBytes(16);
  const b = big(randomBytes(32));
  const k = big(sha512(pad(N, L), pad(g, L)));
  const x = big(sha512(salt, sha512(`Pair-Setup:${pin}`)));
  const v = modPow(g, x, N);
  const B = (k * v + modPow(g, b, N)) % N;
  const state = { K: null, controllers: {}, verify: null, keys: null, tries: 0 };

  function setup(body) {
    const map = tlv8.toMap(tlv8.decode(body));
    const step = tlv8.toNumber(map[T.state]);
    if (step === 1) return tlv8.encode([[T.state, 2], [T.salt, salt], [T.publicKey, pad(B, L)]]);
    if (step === 3) {
      const A = big(map[T.publicKey]);
      const u = big(sha512(pad(A, L), pad(B, L)));
      const S = modPow((A * modPow(v, u, N)) % N, b, N);
      const K = sha512(pad(S, L));
      const group = sha512(pad(N, L)).map((byte, i) => byte ^ sha512(Buffer.from([5]))[i]);
      const M1 = sha512(group, sha512('Pair-Setup'), salt, pad(A, L), pad(B, L), K);
      if (!M1.equals(Buffer.from(map[T.proof]))) {
        state.tries += 1;
        return tlv8.encode([[T.state, 4], [T.error, AUTHENTICATION]]);
      }
      state.K = K;
      return tlv8.encode([[T.state, 4], [T.proof, sha512(pad(A, L), map[T.proof], K)]]);
    }
    if (step === 5) {
      const key = hkdf(state.K, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info');
      const inner = tlv8.toMap(tlv8.decode(open(key, 'PS-Msg05', Buffer.from(map[T.encryptedData]))));
      const controllerX = hkdf(state.K, 'Pair-Setup-Controller-Sign-Salt', 'Pair-Setup-Controller-Sign-Info');
      const message = Buffer.concat([controllerX, inner[T.identifier], inner[T.publicKey]]);
      assert.ok(verify(null, message, edPublic(Buffer.from(inner[T.publicKey])), Buffer.from(inner[T.signature])));
      state.controllers[Buffer.from(inner[T.identifier]).toString()] = Buffer.from(inner[T.publicKey]);
      const accessoryX = hkdf(state.K, 'Pair-Setup-Accessory-Sign-Salt', 'Pair-Setup-Accessory-Sign-Info');
      const ltpk = rawPublic(longTerm.publicKey);
      const signature = sign(null, Buffer.concat([accessoryX, Buffer.from(id), ltpk]), longTerm.privateKey);
      const plain = tlv8.encode([[T.identifier, id], [T.publicKey, ltpk], [T.signature, signature]]);
      return tlv8.encode([[T.state, 6], [T.encryptedData, seal(key, 'PS-Msg06', plain)]]);
    }
    throw new Error(`pair-setup state ${step}`);
  }

  function pairVerify(body) {
    const map = tlv8.toMap(tlv8.decode(body));
    const step = tlv8.toNumber(map[T.state]);
    if (step === 1) {
      const ephemeral = generateKeyPairSync('x25519');
      const ours = rawPublic(ephemeral.publicKey);
      const theirs = Buffer.from(map[T.publicKey]);
      const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: xPublic(theirs) });
      const key = hkdf(shared, 'Pair-Verify-Encrypt-Salt', 'Pair-Verify-Encrypt-Info');
      const signature = sign(null, Buffer.concat([ours, Buffer.from(id), theirs]), longTerm.privateKey);
      state.verify = { ours, theirs, shared, key };
      const plain = tlv8.encode([[T.identifier, id], [T.signature, signature]]);
      return tlv8.encode([[T.state, 2], [T.publicKey, ours], [T.encryptedData, seal(key, 'PV-Msg02', plain)]]);
    }
    if (step === 3) {
      const { ours, theirs, shared, key } = state.verify;
      const inner = tlv8.toMap(tlv8.decode(open(key, 'PV-Msg03', Buffer.from(map[T.encryptedData]))));
      const controllerId = Buffer.from(inner[T.identifier]).toString();
      const ltpk = state.controllers[controllerId];
      if (!ltpk || !verify(null, Buffer.concat([theirs, Buffer.from(controllerId), ours]), edPublic(ltpk), Buffer.from(inner[T.signature]))) {
        return tlv8.encode([[T.state, 4], [T.error, AUTHENTICATION]]);
      }
      state.keys = {
        read: hkdf(shared, 'Control-Salt', 'Control-Write-Encryption-Key'),
        write: hkdf(shared, 'Control-Salt', 'Control-Read-Encryption-Key'),
      };
      return tlv8.encode([[T.state, 4]]);
    }
    throw new Error(`pair-verify state ${step}`);
  }

  return { id, setup, pairVerify, state, ltpk: rawPublic(longTerm.publicKey) };
}

async function ready() {
  await crypto.random.ready();
  return pairing.createIdentity();
}

test('Pair Setup with the right code gives an aiohomekit-style pairing; Pair Verify gives matching session keys', async () => {
  await ready();
  const identity = pairing.createIdentity();
  const device = accessory('518-08-582');
  const steps = [];
  const result = await pairing.pairSetup(async (path, body) => {
    assert.equal(path, '/pair-setup');
    return device.setup(body);
  }, { pin: '518-08-582', identity, onProgress: (step) => steps.push(step) });
  assert.deepEqual(steps, ['m1', 'srp', 'm3', 'm5', 'm6']);
  assert.equal(result.AccessoryPairingID, device.id);
  assert.equal(result.AccessoryLTPK, hex(device.ltpk));
  assert.equal(result.iOSPairingId, identity.pairingId);
  assert.equal(result.iOSDeviceLTSK, identity.ltsk);
  assert.ok(device.state.controllers[identity.pairingId]);

  const keys = await pairing.pairVerify(async (path, body) => {
    assert.equal(path, '/pair-verify');
    return device.pairVerify(body);
  }, result);
  assert.equal(hex(keys.writeKey), hex(device.state.keys.read));
  assert.equal(hex(keys.readKey), hex(device.state.keys.write));
});

test('Pair Setup with a wrong code rejects with authentication', async () => {
  const identity = await ready();
  const device = accessory('518-08-582');
  await assert.rejects(
    pairing.pairSetup(async (path, body) => device.setup(body), { pin: '518-08-583', identity }),
    { code: 'authentication' }
  );
  assert.equal(device.state.tries, 1);
});

test('Pair Verify refused by an accessory that forgot the controller rejects with authentication', async () => {
  const identity = await ready();
  const device = accessory('518-08-582');
  const result = await pairing.pairSetup(async (path, body) => device.setup(body), { pin: '518-08-582', identity });
  device.state.controllers = {};
  await assert.rejects(pairing.pairVerify(async (path, body) => device.pairVerify(body), result), { code: 'authentication' });
});

test('Pair Verify checks the accessory pairing id', async () => {
  const identity = await ready();
  const device = accessory('518-08-582');
  const result = await pairing.pairSetup(async (path, body) => device.setup(body), { pin: '518-08-582', identity });
  await assert.rejects(
    pairing.pairVerify(async (path, body) => device.pairVerify(body), { ...result, AccessoryPairingID: '11:22:33:44:55:66' }),
    { code: 'pairing_id' }
  );
});

test('an encrypted session: GET /accessories and an EVENT over a fake socket', async () => {
  const keyIn = randomBytes(32);
  const keyOut = randomBytes(32);
  const written = [];
  let peer = null;
  const fakeLink = {
    available: true,
    has: () => true,
    tcp() {
      const listeners = { connect: [], message: [], error: [], close: [] };
      peer = (data) => listeners.message.forEach((listener) => listener({ message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) }));
      setTimeout(() => listeners.connect.forEach((listener) => listener({})), 0);
      return {
        onConnect: (listener) => listeners.connect.push(listener),
        onMessage: (listener) => listeners.message.push(listener),
        onError: (listener) => listeners.error.push(listener),
        onClose: (listener) => listeners.close.push(listener),
        write: (data) => written.push(Buffer.from(new Uint8Array(data))),
        close: () => listeners.close.forEach((listener) => listener({})),
      };
    },
  };
  const connection = new session.Connection('192.168.1.20', 51826, { link: fakeLink, route: 'link' });
  await connection.open();
  connection.secure({ writeKey: new Uint8Array(keyOut), readKey: new Uint8Array(keyIn) });
  const events = [];
  connection.on('event', (message) => events.push(Buffer.from(message.body).toString()));
  const pending = connection.request('GET', '/accessories');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const request = Buffer.from(new session.Decryptor(new Uint8Array(keyOut)).push(new Uint8Array(Buffer.concat(written))));
  assert.match(request.toString(), /^GET \/accessories HTTP\/1\.1\r\nHost: 192\.168\.1\.20\r\n\r\n$/);
  const encryptor = new session.Encryptor(new Uint8Array(keyIn));
  const event = 'EVENT/1.0 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: 2\r\n\r\n{}';
  const body = '{"accessories":[]}';
  const answer = `HTTP/1.1 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
  peer(Buffer.from(encryptor.seal(new Uint8Array(Buffer.from(event + answer)))));
  const message = await pending;
  assert.equal(message.status, 200);
  assert.equal(Buffer.from(message.body).toString(), body);
  assert.deepEqual(events, ['{}']);
  connection.close();
});
