// Z-Stack ZNP frames, from TI's Monitor and Test API. A frame is 0xFE, the
// payload length, two command bytes, the payload, and an XOR of everything
// after the start. SYS_PING is FE 00 21 01 20. No client library is copied.

'use strict';

var SOF = 0xfe;
var SREQ = 1;
var SYS = 1;
var ZDO = 5;
var AF = 4;
var PING = 0x01;
var VERSION = 0x02;
var STARTUP = 0x40;
var STATE = 0xc0;
var ANNOUNCE = 0xc1;
var INCOMING = 0x81;
var NV_READ = 0x08;
var NV_ACTIVE_KEY = 0x003a;
var NV_NWK_KEY = 0x0082;
var NV_PAN_ID = 0x0083;
var PERMIT = 0x36;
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

/** SYS_OSAL_NV_READ. `id` is the item, `offset` how far into it. */
function nvRead(id, offset) {
  return encode(SREQ, SYS, NV_READ, new Uint8Array([id & 0xff, (id >> 8) & 0xff, (offset || 0) & 0xff]));
}

/** The value of a successful NV read, or null. */
function nvValue(data) {
  if (!data || data.length < 2 || data[0] !== 0) return null;
  var length = data[1];
  if (data.length < 2 + length) return null;
  return data.subarray(2, 2 + length);
}

/**
 * ZDO_MGMT_PERMIT_JOIN_REQ for this coordinator (16-bit address 0).
 * `seconds` is 0 to close, 255 to leave joining open, or 1–254 for that many seconds.
 * Trust-center significance is 1.
 */
function permitJoin(seconds) {
  return encode(SREQ, ZDO, PERMIT, new Uint8Array([0x02, 0x00, 0x00, seconds & 0xff, 0x01]));
}

/** `{ sequence, key }` from ZCD_NV_NWK_ACTIVE_KEY_INFO. The first byte is the sequence. */
function activeKey(value) {
  if (!value || value.length < 17) return null;
  return { sequence: value[0], key: hexBytes(value, 1, 16) };
}

/**
 * `{ sequence, key, frameCounter }` from ZCD_NV_NWKKEY.
 * The counter is the 32-bit value after the 17-byte key descriptor.
 */
function keyItems(value) {
  var key = activeKey(value);
  if (!key || value.length < 21) return null;
  var counter = (value[17] | (value[18] << 8) | (value[19] << 16) | (value[20] << 24)) >>> 0;
  return { sequence: key.sequence, key: key.key, frameCounter: counter };
}

/** ZDO_STARTUP_FROM_APP. `delay` is a 16-bit start delay, in milliseconds. */
function startup(delay) {
  var wait = delay || 0;
  return encode(SREQ, ZDO, STARTUP, new Uint8Array([wait & 0xff, (wait >> 8) & 0xff]));
}

var IN_CLUSTERS = [0x0006, 0x0008, 0x0300, 0x0402, 0x0405, 0x0406, 0x0500, 0x0b04];
var OUT_CLUSTERS = [0x0006, 0x0008, 0x0300];

function putClusters(out, offset, ids) {
  out[offset] = ids.length;
  var at = offset + 1;
  for (var i = 0; i < ids.length; i++) {
    out[at] = ids[i] & 0xff;
    out[at + 1] = (ids[i] >> 8) & 0xff;
    at += 2;
  }
  return at;
}

/** AF_REGISTER for endpoint 1, Home Automation profile, the clusters this gateway uses. */
function registerEndpoint() {
  var body = new Uint8Array(9 + IN_CLUSTERS.length * 2 + OUT_CLUSTERS.length * 2);
  body[0] = 1;
  body[1] = 0x04;
  body[2] = 0x01;
  var at = putClusters(body, 7, IN_CLUSTERS);
  putClusters(body, at, OUT_CLUSTERS);
  return encode(SREQ, AF, 0x00, body);
}

/** AF_DATA_REQUEST. Options are APS acknowledgement and route discovery. */
function dataRequest(destination, destinationEndpoint, sourceEndpoint, cluster, transaction, payload) {
  var data = payload && payload.length ? payload : new Uint8Array(0);
  var body = new Uint8Array(10 + data.length);
  body[0] = destination & 0xff;
  body[1] = (destination >> 8) & 0xff;
  body[2] = destinationEndpoint & 0xff;
  body[3] = sourceEndpoint & 0xff;
  body[4] = cluster & 0xff;
  body[5] = (cluster >> 8) & 0xff;
  body[6] = transaction & 0xff;
  body[7] = 0x30;
  body[8] = 30;
  body[9] = data.length;
  if (data.length) body.set(data, 10);
  return encode(SREQ, AF, 0x01, body);
}

/** `{ nwk, eui, capability }` from ZDO_END_DEVICE_ANNCE_IND. `eui` is most-significant byte first. */
function announce(data) {
  if (!data || data.length < 13) return null;
  var eui = hexBytes(data, 4, 8).match(/../g).reverse().join('');
  return { nwk: data[2] | (data[3] << 8), eui: eui, capability: data[12] };
}

/** `{ cluster, source, sourceEndpoint, data }` from AF_INCOMING_MSG. */
function incoming(data) {
  if (!data || data.length < 17) return null;
  var length = data[16];
  if (data.length < 17 + length) return null;
  return {
    cluster: data[2] | (data[3] << 8),
    source: data[4] | (data[5] << 8),
    sourceEndpoint: data[6],
    data: data.subarray(17, 17 + length),
  };
}

var HEX = '0123456789abcdef';

function hexBytes(bytes, start, length) {
  var text = '';
  for (var i = 0; i < length; i++) {
    var value = bytes[start + i];
    text += HEX.charAt((value >> 4) & 15) + HEX.charAt(value & 15);
  }
  return text;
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
  AF: AF,
  ANNOUNCE: ANNOUNCE,
  INCOMING: INCOMING,
  NV_READ: NV_READ,
  NV_ACTIVE_KEY: NV_ACTIVE_KEY,
  NV_NWK_KEY: NV_NWK_KEY,
  NV_PAN_ID: NV_PAN_ID,
  PERMIT: PERMIT,
  STARTUP_STATUS: STARTUP_STATUS,
  DEVICE_STATE: DEVICE_STATE,
  encode: encode,
  ping: ping,
  version: version,
  startup: startup,
  registerEndpoint: registerEndpoint,
  dataRequest: dataRequest,
  announce: announce,
  incoming: incoming,
  nvRead: nvRead,
  nvValue: nvValue,
  activeKey: activeKey,
  keyItems: keyItems,
  permitJoin: permitJoin,
  capabilities: capabilities,
  versionInfo: versionInfo,
  createParser: createParser,
};
