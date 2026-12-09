// libs/protocols/esphome: ESPHome's native API (TCP 6053) for mini programs,
// after aioesphomeapi 46.30.0 and HA's esphome integration (64337aea). The
// API and the entity mapping: README.md.

'use strict';

var bytes = require('../../bytes/bytes.js');
var errors = require('./errors.js');
var connection = require('./connection.js');
var device = require('./device.js');
var mapping = require('./mapping.js');
var messages = require('./messages.js');
var bluetooth = require('./bluetooth.js');

var SERVICE_TYPE = '_esphomelib._tcp';
var DEFAULT_PORT = 6053;

/** Whether `key` is an API encryption key: base64 of 32 bytes. */
function validKey(key) {
  if (typeof key !== 'string') return false;
  var text = key.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) return false;
  try {
    return bytes.fromBase64(text).length === 32;
  } catch (error) {
    return false;
  }
}

/** TXT records as `{ key: value }`, keys in lower case; from an object, a list of "k=v" or one text. */
function txtOf(text) {
  var out = {};
  if (!text) return out;
  var list = typeof text === 'string' ? [text] : text;
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      var item = String(list[i]);
      var eq = item.indexOf('=');
      if (eq < 0) out[item.toLowerCase()] = '';
      else out[item.slice(0, eq).toLowerCase()] = item.slice(eq + 1);
    }
    return out;
  }
  Object.keys(text).forEach(function (key) {
    out[key.toLowerCase()] = text[key] === null || text[key] === undefined ? '' : String(text[key]);
  });
  return out;
}

function stripLocal(name) {
  return String(name || '')
    .replace(/\.$/, '')
    .replace(/\.local$/i, '');
}

/**
 * An ESPHome device from an mDNS answer of link.mdns() or a discovered
 * endpoint (`{ host, port, name, txt }` or HA's `ha.host` …): `{ name, host,
 * port, mac, friendlyName, version, platform, board, encrypted }`.
 * `encrypted` is true when the TXT record says api_encryption, false when it
 * has none (old firmware does not say: then a try tells).
 */
function describe(found) {
  var source = found || {};
  var txt = txtOf(source.text || source.txt || source.properties);
  var ha = source.ha || {};
  var name = stripLocal(source.name || ha.name || '');
  var dot = name.indexOf('.' + SERVICE_TYPE);
  if (dot >= 0) name = name.slice(0, dot);
  var host = source.host || ha.host || (source.addripv4 && source.addripv4[0]) || '';
  if (!host && source.hostname) host = stripLocal(source.hostname) + '.local';
  return {
    name: name,
    host: host,
    port: source.port || ha.port || DEFAULT_PORT,
    mac: txt.mac || null,
    friendlyName: txt.friendly_name || '',
    version: txt.version || '',
    platform: txt.platform || '',
    board: txt.board || '',
    encrypted: Object.prototype.hasOwnProperty.call(txt, 'api_encryption'),
  };
}

/** Browses for ESPHome devices with the link: resolves with describe() of each. */
function discover(link, options) {
  if (!link || !link.available || typeof link.mdns !== 'function') {
    return Promise.reject(errors.EspError('unsupported', 'finding ESPHome devices needs the link'));
  }
  var timeout = options && options.timeout ? options.timeout : 3000;
  return link.mdns(SERVICE_TYPE, { timeout: timeout }).then(function (services) {
    var seen = {};
    var out = [];
    for (var i = 0; i < services.length; i++) {
      var item = describe(services[i]);
      var id = item.name || item.host;
      if (!item.host || seen[id]) continue;
      seen[id] = true;
      out.push(item);
    }
    return out;
  });
}

module.exports = {
  SERVICE_TYPE: SERVICE_TYPE,
  DEFAULT_PORT: DEFAULT_PORT,
  API_VERSION: connection.API_VERSION,
  Connection: connection.Connection,
  Device: device.Device,
  Mapper: mapping.Mapper,
  BluetoothProxy: bluetooth.BluetoothProxy,
  BLUETOOTH_FEATURES: bluetooth.FEATURES,
  bluetoothFeatures: bluetooth.featuresOf,
  macOf: bluetooth.macOf,
  messages: messages,
  validKey: validKey,
  describe: describe,
  discover: discover,
  isFatal: errors.isFatal,
  EspError: errors.EspError,
};
