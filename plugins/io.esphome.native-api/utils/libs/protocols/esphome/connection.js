// One connection to an ESPHome device: TCP through libs/net (the link, or
// the container's socket for the app's tunnels on 127.0.0.1), the plaintext
// or Noise framing, Hello, keepalive pings and the requests of the native
// API. After aioesphomeapi 46.30.0 (connection.py, client.py): Hello with
// API 1.19, a ping every 20 s, given up after 4.5 times that without an
// answer; the device's own Ping, Disconnect and GetTime requests are
// answered here.

'use strict';

var net = require('../../net/index.js');
var random = require('../../crypto/random.js');
var errors = require('./errors.js');
var frames = require('./frames.js');
var protobuf = require('./protobuf.js');
var messages = require('./messages.js');

var API_MAJOR = 1;
var API_MINOR = 19;
var DEFAULT_TIMEOUT = 30000;
var DEFAULT_KEEPALIVE = 20000;
var KEEPALIVE_RATIO = 4.5;
var DISCONNECT_WAIT = 3000;
var LIST_TIMEOUT = 60000;
var REQUEST_TIMEOUT = 10000;

/** A message by name as `{ id, fields }`; throws bad_request for an unknown name. */
function messageOf(name) {
  var message = messages.BY_NAME[name];
  if (!message) throw errors.EspError('bad_request', 'the native API has no message ' + name + ' in this library');
  return message;
}

/**
 * A connection. `options`:
 *   link        the object of sdk/link.js (or null: only the container's socket)
 *   host, port  the device; port 6053 by default
 *   psk         the API encryption key (base64 of 32 bytes), or null for plaintext
 *   clientInfo  how the device logs us; default "OpenIoTHub"
 *   expectedName  refuse a device that names itself otherwise (bad_name)
 *   timeout     ms for connecting, the handshake and Hello (30000)
 *   keepalive   ms between pings (20000)
 *   route       auto, link or direct (libs/net)
 * Events (`on(name, listener)` returns a function that removes it):
 *   message  `{ type, name, message }` for every message the device sends
 *   close    once: `{ error, expected }`
 */
function Connection(options) {
  var settings = options || {};
  this.options = settings;
  this.host = settings.host;
  this.port = settings.port || 6053;
  this.psk = settings.psk || null;
  this.state = 'new';
  this.apiVersion = null;
  this.serverInfo = '';
  this.name = '';
  this.mac = null;
  this.socket = null;
  this.framer = null;
  this.waiters = [];
  this.listeners = { message: [], close: [] };
  this.keepTimer = null;
  this.lastData = 0;
  this.closeInfo = null;
  this.closing = false;
  this.hello = null;
}

Connection.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw errors.EspError('bad_request', 'a connection has the events message and close');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Connection.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

/**
 * Connects, does the handshake and Hello. Resolves with `{ apiVersion:
 * { major, minor }, serverInfo, name, mac }`; rejects with the error that
 * closed the connection.
 */
Connection.prototype.open = function () {
  var self = this;
  if (this.state !== 'new') return Promise.reject(errors.EspError('bad_request', 'a connection opens once'));
  this.state = 'connecting';
  var timeout = this.options.timeout > 0 ? this.options.timeout : DEFAULT_TIMEOUT;
  var link = this.options.link;
  var seed = link && link.available && typeof link.random === 'function' ? link : undefined;
  var start = this.psk ? random.ready(seed).catch(function (error) {
    var failure = errors.EspError('no_random', 'no secure random numbers for the encryption: ' + error.message);
    self.close(failure);
    throw failure;
  }) : Promise.resolve();
  return start.then(function () {
    if (self.state === 'closed') throw (self.closeInfo && self.closeInfo.error) || errors.EspError('closed', 'the connection was closed');
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        self.close(errors.EspError('timeout', 'the device did not finish the handshake within ' + timeout + ' ms'));
      }, timeout);
      var offClose = self.on('close', function (info) {
        clearTimeout(timer);
        reject(info.error || errors.EspError('closed', 'the device closed the connection'));
      });
      self.hello = function (info) {
        clearTimeout(timer);
        offClose();
        resolve(info);
      };
      try {
        self.framer = self.psk ? new frames.NoiseFramer(self.psk) : new frames.PlainFramer();
      } catch (error) {
        self.close(error);
        return;
      }
      self.connect(timeout);
    });
  });
};

Connection.prototype.connect = function (timeout) {
  var self = this;
  var socket = net.connect(this.options.link || null, this.host, this.port, { route: this.options.route, timeout: timeout });
  this.socket = socket;
  socket.on('connect', function () {
    if (self.state === 'closed') return;
    self.state = 'handshake';
    self.lastData = Date.now();
    try {
      var first = self.framer.start();
      if (first) socket.write(first);
      if (self.framer.ready) self.sendHello();
    } catch (error) {
      self.close(error);
    }
  });
  socket.on('data', function (chunk) {
    self.received(chunk);
  });
  socket.on('close', function (info) {
    var error = info.error;
    if (!error && self.state === 'handshake' && self.psk && self.framer && self.framer.state === 'hello') {
      error = errors.EspError('closed', 'the device closed the connection at the encrypted hello; it may not use encryption');
    }
    self.close(error || (self.closing ? null : errors.EspError('closed', 'the device closed the connection')));
  });
};

Connection.prototype.received = function (chunk) {
  if (this.state === 'closed') return;
  this.lastData = Date.now();
  var wasReady = this.framer.ready;
  var list;
  try {
    list = this.framer.push(chunk);
  } catch (error) {
    this.close(error);
    return;
  }
  if (!wasReady && this.framer.ready) {
    if (this.options.expectedName && this.framer.serverName !== null && this.framer.serverName !== this.options.expectedName) {
      this.close(errors.EspError('bad_name', 'the device at this address is ' + this.framer.serverName, { deviceName: this.framer.serverName }));
      return;
    }
    if (this.framer.serverMac) this.mac = this.framer.serverMac;
    this.sendHello();
  }
  for (var i = 0; i < list.length && this.state !== 'closed'; i++) this.dispatch(list[i].type, list[i].payload);
};

Connection.prototype.dispatch = function (type, payload) {
  var definition = messages.BY_ID[type];
  if (!definition) return;
  var message;
  try {
    message = protobuf.decode(definition.fields, payload, messages.TYPES);
  } catch (error) {
    this.close(errors.EspError('protocol', definition.name + ': ' + error.message));
    return;
  }
  var name = definition.name;
  if (name === 'HelloResponse') {
    this.helloResponse(message);
    return;
  }
  if (name === 'PingRequest') this.sendQuietly('PingResponse', {});
  else if (name === 'GetTimeRequest') this.sendQuietly('GetTimeResponse', { epochSeconds: Math.floor(Date.now() / 1000) });
  else if (name === 'DisconnectRequest') {
    this.sendQuietly('DisconnectResponse', {});
    this.closing = true;
    this.close(null);
    return;
  }
  var waiters = this.waiters.slice();
  for (var i = 0; i < waiters.length; i++) {
    if (waiters[i].take(name, message)) this.finishWaiter(waiters[i]);
  }
  this.emit('message', { type: type, name: name, message: message });
};

Connection.prototype.sendHello = function () {
  this.send('HelloRequest', {
    clientInfo: this.options.clientInfo || 'OpenIoTHub',
    apiVersionMajor: API_MAJOR,
    apiVersionMinor: API_MINOR,
  });
};

Connection.prototype.helloResponse = function (message) {
  if (this.state !== 'handshake') return;
  if (message.apiVersionMajor > 2) {
    this.close(errors.EspError('api_version', 'the device speaks native API ' + message.apiVersionMajor + '.' + message.apiVersionMinor));
    return;
  }
  if (this.options.expectedName && message.name && message.name !== this.options.expectedName) {
    this.close(errors.EspError('bad_name', 'the device at this address is ' + message.name, { deviceName: message.name }));
    return;
  }
  this.apiVersion = { major: message.apiVersionMajor, minor: message.apiVersionMinor };
  this.serverInfo = message.serverInfo;
  this.name = message.name;
  this.state = 'open';
  this.startKeepalive();
  if (this.hello) this.hello({ apiVersion: this.apiVersion, serverInfo: this.serverInfo, name: this.name, mac: this.mac });
};

/** Whether the device speaks at least API `major.minor`. */
Connection.prototype.atLeast = function (major, minor) {
  var v = this.apiVersion;
  return !!v && (v.major > major || (v.major === major && v.minor >= minor));
};

Connection.prototype.startKeepalive = function () {
  var self = this;
  var interval = this.options.keepalive > 0 ? this.options.keepalive : DEFAULT_KEEPALIVE;
  var limit = interval * KEEPALIVE_RATIO;
  this.keepTimer = setInterval(function () {
    var quiet = Date.now() - self.lastData;
    if (quiet >= limit) {
      self.close(errors.EspError('timeout', 'the device did not answer for ' + Math.round(quiet / 1000) + ' s'));
      return;
    }
    if (quiet >= interval - 50) self.sendQuietly('PingRequest', {});
  }, interval);
};

/** Sends a message by name (messages.js) with the given fields. */
Connection.prototype.send = function (name, fields) {
  if (this.state === 'closed') throw errors.EspError('not_connected', 'the connection to the device is closed');
  var definition = messageOf(name);
  var payload = protobuf.encode(definition.fields, fields || {}, messages.TYPES);
  this.socket.write(this.framer.encode(definition.id, payload));
};

Connection.prototype.sendQuietly = function (name, fields) {
  try {
    this.send(name, fields);
  } catch (error) {
    this.close(error);
  }
};

/**
 * Waits for messages: `take(name, message)` is called for each one and
 * returns true when the wait is over. Resolves with what `result()` returns.
 * `start()`, when given, sends the request once the wait is in place; if it
 * throws, the wait is dropped and rejects with that error.
 */
Connection.prototype.wait = function (take, result, timeout, what, start) {
  var self = this;
  if (this.state === 'closed') return Promise.reject(errors.EspError('not_connected', 'the connection to the device is closed'));
  return new Promise(function (resolve, reject) {
    var waiter = { take: take, resolve: resolve, reject: reject, result: result, timer: null };
    waiter.timer = setTimeout(function () {
      self.removeWaiter(waiter);
      reject(errors.EspError('timeout', 'the device did not answer ' + what + ' in time'));
    }, timeout || REQUEST_TIMEOUT);
    self.waiters.push(waiter);
    if (!start) return;
    try {
      start();
    } catch (error) {
      self.removeWaiter(waiter);
      reject(error);
    }
  });
};

Connection.prototype.removeWaiter = function (waiter) {
  var index = this.waiters.indexOf(waiter);
  if (index >= 0) this.waiters.splice(index, 1);
  clearTimeout(waiter.timer);
};

Connection.prototype.finishWaiter = function (waiter) {
  this.removeWaiter(waiter);
  waiter.resolve(waiter.result ? waiter.result() : undefined);
};

/** Sends `name` and resolves with the first `responseName` message. */
Connection.prototype.request = function (name, fields, responseName, timeout) {
  var self = this;
  var answer = null;
  return this.wait(
    function (received, message) {
      if (received !== responseName) return false;
      answer = message;
      return true;
    },
    function () {
      return answer;
    },
    timeout,
    name,
    function () {
      self.send(name, fields);
    }
  );
};

Connection.prototype.deviceInfo = function () {
  return this.request('DeviceInfoRequest', {}, 'DeviceInfoResponse');
};

/** DeviceCapabilitiesResponse (API 1.15 and later); resolves with null on an older device. */
Connection.prototype.deviceCapabilities = function () {
  if (!this.atLeast(1, 15)) return Promise.resolve(null);
  return this.request('DeviceCapabilitiesRequest', {}, 'DeviceCapabilitiesResponse');
};

/**
 * Lists the entities: resolves with `{ entities: [{ kind, info }], services:
 * [ListEntitiesServicesResponse] }` once the device says it is done.
 */
Connection.prototype.listEntities = function () {
  var self = this;
  var entities = [];
  var services = [];
  return this.wait(
    function (name, message) {
      if (name === 'ListEntitiesDoneResponse') return true;
      if (name === 'ListEntitiesServicesResponse') services.push(message);
      else if (messages.ENTITY_KINDS[name]) entities.push({ kind: messages.ENTITY_KINDS[name], info: message });
      return false;
    },
    function () {
      return { entities: entities, services: services };
    },
    LIST_TIMEOUT,
    'ListEntitiesRequest',
    function () {
      self.send('ListEntitiesRequest', {});
    }
  );
};

/** Asks for the states; they arrive as `message` events (messages.STATE_KINDS names them). */
Connection.prototype.subscribeStates = function () {
  this.send('SubscribeStatesRequest', {});
};

/** Asks the device politely to close, then closes. */
Connection.prototype.disconnect = function () {
  var self = this;
  if (this.state === 'closed') return Promise.resolve();
  if (this.state !== 'open') {
    this.close(null);
    return Promise.resolve();
  }
  this.closing = true;
  return this.request('DisconnectRequest', {}, 'DisconnectResponse', DISCONNECT_WAIT)
    .catch(function () {
      return null;
    })
    .then(function () {
      self.close(null);
    });
};

/** Closes at once; `error` is why (null: we closed it, or the device asked to). */
Connection.prototype.close = function (error) {
  if (this.state === 'closed') return;
  var expected = !error;
  this.state = 'closed';
  if (this.keepTimer !== null) clearInterval(this.keepTimer);
  this.keepTimer = null;
  if (this.socket) this.socket.close();
  var waiters = this.waiters;
  this.waiters = [];
  for (var i = 0; i < waiters.length; i++) {
    clearTimeout(waiters[i].timer);
    waiters[i].reject(error || errors.EspError('closed', 'the connection to the device is closed'));
  }
  this.closeInfo = { error: error || null, expected: expected };
  this.emit('close', this.closeInfo);
};

module.exports = {
  Connection: Connection,
  API_VERSION: { major: API_MAJOR, minor: API_MINOR },
};
