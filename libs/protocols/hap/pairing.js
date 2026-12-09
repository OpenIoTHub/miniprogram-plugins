// Pair Setup (M1–M6) and Pair Verify (M1–M4) of the HomeKit Accessory
// Protocol, and the setup code. Written after the HAP specification (chapter
// "Pairing") and checked against the behaviour of aiohomekit 4.0.1
// (aiohomekit/protocol/__init__.py); no code is copied.
//
// Both run over `post(path, body)`: a function that sends one TLV8 request
// and resolves with the TLV8 body of the answer (session.js provides it).
// The pairing they produce and use is an object with aiohomekit's names, so
// the data of a Home Assistant config entry for homekit_controller works
// here and the other way round:
//
//   { AccessoryPairingID, AccessoryLTPK (hex), iOSPairingId,
//     iOSDeviceLTSK (hex, the 32-byte Ed25519 seed), iOSDeviceLTPK (hex) }

'use strict';

var bytes = require('../../bytes/bytes.js');
var crypto = require('../../crypto/index.js');
var tlv8 = require('./tlv8.js');
var HapError = require('./errors.js').HapError;

var T = tlv8.TYPE;

/** Setup codes Home Assistant refuses unless the user allows them (config_flow.py INSECURE_CODES). */
var INSECURE_CODES = [
  '00000000', '11111111', '22222222', '33333333', '44444444', '55555555',
  '66666666', '77777777', '88888888', '99999999', '12345678', '87654321',
];

/**
 * The setup code as "XXX-XX-XXX", from 8 digits with or without the dashes
 * (spaces are ignored). Throws `bad_code` for anything else. With `insecure`
 * false (the default) the trivial codes of INSECURE_CODES throw `insecure_code`.
 */
function setupCode(text, insecure) {
  var digits = String(text === undefined || text === null ? '' : text).replace(/[\s-]/g, '');
  if (!/^\d{8}$/.test(digits)) throw HapError('bad_code', 'a setup code is 8 digits, XXX-XX-XXX');
  if (!insecure && INSECURE_CODES.indexOf(digits) >= 0) {
    throw HapError('insecure_code', 'the setup code ' + digits + ' is too simple; accessories with it are not secure');
  }
  return digits.slice(0, 3) + '-' + digits.slice(3, 5) + '-' + digits.slice(5);
}

function hkdf(key, salt, info) {
  return crypto.hkdf('sha512', key, salt, info, 32);
}

function nonce(text) {
  return bytes.fromText(text);
}

/** Lets the page draw before a long synchronous computation. */
function pause() {
  return new Promise(function (resolve) {
    setTimeout(resolve, 0);
  });
}

function progress(options, step) {
  if (options && typeof options.onProgress === 'function') {
    try {
      options.onProgress(step);
    } catch (error) {
      // The caller's display must not break the pairing.
    }
  }
}

function answer(body, state, stage) {
  var map = tlv8.toMap(tlv8.decode(body));
  if (Object.prototype.hasOwnProperty.call(map, T.state)) {
    var actual = tlv8.toNumber(map[T.state]);
    if (actual !== state) throw HapError('protocol', stage + ': the accessory answered state ' + actual + ', not ' + state);
  }
  var error = tlv8.errorOf(map, stage);
  if (error) throw error;
  return map;
}

function need(map, type, what, stage) {
  if (!map[type] || map[type].length === 0) throw HapError('protocol', stage + ': the accessory sent no ' + what);
  return map[type];
}

/** A new controller identity: `{ pairingId, ltsk, ltpk }` (hex keys). Call after `crypto.random.ready()`. */
function createIdentity() {
  var keys = crypto.ed25519.keyPair();
  var id = crypto.randomBytes(16);
  id[6] = (id[6] & 0x0f) | 0x40;
  id[8] = (id[8] & 0x3f) | 0x80;
  var hex = bytes.toHex(id).toUpperCase();
  var uuid = hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  return { pairingId: uuid, ltsk: bytes.toHex(keys.secretKey), ltpk: bytes.toHex(keys.publicKey) };
}

function checkIdentity(identity) {
  if (
    !identity ||
    typeof identity.pairingId !== 'string' ||
    identity.pairingId === '' ||
    !bytes.fromHex(identity.ltsk || '') ||
    bytes.fromHex(identity.ltsk).length !== 32
  ) {
    throw HapError('bad_request', 'a controller identity is { pairingId, ltsk, ltpk } with a 32-byte ltsk in hex');
  }
  var seed = bytes.fromHex(identity.ltsk);
  return { pairingId: identity.pairingId, ltsk: seed, ltpk: crypto.ed25519.publicKey(seed) };
}

/**
 * Pair Setup with the setup code. `options`: `pin` (the setup code),
 * `identity` (the controller identity of createIdentity), `withAuth` (true
 * for accessories with an MFi coprocessor, `ff & 1`), `onProgress(step)`
 * (`m1` … `m6`, `srp` before the long computation). Resolves with the
 * pairing; rejects with a HapError: `authentication` (wrong code),
 * `unavailable` (already paired), `max_tries`, `max_peers`, `busy`,
 * `backoff` (with `retryDelay`), `signature`, `protocol`.
 */
function pairSetup(post, options) {
  var pin;
  var identity;
  try {
    pin = setupCode(options && options.pin, true);
    identity = checkIdentity(options && options.identity);
  } catch (error) {
    return Promise.reject(error);
  }
  var srp = null;
  var sessionKey = null;
  progress(options, 'm1');
  var m1 = tlv8.encode([
    [T.state, 1],
    [T.method, options.withAuth ? tlv8.METHOD.pairSetupWithAuth : tlv8.METHOD.pairSetup],
  ]);
  return post('/pair-setup', m1)
    .then(function (body) {
      var m2 = answer(body, 2, 'pair-setup M2');
      var salt = need(m2, T.salt, 'salt', 'pair-setup M2');
      var serverKey = need(m2, T.publicKey, 'SRP public key', 'pair-setup M2');
      progress(options, 'srp');
      return pause().then(function () {
        srp = crypto.srp.client({ password: pin, salt: salt, B: serverKey });
        progress(options, 'm3');
        return post('/pair-setup', tlv8.encode([[T.state, 3], [T.publicKey, srp.A], [T.proof, srp.M1]]));
      });
    })
    .then(function (body) {
      var m4 = answer(body, 4, 'pair-setup M4');
      if (!srp.verify(need(m4, T.proof, 'SRP proof', 'pair-setup M4'))) {
        throw HapError('authentication', 'pair-setup M4: the accessory proof is wrong');
      }
      progress(options, 'm5');
      sessionKey = hkdf(srp.K, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info');
      var controllerX = hkdf(srp.K, 'Pair-Setup-Controller-Sign-Salt', 'Pair-Setup-Controller-Sign-Info');
      var id = bytes.fromText(identity.pairingId);
      var signature = crypto.ed25519.sign(identity.ltsk, bytes.concat(controllerX, id, identity.ltpk));
      var inner = tlv8.encode([[T.identifier, id], [T.publicKey, identity.ltpk], [T.signature, signature]]);
      var sealed = crypto.chacha20poly1305.encrypt(sessionKey, nonce('PS-Msg05'), inner, new Uint8Array(0));
      return post('/pair-setup', tlv8.encode([[T.state, 5], [T.encryptedData, sealed]]));
    })
    .then(function (body) {
      var m6 = answer(body, 6, 'pair-setup M6');
      progress(options, 'm6');
      var sealed = need(m6, T.encryptedData, 'encrypted data', 'pair-setup M6');
      var plain = crypto.chacha20poly1305.decrypt(sessionKey, nonce('PS-Msg06'), sealed, new Uint8Array(0));
      if (!plain) throw HapError('protocol', 'pair-setup M6: the encrypted data does not authenticate');
      var inner = tlv8.toMap(tlv8.decode(plain));
      var accessoryId = need(inner, T.identifier, 'pairing id', 'pair-setup M6');
      var accessoryKey = need(inner, T.publicKey, 'long-term public key', 'pair-setup M6');
      var signature = need(inner, T.signature, 'signature', 'pair-setup M6');
      var accessoryX = hkdf(srp.K, 'Pair-Setup-Accessory-Sign-Salt', 'Pair-Setup-Accessory-Sign-Info');
      if (!crypto.ed25519.verify(accessoryKey, bytes.concat(accessoryX, accessoryId, accessoryKey), signature)) {
        throw HapError('signature', 'pair-setup M6: the accessory signature is wrong');
      }
      var accessoryPairingId = bytes.toText(accessoryId);
      if (accessoryPairingId === null) throw HapError('protocol', 'pair-setup M6: the pairing id is not UTF-8');
      return {
        AccessoryPairingID: accessoryPairingId,
        AccessoryLTPK: bytes.toHex(accessoryKey),
        iOSPairingId: identity.pairingId,
        iOSDeviceLTSK: bytes.toHex(identity.ltsk),
        iOSDeviceLTPK: bytes.toHex(identity.ltpk),
      };
    });
}

/** Checks a pairing object and returns its keys as bytes. */
function pairingKeys(pairing) {
  var ok =
    pairing &&
    typeof pairing.AccessoryPairingID === 'string' &&
    typeof pairing.iOSPairingId === 'string' &&
    bytes.fromHex(pairing.AccessoryLTPK || '') &&
    bytes.fromHex(pairing.iOSDeviceLTSK || '');
  var accessoryKey = ok ? bytes.fromHex(pairing.AccessoryLTPK) : null;
  var seed = ok ? bytes.fromHex(pairing.iOSDeviceLTSK) : null;
  if (!ok || accessoryKey.length !== 32 || seed.length !== 32) {
    throw HapError('bad_request', 'a pairing has AccessoryPairingID, AccessoryLTPK, iOSPairingId and iOSDeviceLTSK');
  }
  return { accessoryId: pairing.AccessoryPairingID, accessoryKey: accessoryKey, controllerId: pairing.iOSPairingId, seed: seed };
}

/**
 * Pair Verify with a pairing. Resolves with `{ writeKey, readKey }`, the
 * keys of the encrypted session (controller to accessory, accessory to
 * controller). Rejects with `pairing_id` when the accessory that answered is
 * another one, `signature`, `authentication` (the accessory does not know
 * this controller any more), `protocol`.
 */
function pairVerify(post, pairing) {
  var keys;
  var ephemeral;
  try {
    keys = pairingKeys(pairing);
    ephemeral = crypto.x25519.keyPair();
  } catch (error) {
    return Promise.reject(error);
  }
  var shared = null;
  return post('/pair-verify', tlv8.encode([[T.state, 1], [T.publicKey, ephemeral.publicKey]]))
    .then(function (body) {
      var m2 = answer(body, 2, 'pair-verify M2');
      var accessoryPublic = need(m2, T.publicKey, 'session public key', 'pair-verify M2');
      var sealed = need(m2, T.encryptedData, 'encrypted data', 'pair-verify M2');
      if (accessoryPublic.length !== 32) throw HapError('protocol', 'pair-verify M2: the session key is not 32 bytes');
      shared = crypto.x25519.sharedKey(ephemeral.secretKey, accessoryPublic);
      var sessionKey = hkdf(shared, 'Pair-Verify-Encrypt-Salt', 'Pair-Verify-Encrypt-Info');
      var plain = crypto.chacha20poly1305.decrypt(sessionKey, nonce('PV-Msg02'), sealed, new Uint8Array(0));
      if (!plain) throw HapError('protocol', 'pair-verify M2: the encrypted data does not authenticate');
      var inner = tlv8.toMap(tlv8.decode(plain));
      var id = need(inner, T.identifier, 'pairing id', 'pair-verify M2');
      var signature = need(inner, T.signature, 'signature', 'pair-verify M2');
      var name = bytes.toText(id);
      if (name === null || name.toLowerCase() !== keys.accessoryId.toLowerCase()) {
        throw HapError('pairing_id', 'pair-verify M2: this is the accessory ' + name + ', not ' + keys.accessoryId);
      }
      if (!crypto.ed25519.verify(keys.accessoryKey, bytes.concat(accessoryPublic, id, ephemeral.publicKey), signature)) {
        throw HapError('signature', 'pair-verify M2: the accessory signature is wrong');
      }
      var controllerId = bytes.fromText(keys.controllerId);
      var own = crypto.ed25519.sign(keys.seed, bytes.concat(ephemeral.publicKey, controllerId, accessoryPublic));
      var reply = tlv8.encode([[T.identifier, controllerId], [T.signature, own]]);
      var encrypted = crypto.chacha20poly1305.encrypt(sessionKey, nonce('PV-Msg03'), reply, new Uint8Array(0));
      return post('/pair-verify', tlv8.encode([[T.state, 3], [T.encryptedData, encrypted]]));
    })
    .then(function (body) {
      answer(body, 4, 'pair-verify M4');
      return {
        writeKey: crypto.hkdf('sha512', shared, 'Control-Salt', 'Control-Write-Encryption-Key', 32),
        readKey: crypto.hkdf('sha512', shared, 'Control-Salt', 'Control-Read-Encryption-Key', 32),
      };
    });
}

module.exports = {
  INSECURE_CODES: INSECURE_CODES,
  setupCode: setupCode,
  createIdentity: createIdentity,
  pairSetup: pairSetup,
  pairVerify: pairVerify,
};
