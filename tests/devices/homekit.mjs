// A HomeKit accessory on TCP: Pair Setup and Pair Verify, then one
// encrypted switch. The pairing steps follow the accessory in
// tests/hap-pairing.test.mjs; after the session keys exist, frames are
// the HAP session (2-byte length, ChaCha20-Poly1305) around ordinary HTTP.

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
import net from 'node:net';

import { openLibraries } from '../../tools/lib/libs.mjs';

import { copyBytes } from './codec.mjs';

const load = openLibraries({ crypto: globalThis.crypto });
const libCrypto = load('crypto/index.js');
const hap = load('protocols/hap/index.js');
const { tlv8 } = hap;
const T = tlv8.TYPE;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const AUTHENTICATION = 2;
const ON = '00000025-0000-1000-8000-0026BB765291';

const hex = (value) => Buffer.from(value).toString('hex');
const big = (value) => (value.length ? BigInt('0x' + hex(value)) : ZERO);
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
const rawPublic = (key) => key.export({ format: 'der', type: 'spki' }).subarray(-32);
const edPublic = (raw) => createPublicKey({ key: Buffer.concat([ED_SPKI, raw]), format: 'der', type: 'spki' });
const xPublic = (raw) => createPublicKey({ key: Buffer.concat([X_SPKI, raw]), format: 'der', type: 'spki' });

export async function startHomekit(pin = '518-08-582') {
  const device = accessory(pin);
  const server = net.createServer((socket) => speak(socket, device));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    pin,
    id: device.id,
    device,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function accessory(pin, id = 'AA:BB:CC:DD:EE:FF') {
  const N = big(libCrypto.srp.GROUP_3072.N);
  const g = BigInt(5);
  const L = 384;
  const longTerm = generateKeyPairSync('ed25519');
  const salt = randomBytes(16);
  const b = big(randomBytes(32));
  const k = big(sha512(pad(N, L), pad(g, L)));
  const x = big(sha512(salt, sha512(`Pair-Setup:${pin}`)));
  const v = modPow(g, x, N);
  const B = (k * v + modPow(g, b, N)) % N;
  const state = { K: null, controllers: {}, verify: null, keys: null, on: false };

  function setup(body) {
    const map = tlv8.toMap(tlv8.decode(body));
    const step = tlv8.toNumber(map[T.state]);
    if (step === 1) return tlv8.encode([[T.state, 2], [T.salt, salt], [T.publicKey, pad(B, L)]]);
    if (step === 3) {
      const A = big(map[T.publicKey]);
      const u = big(sha512(pad(A, L), pad(B, L)));
      const S = modPow((A * modPow(v, u, N)) % N, b, N);
      const K = sha512(pad(S, L));
      const group = sha512(pad(N, L)).map((byte, index) => byte ^ sha512(Buffer.from([5]))[index]);
      const M1 = sha512(group, sha512('Pair-Setup'), salt, pad(A, L), pad(B, L), K);
      if (!M1.equals(Buffer.from(map[T.proof]))) return tlv8.encode([[T.state, 4], [T.error, AUTHENTICATION]]);
      state.K = K;
      return tlv8.encode([[T.state, 4], [T.proof, sha512(pad(A, L), map[T.proof], K)]]);
    }
    if (step === 5) {
      const key = hkdf(state.K, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info');
      const inner = tlv8.toMap(tlv8.decode(open(key, 'PS-Msg05', Buffer.from(map[T.encryptedData]))));
      const controllerX = hkdf(state.K, 'Pair-Setup-Controller-Sign-Salt', 'Pair-Setup-Controller-Sign-Info');
      const message = Buffer.concat([controllerX, inner[T.identifier], inner[T.publicKey]]);
      if (!verify(null, message, edPublic(Buffer.from(inner[T.publicKey])), Buffer.from(inner[T.signature]))) {
        return tlv8.encode([[T.state, 6], [T.error, AUTHENTICATION]]);
      }
      state.controllers[Buffer.from(inner[T.identifier]).toString()] = Buffer.from(inner[T.publicKey]);
      const accessoryX = hkdf(state.K, 'Pair-Setup-Accessory-Sign-Salt', 'Pair-Setup-Accessory-Sign-Info');
      const ltpk = rawPublic(longTerm.publicKey);
      const signature = sign(null, Buffer.concat([accessoryX, Buffer.from(id), ltpk]), longTerm.privateKey);
      const plain = tlv8.encode([[T.identifier, id], [T.publicKey, ltpk], [T.signature, signature]]);
      return tlv8.encode([[T.state, 6], [T.encryptedData, seal(key, 'PS-Msg06', plain)]]);
    }
    return tlv8.encode([[T.state, 2], [T.error, AUTHENTICATION]]);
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
    return tlv8.encode([[T.state, 2], [T.error, AUTHENTICATION]]);
  }

  return { id, setup, pairVerify, state };
}

function speak(socket, device) {
  let buffer = Buffer.alloc(0);
  let decryptor = null;
  let encryptor = null;
  socket.on('data', (chunk) => {
    try {
      if (!device.state.keys) {
        buffer = Buffer.concat([buffer, chunk]);
        const request = takeHttp(buffer);
        if (!request) return;
        buffer = request.rest;
        socket.write(dispatch(device, request));
        return;
      }
      if (!decryptor) {
        decryptor = new hap.session.Decryptor(device.state.keys.read);
        encryptor = new hap.session.Encryptor(device.state.keys.write);
      }
      const opened = decryptor.push(new Uint8Array(chunk));
      if (opened && opened.length) buffer = Buffer.concat([buffer, Buffer.from(opened)]);
      const request = takeHttp(buffer);
      if (!request) return;
      buffer = request.rest;
      socket.write(copyBytes(encryptor.seal(new Uint8Array(dispatch(device, request)))));
    } catch {
      socket.destroy();
    }
  });
}

function dispatch(device, request) {
  if (request.method === 'POST' && request.path === '/pair-setup') {
    return http(200, 'application/pairing+tlv8', Buffer.from(device.setup(new Uint8Array(request.body))));
  }
  if (request.method === 'POST' && request.path === '/pair-verify') {
    return http(200, 'application/pairing+tlv8', Buffer.from(device.pairVerify(new Uint8Array(request.body))));
  }
  if (request.method === 'GET' && request.path === '/accessories') {
    return http(200, 'application/hap+json', accessories(device.state.on));
  }
  if (request.method === 'PUT' && request.path === '/characteristics') {
    const change = JSON.parse(request.body.toString('utf8') || '{}');
    (change.characteristics || []).forEach((item) => {
      if (item.iid === 8) device.state.on = !!item.value;
    });
    return http(204, 'application/hap+json', '');
  }
  return http(404, 'text/plain', '');
}

function accessories(on) {
  return JSON.stringify({
    accessories: [{
      aid: 1,
      services: [{
        iid: 1,
        type: '0000003E-0000-1000-8000-0026BB765291',
        characteristics: [{ iid: 8, type: ON, value: on, format: 'bool', perms: ['pr', 'pw', 'ev'] }],
      }],
    }],
  });
}

function http(status, type, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const text = status === 204 ? '204 No Content' : status === 404 ? '404 Not Found' : '200 OK';
  return Buffer.concat([
    Buffer.from(`HTTP/1.1 ${text}\r\nContent-Type: ${type}\r\nContent-Length: ${payload.length}\r\n\r\n`),
    payload,
  ]);
}

function takeHttp(buffer) {
  const end = buffer.indexOf('\r\n\r\n');
  if (end < 0) return null;
  const head = buffer.subarray(0, end).toString('utf8');
  const match = head.match(/content-length:\s*(\d+)/i);
  const length = match ? Number(match[1]) : 0;
  if (buffer.length < end + 4 + length) return null;
  const [start] = head.split('\r\n');
  const [method, path] = start.split(' ');
  return { method, path, body: buffer.subarray(end + 4, end + 4 + length), rest: buffer.subarray(end + 4 + length) };
}
