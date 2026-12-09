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
var DATA_INDICATION = 0x17;
var DATA_REQUEST = 0x12;
var READ_PARAMETER = 0x0a;
var PARAM_PAN = 0x05;
var PARAM_EXTENDED_PAN = 0x08;
var PARAM_KEY = 0x18;
var PARAM_CHANNEL = 0x1c;
var PARAM_COUNTER = 0x27;
var STATE_CHANGED = 0x0e;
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

/** A command whose payload follows the 7-byte header. */
function command(id, sequence, payload) {
  var extra = payload && payload.length ? payload.length : 0;
  var body = new Uint8Array(7 + extra);
  body[0] = id;
  body[1] = sequence & 0xff;
  var length = 7 + extra;
  body[3] = length & 0xff;
  body[4] = (length >> 8) & 0xff;
  body[5] = extra & 0xff;
  body[6] = (extra >> 8) & 0xff;
  if (extra) body.set(payload, 7);
  return finish(body);
}

/** READ_PARAMETER. `id` is one entry from the parameter table, such as 0x18 for the network key. */
function readParameter(sequence, id) {
  return command(READ_PARAMETER, sequence, new Uint8Array([id & 0xff]));
}

/** `{ id, value }` from a successful read-parameter payload, or null. */
function parameter(payload) {
  if (!payload || payload.length < 3) return null;
  var declared = payload[0] | (payload[1] << 8);
  if (declared < 1 || payload.length < 2 + declared) return null;
  return { id: payload[2], value: payload.subarray(3, 2 + declared) };
}

/** Ask for the next received APS frame. */
function readData(sequence) {
  return command(DATA_INDICATION, sequence, null);
}

/** Enqueue an APS request to a short address. `profile` defaults to Home Automation. */
function apsRequest(sequence, destination, destinationEndpoint, sourceEndpoint, cluster, asdu, profile) {
  var data = asdu && asdu.length ? asdu : new Uint8Array(0);
  var id = profile === undefined ? 0x0104 : profile;
  var payload = new Uint8Array(15 + data.length);
  payload[0] = sequence & 0xff;
  payload[2] = 0x02;
  payload[3] = destination & 0xff;
  payload[4] = (destination >> 8) & 0xff;
  payload[5] = destinationEndpoint & 0xff;
  payload[6] = id & 0xff;
  payload[7] = (id >> 8) & 0xff;
  payload[8] = cluster & 0xff;
  payload[9] = (cluster >> 8) & 0xff;
  payload[10] = sourceEndpoint & 0xff;
  payload[11] = data.length & 0xff;
  payload[12] = (data.length >> 8) & 0xff;
  if (data.length) payload.set(data, 13);
  payload[13 + data.length] = 0x04;
  return command(DATA_REQUEST, sequence, payload);
}

/**
 * One APS_DATA_INDICATION payload (after the payload-length field). Returns
 * null unless both addresses are 16-bit. `{ source, sourceEndpoint, profile, cluster, asdu, deviceState }`.
 */
function indication(payload) {
  if (!payload || payload.length < 4) return null;
  var declared = payload[0] | (payload[1] << 8);
  if (payload.length < 2 + declared) return null;
  var rest = payload.subarray(2, 2 + declared);
  var at = 1;
  var destMode = rest[at++];
  if (destMode === 0x01 || destMode === 0x02) at += 2;
  else if (destMode === 0x03) at += 8;
  else return null;
  if (destMode === 0x02 || destMode === 0x03) at += 1;
  if (at >= rest.length) return null;
  var sourceMode = rest[at++];
  var source = null;
  if (sourceMode === 0x02 || sourceMode === 0x04) {
    source = rest[at] | (rest[at + 1] << 8);
    at += 2;
  }
  if (sourceMode === 0x03 || sourceMode === 0x04) at += 8;
  if (source === null || at + 7 > rest.length) return null;
  var sourceEndpoint = rest[at++];
  var profile = rest[at] | (rest[at + 1] << 8);
  at += 2;
  var cluster = rest[at] | (rest[at + 1] << 8);
  at += 2;
  var size = rest[at] | (rest[at + 1] << 8);
  at += 2;
  if (at + size > rest.length) return null;
  return {
    deviceState: rest[0],
    source: source,
    sourceEndpoint: sourceEndpoint,
    profile: profile,
    cluster: cluster,
    asdu: rest.subarray(at, at + size),
  };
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
  DATA_INDICATION: DATA_INDICATION,
  DATA_REQUEST: DATA_REQUEST,
  READ_PARAMETER: READ_PARAMETER,
  PARAM_PAN: PARAM_PAN,
  PARAM_EXTENDED_PAN: PARAM_EXTENDED_PAN,
  PARAM_KEY: PARAM_KEY,
  PARAM_CHANNEL: PARAM_CHANNEL,
  PARAM_COUNTER: PARAM_COUNTER,
  STATE_CHANGED: STATE_CHANGED,
  NETWORK: NETWORK,
  versionRequest: versionRequest,
  deviceState: deviceState,
  changeNetwork: changeNetwork,
  networkState: networkState,
  readData: readData,
  readParameter: readParameter,
  parameter: parameter,
  apsRequest: apsRequest,
  indication: indication,
  firmware: firmware,
  checksum: checksum,
  createParser: createParser,
};
