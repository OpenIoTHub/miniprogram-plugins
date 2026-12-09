// EZSP frames after the legacy version exchange. From Silicon Labs' EZSP
// reference: once the NCP reports protocol 8 or later, frames are
// sequence, frame-control low, frame-control high (format version 1), and a
// little-endian frame id. networkInit, networkState, formNetwork and
// permitJoining use the ids and parameter layouts in that guide. No client
// library is copied.

'use strict';

var ash = require('./ash.js');

var NETWORK_INIT = 0x0017;
var NETWORK_STATE = 0x0018;
var STACK_STATUS = 0x0019;
var FORM_NETWORK = 0x001e;
var PERMIT_JOINING = 0x0022;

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

function permitJoining(duration) {
  var value = duration === undefined ? 180 : duration;
  return new Uint8Array([value & 0xff]);
}

function Controller() {
  this.host = ash.createHost();
  this.extended = false;
  this.sequence = 0;
}

Controller.prototype.rst = function () {
  this.extended = false;
  this.sequence = 0;
  return this.host.rst();
};

Controller.prototype.version = function (desired) {
  this.sequence = 1;
  return this.host.version(desired);
};

/** ASH bytes for one extended command. */
Controller.prototype.command = function (frameId, params) {
  var payload = encodeExtended(this.sequence & 0xff, frameId, params);
  this.sequence = (this.sequence + 1) & 0xff;
  return this.host.data(payload);
};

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
        item.version = version;
      }
      continue;
    }
    item.ezsp = decodeExtended(item.frame.data);
  }
  return events;
};

function createController() {
  return new Controller();
}

module.exports = {
  NETWORK_INIT: NETWORK_INIT,
  NETWORK_STATE: NETWORK_STATE,
  STACK_STATUS: STACK_STATUS,
  FORM_NETWORK: FORM_NETWORK,
  PERMIT_JOINING: PERMIT_JOINING,
  NETWORK: NETWORK,
  encodeExtended: encodeExtended,
  decodeExtended: decodeExtended,
  statusOf: statusOf,
  networkParameters: networkParameters,
  networkInit: networkInit,
  permitJoining: permitJoining,
  createController: createController,
};
