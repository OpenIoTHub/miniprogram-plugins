// The legacy transport: XOR-encrypted JSON over a TCP connection to port
// 9999, one request at a time, kept open between requests.

'use strict';

var net = require('../../net/index.js');
var xor = require('./xor.js');
var klap = require('./klap.js');

var TransportError = klap.TransportError;

/** `options`: `link`, `host`, `port` (9999), `timeout`. */
function XorTransport(options) {
  this.link = options.link;
  this.host = options.host;
  this.port = options.port || xor.PORT;
  this.timeout = options.timeout || 5000;
  this.connection = null;
  this.pending = null;
  this.queue = Promise.resolve();
}

XorTransport.prototype.connect = function () {
  var self = this;
  if (this.connection && this.connection.state !== 'closed') return this.connection;
  var connection = net.connect(this.link, this.host, this.port, { timeout: this.timeout });
  var reader = net.framing.custom(xor.measure, { maxLength: 256 * 1024 });
  this.connection = connection;
  connection.on('data', function (chunk) {
    var messages;
    try {
      messages = reader.push(chunk);
    } catch (error) {
      reader.reset();
      connection.close();
      return;
    }
    messages.forEach(function (message) {
      var pending = self.pending;
      if (!pending) return;
      self.pending = null;
      try {
        pending.resolve(xor.unframe(message));
      } catch (error) {
        pending.reject(TransportError('protocol', self.host + ' sent an answer that is not JSON'));
      }
    });
  });
  connection.on('close', function (event) {
    if (self.connection === connection) self.connection = null;
    var pending = self.pending;
    self.pending = null;
    if (pending) pending.reject((event && event.error) || TransportError('closed', self.host + ' closed the connection'), true);
  });
  return connection;
};

XorTransport.prototype.exchange = function (text, retry) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var connection;
    try {
      connection = self.connect();
    } catch (error) {
      reject(error);
      return;
    }
    var timer = setTimeout(function () {
      if (self.pending !== entry) return;
      self.pending = null;
      connection.close();
      reject(TransportError('timeout', self.host + ' did not answer'));
    }, self.timeout);
    var entry = {
      resolve: function (value) {
        clearTimeout(timer);
        resolve(value);
      },
      reject: function (error, closed) {
        clearTimeout(timer);
        // A kept connection the device had closed: once more on a new one.
        if (closed && retry) resolve(self.exchange(text, false));
        else reject(error);
      },
    };
    self.pending = entry;
    try {
      connection.write(xor.frame(text));
    } catch (error) {
      self.pending = null;
      clearTimeout(timer);
      reject(error);
    }
  });
};

/** Sends a JSON value and resolves with the JSON answer. */
XorTransport.prototype.send = function (request) {
  var self = this;
  var text = typeof request === 'string' ? request : JSON.stringify(request);
  var run = function () {
    return self.exchange(text, true);
  };
  var result = this.queue.then(run, run);
  this.queue = result.catch(function () {});
  return result;
};

XorTransport.prototype.reset = function () {
  if (this.connection) this.connection.close();
  this.connection = null;
};

module.exports = {
  XorTransport: XorTransport,
};
