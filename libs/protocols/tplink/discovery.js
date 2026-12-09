// TP-Link discovery: the legacy `get_sysinfo` on UDP 9999 (XOR) and the
// TDP probe on UDP 20002, whose answer is a 16-byte header and JSON with the
// device type and its encryption scheme.

'use strict';

var bytes = require('../../bytes/bytes.js');
var xor = require('./xor.js');

var LEGACY_PORT = xor.PORT;
var PORT = 20002;
var LEGACY_QUERY = '{"system":{"get_sysinfo":{}}}';
// Version 2, probe, no payload, the CRC of the header: the plain TDP probe.
var QUERY_HEX = '020000010000000000000000463cb5d3';

function legacyQuery() {
  return xor.encrypt(LEGACY_QUERY);
}

function query() {
  return bytes.fromHex(QUERY_HEX);
}

function macOf(value) {
  if (typeof value !== 'string') return '';
  var hex = value.replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (hex.length !== 12) return '';
  return hex.match(/../g).join(':');
}

/** The sysinfo of a legacy answer. */
function sysinfoOf(response) {
  var system = response && response.system;
  var info = system && system.get_sysinfo;
  if (!info || typeof info !== 'object') return null;
  // Cameras nest their sysinfo once more.
  if (info.system && typeof info.system === 'object') return null;
  return info;
}

/**
 * A device of a 9999 answer: `{ host, family: 'IOT', type, encryption:
 * 'XOR', model, mac, deviceId, alias, sysinfo }`, or undefined.
 */
function parseLegacy(data, host) {
  var response;
  try {
    response = JSON.parse(xor.decrypt(data));
  } catch (error) {
    return undefined;
  }
  var info = sysinfoOf(response);
  if (!info) return undefined;
  var type = info.type || info.mic_type;
  if (typeof type !== 'string') return undefined;
  return {
    host: host,
    family: 'IOT',
    type: type,
    encryption: 'XOR',
    model: String(info.model || ''),
    mac: macOf(info.mac || info.mic_mac || info.ethernet_mac),
    deviceId: String(info.deviceId || ''),
    alias: typeof info.alias === 'string' ? info.alias : '',
    sysinfo: info,
  };
}

/**
 * A device of a 20002 answer: `{ host, family: 'IOT' | 'SMART', type,
 * encryption: 'KLAP' | 'AES' | 'XOR', https, httpPort, loginVersion, model,
 * mac, deviceId }`, or undefined.
 */
function parse(data, host) {
  data = bytes.of(data);
  if (data.length <= 16) return undefined;
  var answer;
  try {
    answer = JSON.parse(bytes.toText(data.subarray(16)));
  } catch (error) {
    return undefined;
  }
  var result = answer && answer.result;
  if (!result || typeof result.device_type !== 'string') return undefined;
  var scheme = result.mgt_encrypt_schm || {};
  var encryption = typeof scheme.encrypt_type === 'string' ? scheme.encrypt_type.toUpperCase() : '';
  if (!encryption && result.encrypt_info && typeof result.encrypt_info.sym_schm === 'string') encryption = result.encrypt_info.sym_schm.toUpperCase();
  var loginVersion = typeof scheme.lv === 'number' ? scheme.lv : null;
  if (loginVersion === null && Array.isArray(result.encrypt_type) && result.encrypt_type.length > 0) {
    loginVersion = Math.max.apply(
      null,
      result.encrypt_type.map(function (value) {
        return parseInt(value, 10) || 0;
      })
    );
  }
  return {
    host: typeof result.ip === 'string' && result.ip ? result.ip : host,
    family: result.device_type.split('.')[0],
    type: result.device_type,
    encryption: encryption,
    https: scheme.is_support_https === true,
    httpPort: typeof scheme.http_port === 'number' ? scheme.http_port : null,
    loginVersion: loginVersion,
    model: String(result.device_model || ''),
    mac: macOf(result.mac),
    deviceId: String(result.device_id || ''),
  };
}

/** Either answer: a 20002 answer starts with the TDP version 2. */
function parseAny(data, host, port) {
  data = bytes.of(data);
  if (port === PORT || (port !== LEGACY_PORT && data.length > 16 && data[0] === 2)) return parse(data, host);
  return parseLegacy(data, host);
}

module.exports = {
  LEGACY_PORT: LEGACY_PORT,
  PORT: PORT,
  LEGACY_QUERY: LEGACY_QUERY,
  QUERY_HEX: QUERY_HEX,
  legacyQuery: legacyQuery,
  query: query,
  macOf: macOf,
  sysinfoOf: sysinfoOf,
  parseLegacy: parseLegacy,
  parse: parse,
  parseAny: parseAny,
};
