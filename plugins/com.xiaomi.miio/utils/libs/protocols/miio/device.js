// A miIO device: the hello handshake, encrypted requests with their answers,
// and the two command sets on top of it, the miIO one (`get_prop`,
// `set_power`, …) and MIoT properties and actions after the device's spec
// (https://miot-spec.org: a service `siid`, a property `piid`, an action
// `aiid`). Written after python-miio 0.5.12 (miio/miioprotocol.py,
// miio/device.py, miio/miot_device.py), not copied from it.

'use strict';

var packet = require('./packet.js');
var MiioError = require('./errors.js').MiioError;

var DEFAULT_TIMEOUT = 5000;
var DEFAULT_RETRIES = 2;
/** Answers to an id the device already saw come from its cache; -9999 asks for a fresh id. */
var ID_SKIP = 100;
var MAX_ID = 9999;
/** How long a handshake stays good before the next request does another one. */
var HANDSHAKE_AGE = 120000;
var MIOT_BATCH = 15;

/**
 * `options`: `transport` (transport.open()), `host`, `port` (54321),
 * `token` (32 hex digits), `deviceId` (when known: skips nothing, the
 * handshake still gives the stamp), `timeout` (ms per attempt, 5000),
 * `retries` (2), `model` (when known).
 */
function Device(options) {
  var settings = options || {};
  if (!settings.transport) throw MiioError('bad_request', 'a device needs a transport');
  if (typeof settings.host !== 'string' || settings.host === '') throw MiioError('bad_request', 'a device needs a host');
  this.transport = settings.transport;
  this.host = settings.host;
  this.port = settings.port || packet.PORT;
  this.secrets = settings.token ? packet.keys(settings.token) : null;
  this.deviceId = typeof settings.deviceId === 'number' ? settings.deviceId : null;
  this.model = settings.model || null;
  this.timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  this.retries = settings.retries >= 0 ? settings.retries : DEFAULT_RETRIES;
  this.stamp = null;
  this.stampAt = 0;
  this.nextId = 1 + Math.floor(Math.random() * 8000);
  this.queue = Promise.resolve();
  this.closed = false;
  this.waiters = [];
  var self = this;
  this.off = this.transport.onMessage(function (message) {
    self.receive(message);
  });
}

Device.prototype.receive = function (message) {
  if (message.host !== this.host || message.port !== this.port) return;
  var waiters = this.waiters.slice();
  for (var i = 0; i < waiters.length; i++) {
    if (waiters[i](message.data)) return;
  }
};

/** Waits for a datagram that `accept(data)` takes (returns true); rejects with `timeout`. */
Device.prototype.wait = function (accept, timeout, what) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var timer = null;
    function done() {
      var index = self.waiters.indexOf(waiter);
      if (index >= 0) self.waiters.splice(index, 1);
      if (timer !== null) clearTimeout(timer);
    }
    function waiter(data) {
      var outcome;
      try {
        outcome = accept(data);
      } catch (error) {
        done();
        reject(error);
        return true;
      }
      if (outcome === undefined) return false;
      done();
      resolve(outcome);
      return true;
    }
    self.waiters.push(waiter);
    timer = setTimeout(function () {
      done();
      reject(MiioError('timeout', what + ' ' + self.host + ' did not answer within ' + timeout + ' ms'));
    }, timeout);
  });
};

/**
 * Sends the hello and reads the device id and stamp from the answer.
 * Resolves with `{ deviceId, stamp, token }` (token: what a device that is
 * not set up yet gives away, else null).
 */
Device.prototype.handshake = function () {
  var self = this;
  if (this.closed) return Promise.reject(MiioError('closed', 'the device was closed'));
  var answer = this.wait(
    function (data) {
      var hello = packet.parseHello(data);
      return hello || undefined;
    },
    this.timeout,
    'the hello to'
  );
  try {
    this.transport.send(this.host, this.port, packet.hello());
  } catch (error) {
    return Promise.reject(error);
  }
  return answer.then(function (hello) {
    self.deviceId = hello.deviceId;
    self.stamp = hello.stamp;
    self.stampAt = Date.now();
    return hello;
  });
};

Device.prototype.takeId = function () {
  var id = this.nextId;
  this.nextId = id >= MAX_ID ? 1 : id + 1;
  return id;
};

Device.prototype.currentStamp = function () {
  return this.stamp + 1 + Math.floor((Date.now() - this.stampAt) / 1000);
};

/** One attempt: handshake when needed, send, wait for the answer with this id. */
Device.prototype.attempt = function (method, params, fresh) {
  var self = this;
  var ready =
    fresh || this.stamp === null || Date.now() - this.stampAt > HANDSHAKE_AGE ? this.handshake() : Promise.resolve();
  return ready.then(function () {
    var id = self.takeId();
    var request = { id: id, method: method, params: params === undefined ? [] : params };
    var bytesOut = packet.encode(self.secrets, self.deviceId, self.currentStamp(), request);
    var answer = self.wait(
      function (data) {
        var decoded = packet.decode(self.secrets, data);
        if (!decoded.data) return undefined;
        var message = packet.parseJson(decoded.data);
        if (!message || message.id !== id) return undefined;
        self.stamp = decoded.header.stamp;
        self.stampAt = Date.now();
        return message;
      },
      self.timeout,
      method + ' to'
    );
    self.transport.send(self.host, self.port, bytesOut);
    return answer;
  });
};

/**
 * Sends a command and resolves with its `result`. Retries `retries` times
 * with a new handshake when the device does not answer, and once with an id
 * further on when it answers -9999 (it already saw that id). A device error
 * rejects with `device` and `deviceCode`.
 */
Device.prototype.send = function (method, params, options) {
  var self = this;
  if (typeof method !== 'string' || method === '') return Promise.reject(MiioError('bad_request', 'a method is a string'));
  if (!this.secrets) return Promise.reject(MiioError('bad_token', 'the device has no token'));
  var retries = options && options.retries >= 0 ? options.retries : this.retries;
  function run(left, fresh, skipped) {
    if (self.closed) return Promise.reject(MiioError('closed', 'the device was closed'));
    return self.attempt(method, params, fresh).then(
      function (message) {
        if (message.error) {
          var code = message.error.code;
          if (code === -9999 && !skipped) {
            self.nextId = (self.nextId + ID_SKIP) % MAX_ID || 1;
            return run(left, false, true);
          }
          throw MiioError('device', method + ': ' + (message.error.message || 'error ' + code), {
            deviceCode: code,
          });
        }
        return message.result;
      },
      function (error) {
        if (error.code === 'timeout' && left > 0) return run(left - 1, true, skipped);
        throw error;
      }
    );
  }
  var result = this.queue.then(function () {
    return run(retries, false, false);
  });
  this.queue = result.then(
    function () {},
    function () {}
  );
  return result;
};

/** `miIO.info`: `{ model, fw_ver, hw_ver, mac, token?, ap, netif, … }`. Sets `model`. */
Device.prototype.info = function () {
  var self = this;
  return this.send('miIO.info').then(function (info) {
    if (info && typeof info.model === 'string') self.model = info.model;
    return info;
  });
};

/**
 * `get_prop` of the miIO command set, `batch` names per request (devices
 * accept from 1 to about 16). Resolves with `{ name: value }`; a name the
 * device does not know is null.
 */
Device.prototype.getProp = function (names, batch) {
  var self = this;
  var size = batch > 0 ? batch : names.length;
  var chunks = [];
  for (var i = 0; i < names.length; i += size) chunks.push(names.slice(i, i + size));
  var values = {};
  return chunks
    .reduce(function (previous, chunk) {
      return previous.then(function () {
        return self.send('get_prop', chunk).then(function (result) {
          var list = Array.isArray(result) ? result : [];
          for (var j = 0; j < chunk.length; j++) {
            values[chunk[j]] = list[j] === undefined || list[j] === '' ? null : list[j];
          }
        });
      });
    }, Promise.resolve())
    .then(function () {
      return values;
    });
};

function didOf(item) {
  return item.key !== undefined ? String(item.key) : item.siid + '-' + item.piid;
}

/**
 * MIoT `get_properties`. `list` is `[{ siid, piid, key? }]`; resolves with
 * `{ key: value }` (key defaults to `siid-piid`). A property the device
 * answers with a code other than 0 is null; `errors` of the result lists them.
 */
Device.prototype.getProperties = function (list, batch) {
  var self = this;
  var size = batch > 0 ? batch : MIOT_BATCH;
  var values = {};
  var errors = {};
  var chunks = [];
  for (var i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
  return chunks
    .reduce(function (previous, chunk) {
      return previous.then(function () {
        var params = chunk.map(function (item) {
          return { did: didOf(item), siid: item.siid, piid: item.piid };
        });
        return self.send('get_properties', params).then(function (result) {
          var answers = Array.isArray(result) ? result : [];
          for (var j = 0; j < chunk.length; j++) {
            var key = didOf(chunk[j]);
            var answer = null;
            for (var k = 0; k < answers.length; k++) {
              var a = answers[k];
              if (a && a.siid === chunk[j].siid && a.piid === chunk[j].piid) answer = a;
            }
            if (answer && (answer.code === 0 || answer.code === undefined)) {
              values[key] = answer.value === undefined ? null : answer.value;
            } else {
              values[key] = null;
              errors[key] = answer ? answer.code : 'missing';
            }
          }
        });
      });
    }, Promise.resolve())
    .then(function () {
      Object.defineProperty(values, 'errors', { value: errors, enumerable: false });
      return values;
    });
};

/**
 * MIoT `set_properties`: `list` is `[{ siid, piid, value, key? }]`. Rejects
 * with `device` when the device refuses one (code other than 0).
 */
Device.prototype.setProperties = function (list) {
  var params = list.map(function (item) {
    return { did: didOf(item), siid: item.siid, piid: item.piid, value: item.value };
  });
  return this.send('set_properties', params).then(function (result) {
    var answers = Array.isArray(result) ? result : [];
    for (var i = 0; i < answers.length; i++) {
      if (answers[i] && answers[i].code !== undefined && answers[i].code !== 0) {
        throw MiioError('device', 'set_properties: property ' + answers[i].siid + '.' + answers[i].piid + ' refused with ' + answers[i].code, {
          deviceCode: answers[i].code,
        });
      }
    }
    return answers;
  });
};

/** MIoT `action` `aiid` of service `siid` with the input values `inputs`. Resolves with `out`. */
Device.prototype.action = function (siid, aiid, inputs) {
  return this.send('action', { did: 'call-' + siid + '-' + aiid, siid: siid, aiid: aiid, in: inputs || [] }).then(function (result) {
    if (result && result.code !== undefined && result.code !== 0) {
      throw MiioError('device', 'action ' + siid + '.' + aiid + ' refused with ' + result.code, { deviceCode: result.code });
    }
    return result && result.out !== undefined ? result.out : result;
  });
};

/** Stops listening; pending requests end with `timeout`. The transport stays open. */
Device.prototype.close = function () {
  this.closed = true;
  if (this.off) this.off();
  this.off = null;
};

module.exports = { Device: Device };
