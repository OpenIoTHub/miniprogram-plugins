// Z-Stack ZNP frames, from TI's Monitor and Test API. A frame is 0xFE, the
// payload length, two command bytes, the payload, and an XOR of everything
// after the start. SYS_PING is FE 00 21 01 20. No client library is copied.

'use strict';

var SOF = 0xfe;
var SREQ = 1;
var SYS = 1;
var ZDO = 5;
var PING = 0x01;
var VERSION = 0x02;
var STARTUP = 0x40;
var STATE = 0xc0;
var STARTUP_STATUS = ['restored', 'new network', 'not started'];
// Z-Stack devStates_t, in order.
var DEVICE_STATE = [
  'hold', 'init', 'discovering', 'joining', 'rejoining', 'unauthenticated',
  'end device', 'router', 'coordinator starting', 'coordinator', 'orphan',
];

function encode(type, subsystem, command, payload) {
  var data = payload && payload.length ? payload : new Uint8Array(0);
  var body = new Uint8Array(3 + data.length);
  body[0] = data.length;
  body[1] = ((type & 7) << 5) | (subsystem & 0x1f);
  body[2] = command & 0xff;
  if (data.length) body.set(data, 3);
  var fcs = 0;
  for (var i = 0; i < body.length; i++) fcs ^= body[i];
  var out = new Uint8Array(body.length + 2);
  out[0] = SOF;
  out.set(body, 1);
  out[out.length - 1] = fcs;
  return out;
}

function ping() {
  return encode(SREQ, SYS, PING);
}

function version() {
  return encode(SREQ, SYS, VERSION);
}

/** ZDO_STARTUP_FROM_APP. `delay` is a 16-bit start delay, in milliseconds. */
function startup(delay) {
  var wait = delay || 0;
  return encode(SREQ, ZDO, STARTUP, new Uint8Array([wait & 0xff, (wait >> 8) & 0xff]));
}

/** Capabilities from a SYS_PING response, or null. */
function capabilities(data) {
  if (!data || data.length < 2) return null;
  return data[0] | (data[1] << 8);
}

/**
 * `{ transport, product, major, minor, maint, revision }` from SYS_VERSION.
 * Older firmware omits the 4-byte revision.
 */
function versionInfo(data) {
  if (!data || data.length < 5) return null;
  var info = {
    transport: data[0],
    product: data[1],
    major: data[2],
    minor: data[3],
    maint: data[4],
    revision: null,
  };
  if (data.length >= 9) {
    info.revision = (data[5] | (data[6] << 8) | (data[7] << 16) | (data[8] << 24)) >>> 0;
  }
  return info;
}

function Parser() {
  this.buf = [];
}

/** Complete frames. A bad checksum is dropped and the parser looks for the next 0xFE. */
Parser.prototype.push = function (chunk) {
  for (var i = 0; i < chunk.length; i++) this.buf.push(chunk[i]);
  var frames = [];
  while (this.buf.length) {
    if (this.buf[0] !== SOF) {
      this.buf.shift();
      continue;
    }
    if (this.buf.length < 2) break;
    var length = this.buf[1];
    if (length > 250) {
      this.buf.shift();
      continue;
    }
    var total = 5 + length;
    if (this.buf.length < total) break;
    var fcs = 0;
    for (var b = 1; b < total - 1; b++) fcs ^= this.buf[b];
    if (fcs !== this.buf[total - 1]) {
      this.buf.shift();
      continue;
    }
    var cmd0 = this.buf[2];
    var data = new Uint8Array(length);
    for (var d = 0; d < length; d++) data[d] = this.buf[4 + d];
    frames.push({
      type: cmd0 >> 5,
      subsystem: cmd0 & 0x1f,
      command: this.buf[3],
      data: data,
    });
    this.buf.splice(0, total);
  }
  return frames;
};

function createParser() {
  return new Parser();
}

module.exports = {
  SOF: SOF,
  PING: PING,
  VERSION: VERSION,
  ZDO: ZDO,
  STARTUP: STARTUP,
  STATE: STATE,
  STARTUP_STATUS: STARTUP_STATUS,
  DEVICE_STATE: DEVICE_STATE,
  encode: encode,
  ping: ping,
  version: version,
  startup: startup,
  capabilities: capabilities,
  versionInfo: versionInfo,
  createParser: createParser,
};
