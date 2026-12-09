// The two framings of the native API on TCP port 6053, after
// aioesphomeapi 46.30.0 (_frame_helper/plain_text.py and noise.py):
//
//   plaintext  0x00, varint length, varint type, protobuf message
//   Noise      0x01, u16 length, frame; the client first sends 01 00 00
//              (ClientHello) and a handshake frame, the device answers with
//              ServerHello (protocol 0x01, name\0, MAC\0) and a handshake
//              frame; then every frame is ChaCha20-Poly1305 of
//              u16 type, u16 length, message
//
// A framer turns the bytes of the stream into `{ type, payload }` and back.

'use strict';

var bytes = require('../../bytes/bytes.js');
var noise = require('../../crypto/noise.js');
var errors = require('./errors.js');
var protobuf = require('./protobuf.js');

var MAX_PLAIN_FRAME = 65535;
var NOISE_HELLO = new Uint8Array([0x01, 0x00, 0x00]);
var NOISE_TAG = 16;
var MAX_NOISE_PAYLOAD = 65535 - NOISE_TAG - 4;

function ByteQueue() {
  this.data = new Uint8Array(0);
}

ByteQueue.prototype.push = function (chunk) {
  this.data = this.data.length === 0 ? new Uint8Array(chunk) : bytes.concat(this.data, chunk);
};

ByteQueue.prototype.drop = function (count) {
  this.data = this.data.subarray(count);
};

// -------------------------------------------------------------- plaintext

/** The plaintext framing: `start()` (nothing to send), `push(chunk)` → messages, `encode(type, payload)`. */
function PlainFramer() {
  this.buffer = new ByteQueue();
  this.ready = true;
}

PlainFramer.prototype.start = function () {
  return null;
};

PlainFramer.prototype.push = function (chunk) {
  var buffer = this.buffer;
  buffer.push(chunk);
  var out = [];
  while (buffer.data.length >= 3) {
    var data = buffer.data;
    if (data[0] !== 0x00) {
      if (data[0] === 0x01) {
        throw errors.EspError('requires_encryption', 'the device uses encryption; enter its API encryption key');
      }
      throw errors.EspError('protocol', 'the device sent an unknown frame marker 0x' + data[0].toString(16));
    }
    var state = { data: data, pos: 1, end: Math.min(data.length, 11) };
    var length;
    var type;
    try {
      length = protobuf.readVarint(state);
      type = protobuf.readVarint(state);
    } catch (error) {
      if (data.length < 11) return out;
      throw error;
    }
    if (length[1] !== 0 || length[0] > MAX_PLAIN_FRAME) {
      throw errors.EspError('protocol', 'a frame of the device is larger than ' + MAX_PLAIN_FRAME + ' bytes');
    }
    var start = state.pos;
    if (data.length < start + length[0]) return out;
    out.push({ type: type[0], payload: new Uint8Array(data.subarray(start, start + length[0])) });
    buffer.drop(start + length[0]);
  }
  return out;
};

PlainFramer.prototype.encode = function (type, payload) {
  return bytes.concat(new Uint8Array([0x00]), bytes.encodeVarint(payload.length), bytes.encodeVarint(type), payload);
};

// ------------------------------------------------------------------ Noise

/**
 * The Noise framing with the device's API encryption key `psk` (base64 of
 * 32 bytes). `start()` returns ClientHello and the first handshake frame;
 * `push(chunk)` returns the messages once the handshake is done (`ready`).
 * Secure random numbers must be ready (`random.ready()` of libs/crypto).
 * `serverName` and `serverMac` come from ServerHello.
 */
function NoiseFramer(psk, options) {
  this.buffer = new ByteQueue();
  this.ready = false;
  this.state = 'hello';
  this.serverName = null;
  this.serverMac = null;
  this.session = null;
  try {
    this.handshake = noise.esphome(psk, options && options.ephemeral ? { ephemeral: options.ephemeral } : undefined);
  } catch (error) {
    throw errors.EspError(error.code === 'bad_key' || error.code === 'bad_input' ? 'bad_key' : 'handshake', error.message);
  }
}

function zeroAt(data, from) {
  for (var i = from; i < data.length; i++) if (data[i] === 0) return i;
  return -1;
}

function frame(body) {
  return bytes.concat(new Uint8Array([0x01, (body.length >> 8) & 0xff, body.length & 0xff]), body);
}

NoiseFramer.prototype.start = function () {
  var message;
  try {
    message = this.handshake.writeMessage();
  } catch (error) {
    if (error.code === 'no_random') throw errors.EspError('no_random', error.message);
    throw errors.EspError('handshake', error.message);
  }
  return bytes.concat(NOISE_HELLO, frame(bytes.concat(new Uint8Array([0x00]), message)));
};

/** "name\0mac\0" after the chosen protocol byte of ServerHello. */
NoiseFramer.prototype.hello = function (body) {
  if (body.length === 0) throw errors.EspError('handshake', 'the device sent an empty ServerHello');
  if (body[0] !== 0x01) throw errors.EspError('handshake', 'the device chose an unknown encryption protocol ' + body[0]);
  var end = zeroAt(body, 1);
  if (end >= 0) {
    this.serverName = bytes.decodeText(body.subarray(1, end));
    var macEnd = zeroAt(body, end + 1);
    if (macEnd >= 0) this.serverMac = bytes.decodeText(body.subarray(end + 1, macEnd));
  }
  this.state = 'handshake';
};

NoiseFramer.prototype.finishHandshake = function (body) {
  if (body.length === 0) throw errors.EspError('handshake', 'the device sent an empty handshake frame');
  if (body[0] !== 0) {
    var explanation = bytes.decodeText(body.subarray(1));
    if (explanation === 'Handshake MAC failure') {
      throw errors.EspError('invalid_key', 'the device refused the encryption key');
    }
    throw errors.EspError('handshake', 'the handshake failed: ' + explanation);
  }
  try {
    this.handshake.readMessage(body.subarray(1));
  } catch (error) {
    if (error.code === 'auth') throw errors.EspError('invalid_key', 'the device refused the encryption key');
    throw errors.EspError('handshake', 'the handshake failed: ' + error.message);
  }
  this.session = this.handshake.split();
  this.state = 'ready';
  this.ready = true;
};

NoiseFramer.prototype.push = function (chunk) {
  var buffer = this.buffer;
  buffer.push(chunk);
  var out = [];
  while (buffer.data.length >= 3) {
    var data = buffer.data;
    if (data[0] !== 0x01) {
      if (data[0] === 0x00) {
        throw errors.EspError('plaintext', 'the device does not use encryption; remove the key');
      }
      throw errors.EspError('protocol', 'the device sent an unknown frame marker 0x' + data[0].toString(16));
    }
    var length = (data[1] << 8) | data[2];
    if (data.length < 3 + length) return out;
    var body = new Uint8Array(data.subarray(3, 3 + length));
    buffer.drop(3 + length);
    if (this.state === 'hello') {
      this.hello(body);
    } else if (this.state === 'handshake') {
      this.finishHandshake(body);
    } else {
      var plain = this.session.receive.decrypt(body);
      if (plain === null) throw errors.EspError('protocol', 'a frame of the device does not decrypt');
      if (plain.length < 4) throw errors.EspError('protocol', 'a decrypted frame is shorter than its header');
      out.push({ type: (plain[0] << 8) | plain[1], payload: plain.subarray(4) });
    }
  }
  return out;
};

NoiseFramer.prototype.encode = function (type, payload) {
  if (!this.ready) throw errors.EspError('not_connected', 'the Noise handshake is not finished');
  if (payload.length > MAX_NOISE_PAYLOAD) throw errors.EspError('bad_request', 'a message is larger than one Noise frame');
  var header = new Uint8Array([(type >> 8) & 0xff, type & 0xff, (payload.length >> 8) & 0xff, payload.length & 0xff]);
  return frame(this.session.send.encrypt(bytes.concat(header, payload)));
};

module.exports = {
  PlainFramer: PlainFramer,
  NoiseFramer: NoiseFramer,
  MAX_PLAIN_FRAME: MAX_PLAIN_FRAME,
};
