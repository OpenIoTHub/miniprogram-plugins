// ASH, the UART framing under EZSP. Written from Silicon Labs' UART Gateway
// Protocol Reference: reserved bytes and stuffing, the LFSR that starts at
// 0x42, CRC-16/CCITT-FALSE over the control byte and the data field, then a
// 0x7E flag. DATA fields are randomized; the other frames are not. No
// client library is copied.

'use strict';

var FLAG = 0x7e;
var ESCAPE = 0x7d;
var CANCEL = 0x1a;
var SUBSTITUTE = 0x18;

function reserved(byte) {
  return byte === FLAG || byte === ESCAPE || byte === 0x11 || byte === 0x13 || byte === SUBSTITUTE || byte === CANCEL;
}

/** CRC-16/CCITT-FALSE: init 0xFFFF, polynomial 0x1021, no reflection. */
function crc16(data) {
  var crc = 0xffff;
  for (var i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (var bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** XOR with the LFSR. Doing it twice restores the bytes. */
function randomize(data) {
  var out = new Uint8Array(data.length);
  var rand = 0x42;
  for (var i = 0; i < data.length; i++) {
    out[i] = data[i] ^ rand;
    rand = rand & 1 ? (rand >> 1) ^ 0xb8 : rand >> 1;
  }
  return out;
}

function stuff(data) {
  var out = [];
  for (var i = 0; i < data.length; i++) {
    if (reserved(data[i])) out.push(ESCAPE, data[i] ^ 0x20);
    else out.push(data[i]);
  }
  return new Uint8Array(out);
}

function concat(parts) {
  var length = 0;
  for (var i = 0; i < parts.length; i++) length += parts[i].length;
  var out = new Uint8Array(length);
  var offset = 0;
  for (var p = 0; p < parts.length; p++) {
    out.set(parts[p], offset);
    offset += parts[p].length;
  }
  return out;
}

/**
 * One frame, without the leading cancel. `data` is the plain data field;
 * it is randomized when `random` is true. The flag is the last byte.
 */
function encode(control, data, random) {
  var field = data && data.length ? (random ? randomize(data) : data) : new Uint8Array(0);
  var head = new Uint8Array(1 + field.length);
  head[0] = control & 0xff;
  if (field.length) head.set(field, 1);
  var crc = crc16(head);
  var body = new Uint8Array(head.length + 2);
  body.set(head, 0);
  body[head.length] = (crc >> 8) & 0xff;
  body[head.length + 1] = crc & 0xff;
  var stuffed = stuff(body);
  var out = new Uint8Array(stuffed.length + 1);
  out.set(stuffed, 0);
  out[out.length - 1] = FLAG;
  return out;
}

function dataControl(frmNum, ackNum, reTx) {
  return ((reTx ? 1 : 0) << 6) | ((frmNum & 7) << 3) | (ackNum & 7);
}

function encodeData(payload, frmNum, ackNum, reTx) {
  return encode(dataControl(frmNum, ackNum, reTx), payload, true);
}

function encodeAck(ackNum, nRdy) {
  return encode(0x80 | ((nRdy ? 1 : 0) << 3) | (ackNum & 7), null, false);
}

function encodeNak(ackNum, nRdy) {
  return encode(0xa0 | ((nRdy ? 1 : 0) << 3) | (ackNum & 7), null, false);
}

/** Cancel, then RST. The cancel drops whatever the NCP was collecting. */
function encodeRst() {
  var frame = encode(0xc0, null, false);
  var out = new Uint8Array(frame.length + 1);
  out[0] = CANCEL;
  out.set(frame, 1);
  return out;
}

function frameOf(bytes) {
  if (bytes.length < 3) return null;
  var crc = crc16(bytes.subarray(0, bytes.length - 2));
  var got = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1];
  if (crc !== got) return null;
  var control = bytes[0];
  var data = bytes.subarray(1, bytes.length - 2);
  if ((control & 0x80) === 0) {
    return {
      type: 'data',
      frmNum: (control >> 3) & 7,
      ackNum: control & 7,
      reTx: (control & 0x40) !== 0,
      data: randomize(data),
    };
  }
  if ((control & 0xe0) === 0x80) return { type: 'ack', ackNum: control & 7, nRdy: (control & 0x08) !== 0 };
  if ((control & 0xe0) === 0xa0) return { type: 'nak', ackNum: control & 7, nRdy: (control & 0x08) !== 0 };
  if (control === 0xc0) return { type: 'rst' };
  if (control === 0xc1) return { type: 'rstack', version: data[0], code: data.length > 1 ? data[1] : null };
  if (control === 0xc2) return { type: 'error', version: data[0], code: data.length > 1 ? data[1] : null };
  return null;
}

function Parser() {
  this.buf = [];
  this.escape = false;
}

/** Complete frames from the next chunk. A bad CRC or a short flag is dropped. */
Parser.prototype.push = function (chunk) {
  var frames = [];
  for (var i = 0; i < chunk.length; i++) {
    var byte = chunk[i];
    if (byte === 0x11 || byte === 0x13) continue;
    if (byte === CANCEL || byte === SUBSTITUTE) {
      this.buf = [];
      this.escape = false;
      continue;
    }
    if (byte === FLAG) {
      var frame = frameOf(new Uint8Array(this.buf));
      this.buf = [];
      this.escape = false;
      if (frame) frames.push(frame);
      continue;
    }
    if (this.escape) {
      this.escape = false;
      this.buf.push(byte ^ 0x20);
      continue;
    }
    if (byte === ESCAPE) {
      this.escape = true;
      continue;
    }
    this.buf.push(byte);
  }
  return frames;
};

function createParser() {
  return new Parser();
}

/**
 * The legacy EZSP version command: sequence, frame control 0, frame id 0,
 * the protocol version the host wants.
 */
function versionCommand(sequence, desired) {
  return new Uint8Array([sequence & 0xff, 0x00, 0x00, (desired === undefined ? 8 : desired) & 0xff]);
}

/** The version response, or null when the payload is not one. */
function versionReply(payload) {
  if (!payload || payload.length < 7 || payload[2] !== 0 || (payload[1] & 0x80) === 0) return null;
  return {
    sequence: payload[0],
    protocol: payload[3],
    stackType: payload[4],
    stackVersion: payload[5] | (payload[6] << 8),
  };
}

function Host() {
  this.frm = 0;
  this.ack = 0;
  this.parser = new Parser();
}

Host.prototype.rst = function () {
  this.frm = 0;
  this.ack = 0;
  return encodeRst();
};

/** A DATA frame carrying `payload`, then the host's frame number advances. */
Host.prototype.data = function (payload) {
  var frame = encodeData(payload, this.frm, this.ack, false);
  this.frm = (this.frm + 1) & 7;
  return frame;
};

Host.prototype.version = function (desired) {
  return this.data(versionCommand(0, desired));
};

/**
 * Frames just completed. A DATA frame in order also carries the ACK to send
 * back, and `ezsp` when the payload is a version response.
 */
Host.prototype.push = function (chunk) {
  var frames = this.parser.push(chunk);
  var out = [];
  for (var i = 0; i < frames.length; i++) {
    var frame = frames[i];
    if (frame.type !== 'data') {
      out.push({ frame: frame });
      continue;
    }
    if (frame.frmNum !== this.ack) {
      out.push({ frame: frame, reply: encodeNak(this.ack, false) });
      continue;
    }
    this.ack = (this.ack + 1) & 7;
    out.push({ frame: frame, reply: encodeAck(this.ack, false), ezsp: versionReply(frame.data) });
  }
  return out;
};

function createHost() {
  return new Host();
}

module.exports = {
  crc16: crc16,
  randomize: randomize,
  stuff: stuff,
  encode: encode,
  encodeData: encodeData,
  encodeAck: encodeAck,
  encodeNak: encodeNak,
  encodeRst: encodeRst,
  frameOf: frameOf,
  createParser: createParser,
  versionCommand: versionCommand,
  versionReply: versionReply,
  createHost: createHost,
};
