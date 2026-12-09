// A first-generation device kept in a libs/entities store: /settings and
// /status over HTTP, control requests (/relay/N, /roller/N, /light/N,
// /color/N, /white/N), and CoIoT through the link's datagram channel.
//
// CoIoT is asked, not listened to (coiot.js): every few seconds a GET /cit/s
// goes to the device's address, and when the values in the answer change
// the status is read again over HTTP. Without the datagram channel, or when
// the device does not answer CoAP, /status is polled.

'use strict';

var common = require('./common.js');
var coiot = require('./coiot.js');
var blockEntities = require('./block-entities.js');

var COIOT_ASK = 3000;
/** CoIoT counts as working while an answer came within this time. */
var COIOT_ALIVE = 12000;
var POLL_COIOT = 30000;
var POLL_HTTP = 5000;
var REFRESH_DELAY = 200;
var TIMEOUT = 10000;

/**
 * `options`: `client` (net.create(link)), `store`, `host`, `port` (where HTTP
 * goes), `coapHost` (the device's IPv4 address in the gateway's network, for
 * CoIoT; null when unknown), `coiot` (a coiot.Channel or null), `info` (the
 * answer of GET /shelly), `auth` (`{ username, password }` or null), `name`,
 * `onState(state)` with `{ phase, transport, error }` as rpc-device.js, the
 * transport being `coiot` or `http`.
 */
function BlockDevice(options) {
  this.options = options;
  this.client = options.client;
  this.store = options.store;
  this.host = options.host;
  this.port = options.port || 80;
  this.info = options.info || {};
  this.auth = options.auth || null;
  this.coiot = options.coiot || null;
  this.coapHost = options.coapHost || null;
  this.key = common.macKey(this.info.mac);
  this.deviceId = 'shelly_' + this.key;
  this.binding = new common.Binding(this.store, this.deviceId);
  this.settings = null;
  this.status = null;
  this.closed = false;
  this.timers = { poll: null, ask: null, refresh: null };
  this.lastCoiot = 0;
  this.lastValues = '';
  this.unsubscribe = null;
  this.state = { phase: 'connecting', transport: 'http', error: null };
}

BlockDevice.prototype.report = function (change) {
  var next = { phase: this.state.phase, transport: this.state.transport, error: this.state.error };
  var keys = Object.keys(change);
  for (var i = 0; i < keys.length; i++) next[keys[i]] = change[keys[i]];
  if (next.phase === this.state.phase && next.transport === this.state.transport && next.error === this.state.error) return;
  this.state = next;
  if (typeof this.options.onState === 'function') this.options.onState(next);
};

/** GET `path` with `query`, as JSON; Basic authentication when a password is set. */
BlockDevice.prototype.http = function (path, query) {
  return this.client
    .json({
      host: this.host,
      port: this.port,
      path: path,
      query: query,
      timeout: TIMEOUT,
      auth: this.auth ? { username: this.auth.username || 'admin', password: this.auth.password || '', basic: true } : undefined,
    })
    .catch(function (error) {
      if (error && error.code === 'http_401') throw common.ShellyError('unauthorized', 'the user name or password is missing or wrong');
      throw error;
    });
};

/** A control request; its answer is the new status of that channel. */
BlockDevice.prototype.command = function (path, query, section) {
  var self = this;
  return this.http(path, query).then(function (answer) {
    if (common.isObject(answer) && section && self.status && Array.isArray(self.status[section[0]])) {
      var list = self.status[section[0]];
      list[section[1]] = common.merge(common.merge({}, list[section[1]] || {}), answer);
      self.binding.apply(self.status);
    }
    self.refreshSoon();
    return answer;
  });
};

BlockDevice.prototype.start = function () {
  var self = this;
  this.store.setDevice({ deviceId: this.deviceId, name: this.options.name || 'Shelly', manufacturer: 'Shelly', model: this.info.type || '' });
  if (this.coiot && this.coapHost) {
    this.unsubscribe = this.coiot.subscribe(this.coapHost, this.info.mac, function (message) {
      self.coiotMessage(message);
    });
    this.ask();
  }
  return this.load();
};

BlockDevice.prototype.load = function () {
  var self = this;
  this.report({ phase: 'connecting', error: null });
  return this.http('/settings')
    .then(function (settings) {
      self.settings = settings || {};
      return self.http('/status');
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

BlockDevice.prototype.describeDevice = function () {
  var device = (this.settings && this.settings.device) || {};
  this.store.setDevice({
    deviceId: this.deviceId,
    name: (this.settings && this.settings.name) || device.hostname || this.options.name || 'Shelly',
    manufacturer: 'Shelly',
    model: this.info.type || device.type || '',
    swVersion: this.info.fw || (this.settings && this.settings.fw) || '',
  });
};

BlockDevice.prototype.rebuild = function () {
  var self = this;
  this.binding.set(
    blockEntities.describe({
      key: this.key,
      model: this.info.type,
      settings: this.settings,
      status: this.status,
      command: function (path, query, section) {
        return self.command(path, query, section);
      },
    })
  );
};

BlockDevice.prototype.failed = function (error) {
  if (this.closed) return;
  if (error && error.code === 'unauthorized') {
    this.report({ phase: 'auth', error: error });
    return;
  }
  this.binding.setAvailable(false);
  this.report({ phase: 'offline', error: error || null });
  this.schedulePoll(POLL_HTTP);
};

/** Reads /status now (/settings too when the first read failed). */
BlockDevice.prototype.refresh = function () {
  var self = this;
  if (!this.settings || !this.status) return this.load();
  return this.http('/status').then(
    function (status) {
      self.status = status || {};
      self.rebuild();
      self.binding.apply(self.status);
      self.report({ phase: 'online', error: null });
    },
    function (error) {
      self.failed(error);
    }
  );
};

BlockDevice.prototype.refreshSoon = function () {
  var self = this;
  if (this.closed || this.timers.refresh) return;
  this.timers.refresh = setTimeout(function () {
    self.timers.refresh = null;
    self.refresh();
  }, REFRESH_DELAY);
};

BlockDevice.prototype.coiotAlive = function () {
  return this.lastCoiot > 0 && Date.now() - this.lastCoiot < COIOT_ALIVE;
};

BlockDevice.prototype.schedulePoll = function (delay) {
  var self = this;
  if (this.closed || this.state.phase === 'auth') return;
  clearTimeout(this.timers.poll);
  var wait = delay !== undefined ? delay : this.coiotAlive() ? POLL_COIOT : POLL_HTTP;
  this.timers.poll = setTimeout(function () {
    self.timers.poll = null;
    Promise.resolve(self.refresh()).then(function () {
      if (!self.timers.poll) self.schedulePoll();
    });
  }, wait);
};

/** Sends GET /cit/s and plans the next one. */
BlockDevice.prototype.ask = function () {
  var self = this;
  if (this.closed || !this.coiot) return;
  try {
    this.coiot.request(this.coapHost, 's');
  } catch (error) {
    // The channel is gone; HTTP polling goes on.
  }
  if (!this.coiotAlive() && this.lastCoiot > 0) this.report({ transport: 'http' });
  this.timers.ask = setTimeout(function () {
    self.timers.ask = null;
    self.ask();
  }, COIOT_ASK);
};

/** A CoIoT message of this device: a status (`G`) that changed triggers a read of /status. */
BlockDevice.prototype.coiotMessage = function (message) {
  var values = coiot.statusValues(message.payload);
  if (!values) return;
  var wasAlive = this.coiotAlive();
  this.lastCoiot = Date.now();
  if (this.state.phase === 'online') this.report({ transport: 'coiot' });
  var text = JSON.stringify(values);
  if (text !== this.lastValues) {
    var first = this.lastValues === '';
    this.lastValues = text;
    if (!first) this.refreshSoon();
  }
  if (!wasAlive && this.status) this.schedulePoll();
  if (this.state.phase === 'offline') this.refreshSoon();
};

BlockDevice.prototype.handle = function (call) {
  if (!this.binding.has(call.entityId)) return undefined;
  return this.binding.call(call);
};

/** Uses other credentials (null for none) and reads the device again. */
BlockDevice.prototype.setAuth = function (auth) {
  this.auth = auth || null;
  return this.load();
};

BlockDevice.prototype.close = function () {
  this.closed = true;
  clearTimeout(this.timers.poll);
  clearTimeout(this.timers.ask);
  clearTimeout(this.timers.refresh);
  if (this.unsubscribe) this.unsubscribe();
  this.unsubscribe = null;
};

module.exports = { BlockDevice: BlockDevice };
