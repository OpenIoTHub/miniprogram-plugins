// The part of protobuf (proto3) that ESPHome's native API uses: varints up to
// 64 bits, zigzag, fixed32, float, strings, bytes, nested and repeated
// fields (packed or not). Messages are described by the tables of
// messages.js; a decoded message has every field of its table, absent ones
// at the proto3 default.

'use strict';

var bytes = require('../../bytes/bytes.js');
var errors = require('./errors.js');

var TWO_32 = 4294967296;

// ------------------------------------------------------------------ reading

/** A varint at `state.pos` as `[low 32 bits, high 32 bits]`; advances `state.pos`. */
function readVarint(state) {
  var data = state.data;
  var end = state.end;
  var lo = 0;
  var hi = 0;
  var b;
  for (var shift = 0; shift < 28; shift += 7) {
    if (state.pos >= end) throw errors.EspError('protocol', 'a protobuf varint is cut off');
    b = data[state.pos++];
    lo |= (b & 0x7f) << shift;
    if (b < 0x80) return [lo >>> 0, 0];
  }
  if (state.pos >= end) throw errors.EspError('protocol', 'a protobuf varint is cut off');
  b = data[state.pos++];
  lo |= (b & 0x0f) << 28;
  hi = (b & 0x7f) >> 4;
  if (b < 0x80) return [lo >>> 0, hi >>> 0];
  for (shift = 3; shift < 32; shift += 7) {
    if (state.pos >= end) throw errors.EspError('protocol', 'a protobuf varint is cut off');
    b = data[state.pos++];
    hi |= (b & 0x7f) << shift;
    if (b < 0x80) return [lo >>> 0, hi >>> 0];
  }
  throw errors.EspError('protocol', 'a protobuf varint is longer than 10 bytes');
}

function take(state, length) {
  if (length < 0 || state.pos + length > state.end) throw errors.EspError('protocol', 'a protobuf field is cut off');
  var part = state.data.subarray(state.pos, state.pos + length);
  state.pos += length;
  return part;
}

function readFixed32(state) {
  var part = take(state, 4);
  return (part[0] | (part[1] << 8) | (part[2] << 16) | (part[3] << 24)) >>> 0;
}

function readFloat32(state) {
  var part = take(state, 4);
  return new DataView(part.buffer, part.byteOffset, 4).getFloat32(0, true);
}

function readFloat64(state) {
  var part = take(state, 8);
  return new DataView(part.buffer, part.byteOffset, 8).getFloat64(0, true);
}

/** A varint as the field's type wants it. */
function varintValue(type, pair) {
  var lo = pair[0];
  var hi = pair[1];
  switch (type) {
    case 'bool':
      return lo !== 0 || hi !== 0;
    case 'uint32':
      return lo;
    case 'int32':
    case 'enum':
      return lo | 0;
    case 'sint32':
      return (lo >>> 1) ^ -(lo & 1);
    case 'uint64':
      return hi * TWO_32 + lo;
    case 'int64':
      return hi >= 0x80000000 ? -((~hi >>> 0) * TWO_32 + (~lo >>> 0) + 1) : hi * TWO_32 + lo;
    default:
      return null;
  }
}

var SCALAR_DEFAULTS = {
  bool: false,
  uint32: 0,
  int32: 0,
  enum: 0,
  sint32: 0,
  uint64: 0,
  int64: 0,
  fixed32: 0,
  float: 0,
  double: 0,
  string: '',
};

function defaultOf(field) {
  if (field[3] && field[3].indexOf('r') >= 0) return [];
  var type = field[2];
  if (type === 'bytes') return new Uint8Array(0);
  if (Object.prototype.hasOwnProperty.call(SCALAR_DEFAULTS, type)) return SCALAR_DEFAULTS[type];
  return null;
}

/** One scalar of `type` with the given wire type, or undefined when the wire type does not fit. */
function readScalar(state, type, wire) {
  if (wire === 0) return varintValue(type, readVarint(state));
  if (wire === 5) {
    if (type === 'fixed32') return readFixed32(state);
    if (type === 'float') return readFloat32(state);
    return undefined;
  }
  if (wire === 1) {
    if (type === 'double') return readFloat64(state);
    return undefined;
  }
  return undefined;
}

function skip(state, wire) {
  if (wire === 0) readVarint(state);
  else if (wire === 1) take(state, 8);
  else if (wire === 5) take(state, 4);
  else if (wire === 2) take(state, readVarint(state)[0]);
  else throw errors.EspError('protocol', 'protobuf wire type ' + wire + ' is not supported');
}

/**
 * Decodes `data` (Uint8Array) after `schema` (a field list of messages.js;
 * `types` resolves nested message names). Unknown fields are skipped.
 */
function decode(schema, data, types) {
  var out = {};
  var byNumber = {};
  for (var i = 0; i < schema.length; i++) {
    out[schema[i][1]] = defaultOf(schema[i]);
    byNumber[schema[i][0]] = schema[i];
  }
  var state = { data: data, pos: 0, end: data.length };
  while (state.pos < state.end) {
    var tag = readVarint(state);
    var number = tag[0] >>> 3;
    var wire = tag[0] & 7;
    if (tag[1] !== 0) number += tag[1] * 0x20000000;
    var field = byNumber[number];
    if (!field) {
      skip(state, wire);
      continue;
    }
    var name = field[1];
    var type = field[2];
    var repeated = field[3] && field[3].indexOf('r') >= 0;
    if (type === 'string' || type === 'bytes' || types[type]) {
      if (wire !== 2) {
        skip(state, wire);
        continue;
      }
      var part = take(state, readVarint(state)[0]);
      var value;
      if (type === 'string') value = bytes.decodeText(part);
      else if (type === 'bytes') value = new Uint8Array(part);
      else value = decode(types[type], part, types);
      if (repeated) out[name].push(value);
      else out[name] = value;
      continue;
    }
    if (repeated && wire === 2) {
      var packed = take(state, readVarint(state)[0]);
      var inner = { data: packed, pos: 0, end: packed.length };
      var innerWire = type === 'fixed32' || type === 'float' ? 5 : type === 'double' ? 1 : 0;
      while (inner.pos < inner.end) out[name].push(readScalar(inner, type, innerWire));
      continue;
    }
    var scalar = readScalar(state, type, wire);
    if (scalar === undefined) {
      skip(state, wire);
      continue;
    }
    if (repeated) out[name].push(scalar);
    else out[name] = scalar;
  }
  return out;
}

// ------------------------------------------------------------------ writing

function Output() {
  this.parts = [];
  this.length = 0;
}

Output.prototype.byte = function (value) {
  this.parts.push(new Uint8Array([value & 0xff]));
  this.length += 1;
};

Output.prototype.raw = function (data) {
  this.parts.push(data);
  this.length += data.length;
};

/** An unsigned varint of a Number from 0 to 2^53 − 1. */
Output.prototype.varint = function (value) {
  var out = [];
  var rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  this.raw(new Uint8Array(out));
};

/** A varint of 64 bits given as two unsigned 32-bit halves (negative int32 needs all ten bytes). */
Output.prototype.varint64 = function (lo, hi) {
  var out = [];
  while (hi !== 0 || lo >= 0x80) {
    out.push((lo & 0x7f) | 0x80);
    lo = ((lo >>> 7) | (hi << 25)) >>> 0;
    hi = hi >>> 7;
  }
  out.push(lo);
  this.raw(new Uint8Array(out));
};

Output.prototype.finish = function () {
  return bytes.concat(this.parts);
};

function checkInteger(value, name, min, max) {
  if (typeof value !== 'number' || value % 1 !== 0 || value < min || value > max) {
    throw errors.EspError('bad_request', name + ' is an integer from ' + min + ' to ' + max);
  }
}

function isDefault(type, value) {
  if (value === undefined || value === null) return true;
  if (type === 'bool') return value === false;
  if (type === 'string') return value === '';
  if (type === 'bytes') return value.length === 0;
  if (typeof value === 'number') return value === 0 && 1 / value > 0;
  return false;
}

function writeScalar(output, type, value, name) {
  switch (type) {
    case 'bool':
      output.byte(value ? 1 : 0);
      return;
    case 'uint32':
      checkInteger(value, name, 0, 0xffffffff);
      output.varint(value);
      return;
    case 'uint64':
      checkInteger(value, name, 0, 9007199254740991);
      output.varint(value);
      return;
    case 'int32':
    case 'enum':
      checkInteger(value, name, -0x80000000, 0x7fffffff);
      if (value >= 0) output.varint(value);
      else output.varint64(value >>> 0, 0xffffffff);
      return;
    case 'sint32':
      checkInteger(value, name, -0x80000000, 0x7fffffff);
      output.varint(((value << 1) ^ (value >> 31)) >>> 0);
      return;
    case 'fixed32': {
      checkInteger(value, name, 0, 0xffffffff);
      var fixed = new Uint8Array(4);
      bytes.setUint32(fixed, 0, value, true);
      output.raw(fixed);
      return;
    }
    case 'float': {
      if (typeof value !== 'number') throw errors.EspError('bad_request', name + ' is a number');
      var single = new Uint8Array(4);
      new DataView(single.buffer).setFloat32(0, value, true);
      output.raw(single);
      return;
    }
    default:
      throw errors.EspError('bad_request', 'cannot encode ' + name + ' of type ' + type);
  }
}

function wireOf(type) {
  if (type === 'fixed32' || type === 'float') return 5;
  return 0;
}

/** Encodes `message` (an object with the field names of `schema`) to a Uint8Array. */
function encode(schema, message, types) {
  var output = new Output();
  var value = message || {};
  for (var i = 0; i < schema.length; i++) {
    var field = schema[i];
    var number = field[0];
    var name = field[1];
    var type = field[2];
    var flags = field[3] || '';
    var given = value[name];
    if (given === undefined || given === null) continue;
    var list = flags.indexOf('r') >= 0 ? given : [given];
    if (!Array.isArray(list)) throw errors.EspError('bad_request', name + ' is a list');
    if (flags.indexOf('r') >= 0 && list.length === 0) continue;
    if (type === 'string' || type === 'bytes' || types[type]) {
      for (var j = 0; j < list.length; j++) {
        var item = list[j];
        var data;
        if (type === 'string') {
          if (typeof item !== 'string') throw errors.EspError('bad_request', name + ' is a text');
          if (flags.indexOf('r') < 0 && item === '') continue;
          data = bytes.fromText(item);
        } else if (type === 'bytes') {
          data = bytes.of(item);
          if (flags.indexOf('r') < 0 && data.length === 0) continue;
        } else {
          data = encode(types[type], item, types);
        }
        output.varint(number * 8 + 2);
        output.varint(data.length);
        output.raw(data);
      }
      continue;
    }
    if (flags.indexOf('p') >= 0) {
      var packed = new Output();
      for (var k = 0; k < list.length; k++) writeScalar(packed, type, list[k], name);
      output.varint(number * 8 + 2);
      output.varint(packed.length);
      output.raw(packed.finish());
      continue;
    }
    for (var m = 0; m < list.length; m++) {
      if (flags.indexOf('r') < 0 && isDefault(type, list[m])) continue;
      output.varint(number * 8 + wireOf(type));
      writeScalar(output, type, list[m], name);
    }
  }
  return output.finish();
}

module.exports = {
  decode: decode,
  encode: encode,
  readVarint: readVarint,
};
