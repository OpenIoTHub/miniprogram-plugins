// A second-generation device kept in a libs/entities store: Shelly.GetConfig
// and Shelly.GetStatus at the start, NotifyStatus / NotifyFullStatus over the
// WebSocket afterwards, a slow poll for what is not notified (as Home
// Assistant does), and HTTP polling while the WebSocket is down.

'use strict';

var common = require('./common.js');
var rpc = require('./rpc.js');
var rpcEntities = require('./rpc-entities.js');

var POLL_LIVE = 60000;
var POLL_HTTP = 5000;
var RECONNECT = [2000, 5000, 10000, 30000];

/**
 * `options`: `client` (net.create(link)), `store`, `host`, `port`, `info`
 * (the answer of GET /shelly), `password` (or null), `name` (shown until the
 * device's own name is known), `onState(state)`, `onEvent(event)`.
 *
 * `state` is `{ phase, transport, error }`: phase `connecting`, `online`,
 * `offline` or `auth` (a password is needed or wrong); transport `websocket`
 * (notified) or `http` (polled).
 */
function RpcDevice(options) {
  this.options = options;
  this.client = options.client;
  this.store = options.store;
  this.host = options.host;
  this.port = options.port || 80;
  this.info = options.info || {};
  this.key = common.macKey(this.info.mac);
  this.deviceId = 'shelly_' + this.key;
  this.binding = new common.Binding(this.store, this.deviceId);
  this.config = null;
  this.status = null;
  this.closed = false;
  this.timers = { poll: null, reconnect: null };
  this.attempt = 0;
  this.state = { phase: 'connecting', transport: 'http', error: null };
  this.rpc = new rpc.RpcClient({
    client: this.client,
    host: this.host,
    port: this.port,
    password: options.password || null,
    realm: this.info.auth_domain || this.info.id || '',
  });
  var self = this;
  this.rpc.onNotification(function (method, params) {
    self.notified(method, params);
  });
  this.rpc.onClose(function () {
    if (self.closed) return;
    self.report({ transport: 'http' });
    self.schedulePoll(0);
    self.scheduleReconnect();
  });
}

RpcDevice.prototype.report = function (change) {
  var next = { phase: this.state.phase, transport: this.state.transport, error: this.state.error };
  var keys = Object.keys(change);
  for (var i = 0; i < keys.length; i++) next[keys[i]] = change[keys[i]];
  this.state = next;
  if (typeof this.options.onState === 'function') this.options.onState(next);
};

RpcDevice.prototype.call = function (method, params) {
  return this.rpc.call(method, params);
};

/** Starts: the WebSocket, then the first full read. Resolves when the device was read once (or the attempt failed). */
RpcDevice.prototype.start = function () {
  var self = this;
  this.store.setDevice({ deviceId: this.deviceId, name: this.options.name || this.info.name || this.info.id || 'Shelly', manufacturer: 'Shelly', model: this.info.model || '' });
  this.report({ phase: 'connecting', error: null });
  return this.rpc
    .open()
    .then(
      function () {
        self.attempt = 0;
        self.report({ transport: 'websocket' });
      },
      function () {
        self.report({ transport: 'http' });
        self.scheduleReconnect();
      }
    )
    .then(function () {
      return self.load();
    });
};

/** Reads the device info, configuration and status, and makes the entities. */
RpcDevice.prototype.load = function () {
  var self = this;
  return this.rpc
    .call('Shelly.GetDeviceInfo')
    .then(function (info) {
      if (info) {
        self.info = common.merge(common.merge({}, self.info), info);
        self.rpc.setPassword(self.rpc.password, info.auth_domain || info.id);
      }
      return self.rpc.call('Shelly.GetConfig');
    })
    .then(function (config) {
      self.config = config || {};
      return self.rpc.call('Shelly.GetStatus');
    })
    .then(function (status) {
      self.status = status || {};
      self.describeDevice();
      self.rebuild();
      self.binding.apply(self.status);
      self.report({ phase: 'online', error: null });
      self.schedulePoll();
    })
    .catch(function (error) {
      self.failed(error);
    });
};

RpcDevice.prototype.describeDevice = function () {
  var sys = (this.config && this.config.sys && this.config.sys.device) || {};
  var model = [this.info.app, this.info.model].filter(Boolean).join(' ');
  this.store.setDevice({
    deviceId: this.deviceId,
    name: sys.name || this.info.name || this.options.name || this.info.id || 'Shelly',
    manufacturer: 'Shelly',
    model: model,
    swVersion: this.info.ver || this.info.fw_id || '',
  });
};

RpcDevice.prototype.rebuild = function () {
  var self = this;
  this.binding.set(
    rpcEntities.describe({
      key: this.key,
      config: this.config,
      status: this.status,
      call: function (method, params) {
        return self.call(method, params);
      },
    })
  );
};

RpcDevice.prototype.failed = function (error) {
  if (this.closed) return;
  if (error && error.code === 'unauthorized') {
    this.report({ phase: 'auth', error: error });
    return;
  }
  this.binding.setAvailable(false);
  this.report({ phase: 'offline', error: error || null });
  this.schedulePoll(POLL_HTTP);
};

/** A notification from the WebSocket. */
RpcDevice.prototype.notified = function (method, params) {
  if (!params || typeof params !== 'object') return;
  if (method === 'NotifyFullStatus') {
    this.status = common.merge({}, params);
    delete this.status.ts;
    if (this.config) {
      this.rebuild();
      this.binding.apply(this.status);
    }
    return;
  }
  if (method === 'NotifyStatus') {
    if (!this.status) return;
    var change = common.merge({}, params);
    delete change.ts;
    var added = Object.keys(change).some(function (key) {
      return this.status[key] === undefined;
    }, this);
    common.merge(this.status, change);
    if (added) this.rebuild();
    this.binding.apply(this.status);
    return;
  }
  if (method === 'NotifyEvent') {
    var events = Array.isArray(params.events) ? params.events : [];
    var reload = false;
    for (var i = 0; i < events.length; i++) {
      if (events[i] && events[i].event === 'config_changed') reload = true;
      if (typeof this.options.onEvent === 'function') this.options.onEvent(events[i]);
    }
    if (reload) this.reloadConfig();
  }
};

RpcDevice.prototype.reloadConfig = function () {
  var self = this;
  this.rpc.call('Shelly.GetConfig').then(
    function (config) {
      self.config = config || {};
      self.describeDevice();
      self.rebuild();
      if (self.status) self.binding.apply(self.status);
    },
    function () {
      // The next poll tries again.
    }
  );
};

/** Reads the status now. */
RpcDevice.prototype.refresh = function () {
  var self = this;
  if (!this.config) return this.load();
  return this.rpc.call('Shelly.GetStatus').then(
    function (status) {
      var before = Object.keys(self.status || {}).sort().join(',');
      self.status = common.merge(self.status || {}, status || {});
      if (Object.keys(self.status).sort().join(',') !== before) self.rebuild();
      self.binding.apply(self.status);
      if (self.state.phase !== 'online') self.report({ phase: 'online', error: null });
    },
    function (error) {
      self.failed(error);
    }
  );
};

RpcDevice.prototype.schedulePoll = function (delay) {
  var self = this;
  if (this.closed || this.state.phase === 'auth') return;
  clearTimeout(this.timers.poll);
  var wait = delay !== undefined ? delay : this.rpc.connected ? POLL_LIVE : POLL_HTTP;
  this.timers.poll = setTimeout(function () {
    self.timers.poll = null;
    Promise.resolve(self.refresh()).then(function () {
      if (!self.timers.poll) self.schedulePoll();
    });
  }, wait);
};

RpcDevice.prototype.scheduleReconnect = function () {
  var self = this;
  if (this.closed || this.timers.reconnect) return;
  var wait = RECONNECT[Math.min(this.attempt, RECONNECT.length - 1)];
  this.attempt += 1;
  this.timers.reconnect = setTimeout(function () {
    self.timers.reconnect = null;
    if (self.closed || self.rpc.connected) return;
    self.rpc.open().then(
      function () {
        self.attempt = 0;
        self.report({ transport: 'websocket' });
        self.refresh().then(function () {
          self.schedulePoll();
        });
      },
      function () {
        self.scheduleReconnect();
      }
    );
  }, wait);
};

/** Carries out a call of the store for one of this device's entities, or returns undefined. */
RpcDevice.prototype.handle = function (call) {
  if (!this.binding.has(call.entityId)) return undefined;
  var self = this;
  var done = this.binding.call(call);
  if (!this.rpc.connected) {
    return Promise.resolve(done).then(function (result) {
      self.schedulePoll(300);
      return result;
    });
  }
  return done;
};

/** Uses another password (null for none) and reads the device again. */
RpcDevice.prototype.setPassword = function (password) {
  this.rpc.setPassword(password || null, this.info.auth_domain || this.info.id);
  this.report({ phase: 'connecting', error: null });
  return this.load();
};

RpcDevice.prototype.close = function () {
  this.closed = true;
  clearTimeout(this.timers.poll);
  clearTimeout(this.timers.reconnect);
  this.rpc.close();
};

module.exports = { RpcDevice: RpcDevice };
