// EZSP frames after the legacy version exchange. From Silicon Labs' EZSP
// reference: once the NCP reports protocol 8 or later, frames are
// sequence, frame-control low, frame-control high (format version 1), and a
// little-endian frame id. networkInit, networkState, formNetwork and
// permitJoining use the ids and parameter layouts in that guide. No client
// library is copied. Statuses, packet info and message tags follow EZSP 14
// (EmberZNet 7.4) and later; an older NCP is reported, not spoken to.

'use strict';

var ash = require('./ash.js');

var VERSION = 0x0000;
var PROTOCOL = 14;
var NETWORK_INIT = 0x0017;
var NETWORK_STATE = 0x0018;
var STACK_STATUS = 0x0019;
var FORM_NETWORK = 0x001e;
var PERMIT_JOINING = 0x0022;
var GET_NETWORK_PARAMETERS = 0x0028;
var EXPORT_KEY = 0x0114;
var NETWORK_KEY_INFO = 0x0116;
var KEY_NETWORK = 1;
var SOCKET_PORT = 6638;
var SEND_UNICAST = 0x0034;
var INCOMING_MESSAGE = 0x0045;
var HA_PROFILE = 0x0104;
var ZDO_PROFILE = 0x0000;

var NETWORK = ['no network', 'joining', 'joined', 'joined, no parent', 'leaving'];

function encodeExtended(sequence, frameId, params) {
  var extra = params && params.length ? params.length : 0;
  var out = new Uint8Array(5 + extra);
  out[0] = sequence & 0xff;
  out[1] = 0;
  out[2] = 1;
  out[3] = frameId & 0xff;
  out[4] = (frameId >> 8) & 0xff;
  if (extra) out.set(params, 5);
  return out;
}

/** `{ sequence, control, frameId, params, response, callback }` or null. */
function decodeExtended(payload) {
  if (!payload || payload.length < 5) return null;
  if ((payload[2] & 0x03) !== 1) return null;
  return {
    sequence: payload[0],
    control: payload[1],
    frameId: payload[3] | (payload[4] << 8),
    params: payload.subarray(5),
    response: (payload[1] & 0x80) !== 0,
    callback: (payload[1] & 0x10) !== 0,
  };
}

/** A uint32 status, little endian. 0 is success. */
function statusOf(params) {
  if (!params || params.length < 4) return null;
  return (params[0] | (params[1] << 8) | (params[2] << 16) | (params[3] << 24)) >>> 0;
}

/**
 * 20-byte network parameters. `extendedPanId` is 8 bytes, `panId` a 16-bit
 * number, `channel` 11–26, `txPower` in dBm. The channel mask is that one
 * channel unless `channels` is given.
 */
function networkParameters(options) {
  var settings = options || {};
  var out = new Uint8Array(20);
  var extended = settings.extendedPanId || new Uint8Array(8);
  for (var i = 0; i < 8 && i < extended.length; i++) out[i] = extended[i];
  var pan = settings.panId === undefined ? 0x1a62 : settings.panId;
  out[8] = pan & 0xff;
  out[9] = (pan >> 8) & 0xff;
  var power = settings.txPower === undefined ? 8 : settings.txPower;
  out[10] = power & 0xff;
  var channel = settings.channel === undefined ? 15 : settings.channel;
  out[11] = channel & 0xff;
  var mask = settings.channels === undefined ? 1 << channel : settings.channels;
  out[16] = mask & 0xff;
  out[17] = (mask >>> 8) & 0xff;
  out[18] = (mask >>> 16) & 0xff;
  out[19] = (mask >>> 24) & 0xff;
  return out;
}

function networkInit() {
  return new Uint8Array([0, 0]);
}

var HEX = '0123456789abcdef';

function hexOf(bytes, start, length) {
  var text = '';
  for (var i = 0; i < length; i++) {
    var value = bytes[start + i];
    text += HEX.charAt((value >> 4) & 15) + HEX.charAt(value & 15);
  }
  return text;
}

/**
 * The TCP port of a LAN coordinator. The advertised mDNS port is used, except
 * 80 and 443, which are the web page; the Zigbee socket then defaults to 6638.
 */
function socketPort(advertised) {
  if (advertised === 80 || advertised === 443 || !advertised) return SOCKET_PORT;
  return advertised;
}

/** The security-manager context that exports the current network key. */
function exportNetworkKey() {
  var out = new Uint8Array(18);
  out[0] = KEY_NETWORK;
  return out;
}

/**
 * `{ status, key }` from `secManExportKey`. `key` is 32 hex digits. Status
 * is the 32-bit value; 0 means the 16 bytes that follow are the key.
 */
function keyOf(params) {
  if (!params || params.length < 20) return null;
  return { status: statusOf(params), key: hexOf(params, 4, 16) };
}

/** `{ status, nodeType, extendedPanId, panId, channel }` from `getNetworkParameters`. */
function networkOf(params) {
  if (!params || params.length < 25) return null;
  return {
    status: statusOf(params),
    nodeType: params[4],
    extendedPanId: hexOf(params, 5, 8),
    panId: params[13] | (params[14] << 8),
    channel: params[16],
  };
}

/** `{ status, set, sequence, frameCounter }` from `secManGetNetworkKeyInfo`. */
function networkKeyInfo(params) {
  if (!params || params.length < 12) return null;
  return {
    status: statusOf(params),
    set: params[4] !== 0,
    sequence: params[6],
    frameCounter: (params[8] | (params[9] << 8) | (params[10] << 16) | (params[11] << 24)) >>> 0,
  };
}

function permitJoining(duration) {
  var value = duration === undefined ? 180 : duration;
  return new Uint8Array([value & 0xff]);
}

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function put16(out, offset, value) {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >> 8) & 0xff;
}

/**
 * One `incomingMessageHandler` parameter block. The APS frame is 11 bytes
 * and the packet info is 18, as in EZSP 14 and later. Returns null when
 * the buffer is shorter than the length it declares.
 */
function incomingMessage(params) {
  if (!params || params.length < 31) return null;
  var length = params[30];
  if (params.length < 31 + length) return null;
  var rssi = params[25];
  return {
    type: params[0],
    profileId: u16(params, 1),
    clusterId: u16(params, 3),
    sourceEndpoint: params[5],
    destinationEndpoint: params[6],
    sender: u16(params, 12),
    lqi: params[24],
    rssi: rssi > 127 ? rssi - 256 : rssi,
    message: params.subarray(31, 31 + length),
  };
}

/** Parameters of `sendUnicast` for one direct message. Options default to retry and route discovery. */
function sendUnicast(destination, profileId, clusterId, sourceEndpoint, destinationEndpoint, sequence, payload, tag) {
  var body = payload && payload.length ? payload : new Uint8Array(0);
  var out = new Uint8Array(17 + body.length);
  out[0] = 0;
  put16(out, 1, destination);
  put16(out, 3, profileId);
  put16(out, 5, clusterId);
  out[7] = sourceEndpoint & 0xff;
  out[8] = destinationEndpoint & 0xff;
  put16(out, 9, 0x0140);
  put16(out, 11, 0);
  out[13] = sequence & 0xff;
  put16(out, 14, tag || 0);
  out[16] = body.length;
  if (body.length) out.set(body, 17);
  return out;
}

function Controller() {
  this.host = ash.createHost();
  this.extended = false;
  this.sequence = 0;
  this.desired = PROTOCOL;
  this.protocol = 0;
  this.renegotiating = false;
}

Controller.prototype.rst = function () {
  this.extended = false;
  this.sequence = 0;
  this.protocol = 0;
  this.renegotiating = false;
  return this.host.rst();
};

/** The legacy version command; `desired` defaults to EZSP 14. */
Controller.prototype.version = function (desired) {
  this.sequence = 1;
  this.desired = desired === undefined ? PROTOCOL : desired;
  return this.host.version(this.desired);
};

/** ASH bytes for one extended command. */
Controller.prototype.command = function (frameId, params) {
  var payload = encodeExtended(this.sequence & 0xff, frameId, params);
  this.sequence = (this.sequence + 1) & 0xff;
  return this.host.data(payload);
};

/**
 * Events of `host.push`. `version` is set once the protocol is settled, with
 * `supported` false below EZSP 14. When the NCP answers with a newer version
 * than asked, the version command is sent again with it in the extended
 * format (`send`, written after `reply`), as the NCP expects.
 */
Controller.prototype.push = function (chunk) {
  var self = this;
  var events = this.host.push(chunk);
  for (var i = 0; i < events.length; i++) {
    var item = events[i];
    if (!item.frame || item.frame.type !== 'data') continue;
    if (!self.extended) {
      var version = ash.versionReply(item.frame.data);
      if (version) {
        self.extended = version.protocol >= 8;
        self.protocol = version.protocol;
        if (version.protocol >= PROTOCOL && version.protocol !== self.desired) {
          self.renegotiating = true;
          item.send = self.command(VERSION, new Uint8Array([version.protocol]));
        } else {
          version.supported = version.protocol >= PROTOCOL;
          item.version = version;
        }
      }
      continue;
    }
    var decoded = decodeExtended(item.frame.data);
    if (self.renegotiating && decoded && decoded.response && decoded.frameId === VERSION && decoded.params.length >= 4) {
      self.renegotiating = false;
      self.protocol = decoded.params[0];
      item.version = {
        sequence: decoded.sequence,
        protocol: decoded.params[0],
        stackType: decoded.params[1],
        stackVersion: u16(decoded.params, 2),
        supported: decoded.params[0] >= PROTOCOL,
      };
      continue;
    }
    item.ezsp = decoded;
  }
  return events;
};

function createController() {
  return new Controller();
}

module.exports = {
  VERSION: VERSION,
  PROTOCOL: PROTOCOL,
  NETWORK_INIT: NETWORK_INIT,
  NETWORK_STATE: NETWORK_STATE,
  STACK_STATUS: STACK_STATUS,
  FORM_NETWORK: FORM_NETWORK,
  PERMIT_JOINING: PERMIT_JOINING,
  GET_NETWORK_PARAMETERS: GET_NETWORK_PARAMETERS,
  EXPORT_KEY: EXPORT_KEY,
  NETWORK_KEY_INFO: NETWORK_KEY_INFO,
  KEY_NETWORK: KEY_NETWORK,
  SOCKET_PORT: SOCKET_PORT,
  SEND_UNICAST: SEND_UNICAST,
  INCOMING_MESSAGE: INCOMING_MESSAGE,
  HA_PROFILE: HA_PROFILE,
  ZDO_PROFILE: ZDO_PROFILE,
  NETWORK: NETWORK,
  encodeExtended: encodeExtended,
  decodeExtended: decodeExtended,
  statusOf: statusOf,
  networkParameters: networkParameters,
  networkInit: networkInit,
  permitJoining: permitJoining,
  exportNetworkKey: exportNetworkKey,
  socketPort: socketPort,
  keyOf: keyOf,
  networkOf: networkOf,
  networkKeyInfo: networkKeyInfo,
  incomingMessage: incomingMessage,
  sendUnicast: sendUnicast,
  createController: createController,
};
