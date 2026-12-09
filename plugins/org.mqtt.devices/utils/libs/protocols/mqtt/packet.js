// MQTT 3.1.1 control packets (OASIS standard, 29 October 2014): encode and
// decode, and a reader that cuts a byte stream into packets. A packet is a
// plain object with a `type` ('connect', 'connack', 'publish', 'puback',
// 'pubrec', 'pubrel', 'pubcomp', 'subscribe', 'suback', 'unsubscribe',
// 'unsuback', 'pingreq', 'pingresp', 'disconnect') and its fields.

'use strict';

var bytes = require('../../bytes/bytes.js');
var framing = require('../../net/framing.js');
var MqttError = require('./errors.js').MqttError;

var TYPES = [
  null,
  'connect',
  'connack',
  'publish',
  'puback',
  'pubrec',
  'pubrel',
  'pubcomp',
  'subscribe',
  'suback',
  'unsubscribe',
  'unsuback',
  'pingreq',
  'pingresp',
  'disconnect',
];
var CODES = {};
for (var t = 1; t < TYPES.length; t++) CODES[TYPES[t]] = t;

/** The largest remaining length MQTT can express (4 bytes of varint). */
var MAX_REMAINING = 268435455;

/** Why a CONNACK refused, by return code (3.2.2.3). */
var CONNACK_REASONS = {
  1: 'the broker does not accept this protocol version',
  2: 'the broker rejected the client identifier',
  3: 'the MQTT service is unavailable',
  4: 'bad user name or password',
  5: 'not authorized',
};

function utf8(text) {
  var data = bytes.fromText(String(text));
  if (data.length > 65535) throw MqttError('bad_request', 'an MQTT string is at most 65535 bytes');
  return data;
}

function binary(value) {
  var data = value === undefined || value === null ? new Uint8Array(0) : payloadOf(value);
  if (data.length > 65535) throw MqttError('bad_request', 'this MQTT field is at most 65535 bytes');
  return data;
}

/**
 * The bytes of a payload: a string as UTF-8, bytes as they are, null or
 * undefined as nothing, a number or a boolean as its text, anything else as
 * JSON.
 */
function payloadOf(value) {
  if (value === undefined || value === null) return new Uint8Array(0);
  if (typeof value === 'string') return bytes.fromText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return bytes.fromText(String(value));
  if (
    value instanceof Uint8Array ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  ) {
    return bytes.of(value);
  }
  return bytes.fromText(JSON.stringify(value));
}

/** Builds a packet from its first byte and the parts of its variable header and payload. */
function assemble(first, parts) {
  var length = 0;
  for (var i = 0; i < parts.length; i++) length += parts[i].length;
  if (length > MAX_REMAINING) throw MqttError('too_large', 'an MQTT packet is at most 256 MiB');
  var size = bytes.encodeVarint(length);
  var out = new Uint8Array(1 + size.length + length);
  out[0] = first;
  out.set(size, 1);
  var offset = 1 + size.length;
  for (var j = 0; j < parts.length; j++) {
    out.set(parts[j], offset);
    offset += parts[j].length;
  }
  return out;
}

function u16(value) {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function prefixed(data) {
  var out = new Uint8Array(2 + data.length);
  out[0] = data.length >> 8;
  out[1] = data.length & 0xff;
  out.set(data, 2);
  return out;
}

function checkPacketId(id) {
  if (typeof id !== 'number' || id % 1 !== 0 || id < 1 || id > 65535) {
    throw MqttError('bad_request', 'a packet identifier is an integer from 1 to 65535');
  }
  return id;
}

function checkQos(qos, most) {
  var value = qos === undefined ? 0 : qos;
  if (value !== 0 && value !== 1 && value !== 2) throw MqttError('bad_request', 'qos is 0, 1 or 2');
  if (most !== undefined && value > most) throw MqttError('bad_request', 'qos ' + value + ' is not supported; use 0 or 1');
  return value;
}

function encodeConnect(packet) {
  var level = packet.protocolVersion === 3 ? 3 : 4;
  var name = level === 3 ? 'MQIsdp' : 'MQTT';
  var flags = 0;
  var clientId = packet.clientId === undefined || packet.clientId === null ? '' : String(packet.clientId);
  var clean = packet.cleanSession !== false;
  if (clientId === '' && !clean) {
    throw MqttError('bad_request', 'an empty client identifier needs a clean session');
  }
  if (clean) flags |= 0x02;
  var payload = [prefixed(utf8(clientId))];
  var will = packet.will;
  if (will) {
    if (typeof will.topic !== 'string' || will.topic === '') throw MqttError('bad_request', 'a will has a topic');
    flags |= 0x04 | (checkQos(will.qos) << 3) | (will.retain ? 0x20 : 0);
    payload.push(prefixed(utf8(will.topic)), prefixed(binary(will.payload)));
  }
  var hasUser = packet.username !== undefined && packet.username !== null && packet.username !== '';
  var hasPassword = packet.password !== undefined && packet.password !== null && packet.password !== '';
  if (hasPassword && !hasUser) throw MqttError('bad_request', 'MQTT 3.1.1 sends a password only with a user name');
  if (hasUser) {
    flags |= 0x80;
    payload.push(prefixed(utf8(packet.username)));
  }
  if (hasPassword) {
    flags |= 0x40;
    payload.push(prefixed(binary(packet.password)));
  }
  var keepalive = packet.keepalive === undefined ? 60 : packet.keepalive;
  if (typeof keepalive !== 'number' || keepalive % 1 !== 0 || keepalive < 0 || keepalive > 65535) {
    throw MqttError('bad_request', 'keepalive is 0 to 65535 seconds');
  }
  var header = [prefixed(utf8(name)), new Uint8Array([level, flags]), u16(keepalive)];
  return assemble(0x10, header.concat(payload));
}

function encodePublish(packet) {
  var qos = checkQos(packet.qos);
  if (typeof packet.topic !== 'string' || packet.topic === '') throw MqttError('bad_request', 'a message has a topic');
  var first = 0x30 | (packet.dup && qos > 0 ? 0x08 : 0) | (qos << 1) | (packet.retain ? 0x01 : 0);
  var parts = [prefixed(utf8(packet.topic))];
  if (qos > 0) parts.push(u16(checkPacketId(packet.packetId)));
  parts.push(payloadOf(packet.payload));
  return assemble(first, parts);
}

function encodeSubscribe(packet) {
  var list = packet.subscriptions;
  if (!Array.isArray(list) || list.length === 0) throw MqttError('bad_request', 'SUBSCRIBE has at least one topic filter');
  var parts = [u16(checkPacketId(packet.packetId))];
  for (var i = 0; i < list.length; i++) {
    parts.push(prefixed(utf8(list[i].topic)), new Uint8Array([checkQos(list[i].qos)]));
  }
  return assemble(0x82, parts);
}

function encodeUnsubscribe(packet) {
  var list = packet.topics;
  if (!Array.isArray(list) || list.length === 0) throw MqttError('bad_request', 'UNSUBSCRIBE has at least one topic filter');
  var parts = [u16(checkPacketId(packet.packetId))];
  for (var i = 0; i < list.length; i++) parts.push(prefixed(utf8(list[i])));
  return assemble(0xa2, parts);
}

/** The bytes of a packet. */
function encode(packet) {
  if (!packet || typeof packet.type !== 'string') throw MqttError('bad_request', 'a packet has a type');
  switch (packet.type) {
    case 'connect':
      return encodeConnect(packet);
    case 'connack':
      return assemble(0x20, [new Uint8Array([packet.sessionPresent ? 1 : 0, packet.returnCode || 0])]);
    case 'publish':
      return encodePublish(packet);
    case 'puback':
      return assemble(0x40, [u16(checkPacketId(packet.packetId))]);
    case 'pubrec':
      return assemble(0x50, [u16(checkPacketId(packet.packetId))]);
    case 'pubrel':
      return assemble(0x62, [u16(checkPacketId(packet.packetId))]);
    case 'pubcomp':
      return assemble(0x70, [u16(checkPacketId(packet.packetId))]);
    case 'subscribe':
      return encodeSubscribe(packet);
    case 'suback':
      return assemble(0x90, [u16(checkPacketId(packet.packetId)), new Uint8Array(packet.granted || [])]);
    case 'unsubscribe':
      return encodeUnsubscribe(packet);
    case 'unsuback':
      return assemble(0xb0, [u16(checkPacketId(packet.packetId))]);
    case 'pingreq':
      return new Uint8Array([0xc0, 0]);
    case 'pingresp':
      return new Uint8Array([0xd0, 0]);
    case 'disconnect':
      return new Uint8Array([0xe0, 0]);
    default:
      throw MqttError('bad_request', 'no MQTT packet ' + packet.type);
  }
}

// ------------------------------------------------------------------ decoding

function Cursor(data, offset) {
  this.data = data;
  this.offset = offset;
}

Cursor.prototype.need = function (count) {
  if (this.offset + count > this.data.length) throw MqttError('protocol', 'an MQTT packet ends too early');
};

Cursor.prototype.u8 = function () {
  this.need(1);
  return this.data[this.offset++];
};

Cursor.prototype.u16 = function () {
  this.need(2);
  var value = (this.data[this.offset] << 8) | this.data[this.offset + 1];
  this.offset += 2;
  return value;
};

Cursor.prototype.chunk = function () {
  var length = this.u16();
  this.need(length);
  var out = this.data.subarray(this.offset, this.offset + length);
  this.offset += length;
  return out;
};

Cursor.prototype.string = function () {
  var text = bytes.toText(this.chunk());
  if (text === null) throw MqttError('protocol', 'an MQTT string is not UTF-8');
  return text;
};

Cursor.prototype.rest = function () {
  var out = this.data.subarray(this.offset);
  this.offset = this.data.length;
  return out;
};

Cursor.prototype.left = function () {
  return this.data.length - this.offset;
};

function expectFlags(name, flags, wanted) {
  if (flags !== wanted) throw MqttError('protocol', name + ' with reserved flags ' + flags);
}

/** A packet from its bytes: the fixed header and exactly the remaining length. */
function decode(data) {
  var input = bytes.of(data);
  if (input.length < 2) throw MqttError('protocol', 'an MQTT packet has at least 2 bytes');
  var code = input[0] >> 4;
  var flags = input[0] & 0x0f;
  var type = TYPES[code];
  if (!type) throw MqttError('protocol', 'MQTT packet type ' + code + ' is reserved');
  var size = bytes.decodeVarint(input, 1, 4);
  if (!size || 1 + size.length + size.value !== input.length) {
    throw MqttError('protocol', 'the remaining length does not match the packet');
  }
  var cursor = new Cursor(input, 1 + size.length);
  var packet = { type: type };
  switch (type) {
    case 'connack':
      expectFlags(type, flags, 0);
      var ack = cursor.u8();
      packet.sessionPresent = (ack & 0x01) === 1;
      packet.returnCode = cursor.u8();
      break;
    case 'publish':
      packet.dup = (flags & 0x08) !== 0;
      packet.qos = (flags >> 1) & 0x03;
      packet.retain = (flags & 0x01) !== 0;
      if (packet.qos === 3) throw MqttError('protocol', 'PUBLISH with QoS 3');
      packet.topic = cursor.string();
      if (packet.qos > 0) packet.packetId = cursor.u16();
      packet.payload = cursor.rest();
      break;
    case 'puback':
    case 'pubrec':
    case 'pubcomp':
    case 'unsuback':
      expectFlags(type, flags, 0);
      packet.packetId = cursor.u16();
      break;
    case 'pubrel':
      expectFlags(type, flags, 2);
      packet.packetId = cursor.u16();
      break;
    case 'suback':
      expectFlags(type, flags, 0);
      packet.packetId = cursor.u16();
      packet.granted = Array.prototype.slice.call(cursor.rest());
      break;
    case 'subscribe':
      expectFlags(type, flags, 2);
      packet.packetId = cursor.u16();
      packet.subscriptions = [];
      while (cursor.left() > 0) packet.subscriptions.push({ topic: cursor.string(), qos: cursor.u8() & 0x03 });
      break;
    case 'unsubscribe':
      expectFlags(type, flags, 2);
      packet.packetId = cursor.u16();
      packet.topics = [];
      while (cursor.left() > 0) packet.topics.push(cursor.string());
      break;
    case 'connect':
      packet.protocolName = cursor.string();
      packet.protocolVersion = cursor.u8();
      var connectFlags = cursor.u8();
      packet.cleanSession = (connectFlags & 0x02) !== 0;
      packet.keepalive = cursor.u16();
      packet.clientId = cursor.string();
      if (connectFlags & 0x04) {
        packet.will = {
          topic: cursor.string(),
          payload: cursor.chunk(),
          qos: (connectFlags >> 3) & 0x03,
          retain: (connectFlags & 0x20) !== 0,
        };
      }
      if (connectFlags & 0x80) packet.username = cursor.string();
      if (connectFlags & 0x40) packet.password = cursor.chunk();
      break;
    default:
      // pingreq, pingresp, disconnect: no body.
      expectFlags(type, flags, 0);
  }
  if (cursor.left() !== 0) throw MqttError('protocol', type.toUpperCase() + ' has ' + cursor.left() + ' bytes too many');
  return packet;
}

/**
 * A reader of a byte stream: `push(chunk)` returns the packets it completed
 * (decoded). `maxPacket` (default 4 MiB) refuses larger packets with
 * `too_large`.
 */
function Reader(options) {
  var settings = options || {};
  this.splitter = framing.varintPrefixed({ offset: 1, maxBytes: 4, maxLength: settings.maxPacket || 4 * 1024 * 1024 });
}

Reader.prototype.push = function (chunk) {
  var messages;
  try {
    messages = this.splitter.push(chunk);
  } catch (error) {
    if (error && error.code === 'range') throw MqttError('protocol', 'a remaining length longer than 4 bytes');
    throw error;
  }
  var out = [];
  for (var i = 0; i < messages.length; i++) out.push(decode(messages[i]));
  return out;
};

Reader.prototype.reset = function () {
  this.splitter.reset();
};

module.exports = {
  encode: encode,
  decode: decode,
  Reader: Reader,
  payloadOf: payloadOf,
  TYPES: CODES,
  CONNACK_REASONS: CONNACK_REASONS,
  MAX_REMAINING: MAX_REMAINING,
};
