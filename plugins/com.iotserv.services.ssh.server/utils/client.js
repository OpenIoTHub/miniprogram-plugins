'use strict';

const noble = require('./noble.js');
const rsa = require('./rsa.js');
const wire = require('./wire.js');

const VERSION = 'SSH-2.0-OpenIoTHub_1.1';
const KEX = ['curve25519-sha256', 'curve25519-sha256@libssh.org'];
const HOST = ['ssh-ed25519', 'rsa-sha2-256'];
const CIPHER = [
  'aes128-gcm@openssh.com',
  'aes256-gcm@openssh.com',
  'aes128-ctr',
  'aes256-ctr',
];
const MAC = ['hmac-sha2-256'];
const COMP = ['none'];

const SERVICE = 5;
const ACCEPT = 6;
const KEXINIT = 20;
const NEWKEYS = 21;
const ECDH_INIT = 30;
const ECDH_REPLY = 31;
const AUTH_REQUEST = 50;
const AUTH_FAILURE = 51;
const AUTH_SUCCESS = 52;
const AUTH_BANNER = 53;
const AUTH_INFO_REQUEST = 60;
const AUTH_INFO_RESPONSE = 61;
const GLOBAL_REQUEST = 80;
const REQUEST_SUCCESS = 81;
const REQUEST_FAILURE = 82;
const CHANNEL_OPEN = 90;
const CHANNEL_CONFIRM = 91;
const CHANNEL_FAILURE = 92;
const CHANNEL_WINDOW = 93;
const CHANNEL_DATA = 94;
const CHANNEL_EXTENDED = 95;
const CHANNEL_EOF = 96;
const CHANNEL_CLOSE = 97;
const CHANNEL_REQUEST = 98;
const CHANNEL_SUCCESS = 99;
const CHANNEL_REQUEST_FAILURE = 100;

const WINDOW = 1024 * 1024;
const MAX_PACKET = 65536;

function randomBytes(size) {
  const out = new Uint8Array(size);
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (cryptoApi && cryptoApi.getRandomValues) cryptoApi.getRandomValues(out);
  else {
    for (let i = 0; i < size; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

function pick(local, remoteText) {
  const remote = wire.latin1(remoteText).split(',');
  for (let i = 0; i < local.length; i++) {
    if (remote.indexOf(local[i]) >= 0) return local[i];
  }
  return '';
}

function cipherKeySize(name) {
  return name && name.indexOf('aes256') === 0 ? 32 : 16;
}

function isAead(name) {
  return Boolean(name && name.indexOf('gcm@openssh.com') >= 0);
}

function frame(payload, block, random, lengthIncluded) {
  const align = Math.max(8, block);
  const prefix = lengthIncluded ? 5 : 1;
  let padding = align - ((payload.length + prefix) % align);
  if (padding < 4) padding += align;
  const packetLength = 1 + payload.length + padding;
  const out = new Uint8Array(4 + packetLength);
  out.set(wire.u32bytes(packetLength));
  out[4] = padding;
  out.set(payload, 5);
  out.set(random(padding), 5 + payload.length);
  return out;
}

function bumpIv(iv) {
  for (let i = iv.length - 1; i >= 4; i--) {
    iv[i] = (iv[i] + 1) & 0xff;
    if (iv[i] !== 0) return;
  }
}

/**
 * Pure-JS streaming UTF-8 decoder. Preserves trailing incomplete multi-byte
 * sequences across TCP/SSH packet boundaries so CJK, emoji, and box-drawing
 * characters never corrupt mid-stream, even without TextDecoder.
 */
function createUtf8Decoder() {
  let pending = new Uint8Array(0);

  function decode(input) {
    if (!input || !input.length) return '';
    let bytes = input;
    if (pending.length) {
      bytes = wire.concat([pending, input]);
      pending = new Uint8Array(0);
    }
    let out = '';
    let i = 0;
    const len = bytes.length;
    while (i < len) {
      const b0 = bytes[i];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
        i += 1;
        continue;
      }
      if (b0 >= 0xc2 && b0 <= 0xdf) {
        if (i + 1 >= len) {
          pending = bytes.slice(i);
          break;
        }
        const b1 = bytes[i + 1];
        if ((b1 & 0xc0) !== 0x80) {
          out += '\ufffd';
          i += 1;
          continue;
        }
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        i += 2;
        continue;
      }
      if (b0 >= 0xe0 && b0 <= 0xef) {
        if (i + 2 >= len) {
          if (i + 1 < len && (bytes[i + 1] & 0xc0) !== 0x80) {
            out += '\ufffd';
            i += 1;
            continue;
          }
          pending = bytes.slice(i);
          break;
        }
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        if (
          (b1 & 0xc0) !== 0x80 ||
          (b2 & 0xc0) !== 0x80 ||
          (b0 === 0xe0 && b1 < 0xa0) ||
          (b0 === 0xed && b1 >= 0xa0)
        ) {
          out += '\ufffd';
          i += 1;
          continue;
        }
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
        i += 3;
        continue;
      }
      if (b0 >= 0xf0 && b0 <= 0xf4) {
        if (i + 3 >= len) {
          if (i + 1 < len && (bytes[i + 1] & 0xc0) !== 0x80) {
            out += '\ufffd';
            i += 1;
            continue;
          }
          if (i + 2 < len && (bytes[i + 2] & 0xc0) !== 0x80) {
            out += '\ufffd';
            i += 1;
            continue;
          }
          pending = bytes.slice(i);
          break;
        }
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        const b3 = bytes[i + 3];
        if (
          (b1 & 0xc0) !== 0x80 ||
          (b2 & 0xc0) !== 0x80 ||
          (b3 & 0xc0) !== 0x80 ||
          (b0 === 0xf0 && b1 < 0x90) ||
          (b0 === 0xf4 && b1 >= 0x90)
        ) {
          out += '\ufffd';
          i += 1;
          continue;
        }
        const cp =
          ((b0 & 0x07) << 18) |
          ((b1 & 0x3f) << 12) |
          ((b2 & 0x3f) << 6) |
          (b3 & 0x3f);
        const offset = cp - 0x10000;
        out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
        i += 4;
        continue;
      }
      out += '\ufffd';
      i += 1;
    }
    return out;
  }

  function flush() {
    if (!pending.length) return '';
    pending = new Uint8Array(0);
    return '\ufffd';
  }

  return { decode: decode, flush: flush };
}

function decodeBase64(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = String(text || '').replace(/\s+/g, '');
  const out = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean.charAt(i);
    if (ch === '=') break;
    const val = alphabet.indexOf(ch);
    if (val < 0) throw new Error('invalid base64 in key');
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/**
 * Parses an unencrypted OpenSSH Ed25519 private key PEM block
 * (`-----BEGIN OPENSSH PRIVATE KEY-----`).
 */
function parsePrivateKey(pem) {
  const source = String(pem || '').trim();
  const match = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(source);
  if (!match) {
    throw new Error('unsupported private key format (expected OpenSSH Ed25519 key)');
  }
  const raw = decodeBase64(match[1]);
  const magic = 'openssh-key-v1\0';
  if (raw.length < magic.length || wire.latin1(raw.subarray(0, magic.length)) !== magic) {
    throw new Error('invalid OpenSSH private key header');
  }
  const reader = new wire.Reader(raw.subarray(magic.length));
  const cipherName = wire.latin1(reader.string());
  const kdfName = wire.latin1(reader.string());
  reader.string(); // kdfoptions
  const keyCount = reader.u32();
  if (cipherName !== 'none' || kdfName !== 'none') {
    throw new Error('encrypted private keys are not supported');
  }
  if (keyCount < 1) throw new Error('private key contains no keys');
  const publicBlob = reader.string();
  const privateSection = reader.string();
  const privReader = new wire.Reader(privateSection);
  const check1 = privReader.u32();
  const check2 = privReader.u32();
  if (check1 !== check2) throw new Error('private key checksum mismatch');
  const keyType = wire.latin1(privReader.string());
  if (keyType !== 'ssh-ed25519') {
    throw new Error('only ssh-ed25519 private keys are supported');
  }
  const pubKey = privReader.string();
  const privKey = privReader.string();
  if (pubKey.length !== 32 || privKey.length < 32) {
    throw new Error('invalid Ed25519 key length');
  }
  const seed = privKey.slice(0, 32);
  const derivedPub = noble.ed25519.getPublicKey(seed);
  if (!wire.equal(derivedPub, pubKey)) {
    throw new Error('Ed25519 public/private key mismatch');
  }
  const blobWriter = new wire.Writer();
  blobWriter.string('ssh-ed25519');
  blobWriter.string(pubKey);
  return {
    type: 'ssh-ed25519',
    publicKey: pubKey,
    publicBlob: publicBlob.length ? publicBlob : blobWriter.bytes(),
    seed: seed,
  };
}

function createClient(options) {
  const username = options.username;
  const password = options.password != null ? String(options.password) : '';
  const privateKeyPem = options.privateKey ? String(options.privateKey) : '';
  const termName = options.term || 'xterm-256color';
  const writeOut = options.write;
  const onData = options.onData || function () {};
  const onBanner = options.onBanner || null;
  const onReady = options.onReady || function () {};
  const onClose = options.onClose || function () {};
  const onHostKey = options.onHostKey || function () { return true; };
  const onError = options.onError || function (error) { throw error; };
  const random = options.random || randomBytes;
  let cols = options.cols || 80;
  let rows = options.rows || 24;
  let cellW = options.cellW || 8;
  let cellH = options.cellH || 16;

  let parsedKey = null;
  let buffer = new Uint8Array(0);
  let identified = false;
  let serverVersion = '';
  let sendSeq = 0;
  let recvSeq = 0;
  let outCipher = null;
  let inCipher = null;
  let ctrPeek = null;
  let ctrLength = 0;
  let sessionId = null;
  let kex = null;
  let hostBlob = null;
  let trusted = false;
  let authed = false;
  let pubkeyTried = false;
  let passwordTried = false;
  let keyboardTried = false;
  let noneTried = false;
  let nextChannelId = 1;
  const channels = {};
  let shellChannel = null;
  let opened = false;
  let closed = false;
  const stdoutDecoder = createUtf8Decoder();
  const stderrDecoder = createUtf8Decoder();

  function closeAllSubChannels(reason) {
    const ids = Object.keys(channels);
    for (let i = 0; i < ids.length; i++) {
      const id = Number(ids[i]);
      const ch = channels[id];
      if (!ch || id === 0) continue;
      delete channels[id];
      if (!ch.closed) {
        ch.closed = true;
        if (ch.onClose) ch.onClose(reason || 'closed');
      }
    }
  }

  function fail(message) {
    if (closed) return;
    closed = true;
    closeAllSubChannels(message);
    onError(new Error(message));
    onClose(message);
  }

  function sendRaw(bytes) {
    writeOut(bytes);
  }

  function sendPacket(payload) {
    let packet;
    if (!outCipher) packet = frame(payload, 8, random, true);
    else if (outCipher.aead) packet = outCipher.seal(payload);
    else packet = outCipher.seal(payload, sendSeq);
    sendSeq = (sendSeq + 1) >>> 0;
    sendRaw(packet);
  }

  function derive(secret, hash, session, letter, size) {
    let material = new Uint8Array(0);
    while (material.length < size) {
      const writer = new wire.Writer();
      writer.mpint(secret);
      writer.raw(hash);
      if (!material.length) {
        writer.u8(letter.charCodeAt(0));
        writer.raw(session);
      } else writer.raw(material);
      material = wire.concat([material, noble.sha256(writer.bytes())]);
    }
    return material.subarray(0, size);
  }

  function installOut(next) {
    outCipher = makeCipher(next, true);
  }

  function installIn(next) {
    inCipher = makeCipher(next, false);
    ctrPeek = null;
  }

  function makeCipher(next, outbound) {
    const cipherName = outbound ? next.cipherC2s : next.cipherS2c;
    const aead = isAead(cipherName);
    const keySize = cipherKeySize(cipherName);
    const iv = derive(next.secret, next.hash, next.session, outbound ? 'A' : 'B', aead ? 12 : 16);
    const key = derive(next.secret, next.hash, next.session, outbound ? 'C' : 'D', keySize);
    if (aead) {
      const counter = iv.slice();
      return {
        aead: true,
        seal(payload) {
          const packet = frame(payload, 16, random, false);
          const nonce = counter.slice();
          bumpIv(counter);
          const body = noble.aesGcm(key, nonce, packet.subarray(0, 4), packet.subarray(4), true);
          return wire.concat([packet.subarray(0, 4), body]);
        },
        open(packetLength, body) {
          const nonce = counter.slice();
          bumpIv(counter);
          return noble.aesGcm(key, nonce, wire.u32bytes(packetLength), body, false);
        },
      };
    }
    const macKey = derive(next.secret, next.hash, next.session, outbound ? 'E' : 'F', 32);
    const stream = noble.createCtr(key, iv);
    return {
      aead: false,
      macKey: macKey,
      seal(payload, sequence) {
        const packet = frame(payload, 16, random, true);
        const mac = noble.hmacSha256(macKey, wire.concat([wire.u32bytes(sequence), packet]));
        return wire.concat([stream.xor(packet), mac]);
      },
      xor: function (bytes) { return stream.xor(bytes); },
    };
  }

  function sendKex() {
    const writer = new wire.Writer();
    writer.u8(KEXINIT);
    writer.raw(random(16));
    writer.names(KEX);
    writer.names(HOST);
    writer.names(CIPHER);
    writer.names(CIPHER);
    writer.names(MAC);
    writer.names(MAC);
    writer.names(COMP);
    writer.names(COMP);
    writer.names([]);
    writer.names([]);
    writer.bool(false);
    writer.u32(0);
    const payload = writer.bytes();
    kex = {
      inProgress: true,
      clientInit: payload,
      secretKey: noble.x25519.utils.randomSecretKey(),
    };
    kex.clientPublic = noble.x25519.getPublicKey(kex.secretKey);
    sendPacket(payload);
  }

  function start() {
    if (privateKeyPem) {
      try {
        parsedKey = parsePrivateKey(privateKeyPem);
      } catch (error) {
        fail(error.message || 'invalid private key');
        return;
      }
    }
    sendRaw(wire.utf8(VERSION + '\r\n'));
    sendKex();
  }

  function receive(chunk) {
    if (closed) return;
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    buffer = wire.concat([buffer, bytes]);
    try {
      pump();
    } catch (error) {
      fail(error.message || 'ssh failed');
    }
  }

  function pump() {
    if (!identified) {
      let end = -1;
      for (let i = 0; i < buffer.length; i++) {
        if (buffer[i] === 10) {
          end = i;
          break;
        }
      }
      if (end < 0) return;
      const line = wire.latin1(buffer.subarray(0, end)).replace(/\r$/, '');
      buffer = buffer.subarray(end + 1);
      if (line.indexOf('SSH-') !== 0) {
        pump();
        return;
      }
      serverVersion = line;
      identified = true;
    }
    let payload;
    while (!closed && (payload = readPacket())) handle(payload);
  }

  function readPacket() {
    if (!inCipher) return readClear();
    if (inCipher.aead) return readAead();
    return readCtr();
  }

  function readClear() {
    if (buffer.length < 4) return null;
    const length = wire.readU32(buffer, 0);
    if (length < 5 || length > MAX_PACKET) throw new Error('bad packet');
    if (buffer.length < 4 + length) return null;
    const padding = buffer[4];
    const payload = buffer.subarray(5, 4 + length - padding);
    buffer = buffer.subarray(4 + length);
    recvSeq = (recvSeq + 1) >>> 0;
    return payload;
  }

  function readAead() {
    if (buffer.length < 4) return null;
    const length = wire.readU32(buffer, 0);
    if (length < 5 || length > MAX_PACKET) throw new Error('bad packet');
    if (buffer.length < 4 + length + 16) return null;
    const plain = inCipher.open(length, buffer.subarray(4, 4 + length + 16));
    const padding = plain[0];
    const payload = plain.subarray(1, length - padding);
    buffer = buffer.subarray(4 + length + 16);
    recvSeq = (recvSeq + 1) >>> 0;
    return payload;
  }

  function readCtr() {
    if (!ctrPeek) {
      if (buffer.length < 16) return null;
      ctrPeek = inCipher.xor(buffer.subarray(0, 16));
      ctrLength = wire.readU32(ctrPeek, 0);
      if (ctrLength < 16 || ctrLength > MAX_PACKET) throw new Error('bad packet');
    }
    const total = 4 + ctrLength;
    if (buffer.length < total + 32) return null;
    const rest = inCipher.xor(buffer.subarray(16, total));
    const plain = wire.concat([ctrPeek, rest]);
    const mac = buffer.subarray(total, total + 32);
    const expected = noble.hmacSha256(inCipher.macKey, wire.concat([wire.u32bytes(recvSeq), plain]));
    if (!wire.equal(mac, expected)) throw new Error('mac mismatch');
    const padding = plain[4];
    const payload = plain.subarray(5, 4 + ctrLength - padding);
    buffer = buffer.subarray(total + 32);
    ctrPeek = null;
    recvSeq = (recvSeq + 1) >>> 0;
    return payload;
  }

  function handle(payload) {
    const type = payload[0];
    if (type === 1) {
      const reader = new wire.Reader(payload.subarray(1));
      reader.u32();
      fail(wire.latin1(reader.string()) || 'disconnected');
      return;
    }
    if (type === 2 || type === 3 || type === 4 || type === REQUEST_SUCCESS || type === REQUEST_FAILURE) return;
    if (type === AUTH_BANNER) {
      if (onBanner) {
        const reader = new wire.Reader(payload.subarray(1));
        const msg = createUtf8Decoder().decode(reader.string());
        if (msg) onBanner(msg);
      }
      return;
    }
    if (type === KEXINIT) return onKexInit(payload);
    if (type === ECDH_REPLY) return onReply(payload);
    if (type === NEWKEYS) return onNewKeys();
    if (type === ACCEPT) return requestAuth();
    if (type === AUTH_FAILURE) return onAuthFailure(payload);
    if (type === AUTH_SUCCESS) return onAuthSuccess();
    if (type === AUTH_INFO_REQUEST) return onInfo(payload);
    if (type === GLOBAL_REQUEST) return onGlobal(payload);
    if (type === CHANNEL_CONFIRM) return onConfirm(payload);
    if (type === CHANNEL_FAILURE) return onChannelFailure(payload);
    if (type === CHANNEL_WINDOW) return onWindow(payload);
    if (type === CHANNEL_DATA || type === CHANNEL_EXTENDED) return onChannelData(payload, type === CHANNEL_EXTENDED);
    if (type === CHANNEL_REQUEST) return onChannelRequest(payload);
    if (type === CHANNEL_EOF) return onChannelEof(payload);
    if (type === CHANNEL_CLOSE) return onChannelClose(payload);
    if (type === CHANNEL_SUCCESS) return onChannelSuccess(payload);
    if (type === CHANNEL_REQUEST_FAILURE) return onChannelRequestFailure(payload);
  }

  function onKexInit(payload) {
    const reader = new wire.Reader(payload.subarray(17));
    const lists = [];
    for (let i = 0; i < 10; i++) lists.push(reader.string());
    if (!kex || !kex.inProgress) sendKex();
    kex.serverInit = payload;
    kex.kexName = pick(KEX, lists[0]);
    kex.hostName = pick(HOST, lists[1]);
    kex.cipherC2s = pick(CIPHER, lists[2]);
    kex.cipherS2c = pick(CIPHER, lists[3]);
    kex.macC2s = pick(MAC, lists[4]);
    kex.macS2c = pick(MAC, lists[5]);
    if (!kex.kexName || !kex.hostName || !kex.cipherC2s || !kex.cipherS2c) {
      throw new Error('no shared algorithm');
    }
    if (!isAead(kex.cipherC2s) && !kex.macC2s) throw new Error('no shared mac');
    if (!isAead(kex.cipherS2c) && !kex.macS2c) throw new Error('no shared mac');
    const init = new wire.Writer();
    init.u8(ECDH_INIT);
    init.string(kex.clientPublic);
    sendPacket(init.bytes());
  }

  function onReply(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const host = reader.string();
    const serverPublic = reader.string();
    const signature = reader.string();
    const shared = noble.x25519.getSharedSecret(kex.secretKey, serverPublic);
    const secret = wire.mpint(shared);
    const hash = exchangeHash(secret, host, serverPublic);
    if (!verify(host, signature, hash)) throw new Error('host key rejected');
    hostBlob = host;
    kex.secret = secret;
    kex.hash = hash;
    if (!sessionId) sessionId = hash;
    kex.session = sessionId;
    sendPacket(new Uint8Array([NEWKEYS]));
    installOut(kex);
    kex.waitingKeys = true;
  }

  function exchangeHash(secret, host, serverPublic) {
    const writer = new wire.Writer();
    writer.string(VERSION);
    writer.string(serverVersion);
    writer.string(kex.clientInit);
    writer.string(kex.serverInit);
    writer.string(host);
    writer.string(kex.clientPublic);
    writer.string(serverPublic);
    writer.mpint(secret);
    return noble.sha256(writer.bytes());
  }

  function verify(host, signature, hash) {
    const key = new wire.Reader(host);
    const kind = wire.latin1(key.string());
    const sig = new wire.Reader(signature);
    const sigKind = wire.latin1(sig.string());
    const sigBytes = sig.string();
    if (kind === 'ssh-ed25519' && sigKind === 'ssh-ed25519') {
      const pub = key.string();
      try {
        return noble.ed25519.verify(sigBytes, hash, pub);
      } catch (error) {
        return false;
      }
    }
    if (kind === 'ssh-rsa' && sigKind === 'rsa-sha2-256') {
      const exponent = key.mpint();
      const modulus = key.mpint();
      return rsa.verifySha256(modulus, exponent, sigBytes, hash);
    }
    return false;
  }

  function onNewKeys() {
    if (!kex || !kex.waitingKeys) return;
    installIn(kex);
    kex.waitingKeys = false;
    kex.inProgress = false;
    const fingerprint = fingerprintOf(hostBlob);
    if (trusted) return;
    Promise.resolve(onHostKey(fingerprint)).then(function (ok) {
      if (closed) return;
      if (!ok) return fail('host key was not accepted');
      trusted = true;
      const writer = new wire.Writer();
      writer.u8(SERVICE);
      writer.string('ssh-userauth');
      sendPacket(writer.bytes());
    }, function (error) {
      fail((error && error.message) || 'host key check failed');
    });
  }

  function requestAuth() {
    if (parsedKey && !pubkeyTried) {
      pubkeyTried = true;
      sendPubkeyAuth();
      return;
    }
    passwordTried = true;
    sendAuth('password');
  }

  function sendPubkeyAuth() {
    const toSign = new wire.Writer();
    toSign.string(sessionId);
    toSign.u8(AUTH_REQUEST);
    toSign.string(username);
    toSign.string('ssh-connection');
    toSign.string('publickey');
    toSign.bool(true);
    toSign.string('ssh-ed25519');
    toSign.string(parsedKey.publicBlob);

    const rawSig = noble.ed25519.sign(toSign.bytes(), parsedKey.seed);
    const sigBlob = new wire.Writer();
    sigBlob.string('ssh-ed25519');
    sigBlob.string(rawSig);

    const writer = new wire.Writer();
    writer.u8(AUTH_REQUEST);
    writer.string(username);
    writer.string('ssh-connection');
    writer.string('publickey');
    writer.bool(true);
    writer.string('ssh-ed25519');
    writer.string(parsedKey.publicBlob);
    writer.string(sigBlob.bytes());
    sendPacket(writer.bytes());
  }

  function sendAuth(method) {
    const writer = new wire.Writer();
    writer.u8(AUTH_REQUEST);
    writer.string(username);
    writer.string('ssh-connection');
    writer.string(method);
    if (method === 'password') {
      writer.bool(false);
      writer.string(password);
    } else if (method === 'keyboard-interactive') {
      writer.string('');
      writer.string('');
    }
    sendPacket(writer.bytes());
  }

  function onAuthFailure(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const methods = wire.latin1(reader.string()).split(',');
    if (!passwordTried && password && methods.indexOf('password') >= 0) {
      passwordTried = true;
      sendAuth('password');
      return;
    }
    if (!keyboardTried && methods.indexOf('keyboard-interactive') >= 0) {
      keyboardTried = true;
      sendAuth('keyboard-interactive');
      return;
    }
    if (!noneTried && !password && !parsedKey && methods.indexOf('none') >= 0) {
      noneTried = true;
      sendAuth('none');
      return;
    }
    fail('authentication failed');
  }

  function onInfo(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    reader.string(); // name
    reader.string(); // instruction
    reader.string(); // language
    const count = reader.u32();
    const writer = new wire.Writer();
    writer.u8(AUTH_INFO_RESPONSE);
    writer.u32(count);
    for (let i = 0; i < count; i++) {
      reader.string(); // prompt
      reader.bool(); // echo
      writer.string(password);
    }
    sendPacket(writer.bytes());
  }

  function createChannelEntry(localId, kind) {
    const ch = {
      localId: localId,
      kind: kind,
      remoteId: 0,
      maxPacket: 16384,
      sendWindow: 0,
      recvLeft: WINDOW,
      ready: false,
      closed: false,
      closeSent: false,
      pending: [],
      rxBuffer: [],
      onConfirm: null,
      onFailure: null,
      onSuccess: null,
      onRequestFailure: null,
      onData: null,
      onClose: null,
    };
    channels[localId] = ch;
    return ch;
  }

  function flushChannel(ch) {
    if (!ch || !ch.ready || ch.sendWindow <= 0 || ch.closed || closed) return;
    const maxChunk = Math.max(1024, Math.min(ch.maxPacket || 16384, 32768));
    while (ch.pending.length && ch.sendWindow > 0) {
      const next = ch.pending[0];
      const size = Math.min(ch.sendWindow, maxChunk, next.length);
      const writer = new wire.Writer();
      writer.u8(CHANNEL_DATA);
      writer.u32(ch.remoteId);
      writer.string(next.subarray(0, size));
      sendPacket(writer.bytes());
      ch.sendWindow -= size;
      if (size === next.length) ch.pending.shift();
      else ch.pending[0] = next.subarray(size);
    }
  }

  function sendOnChannel(ch, bytes) {
    if (!ch || ch.closed || closed || !bytes || !bytes.length) return;
    ch.pending.push(bytes);
    flushChannel(ch);
  }

  function closeChannel(ch, reason) {
    if (!ch || ch.closed) return;
    ch.closed = true;
    delete channels[ch.localId];
    if (ch.ready && !ch.closeSent && !closed) {
      ch.closeSent = true;
      try {
        const writer = new wire.Writer();
        writer.u8(CHANNEL_CLOSE);
        writer.u32(ch.remoteId);
        sendPacket(writer.bytes());
      } catch (error) { /* socket gone */ }
    }
    if (ch.onClose) ch.onClose(reason || 'closed');
  }

  function onAuthSuccess() {
    authed = true;
    shellChannel = createChannelEntry(0, 'shell');
    shellChannel.onConfirm = function (ch) {
      // RFC 4254 Section 8: set VERASE (opcode 3) = 0x7f (DEL) + TTY_OP_END (0)
      const ptyModes = new Uint8Array([3, 0, 0, 0, 127, 0]);
      const pty = new wire.Writer();
      pty.u8(CHANNEL_REQUEST);
      pty.u32(ch.remoteId);
      pty.string('pty-req');
      pty.bool(true);
      pty.string(termName);
      pty.u32(cols);
      pty.u32(rows);
      pty.u32(cols * cellW);
      pty.u32(rows * cellH);
      pty.string(ptyModes);
      sendPacket(pty.bytes());

      // Hint truecolor support (ignored cleanly if server does not accept env)
      const env = new wire.Writer();
      env.u8(CHANNEL_REQUEST);
      env.u32(ch.remoteId);
      env.string('env');
      env.bool(false);
      env.string('COLORTERM');
      env.string('truecolor');
      sendPacket(env.bytes());

      const shell = new wire.Writer();
      shell.u8(CHANNEL_REQUEST);
      shell.u32(ch.remoteId);
      shell.string('shell');
      shell.bool(true);
      sendPacket(shell.bytes());
      flushChannel(ch);
    };
    shellChannel.onFailure = function () {
      fail('channel rejected');
    };
    shellChannel.onSuccess = function () {
      if (!opened) {
        opened = true;
        onReady();
      }
    };
    shellChannel.onData = function (data, extended) {
      const text = extended ? stderrDecoder.decode(data) : stdoutDecoder.decode(data);
      if (text) onData(text);
    };

    const writer = new wire.Writer();
    writer.u8(CHANNEL_OPEN);
    writer.string('session');
    writer.u32(0);
    writer.u32(WINDOW);
    writer.u32(32768);
    sendPacket(writer.bytes());
  }

  function onConfirm(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    const remoteId = reader.u32();
    const initialWindow = reader.u32();
    const remoteMaxPacket = reader.u32();
    const ch = channels[localId];
    if (!ch || ch.closed) return;
    ch.remoteId = remoteId;
    ch.sendWindow = initialWindow;
    if (remoteMaxPacket >= 1024) ch.maxPacket = Math.min(remoteMaxPacket, 32768);
    ch.ready = true;
    if (ch.onConfirm) ch.onConfirm(ch);
  }

  function onChannelFailure(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    const ch = channels[localId];
    if (!ch) return;
    delete channels[localId];
    ch.closed = true;
    if (ch.onFailure) ch.onFailure('channel rejected');
  }

  function onWindow(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    const add = reader.u32();
    const ch = channels[localId];
    if (!ch || ch.closed) return;
    ch.sendWindow += add;
    flushChannel(ch);
  }

  function onChannelData(payload, extended) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    if (extended) reader.u32();
    const data = reader.string();
    const ch = channels[localId];
    if (!ch || ch.closed) return;
    ch.recvLeft -= data.length;
    if (ch.recvLeft < WINDOW / 2) {
      const writer = new wire.Writer();
      writer.u8(CHANNEL_WINDOW);
      writer.u32(ch.remoteId);
      writer.u32(WINDOW - ch.recvLeft);
      ch.recvLeft = WINDOW;
      sendPacket(writer.bytes());
    }
    if (ch.onData) {
      ch.onData(data, extended);
    } else if (!extended) {
      ch.rxBuffer.push(data.slice());
    }
  }

  function onChannelRequest(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    reader.string();
    const wantReply = reader.bool();
    const ch = channels[localId];
    if (wantReply && ch && ch.ready) {
      const writer = new wire.Writer();
      writer.u8(CHANNEL_REQUEST_FAILURE);
      writer.u32(ch.remoteId);
      sendPacket(writer.bytes());
    }
  }

  function onChannelSuccess(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    const ch = channels[localId];
    if (!ch || ch.closed) return;
    if (ch.onSuccess) ch.onSuccess(ch);
  }

  function onChannelRequestFailure(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    const ch = channels[localId];
    if (!ch || ch.closed) return;
    if (ch.onRequestFailure) ch.onRequestFailure(ch);
  }

  function onChannelEof(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    if (localId === 0) return finish('session closed');
    const ch = channels[localId];
    if (ch) closeChannel(ch, 'eof');
  }

  function onChannelClose(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    const localId = reader.u32();
    if (localId === 0) return finish('session closed');
    const ch = channels[localId];
    if (ch) closeChannel(ch, 'closed');
  }

  function onGlobal(payload) {
    const reader = new wire.Reader(payload.subarray(1));
    reader.string();
    if (reader.bool()) sendPacket(new Uint8Array([REQUEST_FAILURE]));
  }

  function openSubsystem(name) {
    if (closed || !authed) {
      return Promise.reject(new Error('SSH session is not connected'));
    }
    const localId = nextChannelId++;
    const ch = createChannelEntry(localId, 'subsystem:' + name);
    return new Promise(function (resolve, reject) {
      let settled = false;
      function rejectOnce(err) {
        if (settled) return;
        settled = true;
        closeChannel(ch, err.message);
        reject(err);
      }

      ch.onConfirm = function () {
        const req = new wire.Writer();
        req.u8(CHANNEL_REQUEST);
        req.u32(ch.remoteId);
        req.string('subsystem');
        req.bool(true);
        req.string(name);
        sendPacket(req.bytes());
      };
      ch.onFailure = function (msg) {
        rejectOnce(new Error(msg || 'channel rejected'));
      };
      ch.onRequestFailure = function () {
        rejectOnce(new Error('subsystem "' + name + '" is not available on this server'));
      };
      ch.onClose = function (reason) {
        if (!settled) {
          settled = true;
          reject(new Error(reason || 'channel closed'));
        }
      };
      ch.onSuccess = function () {
        if (settled) return;
        settled = true;
        let dataHandler = null;
        let closeHandler = null;
        ch.onData = function (bytes, extended) {
          if (extended) return;
          if (dataHandler) dataHandler(bytes);
          else ch.rxBuffer.push(bytes.slice());
        };
        ch.onClose = function (reason) {
          if (closeHandler) closeHandler(reason);
        };
        const handle = {
          id: localId,
          send: function (bytes) {
            sendOnChannel(ch, bytes);
          },
          close: function () {
            closeChannel(ch, 'closed');
          },
          onData: function (fn) {
            dataHandler = fn;
            if (dataHandler && ch.rxBuffer.length) {
              const queued = ch.rxBuffer.splice(0, ch.rxBuffer.length);
              for (let i = 0; i < queued.length; i++) dataHandler(queued[i]);
            }
          },
          onClose: function (fn) {
            closeHandler = fn;
            if (ch.closed && closeHandler) closeHandler('closed');
          },
        };
        flushChannel(ch);
        resolve(handle);
      };

      const open = new wire.Writer();
      open.u8(CHANNEL_OPEN);
      open.string('session');
      open.u32(localId);
      open.u32(WINDOW);
      open.u32(32768);
      sendPacket(open.bytes());
    });
  }

  function finish(message) {
    if (closed) return;
    const tailOut = stdoutDecoder.flush();
    const tailErr = stderrDecoder.flush();
    if (tailOut) onData(tailOut);
    if (tailErr) onData(tailErr);
    closed = true;
    closeAllSubChannels(message);
    delete channels[0];
    onClose(message);
  }

  function fingerprintOf(blob) {
    const hash = noble.sha256(blob);
    return 'SHA256:' + b64(hash).replace(/=+$/, '');
  }

  return {
    start: start,
    receive: receive,
    send: function (text) {
      if (shellChannel) sendOnChannel(shellChannel, wire.utf8(text));
    },
    openSubsystem: openSubsystem,
    resize: function (nextCols, nextRows, nextCellW, nextCellH) {
      cols = nextCols;
      rows = nextRows;
      if (nextCellW) cellW = nextCellW;
      if (nextCellH) cellH = nextCellH;
      if (!shellChannel || !shellChannel.ready || closed) return;
      const writer = new wire.Writer();
      writer.u8(CHANNEL_REQUEST);
      writer.u32(shellChannel.remoteId);
      writer.string('window-change');
      writer.bool(false);
      writer.u32(cols);
      writer.u32(rows);
      writer.u32(cols * cellW);
      writer.u32(rows * cellH);
      sendPacket(writer.bytes());
    },
    keepalive: function () {
      if (!authed || closed) return;
      try {
        const writer = new wire.Writer();
        writer.u8(GLOBAL_REQUEST);
        writer.string('keepalive@openssh.com');
        writer.bool(true);
        sendPacket(writer.bytes());
      } catch (error) { /* socket gone */ }
    },
    close: function () {
      if (closed) return;
      try {
        const writer = new wire.Writer();
        writer.u8(1);
        writer.u32(11);
        writer.string('closed');
        writer.string('');
        sendPacket(writer.bytes());
      } catch (error) { /* socket already gone */ }
      finish('closed');
    },
  };
}

// The logic runtime has neither Node's Buffer nor the browser's btoa.
// The host-key fingerprint is encoded here.
function b64(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  let i = 0;
  while (i + 2 < bytes.length) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += alphabet[(n >>> 18) & 63];
    out += alphabet[(n >>> 12) & 63];
    out += alphabet[(n >>> 6) & 63];
    out += alphabet[n & 63];
    i += 3;
  }
  if (i < bytes.length) {
    let rest = bytes[i] << 16;
    if (i + 1 < bytes.length) rest |= bytes[i + 1] << 8;
    out += alphabet[(rest >>> 18) & 63];
    out += alphabet[(rest >>> 12) & 63];
    out += i + 1 < bytes.length ? alphabet[(rest >>> 6) & 63] : '=';
    out += '=';
  }
  return out;
}

module.exports = {
  createClient: createClient,
  createUtf8Decoder: createUtf8Decoder,
  parsePrivateKey: parsePrivateKey,
  VERSION: VERSION,
  base64: b64,
};
