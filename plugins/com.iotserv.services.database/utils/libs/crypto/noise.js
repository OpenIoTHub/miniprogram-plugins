// The Noise Protocol Framework (revision 34, noiseprotocol.org/noise.html):
// handshake and transport for the patterns NN, NNpsk0, NNpsk2 and XX with
// DH 25519, cipher ChaChaPoly or AESGCM and hash SHA256 or SHA512.
//
// ESPHome's native API uses Noise_NNpsk0_25519_ChaChaPoly_SHA256 with the
// prologue "NoiseAPIInit\0\0" and a base64 32-byte PSK, as aioesphomeapi
// does (aioesphomeapi/_frame_helper/noise.py); esphome() sets that up.

'use strict';

var util = require('./util.js');
var hash = require('./hash.js');
var aes = require('./aes.js');
var chacha = require('./chacha.js');
var curve25519 = require('./curve25519.js');

var CryptoError = util.CryptoError;
var toBytes = util.toBytes;
var x25519 = curve25519.x25519;

var DH_LENGTH = 32;
var TAG_LENGTH = 16;
var MAX_NONCE = 9007199254740991;

var PATTERNS = {
  NN: [['e'], ['e', 'ee']],
  NNpsk0: [['psk', 'e'], ['e', 'ee']],
  NNpsk2: [['e'], ['e', 'ee', 'psk']],
  XX: [['e'], ['e', 'ee', 's', 'es'], ['s', 'se']],
};

function nonceBytes(n, littleEndian) {
  var out = new Uint8Array(12);
  var low = n % 4294967296;
  var high = Math.floor(n / 4294967296);
  for (var i = 0; i < 4; i++) {
    if (littleEndian) {
      out[4 + i] = (low >>> (8 * i)) & 255;
      out[8 + i] = (high >>> (8 * i)) & 255;
    } else {
      out[11 - i] = (low >>> (8 * i)) & 255;
      out[7 - i] = (high >>> (8 * i)) & 255;
    }
  }
  return out;
}

var CIPHERS = {
  // 32 zero bits, then the 64-bit counter little-endian.
  ChaChaPoly: {
    prepare: function (key) {
      return key;
    },
    encrypt: function (key, n, ad, plaintext) {
      return chacha.chacha20poly1305.encrypt(key, nonceBytes(n, true), plaintext, ad);
    },
    decrypt: function (key, n, ad, ciphertext) {
      return chacha.chacha20poly1305.decrypt(key, nonceBytes(n, true), ciphertext, ad);
    },
  },
  // 32 zero bits, then the 64-bit counter big-endian.
  AESGCM: {
    prepare: function (key) {
      return aes.create(key);
    },
    encrypt: function (key, n, ad, plaintext) {
      return aes.gcm.encrypt(key, nonceBytes(n, false), plaintext, ad);
    },
    decrypt: function (key, n, ad, ciphertext) {
      return aes.gcm.decrypt(key, nonceBytes(n, false), ciphertext, ad);
    },
  },
};

var HASHES = { SHA256: hash.sha256, SHA512: hash.sha512 };

// ------------------------------------------------------------ CipherState

/** One direction of a Noise session. After the handshake, use encrypt() or decrypt(). */
function CipherState(cipher) {
  this.cipher = cipher;
  this.key = null;
  this.nonce = 0;
}

CipherState.prototype.initializeKey = function (key) {
  this.key = this.cipher.prepare(new Uint8Array(key));
  this.nonce = 0;
};

CipherState.prototype.hasKey = function () {
  return this.key !== null;
};

CipherState.prototype.encryptWithAd = function (ad, plaintext) {
  if (!this.key) return new Uint8Array(plaintext);
  if (this.nonce >= MAX_NONCE) throw CryptoError('bad_state', 'the Noise nonce is exhausted');
  var ciphertext = this.cipher.encrypt(this.key, this.nonce, ad, plaintext);
  this.nonce++;
  return ciphertext;
};

/** Returns null when authentication fails; the nonce then stays where it was. */
CipherState.prototype.decryptWithAd = function (ad, ciphertext) {
  if (!this.key) return new Uint8Array(ciphertext);
  if (this.nonce >= MAX_NONCE) throw CryptoError('bad_state', 'the Noise nonce is exhausted');
  var plaintext = this.cipher.decrypt(this.key, this.nonce, ad, ciphertext);
  if (plaintext === null) return null;
  this.nonce++;
  return plaintext;
};

/** Encrypts one transport message (ad defaults to empty). */
CipherState.prototype.encrypt = function (plaintext, ad) {
  return this.encryptWithAd(toBytes(ad), toBytes(plaintext));
};

/** Decrypts one transport message; null when it does not authenticate. */
CipherState.prototype.decrypt = function (ciphertext, ad) {
  return this.decryptWithAd(toBytes(ad), toBytes(ciphertext));
};

// --------------------------------------------------------- SymmetricState

function SymmetricState(cipher, H, protocolName) {
  var name = util.fromText(protocolName);
  var h;
  if (name.length <= H.outputSize) {
    h = new Uint8Array(H.outputSize);
    h.set(name);
  } else {
    h = H(name);
  }
  this.cipher = cipher;
  this.H = H;
  this.h = h;
  this.ck = new Uint8Array(h);
  this.cs = new CipherState(cipher);
}

/** Noise's HKDF: HMAC(ck, ikm) as the PRK, then count outputs of HASHLEN. */
SymmetricState.prototype.derive = function (ikm, count) {
  var size = this.H.outputSize;
  var okm = hash.hkdf(this.H, ikm, this.ck, new Uint8Array(0), size * count);
  var out = [];
  for (var i = 0; i < count; i++) out.push(new Uint8Array(okm.subarray(i * size, (i + 1) * size)));
  return out;
};

SymmetricState.prototype.mixKey = function (ikm) {
  var out = this.derive(ikm, 2);
  this.ck = out[0];
  this.cs.initializeKey(out[1].subarray(0, 32));
};

SymmetricState.prototype.mixHash = function (data) {
  this.h = this.H(util.concat(this.h, data));
};

SymmetricState.prototype.mixKeyAndHash = function (ikm) {
  var out = this.derive(ikm, 3);
  this.ck = out[0];
  this.mixHash(out[1]);
  this.cs.initializeKey(out[2].subarray(0, 32));
};

SymmetricState.prototype.encryptAndHash = function (plaintext) {
  var ciphertext = this.cs.encryptWithAd(this.h, plaintext);
  this.mixHash(ciphertext);
  return ciphertext;
};

SymmetricState.prototype.decryptAndHash = function (ciphertext) {
  var plaintext = this.cs.decryptWithAd(this.h, ciphertext);
  if (plaintext === null) throw CryptoError('auth', 'the Noise handshake message does not authenticate (wrong key?)');
  this.mixHash(ciphertext);
  return plaintext;
};

SymmetricState.prototype.split = function () {
  var out = this.derive(new Uint8Array(0), 2);
  var first = new CipherState(this.cipher);
  var second = new CipherState(this.cipher);
  first.initializeKey(out[0].subarray(0, 32));
  second.initializeKey(out[1].subarray(0, 32));
  return [first, second];
};

// --------------------------------------------------------- HandshakeState

/** Decodes a base64 pre-shared key (ESPHome's api encryption key) to its 32 bytes. */
function decodePsk(psk) {
  var bytes = typeof psk === 'string' ? util.fromBase64(psk) : toBytes(psk, 'the PSK');
  if (bytes.length !== 32) throw CryptoError('bad_key', 'the PSK must be 32 bytes (base64 of 32 bytes)');
  return new Uint8Array(bytes);
}

/**
 * A Noise handshake. Options:
 *   pattern    'NN', 'NNpsk0' (default), 'NNpsk2' or 'XX'
 *   initiator  true (default) or false
 *   prologue   bytes or text, default empty
 *   psk        32 bytes or their base64, for the psk patterns
 *   staticKey  our 32-byte X25519 secret, for XX
 *   ephemeral  our 32-byte ephemeral secret (tests only; normally random)
 *   cipher     'ChaChaPoly' (default) or 'AESGCM'
 *   hash       'SHA256' (default) or 'SHA512'
 */
function HandshakeState(options) {
  options = options || {};
  var patternName = options.pattern || 'NNpsk0';
  var cipherName = options.cipher || 'ChaChaPoly';
  var hashName = options.hash || 'SHA256';
  var messages = PATTERNS[patternName];
  if (!messages) throw CryptoError('unsupported', 'unsupported Noise pattern ' + patternName);
  if (!CIPHERS[cipherName]) throw CryptoError('unsupported', 'unsupported Noise cipher ' + cipherName);
  if (!HASHES[hashName]) throw CryptoError('unsupported', 'unsupported Noise hash ' + hashName);
  this.protocolName = 'Noise_' + patternName + '_25519_' + cipherName + '_' + hashName;
  this.initiator = options.initiator !== false;
  this.messages = messages;
  this.index = 0;
  this.pskMode = patternName.indexOf('psk') >= 0;
  this.psk = this.pskMode ? decodePsk(options.psk) : null;
  this.s = options.staticKey !== undefined ? x25519.keyPair(options.staticKey) : null;
  if (!this.s && this.writesToken('s')) throw CryptoError('bad_key', 'the ' + patternName + ' pattern needs a static key');
  this.fixedEphemeral = options.ephemeral !== undefined ? util.toBytesOfLength(options.ephemeral, 32, 'the ephemeral key') : null;
  this.e = null;
  this.re = null;
  this.rs = null;
  this.finished = false;
  this.failed = false;
  this.ciphers = null;
  this.symmetric = new SymmetricState(CIPHERS[cipherName], HASHES[hashName], this.protocolName);
  this.symmetric.mixHash(toBytes(options.prologue));
  this.handshakeHash = new Uint8Array(this.symmetric.h);
}

HandshakeState.prototype.writesToken = function (token) {
  for (var i = this.initiator ? 0 : 1; i < this.messages.length; i += 2) {
    if (this.messages[i].indexOf(token) >= 0) return true;
  }
  return false;
};

HandshakeState.prototype.checkTurn = function (writing) {
  if (this.failed) throw CryptoError('bad_state', 'the Noise handshake has failed');
  if (this.finished) throw CryptoError('bad_state', 'the Noise handshake is finished');
  var ours = (this.index % 2 === 0) === this.initiator;
  if (ours !== writing) {
    throw CryptoError('bad_state', writing ? 'it is the peer\'s turn to send' : 'it is our turn to send');
  }
};

HandshakeState.prototype.mixDh = function (token) {
  var mine;
  var theirs;
  if (token === 'ee') {
    mine = this.e;
    theirs = this.re;
  } else if (token === 'es') {
    mine = this.initiator ? this.e : this.s;
    theirs = this.initiator ? this.rs : this.re;
  } else if (token === 'se') {
    mine = this.initiator ? this.s : this.e;
    theirs = this.initiator ? this.re : this.rs;
  } else {
    mine = this.s;
    theirs = this.rs;
  }
  this.symmetric.mixKey(x25519.sharedKey(mine.secretKey, theirs));
};

HandshakeState.prototype.advance = function () {
  this.index++;
  this.handshakeHash = new Uint8Array(this.symmetric.h);
  if (this.index === this.messages.length) {
    this.finished = true;
    var pair = this.symmetric.split();
    this.ciphers = this.initiator ? { send: pair[0], receive: pair[1] } : { send: pair[1], receive: pair[0] };
  }
};

/** Builds our next handshake message around payload (default empty). */
HandshakeState.prototype.writeMessage = function (payload) {
  this.checkTurn(true);
  var symmetric = this.symmetric;
  var tokens = this.messages[this.index];
  var parts = [];
  for (var i = 0; i < tokens.length; i++) {
    var token = tokens[i];
    if (token === 'e') {
      this.e = x25519.keyPair(this.fixedEphemeral || undefined);
      parts.push(this.e.publicKey);
      symmetric.mixHash(this.e.publicKey);
      if (this.pskMode) symmetric.mixKey(this.e.publicKey);
    } else if (token === 's') {
      parts.push(symmetric.encryptAndHash(this.s.publicKey));
    } else if (token === 'psk') {
      symmetric.mixKeyAndHash(this.psk);
    } else {
      this.mixDh(token);
    }
  }
  parts.push(symmetric.encryptAndHash(toBytes(payload)));
  this.advance();
  return util.concat(parts);
};

/**
 * Reads the peer's next handshake message and returns its payload. Throws a
 * CryptoError with the code `auth` when it does not authenticate (for
 * ESPHome: a wrong encryption key) and `bad_message` when it is too short;
 * the handshake cannot continue after either.
 */
HandshakeState.prototype.readMessage = function (message) {
  this.checkTurn(false);
  message = toBytes(message, 'the handshake message');
  var symmetric = this.symmetric;
  var tokens = this.messages[this.index];
  var offset = 0;
  function take(length) {
    if (offset + length > message.length) throw CryptoError('bad_message', 'the Noise handshake message is too short');
    var part = message.subarray(offset, offset + length);
    offset += length;
    return part;
  }
  var payload;
  try {
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      if (token === 'e') {
        this.re = new Uint8Array(take(DH_LENGTH));
        symmetric.mixHash(this.re);
        if (this.pskMode) symmetric.mixKey(this.re);
      } else if (token === 's') {
        this.rs = symmetric.decryptAndHash(take(symmetric.cs.hasKey() ? DH_LENGTH + TAG_LENGTH : DH_LENGTH));
      } else if (token === 'psk') {
        symmetric.mixKeyAndHash(this.psk);
      } else {
        this.mixDh(token);
      }
    }
    payload = symmetric.decryptAndHash(message.subarray(offset));
  } catch (error) {
    this.failed = true;
    throw error;
  }
  this.advance();
  return payload;
};

/**
 * After the last message: {send, receive}, the two CipherStates of the
 * session. The same pair is returned on every call, so nonces are never
 * reused.
 */
HandshakeState.prototype.split = function () {
  if (!this.finished) throw CryptoError('bad_state', 'the Noise handshake is not finished');
  return this.ciphers;
};

/** The peer's static public key once it has been received (XX), else null. */
HandshakeState.prototype.remoteStaticKey = function () {
  return this.rs;
};

function handshake(options) {
  return new HandshakeState(options);
}

var ESPHOME_PROLOGUE = util.fromText('NoiseAPIInit\u0000\u0000');

/**
 * The initiator side of ESPHome's handshake: Noise_NNpsk0_25519_ChaChaPoly_SHA256,
 * prologue "NoiseAPIInit\0\0", psk the device's base64 api encryption key.
 */
function esphome(psk, options) {
  return new HandshakeState({
    pattern: 'NNpsk0',
    initiator: true,
    psk: psk,
    prologue: ESPHOME_PROLOGUE,
    ephemeral: options && options.ephemeral,
  });
}

module.exports = {
  handshake: handshake,
  esphome: esphome,
  decodePsk: decodePsk,
  ESPHOME_PROLOGUE: ESPHOME_PROLOGUE,
  CipherState: CipherState,
};
