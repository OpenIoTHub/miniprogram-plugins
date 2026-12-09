// An MQTT 3.1.1 client: CONNECT with a user name and password, a will and a
// keepalive, SUBSCRIBE and UNSUBSCRIBE, PUBLISH with QoS 0 and 1 both ways
// (QoS 2 is answered when a broker sends it), retained messages, and
// reconnects that subscribe again and resend unacknowledged QoS 1 messages.
// It runs on any stream of transport.js. API: README.md.

'use strict';

var bytes = require('../../bytes/bytes.js');
var packets = require('./packet.js');
var topics = require('./topic.js');
var transport = require('./transport.js');
var MqttError = require('./errors.js').MqttError;

var EVENTS = ['state', 'connect', 'close', 'reconnect', 'message', 'error', 'end'];
/** Errors after which trying again cannot help. */
var PERMANENT = ['bad_request', 'unsupported', 'forbidden', 'tls_certificate'];
/** CONNACK return codes after which trying again cannot help (3 is "server unavailable"). */
var PERMANENT_REFUSALS = [1, 2, 4, 5];
var SUBSCRIBE_BATCH = 64;

/** A received message. */
function Message(packet) {
  this.topic = packet.topic;
  this.payload = packet.payload;
  this.qos = packet.qos;
  this.retain = packet.retain;
  this.dup = packet.dup;
}

/** The payload as text (UTF-8; invalid bytes become U+FFFD). */
Message.prototype.text = function () {
  return bytes.decodeText(this.payload);
};

/** The payload as JSON, or undefined when it is not JSON. */
Message.prototype.json = function () {
  try {
    return JSON.parse(this.text());
  } catch (error) {
    return undefined;
  }
};

function randomClientId() {
  return 'oih-' + bytes.toHex(bytes.random(6));
}

function reconnectSettings(value) {
  if (value === false) return null;
  var settings = value && typeof value === 'object' ? value : {};
  var min = settings.min > 0 ? settings.min : 1000;
  var max = settings.max > 0 ? settings.max : 30000;
  return { min: min, max: Math.max(min, max) };
}

/**
 * A client of one broker. `link` is the object of sdk/link.js or null.
 * `options` (README.md): host, port, transport, path, protocols, headers,
 * tls, route, clientId, username, password, keepalive, cleanSession, will,
 * protocolVersion, reconnect, connectTimeout, maxPacket, queueLimit. Call
 * `start()`; `connect(link, options)` does both.
 */
function Client(link, options) {
  var settings = options || {};
  if (typeof settings.host !== 'string' || settings.host === '') throw MqttError('bad_request', 'host is a name or an address');
  if (settings.will) {
    if (!topics.isTopic(settings.will.topic)) throw MqttError('bad_request', 'the will has a topic without wildcards');
    if (settings.will.qos !== undefined && [0, 1, 2].indexOf(settings.will.qos) < 0) {
      throw MqttError('bad_request', 'the will has qos 0, 1 or 2');
    }
  }
  this.link = link || null;
  this.options = settings;
  this.clientId = settings.clientId === undefined || settings.clientId === null ? randomClientId() : String(settings.clientId);
  this.keepalive = settings.keepalive === undefined ? 60 : settings.keepalive;
  this.reconnect = reconnectSettings(settings.reconnect);
  this.connectTimeout = settings.connectTimeout > 0 ? settings.connectTimeout : 10000;
  this.queueLimit = settings.queueLimit >= 0 ? settings.queueLimit : 100;
  this.state = 'idle';
  this.connected = false;
  this.sessionPresent = false;
  this.error = null;
  this.pendingError = null;
  this.stream = null;
  this.reader = null;
  this.listeners = {};
  for (var i = 0; i < EVENTS.length; i++) this.listeners[EVENTS[i]] = [];
  this.wanted = {};
  this.watchers = {};
  this.outgoing = {};
  this.order = [];
  this.queue = [];
  this.incoming = {};
  this.nextId = 1;
  this.attempt = 0;
  this.lastWrite = 0;
  this.lastRead = 0;
  this.pingOutstanding = false;
  this.timers = { ping: null, connack: null, retry: null };
  // Packets are checked here so that a wrong option fails at once, not on every reconnect.
  packets.encode(this.connectPacket());
}

Client.prototype.connectPacket = function () {
  var o = this.options;
  return {
    type: 'connect',
    protocolVersion: o.protocolVersion,
    clientId: this.clientId,
    cleanSession: o.cleanSession !== false,
    keepalive: this.keepalive,
    username: o.username,
    password: o.password,
    will: o.will || null,
  };
};

/** `listener` for an event (state, connect, close, reconnect, message, error, end); returns the function that removes it. */
Client.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw MqttError('bad_request', 'a client has the events ' + EVENTS.join(', '));
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Client.prototype.emit = function (name, value, extra) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value, extra);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Client.prototype.setState = function (state) {
  if (this.state === state) return;
  var previous = this.state;
  this.state = state;
  this.emit('state', { state: state, previous: previous, error: this.error });
};

/** Opens the connection (once; reconnects follow by themselves). */
Client.prototype.start = function () {
  if (this.state !== 'idle') return this;
  this.open();
  return this;
};

Client.prototype.open = function () {
  var self = this;
  this.clearTimer('retry');
  this.setState('connecting');
  this.reader = new packets.Reader({ maxPacket: this.options.maxPacket });
  var stream = transport.open(this.link, {
    transport: this.options.transport,
    host: this.options.host,
    port: this.options.port,
    route: this.options.route,
    timeout: this.connectTimeout,
    tls: this.options.tls,
    path: this.options.path,
    protocols: this.options.protocols,
    headers: this.options.headers,
    maxPacket: this.options.maxPacket,
  });
  this.stream = stream;
  stream.on('connect', function () {
    if (self.stream !== stream) return;
    self.lastRead = Date.now();
    self.write(self.connectPacket());
    self.timers.connack = setTimeout(function () {
      self.drop(stream, MqttError('timeout', 'the broker did not answer CONNECT within ' + self.connectTimeout + ' ms'));
    }, self.connectTimeout);
  });
  stream.on('data', function (chunk) {
    if (self.stream !== stream) return;
    self.lastRead = Date.now();
    var list;
    try {
      list = self.reader.push(chunk);
    } catch (error) {
      self.drop(stream, error.code ? error : MqttError('protocol', error.message));
      return;
    }
    for (var i = 0; i < list.length && self.stream === stream; i++) {
      try {
        self.receive(list[i]);
      } catch (error) {
        self.drop(stream, error.code ? error : MqttError('protocol', error.message));
      }
    }
  });
  stream.on('close', function (info) {
    if (self.stream !== stream) return;
    self.dropped(info && info.error ? info.error : null);
  });
};

Client.prototype.clearTimer = function (name) {
  if (this.timers[name] === null) return;
  if (name === 'ping') clearInterval(this.timers[name]);
  else clearTimeout(this.timers[name]);
  this.timers[name] = null;
};

Client.prototype.write = function (packet) {
  if (!this.stream || this.stream.state === 'closed') return false;
  this.stream.write(packets.encode(packet));
  this.lastWrite = Date.now();
  return true;
};

/** Closes the current stream with `error`; dropped() follows from its close event. */
Client.prototype.drop = function (stream, error) {
  if (this.stream !== stream) return;
  if (stream.state === 'closed') {
    this.dropped(error);
    return;
  }
  this.pendingError = error;
  stream.finish ? stream.finish(error) : stream.close();
};

Client.prototype.dropped = function (error) {
  var reason = error || this.pendingError || null;
  this.pendingError = null;
  this.stream = null;
  this.reader = null;
  this.clearTimer('ping');
  this.clearTimer('connack');
  this.pingOutstanding = false;
  this.connected = false;
  this.error = reason;
  this.emit('close', { error: reason });
  if (this.state === 'closed' || this.state === 'ending') {
    this.finish(null);
    return;
  }
  var permanent = reason && (PERMANENT.indexOf(reason.code) >= 0 || reason.permanent === true);
  if (permanent || !this.reconnect) {
    this.finish(reason);
    return;
  }
  var delay = Math.min(this.reconnect.max, this.reconnect.min * Math.pow(2, this.attempt));
  delay = Math.round(delay * (1 + Math.random() * 0.25));
  this.attempt++;
  var self = this;
  this.setState('waiting');
  this.emit('reconnect', { attempt: this.attempt, delay: delay, error: reason });
  this.timers.retry = setTimeout(function () {
    self.timers.retry = null;
    if (self.state === 'waiting') self.open();
  }, delay);
};

/** Ends the client for good: rejects what waits and emits `end`. */
Client.prototype.finish = function (error) {
  if (this.state === 'closed') return;
  this.clearTimer('retry');
  this.clearTimer('ping');
  this.clearTimer('connack');
  this.error = error || null;
  var failure = error || MqttError('closed', 'the MQTT client was closed');
  var waiting = this.order.slice();
  var queued = this.queue;
  this.outgoing = {};
  this.order = [];
  this.queue = [];
  for (var i = 0; i < waiting.length; i++) waiting[i].reject(failure);
  for (var j = 0; j < queued.length; j++) queued[j].reject(failure);
  this.setState('closed');
  this.emit('end', { error: this.error });
};

Client.prototype.receive = function (packet) {
  if (!this.connected) {
    if (packet.type !== 'connack') throw MqttError('protocol', 'the broker sent ' + packet.type.toUpperCase() + ' before CONNACK');
    this.accepted(packet);
    return;
  }
  var entry;
  switch (packet.type) {
    case 'publish':
      this.delivered(packet);
      break;
    case 'pubrel':
      delete this.incoming[packet.packetId];
      this.write({ type: 'pubcomp', packetId: packet.packetId });
      break;
    case 'puback':
      entry = this.outgoing[packet.packetId];
      if (entry && entry.kind === 'publish') {
        this.settle(packet.packetId);
        entry.resolve({ packetId: packet.packetId });
      }
      break;
    case 'suback':
      entry = this.outgoing[packet.packetId];
      if (entry && entry.kind === 'subscribe') {
        this.settle(packet.packetId);
        this.subscribed(entry, packet.granted);
      }
      break;
    case 'unsuback':
      entry = this.outgoing[packet.packetId];
      if (entry && entry.kind === 'unsubscribe') {
        this.settle(packet.packetId);
        entry.resolve();
      }
      break;
    case 'pingresp':
      this.pingOutstanding = false;
      break;
    case 'pubrec':
    case 'pubcomp':
      // This client does not publish with QoS 2.
      break;
    default:
      throw MqttError('protocol', 'the broker sent ' + packet.type.toUpperCase());
  }
};

Client.prototype.accepted = function (packet) {
  this.clearTimer('connack');
  if (packet.returnCode !== 0) {
    var reason = packets.CONNACK_REASONS[packet.returnCode] || 'return code ' + packet.returnCode;
    var code = packet.returnCode === 4 || packet.returnCode === 5 ? 'forbidden' : packet.returnCode === 3 ? 'unavailable' : 'refused';
    var error = MqttError(code, 'the broker refused the connection: ' + reason, {
      returnCode: packet.returnCode,
      permanent: PERMANENT_REFUSALS.indexOf(packet.returnCode) >= 0,
    });
    this.emit('error', error);
    this.drop(this.stream, error);
    return;
  }
  this.connected = true;
  this.sessionPresent = packet.sessionPresent;
  this.attempt = 0;
  this.error = null;
  this.startPing();
  this.resume(packet.sessionPresent);
  this.setState('connected');
  this.emit('connect', { sessionPresent: packet.sessionPresent });
};

Client.prototype.startPing = function () {
  if (!(this.keepalive > 0)) return;
  var self = this;
  var tick = Math.max(500, (this.keepalive * 1000) / 2);
  this.timers.ping = setInterval(function () {
    if (!self.connected || !self.stream) return;
    if (self.pingOutstanding) {
      self.drop(self.stream, MqttError('timeout', 'the broker did not answer PINGREQ'));
      return;
    }
    var now = Date.now();
    if (now - self.lastWrite >= tick || now - self.lastRead >= self.keepalive * 1000) {
      self.pingOutstanding = true;
      self.write({ type: 'pingreq' });
    }
  }, tick);
};

/**
 * After CONNACK: subscribe again (a new session has none), resend what was
 * not acknowledged (QoS 1 messages with DUP, SUBSCRIBE, UNSUBSCRIBE), then
 * send what was queued while offline.
 */
Client.prototype.resume = function (sessionPresent) {
  var order = this.order.slice();
  if (!sessionPresent) {
    var pending = {};
    for (var p = 0; p < this.order.length; p++) {
      if (this.order[p].kind !== 'subscribe') continue;
      var list = this.order[p].packet.subscriptions;
      for (var q = 0; q < list.length; q++) pending[list[q].topic] = true;
    }
    var again = [];
    var filters = Object.keys(this.wanted);
    for (var f = 0; f < filters.length; f++) {
      if (!pending[filters[f]]) again.push({ topic: filters[f], qos: this.wanted[filters[f]] });
    }
    for (var b = 0; b < again.length; b += SUBSCRIBE_BATCH) {
      this.request('subscribe', { subscriptions: again.slice(b, b + SUBSCRIBE_BATCH) }, function () {}, function () {});
    }
    this.incoming = {};
  }
  for (var i = 0; i < order.length; i++) {
    var entry = order[i];
    if (entry.sent && entry.kind === 'publish') entry.packet.dup = true;
    entry.sent = true;
    this.write(entry.packet);
  }
  var queued = this.queue;
  this.queue = [];
  for (var j = 0; j < queued.length; j++) this.send(queued[j]);
};

Client.prototype.packetId = function () {
  for (var tries = 0; tries < 65535; tries++) {
    var id = this.nextId;
    this.nextId = id === 65535 ? 1 : id + 1;
    if (!Object.prototype.hasOwnProperty.call(this.outgoing, id)) return id;
  }
  throw MqttError('too_large', 'all 65535 packet identifiers wait for an answer');
};

/** Tracks a packet that waits for an acknowledgement; sends it when connected. */
Client.prototype.request = function (kind, fields, resolve, reject) {
  var packet = fields;
  packet.type = kind;
  packet.packetId = this.packetId();
  var entry = { kind: kind, packet: packet, resolve: resolve, reject: reject, sent: false };
  this.outgoing[packet.packetId] = entry;
  this.order.push(entry);
  if (this.connected) {
    entry.sent = true;
    this.write(packet);
  }
  return entry;
};

Client.prototype.settle = function (packetId) {
  var entry = this.outgoing[packetId];
  delete this.outgoing[packetId];
  var index = this.order.indexOf(entry);
  if (index >= 0) this.order.splice(index, 1);
};

Client.prototype.delivered = function (packet) {
  if (packet.qos === 2) {
    var first = !this.incoming[packet.packetId];
    this.incoming[packet.packetId] = true;
    this.write({ type: 'pubrec', packetId: packet.packetId });
    if (first) this.dispatch(new Message(packet));
    return;
  }
  this.dispatch(new Message(packet));
  if (packet.qos === 1) this.write({ type: 'puback', packetId: packet.packetId });
};

Client.prototype.dispatch = function (message) {
  this.emit('message', message);
  var filters = Object.keys(this.watchers);
  for (var i = 0; i < filters.length; i++) {
    var watcher = this.watchers[filters[i]];
    if (!watcher || !topics.matches(filters[i], message.topic)) continue;
    var list = watcher.list.slice();
    for (var j = 0; j < list.length; j++) {
      try {
        list[j](message);
      } catch (error) {
        if (typeof console !== 'undefined') console.error(error);
      }
    }
  }
};

Client.prototype.subscribed = function (entry, granted) {
  var list = entry.packet.subscriptions;
  var result = [];
  var refused = [];
  for (var i = 0; i < list.length; i++) {
    var code = granted[i] === undefined ? 0x80 : granted[i];
    result.push({ topic: list[i].topic, qos: code });
    if (code === 0x80) {
      refused.push(list[i].topic);
      delete this.wanted[list[i].topic];
    }
  }
  if (refused.length > 0) {
    var error = MqttError('refused', 'the broker refused the subscription to ' + refused.join(', '), { granted: result });
    this.emit('error', error);
    entry.reject(error);
  } else {
    entry.resolve(result);
  }
};

/** Sends or queues an unacknowledged publish (QoS 0). */
Client.prototype.send = function (item) {
  try {
    this.write(item.packet);
    item.resolve({});
  } catch (error) {
    item.reject(error);
  }
};

function filtersOf(filters, options) {
  var qos = options && options.qos !== undefined ? options.qos : 0;
  var list = [];
  if (typeof filters === 'string') list.push({ topic: filters, qos: qos });
  else if (Array.isArray(filters)) {
    for (var i = 0; i < filters.length; i++) list.push({ topic: filters[i], qos: qos });
  } else if (filters && typeof filters === 'object') {
    var keys = Object.keys(filters);
    for (var k = 0; k < keys.length; k++) list.push({ topic: keys[k], qos: filters[keys[k]] });
  }
  if (list.length === 0) throw MqttError('bad_request', 'subscribe to a topic filter, a list of them or { filter: qos }');
  for (var j = 0; j < list.length; j++) {
    if (!topics.isFilter(list[j].topic)) throw MqttError('bad_request', 'not a topic filter: ' + list[j].topic);
    if ([0, 1, 2].indexOf(list[j].qos) < 0) throw MqttError('bad_request', 'qos is 0, 1 or 2');
  }
  return list;
}

/**
 * Subscribes to a filter, a list of filters (all with `options.qos`) or
 * `{ filter: qos }`. Resolves with `[{ topic, qos }]` (the QoS the broker
 * granted) once it acknowledged, also when that happens after a reconnect;
 * rejects with `refused` when it refused a filter. Subscriptions are made
 * again after every reconnect without a session.
 */
Client.prototype.subscribe = function (filters, options) {
  var self = this;
  if (this.state === 'closed') return Promise.reject(MqttError('closed', 'the MQTT client was closed'));
  var list;
  try {
    list = filtersOf(filters, options);
  } catch (error) {
    return Promise.reject(error);
  }
  for (var i = 0; i < list.length; i++) this.wanted[list[i].topic] = list[i].qos;
  return new Promise(function (resolve, reject) {
    self.request('subscribe', { subscriptions: list }, resolve, reject);
  });
};

/** Unsubscribes from a filter or a list of filters; resolves when the broker acknowledged. */
Client.prototype.unsubscribe = function (filters) {
  var self = this;
  if (this.state === 'closed') return Promise.reject(MqttError('closed', 'the MQTT client was closed'));
  var list = typeof filters === 'string' ? [filters] : Array.isArray(filters) ? filters.slice() : [];
  if (list.length === 0) return Promise.reject(MqttError('bad_request', 'unsubscribe from a topic filter or a list of them'));
  for (var i = 0; i < list.length; i++) {
    if (!topics.isFilter(list[i])) return Promise.reject(MqttError('bad_request', 'not a topic filter: ' + list[i]));
    delete this.wanted[list[i]];
  }
  return new Promise(function (resolve, reject) {
    self.request('unsubscribe', { topics: list }, resolve, reject);
  });
};

/**
 * Calls `listener(message)` for the messages whose topic matches `filter`,
 * subscribing when the first listener of a filter comes and unsubscribing
 * when the last one goes. `options.qos` (default 0; the highest asked for a
 * filter is used). Returns the function that removes the listener. Use
 * either watch() or subscribe() for a filter, not both.
 */
Client.prototype.watch = function (filter, listener, options) {
  var self = this;
  var qos = options && options.qos !== undefined ? options.qos : 0;
  if (!topics.isFilter(filter)) throw MqttError('bad_request', 'not a topic filter: ' + filter);
  if (typeof listener !== 'function') throw MqttError('bad_request', 'watch(filter, listener)');
  var watcher = this.watchers[filter];
  function report(error) {
    if (error && error.code !== 'closed' && error.code !== 'refused') self.emit('error', error);
  }
  if (!watcher) {
    watcher = this.watchers[filter] = { qos: qos, list: [] };
    this.subscribe(filter, { qos: qos }).catch(report);
  } else if (qos > watcher.qos) {
    watcher.qos = qos;
    this.subscribe(filter, { qos: qos }).catch(report);
  }
  watcher.list.push(listener);
  var removed = false;
  return function () {
    if (removed) return;
    removed = true;
    var index = watcher.list.indexOf(listener);
    if (index >= 0) watcher.list.splice(index, 1);
    if (watcher.list.length === 0 && self.watchers[filter] === watcher) {
      delete self.watchers[filter];
      if (self.state !== 'closed') self.unsubscribe(filter).catch(function () {});
    }
  };
};

/**
 * Publishes `payload` (a string, bytes, a number or boolean as text, other
 * values as JSON) to `topic`. `options`: `qos` 0 (default) or 1, `retain`.
 * QoS 0 resolves when written (or queued while offline, up to `queueLimit`);
 * QoS 1 resolves when the broker acknowledged, and is resent after a
 * reconnect until it does.
 */
Client.prototype.publish = function (topic, payload, options) {
  var settings = options || {};
  var qos = settings.qos === undefined ? 0 : settings.qos;
  if (this.state === 'closed') return Promise.reject(MqttError('closed', 'the MQTT client was closed'));
  if (!topics.isTopic(topic)) return Promise.reject(MqttError('bad_request', 'not a topic to publish to: ' + topic));
  if (qos !== 0 && qos !== 1) return Promise.reject(MqttError('bad_request', 'qos is 0 or 1'));
  var fields = { topic: topic, payload: packets.payloadOf(payload), qos: qos, retain: !!settings.retain, dup: false };
  var self = this;
  return new Promise(function (resolve, reject) {
    if (qos === 1) {
      self.request('publish', fields, resolve, reject);
      return;
    }
    fields.type = 'publish';
    var item = { packet: fields, resolve: resolve, reject: reject };
    if (self.connected) {
      self.send(item);
    } else if (self.queue.length < self.queueLimit) {
      self.queue.push(item);
    } else {
      reject(MqttError('offline', 'not connected to the broker'));
    }
  });
};

/** Resolves when connected (at once when it is); rejects when the client ends first. */
Client.prototype.opened = function () {
  var self = this;
  if (this.connected) return Promise.resolve(this);
  if (this.state === 'closed') return Promise.reject(this.error || MqttError('closed', 'the MQTT client was closed'));
  return new Promise(function (resolve, reject) {
    var offConnect = self.on('connect', function () {
      offConnect();
      offEnd();
      resolve(self);
    });
    var offEnd = self.on('end', function (info) {
      offConnect();
      offEnd();
      reject(info.error || MqttError('closed', 'the MQTT client was closed'));
    });
  });
};

/** Skips the wait before the next reconnect (for example when the page shows again). */
Client.prototype.reconnectNow = function () {
  if (this.state === 'waiting') this.open();
};

/**
 * Ends the client: sends DISCONNECT when connected (the broker then drops
 * the will), closes the stream, rejects what waits. Resolves when closed.
 */
Client.prototype.end = function () {
  var self = this;
  if (this.state === 'closed') return Promise.resolve();
  return new Promise(function (resolve) {
    var off = self.on('end', function () {
      off();
      resolve();
    });
    if (self.state === 'idle' || self.state === 'waiting' || !self.stream) {
      self.finish(null);
      return;
    }
    self.setState('ending');
    if (self.connected) {
      try {
        self.write({ type: 'disconnect' });
      } catch (error) {
        // The stream is going anyway.
      }
    }
    var stream = self.stream;
    setTimeout(function () {
      if (self.stream === stream) stream.close();
    }, 0);
  });
};

/** A started client: `new Client(link, options).start()`. */
function connect(link, options) {
  return new Client(link, options).start();
}

module.exports = {
  Client: Client,
  Message: Message,
  connect: connect,
};
