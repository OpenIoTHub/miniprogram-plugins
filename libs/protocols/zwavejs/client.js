// One connection to Z-Wave JS Server: its WebSocket API of JSON messages.
// The server greets with a `version` message; the client chooses a schema
// (`initialize`), asks for the full state (`start_listening`) and from then
// on receives `event` messages and the `result` of every command it sends.
// Written after zwave_js_server/client.py of zwave-js-server-python 0.75.0.

'use strict';

var net = require('../../net/index.js');
var constants = require('./const.js');

var DEFAULT_PORT = 3000;
var DEFAULT_TIMEOUT = 10000;
var DEFAULT_COMMAND_TIMEOUT = 30000;
/** A full state dump of a large network is several MiB of JSON. */
var MAX_MESSAGE = 64 * 1024 * 1024;
var LIBRARY_VERSION = '1.0.0';

/**
 * Codes: `bad_request`, `not_connected`, `timeout`, `protocol` (the server
 * broke the API), `schema` (the server's schemas and ours do not overlap, or
 * a command needs a newer schema), `command_failed` (the server refused a
 * command: `errorCode`, and `zwaveErrorCode` for a `zwave_error`),
 * `set_value_failed` (`status`), and the codes of libs/net and the link.
 */
function ZwaveError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

function listenersOf(names) {
  var table = {};
  for (var i = 0; i < names.length; i++) table[names[i]] = [];
  return table;
}

function emitTo(list, value) {
  var copy = list.slice();
  for (var i = 0; i < copy.length; i++) {
    try {
      copy[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
}

/** The error of a failed `result` message. */
function resultError(message) {
  if (message.errorCode === 'zwave_error') {
    return ZwaveError('command_failed', message.zwaveErrorMessage || message.message || 'Z-Wave error', {
      errorCode: 'zwave_error',
      zwaveErrorCode: message.zwaveErrorCode,
    });
  }
  return ZwaveError('command_failed', message.message || message.errorCode || 'the command failed', {
    errorCode: message.errorCode,
  });
}

/**
 * A client for one server. `options`: `link` (sdk/link.js, or null),
 * `host`, `port` (3000), `path` (`/`), `route` (libs/net), `timeout` (ms to
 * connect and to get the state, 10000), `commandTimeout` (ms for a command,
 * 30000), `schemaVersion` (the highest to ask for, default 52),
 * `minSchemaVersion` (default 52), `userAgent` (`{ name: version }` sent
 * as `additionalUserAgentComponents`), `webSocket(options)` (a function that
 * opens the socket; default libs/net's).
 *
 * `connect()` resolves with `{ version, schemaVersion, state }`: the
 * server's version message, the schema in use and the full state of
 * `start_listening` (`{ driver, controller, nodes }`). Listeners: `event`
 * (`{ source, event, … }`, every event message), `close` (`{ code, reason,
 * error }`, once).
 */
function Client(options) {
  var settings = options || {};
  if (!settings.host) throw ZwaveError('bad_request', 'host is required');
  this.link = settings.link || null;
  this.host = settings.host;
  this.port = settings.port || DEFAULT_PORT;
  this.path = settings.path || '/';
  this.route = settings.route;
  this.timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  this.commandTimeout = settings.commandTimeout > 0 ? settings.commandTimeout : DEFAULT_COMMAND_TIMEOUT;
  this.maxSchemaVersion = settings.schemaVersion || constants.MAX_SCHEMA_VERSION;
  this.minSchemaVersion = settings.minSchemaVersion || constants.MIN_SCHEMA_VERSION;
  this.userAgent = settings.userAgent || {};
  this.openSocket = settings.webSocket || null;
  this.schemaVersion = null;
  this.version = null;
  this.state = 'idle';
  this.socket = null;
  this.pending = {};
  this.counter = 0;
  this.prefix = Math.floor(Math.random() * 0xffffffff).toString(16);
  this.listeners = listenersOf(['event', 'close']);
  this.closed = false;
}

Client.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw ZwaveError('bad_request', 'no event ' + name);
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Client.prototype.nextId = function () {
  this.counter += 1;
  return this.prefix + '-' + this.counter;
};

Client.prototype.connect = function () {
  var self = this;
  if (this.state !== 'idle') return Promise.reject(ZwaveError('bad_request', 'connect() is called once per client'));
  this.state = 'connecting';
  return new Promise(function (resolve, reject) {
    var settled = false;
    var stage = 'version';
    var timer = setTimeout(function () {
      fail(ZwaveError('timeout', 'Z-Wave JS Server did not answer in time'));
    }, self.timeout);

    function fail(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      self.shutdown(1000, error);
      reject(error);
    }

    function send(message) {
      self.socket.send(JSON.stringify(message));
    }

    function handshake(message) {
      if (stage === 'version') {
        if (message.type !== 'version') throw ZwaveError('protocol', 'the server did not start with its version');
        self.version = message;
        var serverMin = typeof message.minSchemaVersion === 'number' ? message.minSchemaVersion : 0;
        var serverMax = typeof message.maxSchemaVersion === 'number' ? message.maxSchemaVersion : 0;
        if (serverMin > self.maxSchemaVersion || serverMax < self.minSchemaVersion) {
          throw ZwaveError(
            'schema',
            'Z-Wave JS Server ' + (message.serverVersion || '') + ' supports schema ' + serverMin + '–' + serverMax +
              '; this mini program needs ' + self.minSchemaVersion + '–' + self.maxSchemaVersion + '. Update the server.',
            { version: message }
          );
        }
        self.schemaVersion = Math.min(serverMax, self.maxSchemaVersion);
        var agent = { 'oih-zwavejs': LIBRARY_VERSION };
        Object.keys(self.userAgent).forEach(function (key) {
          agent[key] = String(self.userAgent[key]);
        });
        stage = 'initialize';
        send({
          command: 'initialize',
          messageId: 'initialize',
          schemaVersion: self.schemaVersion,
          additionalUserAgentComponents: agent,
        });
        return;
      }
      if (message.type !== 'result') return;
      if (!message.success) throw resultError(message);
      if (stage === 'initialize' && message.messageId === 'initialize') {
        stage = 'listen';
        send({ command: 'start_listening', messageId: 'start-listening' });
        return;
      }
      if (stage === 'listen' && message.messageId === 'start-listening') {
        var state = message.result && message.result.state;
        if (!state || typeof state !== 'object') throw ZwaveError('protocol', 'start_listening returned no state');
        settled = true;
        clearTimeout(timer);
        self.state = 'ready';
        resolve({ version: self.version, schemaVersion: self.schemaVersion, state: state });
      }
    }

    var socketOptions = {
      host: self.host,
      port: self.port,
      path: self.path,
      route: self.route,
      timeout: self.timeout,
      maxMessage: MAX_MESSAGE,
    };
    try {
      self.socket = self.openSocket ? self.openSocket(socketOptions) : net.webSocket(self.link, socketOptions);
    } catch (error) {
      fail(error);
      return;
    }
    self.socket.onMessage(function (event) {
      if (typeof event.data !== 'string') {
        if (!settled) fail(ZwaveError('protocol', 'the server sent a binary message'));
        return;
      }
      var message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        if (!settled) fail(ZwaveError('protocol', 'the server sent invalid JSON'));
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (!settled) {
        try {
          handshake(message);
        } catch (error) {
          fail(error);
        }
        return;
      }
      self.receive(message);
    });
    self.socket.onError(function (event) {
      var error = ZwaveError(event && event.code ? event.code : 'unreachable', (event && event.errMsg) || 'connection failed');
      if (!settled) fail(error);
      else self.lastError = error;
    });
    self.socket.onClose(function (event) {
      var error = self.lastError || ZwaveError('not_connected', 'Z-Wave JS Server closed the connection');
      if (!settled) fail(error);
      self.shutdown(event && event.code, self.closed ? null : error);
    });
  });
};

/** A message after the handshake. */
Client.prototype.receive = function (message) {
  if (message.type === 'result') {
    var waiting = this.pending[message.messageId];
    if (!waiting) return;
    delete this.pending[message.messageId];
    clearTimeout(waiting.timer);
    if (message.success) waiting.resolve(message.result === undefined ? {} : message.result);
    else waiting.reject(resultError(message));
    return;
  }
  if (message.type === 'event' && message.event && typeof message.event === 'object') {
    emitTo(this.listeners.event, message.event);
  }
};

/**
 * Sends `{ command, …args }` and resolves with its `result`. `options`:
 * `requireSchema` (rejects with `schema` when the connection uses a lower
 * one), `timeout` (ms), `wait: false` (resolves with `null` once sent: for
 * a node that sleeps the answer comes when it wakes up).
 */
Client.prototype.command = function (command, args, options) {
  var self = this;
  var settings = options || {};
  if (this.state !== 'ready') return Promise.reject(ZwaveError('not_connected', 'not connected to Z-Wave JS Server'));
  if (settings.requireSchema && settings.requireSchema > this.schemaVersion) {
    return Promise.reject(
      ZwaveError('schema', command + ' needs schema ' + settings.requireSchema + '; update Z-Wave JS Server', {
        requireSchema: settings.requireSchema,
      })
    );
  }
  var message = { command: command };
  var keys = Object.keys(args || {});
  for (var i = 0; i < keys.length; i++) {
    if (args[keys[i]] !== undefined) message[keys[i]] = args[keys[i]];
  }
  var id = this.nextId();
  message.messageId = id;
  if (settings.wait === false) {
    this.socket.send(JSON.stringify(message));
    return Promise.resolve(null);
  }
  return new Promise(function (resolve, reject) {
    var timeout = settings.timeout > 0 ? settings.timeout : self.commandTimeout;
    var timer = setTimeout(function () {
      if (!self.pending[id]) return;
      delete self.pending[id];
      reject(ZwaveError('timeout', command + ' got no answer in time'));
    }, timeout);
    self.pending[id] = { resolve: resolve, reject: reject, timer: timer };
    self.socket.send(JSON.stringify(message));
  });
};

/** Ends the connection; pending commands reject with `not_connected`. */
Client.prototype.close = function () {
  this.closed = true;
  this.shutdown(1000, null);
};

Client.prototype.shutdown = function (code, error) {
  if (this.state === 'closed') return;
  this.state = 'closed';
  var pending = this.pending;
  this.pending = {};
  Object.keys(pending).forEach(function (id) {
    clearTimeout(pending[id].timer);
    pending[id].reject(ZwaveError('not_connected', 'the connection to Z-Wave JS Server ended'));
  });
  if (this.socket) {
    try {
      this.socket.close({ code: 1000 });
    } catch (ignored) {
      // Already closed.
    }
  }
  emitTo(this.listeners.close, { code: code || 1006, reason: error ? error.message : '', error: error || null });
};

module.exports = {
  Client: Client,
  ZwaveError: ZwaveError,
  DEFAULT_PORT: DEFAULT_PORT,
};
