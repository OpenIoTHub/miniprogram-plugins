// CoIoT of the first generation: CoAP (RFC 7252) over UDP 5683 with JSON
// payloads. The devices multicast their status to 224.0.1.187 and answer a
// GET of /cit/s (status) and /cit/d (description) to whoever asked.
//
// A mini program has one UDP socket on the gateway through the link's
// `datagram` channel. That socket does not join the multicast group, so this
// module asks: it sends GET /cit/s to the device's own address and takes the
// answer, and passes on any periodic message that reaches the socket anyway.

'use strict';

var bytes = require('../../bytes/bytes.js');
var common = require('./common.js');

var PORT = 5683;
var MULTICAST = '224.0.1.187';
/** Code 0.30: the periodic status a device sends on its own. */
var CODE_PERIODIC = 30;
/** Code 2.05 Content: the answer to a GET. */
var CODE_CONTENT = 69;
var OPTION_URI_PATH = 11;
/** The option that names the device: `<type>#<mac or id>#<protocol revision>`. */
var OPTION_DEVICE = 3332;

var nextMessageId = Math.floor(Math.random() * 0xffff);

/** An option delta or length in the 4 bits of the header and the extended bytes that follow. */
function optionNibble(value) {
  if (value < 13) return { nibble: value, extra: [] };
  if (value < 269) return { nibble: 13, extra: [value - 13] };
  var rest = value - 269;
  return { nibble: 14, extra: [rest >> 8, rest & 0xff] };
}

/**
 * A non-confirmable CoAP GET of /cit/<path> (`s` or `d`), with the empty
 * payload the devices expect after the payload marker.
 */
function encodeRequest(path, messageId) {
  var id = messageId === undefined ? (nextMessageId = (nextMessageId + 1) & 0xffff) : messageId & 0xffff;
  var out = [0x50, 0x01, id >> 8, id & 0xff];
  var segments = ['cit', String(path)];
  var previous = 0;
  for (var i = 0; i < segments.length; i++) {
    var value = bytes.fromText(segments[i]);
    var delta = optionNibble(OPTION_URI_PATH - previous);
    var length = optionNibble(value.length);
    previous = OPTION_URI_PATH;
    out.push((delta.nibble << 4) | length.nibble);
    out.push.apply(out, delta.extra);
    out.push.apply(out, length.extra);
    for (var j = 0; j < value.length; j++) out.push(value[j]);
  }
  out.push(0xff, 0x00);
  return new Uint8Array(out);
}

function extended(nibble, data, offset) {
  if (nibble < 13) return { value: nibble, offset: offset };
  if (nibble === 13) {
    if (offset >= data.length) throw common.ShellyError('protocol', 'a CoAP option ends early');
    return { value: data[offset] + 13, offset: offset + 1 };
  }
  if (nibble === 14) {
    if (offset + 1 >= data.length) throw common.ShellyError('protocol', 'a CoAP option ends early');
    return { value: ((data[offset] << 8) | data[offset + 1]) + 269, offset: offset + 2 };
  }
  throw common.ShellyError('protocol', 'a CoAP option has a reserved length');
}

/**
 * A CoIoT message: `{ type ('periodic' or 'reply'), code, messageId,
 * options: { number: Uint8Array }, device: { type, id, revision } | null,
 * payload }`. Throws `protocol` for anything else (other codes, no JSON).
 */
function decode(data) {
  var message = bytes.of(data);
  if (message.length < 4) throw common.ShellyError('protocol', 'a CoAP message has at least 4 bytes');
  var tokenLength = message[0] & 0x0f;
  var code = message[1];
  if (code !== CODE_PERIODIC && code !== CODE_CONTENT) {
    throw common.ShellyError('protocol', 'not a CoIoT status or description (code ' + code + ')');
  }
  var offset = 4 + tokenLength;
  var options = {};
  var number = 0;
  var payload = null;
  while (offset < message.length) {
    if (message[offset] === 0xff) {
      payload = message.subarray(offset + 1);
      break;
    }
    var head = message[offset];
    var delta = extended(head >> 4, message, offset + 1);
    var length = extended(head & 0x0f, message, delta.offset);
    number += delta.value;
    if (length.offset + length.value > message.length) throw common.ShellyError('protocol', 'a CoAP option is cut off');
    options[number] = message.subarray(length.offset, length.offset + length.value);
    offset = length.offset + length.value;
  }
  if (!payload || payload.length === 0) throw common.ShellyError('protocol', 'a CoIoT message without a payload');
  var text = bytes.toText(payload);
  var json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw common.ShellyError('protocol', 'a CoIoT payload that is not JSON');
  }
  var device = null;
  if (options[OPTION_DEVICE]) {
    var parts = (bytes.toText(options[OPTION_DEVICE]) || '').split('#');
    if (parts.length >= 2) device = { type: parts[0], id: parts[1], revision: parts[2] || '' };
  }
  return {
    type: code === CODE_PERIODIC ? 'periodic' : 'reply',
    code: code,
    messageId: (message[2] << 8) | message[3],
    options: options,
    device: device,
    payload: json,
  };
}

/** `{ <sensor id>: value }` of a status payload (`{"G": [[channel, id, value], …]}`), or null. */
function statusValues(payload) {
  if (!payload || !Array.isArray(payload.G)) return null;
  var values = {};
  for (var i = 0; i < payload.G.length; i++) {
    var entry = payload.G[i];
    if (Array.isArray(entry) && entry.length >= 3) values[entry[1]] = entry[2];
  }
  return values;
}

/**
 * CoIoT on one datagram channel of the link (`link.datagram()`), shared by
 * every first-generation device of the mini program. Messages are given to
 * the subscriber of the device's address, or of the last six hex digits of
 * its MAC address (what the device option carries).
 */
function Channel(datagram) {
  var self = this;
  this.datagram = datagram;
  this.subscribers = {};
  this.closed = false;
  datagram.onMessage(function (event) {
    var message;
    try {
      message = decode(event.data);
    } catch (error) {
      return;
    }
    message.host = event.host;
    message.port = event.port;
    var key = message.device ? common.macKey(message.device.id).slice(-6) : '';
    var listener = (key && self.subscribers['id:' + key]) || self.subscribers['ip:' + event.host];
    if (listener) listener(message);
  });
  datagram.onClose(function () {
    self.closed = true;
  });
}

/** Sends GET /cit/<path> to the device at `host` (an IPv4 address). */
Channel.prototype.request = function (host, path) {
  if (this.closed) return false;
  this.datagram.send(host, PORT, encodeRequest(path || 's'));
  return true;
};

/** Calls `listener(message)` for the device at `host` or with MAC `mac`; returns the function that stops it. */
Channel.prototype.subscribe = function (host, mac, listener) {
  var self = this;
  var keys = [];
  if (host) keys.push('ip:' + host);
  var id = common.macKey(mac).slice(-6);
  if (id) keys.push('id:' + id);
  for (var i = 0; i < keys.length; i++) this.subscribers[keys[i]] = listener;
  return function () {
    for (var j = 0; j < keys.length; j++) {
      if (self.subscribers[keys[j]] === listener) delete self.subscribers[keys[j]];
    }
  };
};

Channel.prototype.close = function () {
  this.closed = true;
  this.datagram.close();
};

/**
 * Opens CoIoT through the link: resolves with a Channel, or with null when
 * the link has no `datagram` (an older app, not declared, or a gateway
 * without it). The devices still work over HTTP then, only slower.
 */
function open(link) {
  if (!link || !link.available || typeof link.has !== 'function' || !link.has('datagram')) return Promise.resolve(null);
  return link.datagram().then(
    function (datagram) {
      return new Channel(datagram);
    },
    function () {
      return null;
    }
  );
}

module.exports = {
  PORT: PORT,
  MULTICAST: MULTICAST,
  CODE_PERIODIC: CODE_PERIODIC,
  CODE_CONTENT: CODE_CONTENT,
  OPTION_DEVICE: OPTION_DEVICE,
  encodeRequest: encodeRequest,
  decode: decode,
  statusValues: statusValues,
  Channel: Channel,
  open: open,
};
