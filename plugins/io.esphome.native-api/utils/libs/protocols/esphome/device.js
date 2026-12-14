// An ESPHome device kept in a store of libs/entities: connects (connection.js),
// reads the device info and the entities, subscribes to the states, carries
// out the store's calls and reconnects after a lost connection, as HA's
// ReconnectLogic does (aioesphomeapi reconnect_logic.py): a growing wait
// between tries, and none after an error that another try cannot fix (a
// wrong key, encryption needed, another device at the address).

'use strict';

var errors = require('./errors.js');
var connection = require('./connection.js');
var mapping = require('./mapping.js');
var messages = require('./messages.js');

var RETRY_FIRST = 1000;
var RETRY_MAX = 60000;

/**
 * `options`:
 *   link, host, port, psk, clientInfo, route   as for connection.js
 *   store          a store of libs/entities (required)
 *   deviceId       the store's id of the device (default "esphome")
 *   name           the device's ESPHome name: refuses another device at the address
 *   resolve        `function () → Promise<{ host, port }>` called before every try
 *                  after the first, e.g. to find the device again over mDNS
 *   includeDisabled  also show entities that are disabled by default
 *   reconnect      false: no further tries after a lost connection
 * Events (`on` returns a function that removes the listener):
 *   status   `{ status, error }`; status is connecting, online, offline or failed
 *   info     the DeviceInfoResponse, after each connection
 *   message  every message, as connection.js emits it
 */
function Device(options) {
  var settings = options || {};
  if (!settings.store) throw errors.EspError('bad_request', 'an ESPHome device needs the store of libs/entities');
  this.options = settings;
  this.store = settings.store;
  this.host = settings.host || null;
  this.port = settings.port || 6053;
  this.psk = settings.psk || null;
  this.mapper = new mapping.Mapper(this.store, {
    deviceId: settings.deviceId,
    name: settings.name,
    includeDisabled: settings.includeDisabled,
  });
  this.status = 'new';
  this.error = null;
  this.info = null;
  this.connection = null;
  this.retryTimer = null;
  this.retryWait = RETRY_FIRST;
  this.stopped = false;
  this.tries = 0;
  this.listeners = { status: [], info: [], message: [] };
}

Device.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw errors.EspError('bad_request', 'a device has the events status, info and message');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Device.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Device.prototype.setStatus = function (status, error) {
  this.status = status;
  this.error = error || null;
  this.emit('status', { status: status, error: this.error });
};

/**
 * Connects and keeps the connection. Resolves with the DeviceInfoResponse
 * once the entities are in the store; rejects with the first error (the
 * tries go on unless it is fatal, errors.isFatal, or `reconnect` is false).
 * Sets the store's call handler; see handle() for several devices in one store.
 */
Device.prototype.start = function () {
  var self = this;
  this.stopped = false;
  this.store.handle(function (call) {
    return self.handle(call);
  });
  return this.attempt();
};

Device.prototype.attempt = function () {
  var self = this;
  this.retryTimer = null;
  if (this.stopped) return Promise.reject(errors.EspError('closed', 'the device was stopped'));
  this.tries += 1;
  this.setStatus('connecting');
  var where = this.tries > 1 && typeof this.options.resolve === 'function' ? Promise.resolve(this.options.resolve()) : Promise.resolve(null);
  return where
    .then(function (found) {
      if (self.stopped) throw errors.EspError('closed', 'the device was stopped');
      if (found && found.host) {
        self.host = found.host;
        if (found.port) self.port = found.port;
      }
      if (!self.host) throw errors.EspError('not_found', 'the address of the device is not known');
      return self.open();
    })
    .then(
      function (info) {
        self.retryWait = RETRY_FIRST;
        return info;
      },
      function (error) {
        self.failed(error);
        throw error;
      }
    );
};

Device.prototype.open = function () {
  var self = this;
  var conn = new connection.Connection({
    link: this.options.link,
    host: this.host,
    port: this.port,
    psk: this.psk,
    clientInfo: this.options.clientInfo,
    expectedName: this.options.name || null,
    route: this.options.route,
  });
  this.connection = conn;
  var opened = false;
  conn.on('message', function (event) {
    if (messages.STATE_KINDS[event.name]) self.mapper.state(event.name, event.message);
    self.emit('message', event);
  });
  conn.on('close', function (info) {
    if (self.connection !== conn) return;
    self.connection = null;
    self.mapper.setAvailable(false);
    if (opened) self.failed(info.error);
  });
  return conn
    .open()
    .then(function () {
      return Promise.all([conn.deviceInfo(), conn.listEntities()]);
    })
    .then(function (results) {
      if (self.stopped || self.connection !== conn) throw errors.EspError('closed', 'the device was stopped');
      var info = results[0];
      self.info = info;
      self.mapper.setDevice(info);
      self.mapper.setEntities(results[1].entities, results[1].services, conn);
      conn.subscribeStates();
      opened = true;
      self.setStatus('online');
      self.emit('info', info);
      return info;
    })
    .catch(function (error) {
      if (self.connection === conn) self.connection = null;
      conn.close(error);
      throw error;
    });
};

/** After a lost connection or a failed try: wait and try again, unless the error is fatal. */
Device.prototype.failed = function (error) {
  if (this.stopped) {
    this.setStatus('offline');
    return;
  }
  if (error && errors.isFatal(error)) {
    this.setStatus('failed', error);
    return;
  }
  if (this.options.reconnect === false) {
    this.setStatus('offline', error);
    return;
  }
  this.setStatus('offline', error);
  if (this.retryTimer !== null) return;
  var self = this;
  var wait = this.retryWait;
  this.retryWait = Math.min(this.retryWait * 2, RETRY_MAX);
  this.retryTimer = setTimeout(function () {
    self.attempt().catch(function () {
      return null;
    });
  }, wait);
};

/** Tries at once instead of waiting (e.g. when the page is shown again). */
Device.prototype.retry = function () {
  if (this.stopped || this.connection || this.status === 'connecting') return Promise.resolve(this.info);
  if (this.retryTimer !== null) clearTimeout(this.retryTimer);
  this.retryTimer = null;
  this.retryWait = RETRY_FIRST;
  return this.attempt();
};

/** Changes the key (base64) for the next try; null for plaintext. */
Device.prototype.setKey = function (psk) {
  this.psk = psk || null;
};

/** Closes the connection politely and stops trying. */
Device.prototype.stop = function () {
  this.stopped = true;
  if (this.retryTimer !== null) clearTimeout(this.retryTimer);
  this.retryTimer = null;
  var conn = this.connection;
  this.connection = null;
  this.mapper.setAvailable(false);
  this.setStatus('offline');
  return conn ? conn.disconnect() : Promise.resolve();
};

/** Whether a store call is for this device's entities. */
Device.prototype.owns = function (entityId) {
  return this.mapper.owns(entityId);
};

/** Carries out a store call (`{ entityId, service, data }`). */
Device.prototype.handle = function (call) {
  var conn = this.connection;
  if (!conn || conn.state !== 'open') {
    return Promise.reject(errors.EspError('not_connected', 'the device is not connected'));
  }
  try {
    this.mapper.call(call, function (name, fields) {
      conn.send(name, fields);
    });
  } catch (error) {
    return Promise.reject(error);
  }
  return Promise.resolve();
};

/** Sends a message by name on the open connection (for what the mapping does not cover). */
Device.prototype.send = function (name, fields) {
  if (!this.connection || this.connection.state !== 'open') throw errors.EspError('not_connected', 'the device is not connected');
  this.connection.send(name, fields);
};

module.exports = {
  Device: Device,
};
