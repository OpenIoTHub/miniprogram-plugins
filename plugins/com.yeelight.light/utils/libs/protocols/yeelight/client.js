// The control connection of a Yeelight lamp: TCP 55443, one JSON object per
// line (`\r\n`). A command is `{"id", "method", "params"}`; the answer has
// the same id and `result` (`["ok"]`, or the values of get_prop) or `error`
// (`{code, message}`). The lamp pushes `{"method": "props", "params": {…}}`
// on the same connection whenever a property changes, whoever changed it.
// A lamp takes about 60 commands a minute per connection and a few
// connections at once.

'use strict';

var bytes = require('../../bytes/bytes.js');
var framing = require('../../net/framing.js');
var YeelightError = require('./errors.js').YeelightError;

var DEFAULT_TIMEOUT = 5000;
var MAX_ID = 1000000;

/**
 * `options`: `net` (the object of net.create(link)), `host`, `port`
 * (55443), `timeout` (ms per command, 5000), `route` (of libs/net).
 * Events (`on(name, listener)` returns the remover): `connect`, `props`
 * (the changed properties as `{ name: text }`), `close` (`{ error }`).
 */
function Client(options) {
  var settings = options || {};
  if (!settings.net || typeof settings.net.tcp !== 'function') throw YeelightError('bad_request', 'a client needs net.create(link)');
  if (typeof settings.host !== 'string' || settings.host === '') throw YeelightError('bad_request', 'a client needs a host');
  this.net = settings.net;
  this.host = settings.host;
  this.port = settings.port || 55443;
  this.timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  this.route = settings.route;
  this.connection = null;
  this.nextId = 1;
  this.pending = {};
  this.listeners = { connect: [], props: [], close: [] };
}

Client.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw YeelightError('bad_request', 'a client has the events connect, props and close');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Client.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

/** Whether the connection is open or opening. */
Client.prototype.connected = function () {
  return this.connection !== null && this.connection.state !== 'closed';
};

/** Opens the connection (once; again after it closed). Resolves when the lamp accepted. */
Client.prototype.connect = function () {
  var self = this;
  if (this.connected()) return this.connection.opened();
  var reader = framing.lines({ skipEmpty: true });
  var connection = this.net.tcp(this.host, this.port, { route: this.route, timeout: this.timeout });
  this.connection = connection;
  connection.on('connect', function () {
    self.emit('connect', {});
  });
  connection.on('data', function (chunk) {
    var lines;
    try {
      lines = reader.push(chunk);
    } catch (error) {
      connection.close();
      return;
    }
    for (var i = 0; i < lines.length; i++) self.receive(lines[i]);
  });
  connection.on('close', function (event) {
    if (self.connection === connection) self.connection = null;
    var error = event && event.error;
    var ids = Object.keys(self.pending);
    for (var i = 0; i < ids.length; i++) {
      var waiting = self.pending[ids[i]];
      delete self.pending[ids[i]];
      clearTimeout(waiting.timer);
      waiting.reject(error || YeelightError('closed', 'the lamp closed the connection'));
    }
    self.emit('close', { error: error || null });
  });
  return connection.opened().catch(function (error) {
    throw YeelightError((error && error.code) || 'unreachable', error && error.message);
  });
};

Client.prototype.receive = function (line) {
  var message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return;
  }
  if (!message || typeof message !== 'object') return;
  if (message.method === 'props' && message.params && typeof message.params === 'object') {
    this.emit('props', message.params);
    return;
  }
  var waiting = message.id !== undefined ? this.pending[message.id] : null;
  if (!waiting) return;
  delete this.pending[message.id];
  clearTimeout(waiting.timer);
  if (message.error) {
    waiting.reject(
      YeelightError('device', waiting.method + ': ' + (message.error.message || 'error ' + message.error.code), {
        deviceCode: message.error.code,
      })
    );
  } else {
    waiting.resolve(message.result);
  }
};

/** Sends a command; connects first when needed. Resolves with `result`. */
Client.prototype.send = function (method, params) {
  var self = this;
  if (typeof method !== 'string' || method === '') return Promise.reject(YeelightError('bad_request', 'a method is a string'));
  return this.connect().then(function () {
    return new Promise(function (resolve, reject) {
      var id = self.nextId;
      self.nextId = id >= MAX_ID ? 1 : id + 1;
      var waiting = { method: method, resolve: resolve, reject: reject, timer: null };
      waiting.timer = setTimeout(function () {
        delete self.pending[id];
        reject(YeelightError('timeout', method + ': the lamp did not answer within ' + self.timeout + ' ms'));
      }, self.timeout);
      self.pending[id] = waiting;
      try {
        self.connection.write(bytes.fromText(JSON.stringify({ id: id, method: method, params: params || [] }) + '\r\n'));
      } catch (error) {
        delete self.pending[id];
        clearTimeout(waiting.timer);
        reject(error);
      }
    });
  });
};

/** get_prop: resolves with `{ name: text }`; a property the lamp does not have is `""`. */
Client.prototype.getProps = function (names) {
  return this.send('get_prop', names).then(function (result) {
    var out = {};
    var list = Array.isArray(result) ? result : [];
    for (var i = 0; i < names.length; i++) out[names[i]] = list[i] === undefined ? '' : String(list[i]);
    return out;
  });
};

Client.prototype.close = function () {
  if (this.connection) this.connection.close();
  this.connection = null;
};

module.exports = { Client: Client };
