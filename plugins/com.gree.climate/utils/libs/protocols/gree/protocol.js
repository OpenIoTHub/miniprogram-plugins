// The Gree local protocol (after greeclimate 4.3.1): JSON over UDP 7000.
// Every packet is an envelope { cid, i, t, uid, tcid, pack, tag? } whose
// `pack` is an encrypted JSON object, base64: AES-128-ECB with PKCS#7 padding
// (cipher 1, older modules) or AES-128-GCM with a fixed nonce and associated
// data (cipher 2, newer modules; `tag` carries the GCM tag). Scan and bind use
// the generic key of the cipher (`i: 1`); everything after binding uses the
// key the device answered `bindok` with.

'use strict';

var bytes = require('../../bytes/bytes.js');
var aes = require('../../crypto/aes.js');

var PORT = 7000;
var GENERIC_KEYS = { 1: 'a3K8Bx%2r8Y7#xDh', 2: '{yxAHAY_Lm6pbC/<' };
var GCM_NONCE = bytes.fromHex('5440784449675a516c5e6313');
var GCM_AAD = bytes.fromText('qualcomm-test');
var SCAN = '{"t":"scan"}';

function GreeError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function keyBytes(key) {
  var value = bytes.fromText(String(key));
  if (value.length !== 16 && value.length !== 24 && value.length !== 32) {
    throw GreeError('bad_request', 'a Gree key has 16, 24 or 32 bytes');
  }
  return value;
}

/** The lower-case MAC without separators (`aabbcc112233`), or null. */
function canonicalMac(value) {
  if (typeof value !== 'string') return null;
  var mac = value.replace(/[:.\-]/g, '').toLowerCase();
  return mac === '' ? null : mac;
}

/** Encrypts an object for `pack`: `{ pack, tag }` (tag only for cipher 2). */
function encryptPack(object, cipher, key) {
  var plain = bytes.fromText(JSON.stringify(object));
  var k = keyBytes(key === undefined || key === null ? GENERIC_KEYS[cipher] : key);
  if (cipher === 2) {
    var sealed = aes.gcm.encrypt(k, GCM_NONCE, plain, GCM_AAD, 16);
    return {
      pack: bytes.toBase64(sealed.subarray(0, sealed.length - 16)),
      tag: bytes.toBase64(sealed.subarray(sealed.length - 16)),
    };
  }
  return { pack: bytes.toBase64(aes.ecb.encrypt(k, plain)) };
}

function parseDecrypted(plain) {
  var text = bytes.decodeText(plain);
  var end = text.lastIndexOf('}');
  if (end < 0) throw GreeError('protocol', 'the pack is not JSON');
  var value;
  try {
    value = JSON.parse(text.slice(0, end + 1));
  } catch (error) {
    throw GreeError('protocol', 'the pack is not JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw GreeError('protocol', 'the pack is not an object');
  return value;
}

/** Decrypts `pack` (base64) with the cipher and key; throws `decrypt` when it does not open. */
function decryptPack(pack, tag, cipher, key) {
  var data = typeof pack === 'string' ? bytes.fromBase64(pack) : null;
  if (!data || data.length === 0) throw GreeError('decrypt', 'the pack is not base64');
  var k = keyBytes(key === undefined || key === null ? GENERIC_KEYS[cipher] : key);
  if (cipher === 2) {
    var t = typeof tag === 'string' ? bytes.fromBase64(tag) : null;
    if (!t || t.length !== 16) throw GreeError('decrypt', 'cipher 2 needs the tag');
    var plain = aes.gcm.decrypt(k, GCM_NONCE, bytes.concat(data, t), GCM_AAD, 16);
    if (!plain) throw GreeError('decrypt', 'the pack does not open with this key');
    return parseDecrypted(plain);
  }
  if (data.length % 16 !== 0) throw GreeError('decrypt', 'the pack is not whole blocks');
  return parseDecrypted(aes.ecb.decrypt(k, data, { padding: false }));
}

/** The outer packet: a scan, or an encrypted request around `data`. */
function envelope(command, mac, data, generic) {
  var packet = { cid: 'app', i: generic ? 1 : 0, t: data ? 'pack' : command, uid: 0, tcid: canonicalMac(mac) || '' };
  if (data) {
    var pack = { t: command, mac: canonicalMac(mac) || '' };
    for (var name in data) if (Object.prototype.hasOwnProperty.call(data, name)) pack[name] = data[name];
    packet.pack = pack;
  }
  return packet;
}

/** The bytes of a packet; its `pack` object is encrypted with `cipher` and `key` (the generic key when null). */
function encode(packet, cipher, key) {
  var out = {};
  for (var name in packet) if (Object.prototype.hasOwnProperty.call(packet, name)) out[name] = packet[name];
  if (packet.pack && typeof packet.pack === 'object') {
    var sealed = encryptPack(packet.pack, cipher, packet.i === 1 ? null : key);
    out.pack = sealed.pack;
    if (sealed.tag) out.tag = sealed.tag;
  }
  return bytes.fromText(JSON.stringify(out));
}

function bindRequest(mac, cipher) {
  return encode(envelope('bind', mac, { uid: 0 }, true), cipher, null);
}

function statusRequest(mac, columns, cipher, key) {
  return encode(envelope('status', mac, { cols: columns.slice() }, false), cipher, key);
}

function commandRequest(mac, properties, cipher, key) {
  var names = Object.keys(properties);
  var values = names.map(function (name) {
    return properties[name];
  });
  return encode(envelope('cmd', mac, { opt: names, p: values }, false), cipher, key);
}

/** The JSON object of a datagram, or null. */
function parsePacket(data) {
  var text = bytes.toText(bytes.of(data));
  if (text === null) return null;
  try {
    var value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (error) {
    return null;
  }
}

/**
 * Decrypts the pack of a received packet, trying the keys given in order
 * (`[{ cipher, key }]`, a null key is the generic one). Returns
 * `{ packet, pack, cipher }` or null when nothing opens it.
 */
function decode(data, attempts) {
  var packet = parsePacket(data);
  if (!packet || typeof packet.pack !== 'string') return null;
  for (var i = 0; i < attempts.length; i++) {
    try {
      var pack = decryptPack(packet.pack, packet.tag, attempts[i].cipher, attempts[i].key);
      return { packet: packet, pack: pack, cipher: attempts[i].cipher };
    } catch (error) {
      // Try the next key.
    }
  }
  return null;
}

/**
 * The device in a scan answer: `{ mac, name, brand, model, version, mid,
 * host, port, cipher }`, or null when it is not a Gree answer.
 */
function parseScanReply(data, host, port) {
  var decoded = decode(data, [{ cipher: 1, key: null }, { cipher: 2, key: null }]);
  if (!decoded) return null;
  var pack = decoded.pack;
  var mac = canonicalMac(pack.mac) || canonicalMac(pack.cid);
  if (!mac) return null;
  return {
    mac: mac,
    name: typeof pack.name === 'string' && pack.name !== '' ? pack.name : mac,
    brand: typeof pack.brand === 'string' ? pack.brand : '',
    model: typeof pack.model === 'string' ? pack.model : '',
    version: typeof pack.ver === 'string' ? pack.ver : '',
    mid: typeof pack.mid === 'string' ? pack.mid : '',
    host: host,
    port: port || PORT,
    cipher: decoded.cipher,
  };
}

/** `{ name: value }` of a `dat` (status) or `res` (command result) pack, or null. */
function parseProperties(pack) {
  var columns;
  var values;
  if (pack.t === 'dat') {
    columns = pack.cols;
    values = pack.dat;
  } else if (pack.t === 'res') {
    columns = pack.opt;
    values = Array.isArray(pack.val) && pack.val.length ? pack.val : pack.p;
  } else {
    return null;
  }
  if (!Array.isArray(columns) || !Array.isArray(values) || columns.length !== values.length) return null;
  var out = {};
  for (var i = 0; i < columns.length; i++) {
    if (typeof columns[i] === 'string' && columns[i] !== '') out[columns[i]] = values[i];
  }
  return out;
}

// Fahrenheit: the device keeps Celsius in SetTem plus a half-degree bit in
// TemRec; this is greeclimate's table, computed instead of listed.
function fahrenheitRecord(f) {
  var c = ((f - 32) * 5) / 9;
  var temSet = Math.round(c);
  return { f: f, temSet: temSet, temRec: c - temSet > 0 ? 1 : 0 };
}

/** The temperature in the device's units: Celsius as it is, Fahrenheit from SetTem and TemRec. */
function toUnits(value, bit, units) {
  if (units !== 1) return value;
  var first = null;
  for (var f = -76; f <= 140; f++) {
    var record = fahrenheitRecord(f);
    if (record.temSet !== value) continue;
    if (first === null) first = f;
    if (record.temRec === (bit || 0)) return f;
  }
  return first;
}

module.exports = {
  PORT: PORT,
  GENERIC_KEYS: GENERIC_KEYS,
  SCAN: SCAN,
  scanPayload: function () {
    return bytes.fromText(SCAN);
  },
  GreeError: GreeError,
  canonicalMac: canonicalMac,
  encryptPack: encryptPack,
  decryptPack: decryptPack,
  envelope: envelope,
  encode: encode,
  bindRequest: bindRequest,
  statusRequest: statusRequest,
  commandRequest: commandRequest,
  parsePacket: parsePacket,
  decode: decode,
  parseScanReply: parseScanReply,
  parseProperties: parseProperties,
  fahrenheitRecord: fahrenheitRecord,
  toUnits: toUnits,
};
