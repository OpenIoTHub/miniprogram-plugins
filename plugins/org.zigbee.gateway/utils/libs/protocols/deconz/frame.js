// deCONZ serial frames, from dresden elektronik's serial protocol 1.22.
// The application frame is wrapped in SLIP (RFC 1055). Its checksum is the
// two's complement of the sum of the bytes before the checksum. VERSION
// asks for the firmware. No client library is copied.

'use strict';

var END = 0xc0;
var ESC = 0xdb;
var ESC_END = 0xdc;
var ESC_ESC = 0xdd;
var VERSION = 0x0d;
var DEVICE_STATE = 0x07;
var CHANGE_NETWORK = 0x08;
var NETWORK = ['offline', 'joining', 'connected', 'leaving'];

function checksum(bytes) {
  var sum = 0;
  for (var i = 0; i < bytes.length; i++) sum = (sum + bytes[i]) & 0xffff;
  return (~sum + 1) & 0xffff;
}

function slip(data) {
  var out = [END];
  for (var i = 0; i < data.length; i++) {
    if (data[i] === END) out.push(ESC, ESC_END);
    else if (data[i] === ESC) out.push(ESC, ESC_ESC);
    else out.push(data[i]);
  }
  out.push(END);
  return new Uint8Array(out);
}

function finish(body) {
  var crc = checksum(body);
  var frame = new Uint8Array(body.length + 2);
  frame.set(body);
  frame[body.length] = crc & 0xff;
  frame[body.length + 1] = (crc >> 8) & 0xff;
  return slip(frame);
}

/** A VERSION request. The reserved word is required by current firmware. */
function versionRequest(sequence) {
  return finish(new Uint8Array([VERSION, sequence & 0xff, 0, 9, 0, 0, 0, 0, 0]));
}

/** DEVICE_STATE. The three trailing bytes are reserved. */
function deviceState(sequence) {
  return finish(new Uint8Array([DEVICE_STATE, sequence & 0xff, 0, 8, 0, 0, 0, 0]));
}

/** CHANGE_NETWORK_STATE. `state` 2 connects or forms; 0 leaves. */
function changeNetwork(sequence, state) {
  return finish(new Uint8Array([CHANGE_NETWORK, sequence & 0xff, 0, 6, 0, state & 0xff]));
}

/** The network state in the low two bits of a device-state byte. */
function networkState(value) {
  return NETWORK[value & 3] || 'offline';
}

/**
 * `{ major, minor, platform }` from a VERSION payload. The example
 * 0x26330500 is major 0x26, minor 0x33, platform 0x05.
 */
function firmware(payload) {
  if (!payload || payload.length < 4) return null;
  var version = (payload[0] | (payload[1] << 8) | (payload[2] << 16) | (payload[3] << 24)) >>> 0;
  return {
    major: (version >>> 24) & 0xff,
    minor: (version >>> 16) & 0xff,
    platform: (version >>> 8) & 0xff,
  };
}

function Parser() {
  this.buf = [];
  this.inside = false;
  this.escape = false;
}

/** Frames between SLIP ends. A bad checksum or length is dropped. */
Parser.prototype.push = function (chunk) {
  var frames = [];
  for (var i = 0; i < chunk.length; i++) {
    var byte = chunk[i];
    if (byte === END) {
      if (this.inside && this.buf.length) {
        var frame = frameOf(new Uint8Array(this.buf));
        if (frame) frames.push(frame);
      }
      this.buf = [];
      this.inside = true;
      this.escape = false;
      continue;
    }
    if (!this.inside) continue;
    if (this.escape) {
      this.escape = false;
      if (byte === ESC_END) this.buf.push(END);
      else if (byte === ESC_ESC) this.buf.push(ESC);
      continue;
    }
    if (byte === ESC) {
      this.escape = true;
      continue;
    }
    this.buf.push(byte);
  }
  return frames;
};

function frameOf(bytes) {
  if (bytes.length < 7) return null;
  var crc = bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8);
  var body = bytes.subarray(0, bytes.length - 2);
  if (checksum(body) !== crc) return null;
  var length = body[3] | (body[4] << 8);
  if (length !== body.length) return null;
  return {
    command: body[0],
    sequence: body[1],
    status: body[2],
    payload: body.subarray(5),
  };
}

function createParser() {
  return new Parser();
}

module.exports = {
  VERSION: VERSION,
  DEVICE_STATE: DEVICE_STATE,
  CHANGE_NETWORK: CHANGE_NETWORK,
  NETWORK: NETWORK,
  versionRequest: versionRequest,
  deviceState: deviceState,
  changeNetwork: changeNetwork,
  networkState: networkState,
  firmware: firmware,
  checksum: checksum,
  createParser: createParser,
};
