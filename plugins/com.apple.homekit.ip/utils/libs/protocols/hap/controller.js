// One paired accessory kept connected: Pair Verify on every connection, the
// accessory database, events for every characteristic that has them, polling
// for the others, and reconnecting with a growing pause (0.5 s to 60 s, as
// aiohomekit 4.0.1 does), finding the accessory again by its pairing id when
// its address changed.

'use strict';

var crypto = require('../../crypto/index.js');
var client = require('./client.js');
var model = require('./model.js');
var types = require('./types.js');
var HapError = require('./errors.js').HapError;

var POLL_MS = 60000;
var FIRST_RETRY_MS = 500;
var MAX_RETRY_MS = 60000;

/**
 * `options`: `pairing`, `host`, `port`, `link`, `route`, `timeout`,
 * `pollInterval` (ms, default 60000), `locate()` (returns a Promise of `{
 * host, port }` or null: where the accessory is now, for example
 * discovery.find; called before every reconnect).
 *
 * Events (`on(name, listener)` returns the function that removes it):
 *   state   `{ state, error }`: connecting, connected, disconnected (it
 *           retries), unpaired (the accessory no longer knows this
 *           controller; it stops), closed
 *   model   the database (model.parse) after every connection
 *   values  `{ "aid.iid": value }` that changed
 */
function Controller(options) {
  this.options = options || {};
  this.host = this.options.host;
  this.port = this.options.port;
  this.pairing = this.options.pairing;
  this.pollInterval = this.options.pollInterval > 0 ? this.options.pollInterval : POLL_MS;
  this.state = 'idle';
  this.error = null;
  this.client = null;
  this.model = null;
  this.values = {};
  this.retryMs = FIRST_RETRY_MS;
  this.retryTimer = null;
  this.pollTimer = null;
  this.listeners = { state: [], model: [], values: [] };
}

Controller.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw HapError('bad_request', 'a controller has the events state, model and values');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Controller.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Controller.prototype.setState = function (state, error) {
  this.state = state;
  this.error = error || null;
  this.emit('state', { state: state, error: this.error });
};

/** Takes values from the accessory; emits the ones that changed. */
Controller.prototype.merge = function (changes) {
  var changed = {};
  var any = false;
  var keys = Object.keys(changes);
  for (var i = 0; i < keys.length; i++) {
    var value = changes[keys[i]];
    var c = this.model ? this.model.characteristics[keys[i]] : null;
    if (c && c.format === 'bool' && (value === 0 || value === 1)) value = value === 1;
    if (this.values[keys[i]] === value) continue;
    this.values[keys[i]] = value;
    changed[keys[i]] = value;
    any = true;
  }
  if (any) this.emit('values', changed);
};

Controller.prototype.start = function () {
  if (this.state === 'connecting' || this.state === 'connected') return;
  this.connect();
};

Controller.prototype.connect = function () {
  var self = this;
  if (this.state === 'closed' || this.state === 'unpaired') return;
  this.setState('connecting');
  var locate = typeof this.options.locate === 'function' && this.retryMs > FIRST_RETRY_MS ? this.options.locate() : null;
  Promise.resolve(locate)
    .then(function (where) {
      if (where && where.host && where.port) {
        self.host = where.host;
        self.port = where.port;
      }
      return crypto.random.ready();
    })
    .then(function () {
      return client.connect({
        host: self.host,
        port: self.port,
        pairing: self.pairing,
        link: self.options.link,
        route: self.options.route,
        timeout: self.options.timeout,
      });
    })
    .then(function (session) {
      if (self.state === 'closed') {
        session.close();
        return null;
      }
      self.client = session;
      session.on('event', function (changes) {
        var values = {};
        for (var i = 0; i < changes.length; i++) values[client.key(changes[i].aid, changes[i].iid)] = changes[i].value;
        self.merge(values);
      });
      session.on('close', function (info) {
        if (self.client !== session) return;
        self.client = null;
        self.lost(info.error || HapError('closed', 'the accessory closed the connection'));
      });
      return session.accessories().then(function (list) {
        self.model = model.parse(list);
        self.emit('model', self.model);
        var initial = {};
        var keys = Object.keys(self.model.characteristics);
        for (var k = 0; k < keys.length; k++) {
          var c = self.model.characteristics[keys[k]];
          if (c.can('pr') && c.value !== undefined && c.value !== null) initial[c.key] = c.value;
        }
        self.merge(initial);
        return session.subscribe(self.eventIds(), true);
      });
    })
    .then(function (subscribed) {
      if (subscribed === null || !self.client) return;
      self.retryMs = FIRST_RETRY_MS;
      self.setState('connected');
      self.schedulePoll();
    })
    .catch(function (error) {
      if (self.client) {
        var current = self.client;
        self.client = null;
        current.close();
      }
      self.lost(error);
    });
};

/** [aid, iid] of every characteristic with events. */
Controller.prototype.eventIds = function () {
  var out = [];
  var keys = this.model ? Object.keys(this.model.characteristics) : [];
  for (var i = 0; i < keys.length; i++) {
    var c = this.model.characteristics[keys[i]];
    if (c.can('ev') && c.can('pr')) out.push([c.aid, c.iid]);
  }
  return out;
};

/** "aid.iid" of the readable characteristics without events. */
Controller.prototype.pollKeys = function () {
  var out = [];
  var keys = this.model ? Object.keys(this.model.characteristics) : [];
  for (var i = 0; i < keys.length; i++) {
    var c = this.model.characteristics[keys[i]];
    if (c.can('pr') && !c.can('ev') && c.type !== types.CHARACTERISTIC.IDENTIFY) out.push(c.key);
  }
  return out;
};

Controller.prototype.schedulePoll = function () {
  var self = this;
  if (this.pollTimer !== null) clearTimeout(this.pollTimer);
  this.pollTimer = setTimeout(function () {
    self.pollTimer = null;
    if (self.state !== 'connected') return;
    var keys = self.pollKeys();
    var done = keys.length > 0 ? self.refresh(keys) : Promise.resolve();
    done.then(null, function () {}).then(function () {
      if (self.state === 'connected') self.schedulePoll();
    });
  }, this.pollInterval);
};

Controller.prototype.lost = function (error) {
  var self = this;
  if (this.pollTimer !== null) clearTimeout(this.pollTimer);
  this.pollTimer = null;
  if (this.state === 'closed' || this.state === 'unpaired') return;
  if (error && error.code === 'authentication') {
    this.setState('unpaired', error);
    return;
  }
  this.setState('disconnected', error);
  if (this.retryTimer !== null) clearTimeout(this.retryTimer);
  var wait = this.retryMs;
  this.retryMs = Math.min(MAX_RETRY_MS, Math.round(this.retryMs * 1.5));
  this.retryTimer = setTimeout(function () {
    self.retryTimer = null;
    self.connect();
  }, wait);
};

/** Reconnects now when it is waiting to retry (for example after discovery saw the accessory again). */
Controller.prototype.reconnectSoon = function () {
  if (this.state !== 'disconnected') return;
  if (this.retryTimer !== null) clearTimeout(this.retryTimer);
  this.retryTimer = null;
  this.connect();
};

function unavailable() {
  return HapError('unavailable', 'the accessory is not connected');
}

/** Reads characteristics now ("aid.iid" keys; all readable ones without `keys`) and merges the values. */
Controller.prototype.refresh = function (keys) {
  var self = this;
  if (!this.client) return Promise.reject(unavailable());
  var list = keys || Object.keys(this.model.characteristics).filter(function (k) {
    return self.model.characteristics[k].can('pr');
  });
  return this.client.get(list).then(function (result) {
    var values = {};
    var got = Object.keys(result);
    for (var i = 0; i < got.length; i++) if ('value' in result[got[i]]) values[got[i]] = result[got[i]].value;
    self.merge(values);
    return result;
  });
};

/**
 * Writes `[{ aid, iid, value }]` (or `{ key: "aid.iid", value }`), each value
 * coerced to its characteristic. Resolves when every write succeeded;
 * rejects with `write` and the failed rows otherwise. Readable values that
 * were written are taken as the new values, as aiohomekit does.
 */
Controller.prototype.write = function (writes) {
  var self = this;
  if (!this.client) return Promise.reject(unavailable());
  var rows = [];
  for (var i = 0; i < writes.length; i++) {
    var k = writes[i].key || writes[i].aid + '.' + writes[i].iid;
    var c = this.model.characteristics[k];
    if (!c) return Promise.reject(HapError('bad_request', 'the accessory has no characteristic ' + k));
    rows.push({ aid: c.aid, iid: c.iid, value: c.coerce(writes[i].value), key: k, readable: c.can('pr') });
  }
  return this.client.put(rows).then(function (failed) {
    var bad = {};
    for (var f = 0; f < failed.length; f++) bad[failed[f].aid + '.' + failed[f].iid] = true;
    var values = {};
    for (var r = 0; r < rows.length; r++) if (rows[r].readable && !bad[rows[r].key]) values[rows[r].key] = rows[r].value;
    self.merge(values);
    if (failed.length > 0) {
      throw HapError('write', 'the accessory refused: ' + failed.map(function (row) {
        return row.aid + '.' + row.iid + ' ' + row.description;
      }).join(', '), { failed: failed });
    }
  });
};

/** Writes Identify of the first accessory (the accessory blinks or beeps). */
Controller.prototype.identify = function () {
  if (!this.model) return Promise.reject(unavailable());
  for (var a = 0; a < this.model.accessories.length; a++) {
    var info = this.model.accessories[a].service(types.SERVICE.ACCESSORY_INFORMATION);
    var c = info ? info.get(types.CHARACTERISTIC.IDENTIFY) : null;
    if (c) return this.write([{ aid: c.aid, iid: c.iid, value: true }]);
  }
  return Promise.reject(HapError('unsupported', 'the accessory has no Identify characteristic'));
};

/** Removes this controller's pairing from the accessory and stops. */
Controller.prototype.unpair = function () {
  var self = this;
  if (!this.client) return Promise.reject(unavailable());
  var session = this.client;
  return session.removePairing().then(function () {
    self.close();
  });
};

Controller.prototype.close = function () {
  if (this.state === 'closed') return;
  if (this.retryTimer !== null) clearTimeout(this.retryTimer);
  if (this.pollTimer !== null) clearTimeout(this.pollTimer);
  this.retryTimer = null;
  this.pollTimer = null;
  var session = this.client;
  this.client = null;
  this.setState('closed');
  if (session) session.close();
};

function create(options) {
  return new Controller(options);
}

module.exports = {
  Controller: Controller,
  create: create,
};
