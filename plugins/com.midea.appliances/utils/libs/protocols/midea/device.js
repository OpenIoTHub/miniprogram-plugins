// One Midea appliance over TCP: the connection (with the protocol 3
// handshake), requests that wait for the matching answer, notifications and
// the heartbeat. Discovery over the shared UDP channel is here too.

'use strict';

var bytes = require('../../bytes/bytes.js');
var datagram = require('./datagram.js');
var protocol = require('./protocol.js');

var MideaError = protocol.MideaError;

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * `options`: `connect(host, port)` (returns a connection of libs/net:
 * `on('connect' | 'data' | 'close')`, `write`, `close`, `opened()`), `host`,
 * `port` (6444), `deviceId` (decimal text), `type` (0xac, 0xa1 …),
 * `protocol` (2 or 3), `token` and `key` (hex, protocol 3), `timeout` (ms per
 * request, 10000), `heartbeat` (ms, 10000), `onFrame(frame)` for every AA
 * frame that arrives, `onClose(error)`.
 */
function MideaDevice(options) {
  if (!options || typeof options.connect !== 'function' || typeof options.host !== 'string') {
    throw MideaError('bad_request', 'a Midea device needs connect and host');
  }
  this.options = options;
  this.host = options.host;
  this.port = options.port || protocol.TCP_PORT;
  this.deviceId = String(options.deviceId);
  this.type = options.type;
  this.protocol = options.protocol === 3 ? 3 : 2;
  this.version = 0;
  this.timeout = options.timeout || 10000;
  this.connection = null;
  this.session = null;
  this.buffer = new Uint8Array(0);
  this.waiters = [];
  this.listeners = [];
  this._queue = Promise.resolve();
  this._opening = null;
  this._closed = false;
  this._heartbeat = null;
}

MideaDevice.prototype.onFrame = function (listener) {
  var list = this.listeners;
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

/** Connects (and shakes hands for protocol 3) unless connected; resolves when ready. */
MideaDevice.prototype.open = function () {
  var self = this;
  if (this._closed) return Promise.reject(MideaError('closed', 'the device was closed'));
  if (this.connection && !this._opening) return Promise.resolve(this);
  if (this._opening) return this._opening;
  this._opening = this._connect().then(
    function () {
      self._opening = null;
      self._startHeartbeat();
      return self;
    },
    function (error) {
      self._opening = null;
      self._drop(error);
      throw error;
    }
  );
  return this._opening;
};

MideaDevice.prototype._connect = function () {
  var self = this;
  var connection = this.options.connect(this.host, this.port);
  this.connection = connection;
  this.buffer = new Uint8Array(0);
  var handshake = null;
  connection.on('data', function (data) {
    if (self.connection !== connection) return;
    if (handshake) handshake(data);
    else self._receive(data);
  });
  connection.on('close', function (info) {
    if (self.connection !== connection) return;
    self._drop(info && info.error ? info.error : MideaError('closed', 'the appliance closed the connection'));
  });
  var opened = withTimeout(connection.opened(), this.timeout, 'cannot connect to ' + this.host + ':' + this.port);
  if (this.protocol !== 3) return opened;
  return opened.then(function () {
    self.session = new protocol.Session3();
    return withTimeout(
      new Promise(function (resolve, reject) {
        var collected = new Uint8Array(0);
        handshake = function (data) {
          collected = bytes.concat(collected, data);
          if (collected.length >= 5 && bytes.toText(collected.subarray(0, 5)) === 'ERROR') {
            handshake = null;
            reject(MideaError('auth', 'the appliance refused the token'));
            return;
          }
          if (collected.length < 8) return;
          var length = (collected[2] << 8) | collected[3];
          if (length !== 64 || collected[5] !== 1) {
            handshake = null;
            reject(MideaError('auth', 'the appliance did not answer the handshake'));
            return;
          }
          if (collected.length < 72) return;
          handshake = null;
          try {
            self.session.accept(collected.subarray(8, 72), self.options.key);
          } catch (error) {
            reject(error);
            return;
          }
          if (collected.length > 72) self._receive(collected.subarray(72));
          resolve();
        };
        connection.write(self.session.handshake(self.options.token));
      }),
      self.timeout,
      'the appliance did not finish the handshake'
    );
  });
};

function withTimeout(promise, ms, message) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      reject(MideaError('timeout', message));
    }, ms);
    promise.then(
      function (value) {
        clearTimeout(timer);
        resolve(value);
      },
      function (error) {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

MideaDevice.prototype._startHeartbeat = function () {
  var self = this;
  var interval = this.options.heartbeat === undefined ? 10000 : this.options.heartbeat;
  if (!interval) return;
  if (this._heartbeat) clearInterval(this._heartbeat);
  this._heartbeat = setInterval(function () {
    if (!self.connection || self._opening) return;
    try {
      self._write(protocol.packet(self.deviceId, null));
    } catch (error) {
      self._drop(error);
    }
  }, interval);
};

MideaDevice.prototype._drop = function (error) {
  var connection = this.connection;
  this.connection = null;
  this.session = null;
  if (this._heartbeat) clearInterval(this._heartbeat);
  this._heartbeat = null;
  if (connection) {
    try {
      connection.close();
    } catch (closeError) {
      // Already closed.
    }
  }
  var waiters = this.waiters;
  this.waiters = [];
  waiters.forEach(function (waiter) {
    waiter.reject(error);
  });
  if (connection && typeof this.options.onClose === 'function') this.options.onClose(error);
};

MideaDevice.prototype._write = function (packet) {
  if (!this.connection) throw MideaError('closed', 'not connected');
  this.connection.write(this.protocol === 3 ? this.session.encode(packet, 6) : packet);
};

MideaDevice.prototype._receive = function (data) {
  this.buffer = bytes.concat(this.buffer, data);
  var packets;
  try {
    if (this.protocol === 3) {
      var opened = this.session.decode(this.buffer);
      this.buffer = new Uint8Array(opened.rest);
      packets = [];
      for (var i = 0; i < opened.messages.length; i++) {
        var message = opened.messages[i];
        if (message.length === 5 && bytes.toText(message) === 'ERROR') throw MideaError('auth', 'the appliance answered ERROR');
        var split = protocol.splitPackets(message);
        packets = packets.concat(split.packets);
      }
    } else {
      var parts = protocol.splitPackets(this.buffer);
      this.buffer = new Uint8Array(parts.rest);
      packets = parts.packets;
    }
  } catch (error) {
    this._drop(error);
    return;
  }
  for (var p = 0; p < packets.length; p++) {
    var plain = protocol.frameOf(packets[p]);
    var parsed = plain ? protocol.parseFrame(plain) : null;
    if (parsed) this._dispatch(parsed);
  }
};

MideaDevice.prototype._dispatch = function (frame) {
  var waiters = this.waiters.slice();
  for (var i = 0; i < waiters.length; i++) {
    var value;
    try {
      value = waiters[i].accept(frame);
    } catch (error) {
      waiters[i].reject(error);
      continue;
    }
    if (value !== undefined) {
      waiters[i].resolve(value);
      break;
    }
  }
  this.listeners.slice().forEach(function (listener) {
    try {
      listener(frame);
    } catch (error) {
      // A listener's mistake does not stop the others.
    }
  });
};

/**
 * Sends an AA frame and, with `accept(frame)`, waits for the first answer it
 * returns a value other than undefined for. Requests go one at a time.
 */
MideaDevice.prototype.request = function (frame, accept, timeout) {
  var self = this;
  var next = this._queue.then(function () {
    return self.open().then(function () {
      if (!accept) {
        self._write(protocol.packet(self.deviceId, frame));
        return undefined;
      }
      return new Promise(function (resolve, reject) {
        var waiter = {
          accept: accept,
          resolve: function (value) {
            finish();
            resolve(value);
          },
          reject: function (error) {
            finish();
            reject(error);
          }
        };
        var timer = setTimeout(function () {
          waiter.reject(MideaError('timeout', 'the appliance did not answer'));
        }, timeout || self.timeout);
        function finish() {
          clearTimeout(timer);
          var index = self.waiters.indexOf(waiter);
          if (index >= 0) self.waiters.splice(index, 1);
        }
        self.waiters.push(waiter);
        try {
          self._write(protocol.packet(self.deviceId, frame));
        } catch (error) {
          waiter.reject(error);
        }
      });
    });
  });
  this._queue = next.catch(function () {});
  return next;
};

/** Asks the appliance for its protocol version (query 0xA0); keeps 0 when it does not say. */
MideaDevice.prototype.queryAppliance = function () {
  var self = this;
  var type = this.type;
  return this.request(protocol.frame(type, 0, protocol.MESSAGE.queryAppliance, new Uint8Array(19)), function (frame) {
    return frame.messageType === protocol.MESSAGE.queryAppliance ? frame : undefined;
  }, 5000).then(
    function (frame) {
      self.version = frame.version;
      return frame;
    },
    function (error) {
      if (error.code !== 'timeout') throw error;
      return null;
    }
  );
};

MideaDevice.prototype.close = function () {
  this._closed = true;
  this._drop(MideaError('closed', 'the device was closed'));
};

/**
 * Broadcasts the discovery packet to UDP 6445 and 20086 (or sends it to one
 * address) and collects the answers. `options`: `address`, `timeout` (ms,
 * 5000), `interval` (ms, 1000), `onDevice(info)`. Resolves with the
 * appliances, one per device id.
 */
function scan(channel, options) {
  var udp = datagram.wrap(channel);
  var settings = options || {};
  var address = settings.address || '255.255.255.255';
  var found = {};
  var list = [];
  var unsubscribe = udp.subscribe(function (message) {
    var info = protocol.parseDiscovery(message.data, message.host);
    if (!info || found[info.deviceId]) return;
    info.answerPort = message.port;
    found[info.deviceId] = info;
    list.push(info);
    if (typeof settings.onDevice === 'function') settings.onDevice(info);
  });
  var timeout = settings.timeout || 5000;
  var interval = settings.interval || 1000;
  var started = Date.now();
  function round() {
    if (Date.now() - started >= timeout) return Promise.resolve();
    try {
      protocol.DISCOVERY_PORTS.forEach(function (port) {
        udp.send(address, port, protocol.broadcastPayload());
      });
    } catch (error) {
      return Promise.reject(error);
    }
    return delay(Math.min(interval, timeout - (Date.now() - started))).then(round);
  }
  return round().then(
    function () {
      unsubscribe();
      return list;
    },
    function (error) {
      unsubscribe();
      throw error;
    }
  );
}

module.exports = { MideaDevice: MideaDevice, scan: scan };
