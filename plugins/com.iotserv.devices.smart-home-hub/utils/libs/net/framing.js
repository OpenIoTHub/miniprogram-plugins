// Readers that cut a TCP stream into messages: lines (Yeelight, many text
// consoles), a delimiter, a length field (most binary protocols), a varint
// length (the MQTT remaining length, protobuf-delimited streams) or a rule of
// your own. Feed every chunk to push(); it returns the messages completed by it.

'use strict';

var bytes = require('../bytes/bytes.js');
var NetError = require('./errors.js').NetError;

var DEFAULT_MAX = 1024 * 1024;

/**
 * The general reader. `measure(buffer)` looks at the bytes not consumed yet
 * and returns the length of the first message, or -1 when it cannot tell
 * yet; it may return a length larger than the buffer. `output(message)` turns
 * a complete message into what push() returns (default: the bytes).
 */
function Splitter(measure, options) {
  var settings = options || {};
  this.measure = measure;
  this.output = settings.output || null;
  this.maxLength = settings.maxLength > 0 ? settings.maxLength : DEFAULT_MAX;
  this.buffer = new Uint8Array(0);
}

/** Adds a chunk; returns the messages it completes, in order. */
Splitter.prototype.push = function (chunk) {
  var data = bytes.of(chunk);
  this.buffer = this.buffer.length === 0 ? data.slice() : bytes.concat(this.buffer, data);
  var out = [];
  for (;;) {
    var length = this.measure(this.buffer);
    if (length < 0) {
      if (this.buffer.length > this.maxLength) {
        throw NetError('too_large', 'no end of a message within ' + this.maxLength + ' bytes');
      }
      break;
    }
    if (length > this.maxLength) throw NetError('too_large', 'a message of ' + length + ' bytes');
    if (length === 0) throw NetError('protocol', 'a message of no bytes');
    if (this.buffer.length < length) break;
    var message = this.buffer.slice(0, length);
    this.buffer = this.buffer.subarray(length);
    out.push(this.output ? this.output(message) : message);
  }
  return out;
};

/** How many bytes wait for the rest of their message. */
Splitter.prototype.pending = function () {
  return this.buffer.length;
};

/** Drops what is buffered (after a reconnect). */
Splitter.prototype.reset = function () {
  this.buffer = new Uint8Array(0);
};

/**
 * Messages that end with `delimiter` (bytes or a string). push() returns
 * them without the delimiter, as bytes.
 */
function delimited(delimiter, options) {
  var mark = bytes.of(delimiter);
  if (mark.length === 0) throw NetError('bad_request', 'a delimiter has at least one byte');
  var settings = options || {};
  return new Splitter(
    function (buffer) {
      var index = bytes.indexOf(buffer, mark);
      return index < 0 ? -1 : index + mark.length;
    },
    {
      maxLength: settings.maxLength,
      output: function (message) {
        return message.subarray(0, message.length - mark.length);
      },
    }
  );
}

/**
 * Lines ended by "\n" (or `options.separator`). push() returns strings
 * (UTF-8) without the line end, a trailing "\r" removed; with
 * `options.text === false`, bytes. `options.skipEmpty` drops empty lines.
 */
function lines(options) {
  var settings = options || {};
  var mark = bytes.of(settings.separator === undefined ? '\n' : settings.separator);
  var asText = settings.text !== false;
  var reader = delimited(mark, { maxLength: settings.maxLength || 64 * 1024 });
  var cut = reader.output;
  reader.output = function (message) {
    var line = cut(message);
    if (mark.length === 1 && mark[0] === 10 && line.length > 0 && line[line.length - 1] === 13) {
      line = line.subarray(0, line.length - 1);
    }
    return asText ? bytes.decodeText(line) : line;
  };
  if (settings.skipEmpty) {
    var push = reader.push;
    reader.push = function (chunk) {
      return push.call(reader, chunk).filter(function (line) {
        return line.length > 0;
      });
    };
  }
  return reader;
}

/**
 * Messages with a length field. `options`:
 *   size          bytes of the length field: 1, 2, 3 or 4 (default 2)
 *   littleEndian  byte order of the field (default big-endian)
 *   offset        bytes before the length field (a type, a magic; default 0)
 *   adjust        added to the field value (default 0)
 *   inclusive     the field counts the whole message: total = value + adjust;
 *                 otherwise total = offset + size + value + adjust
 *   payload       push() returns only the bytes after the length field
 *   maxLength     largest message (default 1 MiB)
 */
function lengthPrefixed(options) {
  var settings = options || {};
  var size = settings.size || 2;
  if ([1, 2, 3, 4].indexOf(size) < 0) throw NetError('bad_request', 'the length field has 1 to 4 bytes');
  var offset = settings.offset || 0;
  var adjust = settings.adjust || 0;
  var little = !!settings.littleEndian;
  var header = offset + size;
  return new Splitter(
    function (buffer) {
      if (buffer.length < header) return -1;
      var value =
        size === 1
          ? buffer[offset]
          : size === 2
            ? bytes.getUint16(buffer, offset, little)
            : size === 3
              ? bytes.getUint24(buffer, offset, little)
              : bytes.getUint32(buffer, offset, little);
      var total = settings.inclusive ? value + adjust : header + value + adjust;
      if (total < header) throw NetError('protocol', 'a length field of ' + value + ' is shorter than the header');
      return total;
    },
    {
      maxLength: settings.maxLength,
      output: settings.payload
        ? function (message) {
            return message.subarray(header);
          }
        : null,
    }
  );
}

/**
 * Messages whose length is a varint after `offset` bytes, counting the bytes
 * after the varint: the MQTT fixed header is `{ offset: 1, maxBytes: 4 }`.
 * push() returns whole messages; with `payload`, the bytes after the varint.
 */
function varintPrefixed(options) {
  var settings = options || {};
  var offset = settings.offset || 0;
  var maxBytes = settings.maxBytes || 4;
  return new Splitter(
    function (buffer) {
      if (buffer.length <= offset) return -1;
      var varint = bytes.decodeVarint(buffer, offset, maxBytes);
      if (!varint) return -1;
      return offset + varint.length + varint.value;
    },
    {
      maxLength: settings.maxLength,
      output: settings.payload
        ? function (message) {
            var header = bytes.decodeVarint(message, offset, maxBytes);
            return message.subarray(offset + header.length);
          }
        : null,
    }
  );
}

/** A reader with your own `measure(buffer)` (see Splitter). */
function custom(measure, options) {
  return new Splitter(measure, options);
}

module.exports = {
  Splitter: Splitter,
  delimited: delimited,
  lines: lines,
  lengthPrefixed: lengthPrefixed,
  varintPrefixed: varintPrefixed,
  custom: custom,
};
