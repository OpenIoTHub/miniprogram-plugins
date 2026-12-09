// One Gree device over a shared UDP channel: scan, bind, status, command.
// Requests go one at a time; each is resent until its answer arrives from
// the device's address or the attempts run out.

'use strict';

var datagram = require('./datagram.js');
var protocol = require('./protocol.js');

var GreeError = protocol.GreeError;

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * Sends `payload` and resolves with the first answer `accept(message)`
 * returns a value other than undefined for. `options`: `host`, `port`,
 * `interval` (ms between sends), `timeout` (ms in all).
 */
function exchange(udp, host, port, payload, accept, options) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = null;
    var deadline = null;
    function finish(error, value) {
      if (done) return;
      done = true;
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
      if (deadline !== null) clearTimeout(deadline);
      if (error) reject(error);
      else resolve(value);
    }
    var unsubscribe = udp.subscribe(function (message) {
      if (done || (host !== null && message.host !== host)) return;
      var value;
      try {
        value = accept(message);
      } catch (error) {
        finish(error);
        return;
      }
      if (value !== undefined) finish(null, value);
    });
    function send() {
      if (done) return;
      try {
        udp.send(host, port, payload);
      } catch (error) {
        finish(error);
        return;
      }
      timer = setTimeout(send, options.interval);
    }
    deadline = setTimeout(function () {
      finish(GreeError('timeout', 'the device did not answer'));
    }, options.timeout);
    send();
  });
}

/**
 * `options`: `udp` (link.datagram() or datagram.wrap()), `host`, `port`
 * (7000), `mac`, `key` and `cipher` (1 or 2) when the device was bound before,
 * `timeout` (ms per request, 8000), `interval` (ms between resends, 2000).
 */
function GreeDevice(options) {
  if (!options || typeof options.host !== 'string') throw GreeError('bad_request', 'a Gree device needs host');
  this.udp = datagram.wrap(options.udp);
  this.host = options.host;
  this.port = options.port || protocol.PORT;
  this.mac = protocol.canonicalMac(options.mac);
  this.key = typeof options.key === 'string' && options.key !== '' ? options.key : null;
  this.cipher = options.cipher === 2 ? 2 : options.cipher === 1 ? 1 : null;
  this.timeout = options.timeout || 8000;
  this.interval = options.interval || 2000;
  this._queue = Promise.resolve();
  this._closed = false;
}

GreeDevice.prototype._serial = function (run) {
  var self = this;
  var next = this._queue.then(function () {
    if (self._closed) throw GreeError('closed', 'the device was closed');
    return run();
  });
  this._queue = next.catch(function () {});
  return next;
};

GreeDevice.prototype.bound = function () {
  return this.key !== null && this.cipher !== null;
};

/** Asks the device again who it is (a unicast scan); resolves with its scan answer. */
GreeDevice.prototype.hello = function () {
  var self = this;
  return this._serial(function () {
    return exchange(
      self.udp,
      self.host,
      self.port,
      protocol.scanPayload(),
      function (message) {
        var info = protocol.parseScanReply(message.data, message.host, message.port);
        if (!info) return undefined;
        if (!self.mac) self.mac = info.mac;
        if (info.mac !== self.mac) return undefined;
        return info;
      },
      { interval: 1000, timeout: 4000 }
    );
  });
};

/**
 * Binds: asks for the device key with cipher 1 and then cipher 2 (or only the
 * cipher given). Resolves with `{ key, cipher }`, also kept on the object.
 */
GreeDevice.prototype.bind = function (cipher) {
  var self = this;
  return this._serial(function () {
    if (!self.mac) throw GreeError('bad_request', 'binding needs the MAC from the scan');
    var order = cipher === 1 || cipher === 2 ? [cipher] : self.cipher ? [self.cipher, 3 - self.cipher] : [1, 2];
    function attempt(index) {
      var version = order[index];
      return exchange(
        self.udp,
        self.host,
        self.port,
        protocol.bindRequest(self.mac, version),
        function (message) {
          var decoded = protocol.decode(message.data, [{ cipher: version, key: null }]);
          if (!decoded || String(decoded.pack.t).toLowerCase() !== 'bindok') return undefined;
          var mac = protocol.canonicalMac(decoded.pack.mac) || protocol.canonicalMac(decoded.packet.cid);
          if (mac && mac !== self.mac) return undefined;
          var key = decoded.pack.key;
          if (typeof key !== 'string' || [16, 24, 32].indexOf(key.length) < 0) {
            throw GreeError('bind', 'the device answered the binding without a usable key');
          }
          return { key: key, cipher: version };
        },
        { interval: self.interval, timeout: Math.min(self.timeout, 6000) }
      ).catch(function (error) {
        if (error.code === 'timeout' && index + 1 < order.length) return attempt(index + 1);
        throw error;
      });
    }
    return attempt(0).then(function (result) {
      self.key = result.key;
      self.cipher = result.cipher;
      return result;
    });
  });
};

GreeDevice.prototype._request = function (build, expect) {
  var self = this;
  return this._serial(function () {
    if (!self.bound()) throw GreeError('not_bound', 'bind the device first');
    var cipher = self.cipher;
    var key = self.key;
    return exchange(
      self.udp,
      self.host,
      self.port,
      build(cipher, key),
      function (message) {
        var decoded = protocol.decode(message.data, [
          { cipher: cipher, key: key },
          { cipher: cipher, key: null },
        ]);
        if (!decoded || String(decoded.pack.t).toLowerCase() !== expect) return undefined;
        var mac = protocol.canonicalMac(decoded.pack.mac);
        if (mac && self.mac && mac !== self.mac) return undefined;
        var properties = protocol.parseProperties(decoded.pack);
        if (!properties) throw GreeError('protocol', 'the device answered ' + expect + ' without properties');
        return properties;
      },
      { interval: self.interval, timeout: self.timeout }
    );
  });
};

/** Reads properties (`['Pow', 'Mod', …]`); resolves with `{ name: value }`. */
GreeDevice.prototype.status = function (columns) {
  var mac = this.mac;
  return this._request(function (cipher, key) {
    return protocol.statusRequest(mac, columns, cipher, key);
  }, 'dat');
};

/** Sets properties (`{ Pow: 1 }`); resolves with what the device reports back. */
GreeDevice.prototype.command = function (properties) {
  var mac = this.mac;
  return this._request(function (cipher, key) {
    return protocol.commandRequest(mac, properties, cipher, key);
  }, 'res');
};

GreeDevice.prototype.close = function () {
  this._closed = true;
};

/**
 * Broadcasts the scan (or sends it to one address) and collects the answers.
 * `options`: `address` (255.255.255.255), `timeout` (ms, 4000), `interval`
 * (ms between sends, 1000), `onDevice(info)`. Resolves with the devices,
 * one per MAC.
 */
function scan(channel, options) {
  var udp = datagram.wrap(channel);
  var settings = options || {};
  var address = settings.address || '255.255.255.255';
  var found = {};
  var list = [];
  var unsubscribe = udp.subscribe(function (message) {
    var info = protocol.parseScanReply(message.data, message.host, message.port);
    if (!info || found[info.mac]) return;
    found[info.mac] = info;
    list.push(info);
    if (typeof settings.onDevice === 'function') settings.onDevice(info);
  });
  var timeout = settings.timeout || 4000;
  var interval = settings.interval || 1000;
  var started = Date.now();
  function round() {
    if (Date.now() - started >= timeout) return Promise.resolve();
    try {
      udp.send(address, protocol.PORT, protocol.scanPayload());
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

module.exports = { GreeDevice: GreeDevice, scan: scan, exchange: exchange };
