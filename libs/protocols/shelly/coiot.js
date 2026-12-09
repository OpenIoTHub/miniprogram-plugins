// CoIoT of the first generation: CoAP (RFC 7252) over UDP 5683 with JSON
// payloads. The devices multicast their status to 224.0.1.187 and answer a
// GET of /cit/s (status) and /cit/d (description) to whoever asked.
//
// Two channels of the link serve it. `datagram({ listen })` joins the group
// on the gateway (or the phone) and hears every announcement, at once when
// something changes and about every 15 seconds otherwise; where that is not
// possible (no capability `multicast`, an iPhone on its own network, an app
// older than it) the plain `datagram` socket asks instead: it sends GET
// /cit/s to the device's own address and takes the answer.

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
 * Where the JSON value that starts at `start` ends (one past its last byte),
 * or -1 when it does not end. Only braces, brackets and strings are
 * followed: bytes of multi-byte UTF-8 characters never look like them.
 */
function jsonEnd(data, start) {
  var i = start;
  while (i < data.length && (data[i] === 0x20 || data[i] === 0x0a || data[i] === 0x0d || data[i] === 0x09)) i++;
  if (i >= data.length || (data[i] !== 0x7b && data[i] !== 0x5b)) return -1;
  var depth = 0;
  var inString = false;
  for (; i < data.length; i++) {
    var c = data[i];
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) {
      inString = true;
    } else if (c === 0x7b || c === 0x5b) {
      depth++;
    } else if (c === 0x7d || c === 0x5d) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** One message from `start`: `{ message, end }`; `end` is where the next one would start. */
function decodeAt(data, start) {
  var message = data;
  if (message.length - start < 4) throw common.ShellyError('protocol', 'a CoAP message has at least 4 bytes');
  var tokenLength = message[start] & 0x0f;
  var code = message[start + 1];
  if ((message[start] & 0xc0) !== 0x40) throw common.ShellyError('protocol', 'not CoAP version 1');
  if (code !== CODE_PERIODIC && code !== CODE_CONTENT) {
    throw common.ShellyError('protocol', 'not a CoIoT status or description (code ' + code + ')');
  }
  var offset = start + 4 + tokenLength;
  var options = {};
  var number = 0;
  var payloadStart = -1;
  while (offset < message.length) {
    if (message[offset] === 0xff) {
      payloadStart = offset + 1;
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
  if (payloadStart < 0 || payloadStart >= message.length) throw common.ShellyError('protocol', 'a CoIoT message without a payload');
  // A datagram carries one message, so its payload runs to the end. Through
  // the server datagrams that arrived together can come as one block: the
  // JSON value then ends before the block does and the next message follows.
  var end = jsonEnd(message, payloadStart);
  if (end < 0) end = message.length;
  var text = bytes.toText(message.subarray(payloadStart, end));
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
    message: {
      type: code === CODE_PERIODIC ? 'periodic' : 'reply',
      code: code,
      messageId: (message[start + 2] << 8) | message[start + 3],
      options: options,
      device: device,
      payload: json,
    },
    end: end,
  };
}

/**
 * A CoIoT message: `{ type ('periodic' or 'reply'), code, messageId,
 * options: { number: Uint8Array }, device: { type, id, revision } | null,
 * payload }`. Throws `protocol` for anything else (other codes, no JSON).
 * Bytes after the message's JSON payload are ignored (see decodeAll).
 */
function decode(data) {
  return decodeAt(bytes.of(data), 0).message;
}

/**
 * Every CoIoT message of a block that may hold several back to back (what
 * the server can make of datagrams that arrived together). What cannot be
 * read ends the list: the rest is dropped.
 */
function decodeAll(data) {
  var block = bytes.of(data);
  var list = [];
  var offset = 0;
  while (block.length - offset >= 4) {
    var next;
    try {
      next = decodeAt(block, offset);
    } catch (error) {
      break;
    }
    list.push(next.message);
    if (next.end <= offset) break;
    offset = next.end;
  }
  return list;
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
 * The sensors of a description payload (`/cit/d`, `{"blk": [{I, D}], "sen":
 * [{I, T, D, U?, L}]}`): `{ <sensor id>: { block, channel, name, type, unit } }`,
 * where `block` is the block's kind (`relay`, `roller`, `light`, `emeter`,
 * `input`, `sensor`, `device`) and `channel` its number. Null when it is not
 * a description.
 */
function describe(payload) {
  if (!payload || !Array.isArray(payload.blk) || !Array.isArray(payload.sen)) return null;
  var blocks = {};
  for (var i = 0; i < payload.blk.length; i++) {
    var blk = payload.blk[i];
    if (!blk || blk.I === undefined) continue;
    var parts = String(blk.D || '').split('_');
    var channel = parts.length > 1 ? parseInt(parts[parts.length - 1], 10) : 0;
    blocks[blk.I] = { block: parts[0], channel: isFinite(channel) ? channel : 0 };
  }
  var sensors = {};
  for (var j = 0; j < payload.sen.length; j++) {
    var sen = payload.sen[j];
    if (!sen || sen.I === undefined) continue;
    var links = Array.isArray(sen.L) ? sen.L : [sen.L];
    var owner = blocks[links[0]];
    if (!owner) continue;
    sensors[sen.I] = { block: owner.block, channel: owner.channel, name: String(sen.D || ''), type: String(sen.T || ''), unit: sen.U || '' };
  }
  return sensors;
}

function setIn(patch, list, index, key, value) {
  if (!patch[list]) patch[list] = [];
  while (patch[list].length <= index) patch[list].push(undefined);
  if (!patch[list][index]) patch[list][index] = {};
  patch[list][index][key] = value;
}

function setOn(patch, member, key, value) {
  if (!common.isObject(patch[member])) patch[member] = {};
  patch[member][key] = value;
}

function number(value) {
  return typeof value === 'number' && isFinite(value) ? value : null;
}

/** /status members of the quantities CoIoT carries for a block, after the names of aioshelly's sensor descriptions. */
var TO_STATUS = {
  relay: {
    output: function (p, c, v) { setIn(p, 'relays', c, 'ison', v === 1 || v === true); },
    power: function (p, c, v) { setIn(p, 'meters', c, 'power', number(v)); },
    energy: function (p, c, v) { setIn(p, 'meters', c, 'total', number(v)); },
    input: function (p, c, v) { setIn(p, 'inputs', c, 'input', v === 1 || v === true ? 1 : 0); },
  },
  roller: {
    roller: function (p, c, v) { if (v === 'open' || v === 'close' || v === 'stop') setIn(p, 'rollers', c, 'state', v); },
    rollerPos: function (p, c, v) { if (number(v) !== null) setIn(p, 'rollers', c, 'current_pos', v); },
    rollerPower: function (p, c, v) { setIn(p, 'meters', c, 'power', number(v)); },
    rollerEnergy: function (p, c, v) { setIn(p, 'meters', c, 'total', number(v)); },
  },
  light: {
    output: function (p, c, v) { setIn(p, 'lights', c, 'ison', v === 1 || v === true); },
    brightness: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'brightness', v); },
    gain: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'gain', v); },
    red: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'red', v); },
    green: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'green', v); },
    blue: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'blue', v); },
    white: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'white', v); },
    colorTemp: function (p, c, v) { if (number(v) !== null) setIn(p, 'lights', c, 'temp', v); },
    mode: function (p, c, v) { if (v === 'color' || v === 'white') setIn(p, 'lights', c, 'mode', v); },
    power: function (p, c, v) { setIn(p, 'meters', c, 'power', number(v)); },
    energy: function (p, c, v) { setIn(p, 'meters', c, 'total', number(v)); },
  },
  emeter: {
    power: function (p, c, v) { setIn(p, 'emeters', c, 'power', number(v)); },
    voltage: function (p, c, v) { setIn(p, 'emeters', c, 'voltage', number(v)); },
    current: function (p, c, v) { setIn(p, 'emeters', c, 'current', number(v)); },
    powerFactor: function (p, c, v) { setIn(p, 'emeters', c, 'pf', number(v)); },
    energy: function (p, c, v) { setIn(p, 'emeters', c, 'total', number(v)); },
    energyReturned: function (p, c, v) { setIn(p, 'emeters', c, 'total_returned', number(v)); },
  },
  input: {
    input: function (p, c, v) { setIn(p, 'inputs', c, 'input', v === 1 || v === true ? 1 : 0); },
  },
  sensor: {
    temp: function (p, c, v, unit) { if (unit !== 'F' && number(v) !== null) setOn(p, 'tmp', 'tC', v); },
    humidity: function (p, c, v) { if (number(v) !== null) setOn(p, 'hum', 'value', v); },
    luminosity: function (p, c, v) { if (number(v) !== null) setOn(p, 'lux', 'value', v); },
    dwIsOpened: function (p, c, v) { if (v === 0 || v === 1) setOn(p, 'sensor', 'state', v === 1 ? 'open' : 'close'); },
    motion: function (p, c, v) { if (v === 0 || v === 1) setOn(p, 'sensor', 'motion', v === 1); },
    flood: function (p, c, v) { if (v === 0 || v === 1) p.flood = v === 1; },
    smoke: function (p, c, v) { if (v === 0 || v === 1) p.smoke = v === 1; },
  },
  device: {
    battery: function (p, c, v) { if (number(v) !== null) setOn(p, 'bat', 'value', v); },
    deviceTemp: function (p, c, v, unit) { if (unit !== 'F' && number(v) !== null) p.temperature = v; },
  },
};

/**
 * What a status (`statusValues`) says, as members of /status for
 * `common.merge`: `{ relays: [ , { ison }], tmp: { tC }, … }`. Quantities
 * without a counterpart are left out; `{}` when nothing is known.
 */
function toStatus(sensors, values) {
  var patch = {};
  if (!sensors || !values) return patch;
  var ids = Object.keys(values);
  for (var i = 0; i < ids.length; i++) {
    var sensor = sensors[ids[i]];
    if (!sensor) continue;
    var kind = TO_STATUS[sensor.block];
    var set = kind && Object.prototype.hasOwnProperty.call(kind, sensor.name) ? kind[sensor.name] : null;
    if (set) set(patch, sensor.channel, values[ids[i]], sensor.unit);
  }
  return patch;
}

/**
 * Merges `patch` of toStatus into `status`, list entries by index, members
 * that /status has only. Returns whether anything changed.
 */
function applyStatus(status, patch) {
  var changed = false;
  var keys = Object.keys(patch);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var value = patch[key];
    if (Array.isArray(value)) {
      if (!Array.isArray(status[key])) continue;
      for (var j = 0; j < value.length; j++) {
        if (!value[j] || !common.isObject(status[key][j])) continue;
        changed = mergeChanged(status[key][j], value[j]) || changed;
      }
    } else if (common.isObject(value)) {
      if (!common.isObject(status[key])) continue;
      changed = mergeChanged(status[key], value) || changed;
    } else if (value !== null && value !== undefined && key in status && status[key] !== value) {
      status[key] = value;
      changed = true;
    }
  }
  return changed;
}

function mergeChanged(target, values) {
  var changed = false;
  var keys = Object.keys(values);
  for (var i = 0; i < keys.length; i++) {
    if (values[keys[i]] === null) continue;
    if (target[keys[i]] !== values[keys[i]]) {
      target[keys[i]] = values[keys[i]];
      changed = true;
    }
  }
  return changed;
}

/**
 * CoIoT through the link, shared by every first-generation device of the
 * mini program: `datagram` (`link.datagram()`) to ask devices, `multicast`
 * (`link.datagram({ listen: '224.0.1.187:5683' })`) to hear what they
 * announce; either may be null. Messages go to the subscriber of the last
 * six hex digits of the device's MAC address (what the device option
 * carries), else to the subscriber of the sender's address. Through a
 * gateway a multicast message has no sender (`0.0.0.0`), so only the device
 * option tells whose it is.
 */
function Channel(datagram, multicast) {
  var self = this;
  this.datagram = datagram || null;
  this.multicast = multicast || null;
  this.subscribers = {};
  this.closed = false;
  this.multicastOpen = !!this.multicast;
  function receive(via) {
    return function (event) {
      var messages = decodeAll(event.data);
      for (var i = 0; i < messages.length; i++) {
        var message = messages[i];
        message.host = event.host;
        message.port = event.port;
        message.via = via;
        var key = message.device ? common.macKey(message.device.id).slice(-6) : '';
        var listener = (key && self.subscribers['id:' + key]) ||
          (event.host && event.host !== '0.0.0.0' ? self.subscribers['ip:' + event.host] : null);
        if (listener) listener(message);
      }
    };
  }
  if (this.datagram) {
    this.datagram.onMessage(receive('datagram'));
    this.datagram.onClose(function () {
      self.datagram = null;
    });
  }
  if (this.multicast) {
    this.multicast.onMessage(receive('multicast'));
    this.multicast.onClose(function () {
      self.multicast = null;
      self.multicastOpen = false;
    });
  }
}

/** Sends GET /cit/<path> to the device at `host` (an IPv4 address); false without a datagram channel. */
Channel.prototype.request = function (host, path) {
  if (this.closed || !this.datagram) return false;
  this.datagram.send(host, PORT, encodeRequest(path || 's'));
  return true;
};

/** Whether the multicast group is being listened to. */
Channel.prototype.listening = function () {
  return !this.closed && this.multicastOpen;
};

/** Calls `listener(message)` for the device at `host` or with MAC `mac`; returns the function that stops it. */
Channel.prototype.subscribe = function (host, mac, listener) {
  var self = this;
  var keys = [];
  if (host && host !== '0.0.0.0') keys.push('ip:' + host);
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
  this.multicastOpen = false;
  if (this.datagram) this.datagram.close();
  if (this.multicast) this.multicast.close();
  this.datagram = null;
  this.multicast = null;
};

/**
 * Listens to the CoIoT group through the link: resolves with the channel of
 * `link.datagram({ listen })`, or with null when that is not possible: the
 * capability list has no `multicast` (an iPhone on its own network, a
 * gateway without it), the app is older than multicast listening
 * (`unsupported`), or the group cannot be joined (`gateway`).
 */
function listen(link) {
  if (!link || !link.available || typeof link.has !== 'function' || !link.has('datagram')) return Promise.resolve(null);
  return link
    .info()
    .then(function (info) {
      var capabilities = (info && info.capabilities) || [];
      var multicast = capabilities.some(function (capability) {
        return capability && capability.id === 'multicast';
      });
      if (!multicast) return null;
      return link.datagram({ listen: MULTICAST + ':' + PORT });
    })
    .then(
      function (channel) {
        return channel || null;
      },
      function () {
        return null;
      }
    );
}

/**
 * Opens CoIoT through the link: resolves with a Channel that asks devices
 * (the link's `datagram`) and hears the group (listen) as far as each is
 * possible, or with null when neither is. The devices still work over HTTP
 * then, only slower. `options.ask: false` opens no socket for asking (no
 * device address is known), `options.listen: false` does not listen.
 */
function open(link, options) {
  if (!link || !link.available || typeof link.has !== 'function' || !link.has('datagram')) return Promise.resolve(null);
  var ask = !options || options.ask !== false;
  var hear = !options || options.listen !== false;
  var asking = !ask ? Promise.resolve(null) : link.datagram().then(
    function (datagram) {
      return datagram;
    },
    function () {
      return null;
    }
  );
  return Promise.all([asking, hear ? listen(link) : null]).then(function (both) {
    if (!both[0] && !both[1]) return null;
    return new Channel(both[0], both[1]);
  });
}

module.exports = {
  PORT: PORT,
  MULTICAST: MULTICAST,
  CODE_PERIODIC: CODE_PERIODIC,
  CODE_CONTENT: CODE_CONTENT,
  OPTION_DEVICE: OPTION_DEVICE,
  encodeRequest: encodeRequest,
  decode: decode,
  decodeAll: decodeAll,
  statusValues: statusValues,
  describe: describe,
  toStatus: toStatus,
  applyStatus: applyStatus,
  Channel: Channel,
  listen: listen,
  open: open,
};
