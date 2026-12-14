// Several Midea appliances in one entities store: discovery over the link's
// datagram channel, TCP connections through libs/net, the protocol 3 token
// and key the user typed in, polling and the store's calls.

'use strict';

var net = require('../../net/index.js');
var datagram = require('./datagram.js');
var protocol = require('./protocol.js');
var device = require('./device.js');
var ac = require('./ac.js');
var dehumidifier = require('./dehumidifier.js');

var MideaError = protocol.MideaError;

var APPLIANCES = {
  ac: { type: 0xac, model: ac.AirConditioner, attach: ac.attach, name: { en: 'Air conditioner', zh: '空调' } },
  a1: { type: 0xa1, model: dehumidifier.Dehumidifier, attach: dehumidifier.attach, name: { en: 'Dehumidifier', zh: '除湿机' } }
};

/** Whether the library drives an appliance type (`'ac'`, `'a1'` or a number). */
function supported(type) {
  var key = typeof type === 'number' ? type.toString(16) : String(type).toLowerCase();
  return Object.prototype.hasOwnProperty.call(APPLIANCES, key) ? key : null;
}

/**
 * `options`: `link` (link.of(context); TCP goes through libs/net) or
 * `connect(host, port)` and `udp`, `store`, `credentials` (`{ load(deviceId)
 * → Promise<{ token, key } | null>, save(deviceId, value) → Promise }`),
 * `interval` (ms between status queries, 30000), `onError(error, entry)`.
 */
function Hub(options) {
  this.options = options;
  this.store = options.store;
  this.link = options.link || null;
  this.udp = options.udp ? datagram.wrap(options.udp) : null;
  var tcp = this.link ? net.create(this.link) : null;
  this.connect =
    options.connect ||
    function (host, port) {
      if (!tcp) throw MideaError('bad_request', 'createHub needs link or connect');
      return tcp.tcp(host, port);
    };
  this.entries = {};
  var self = this;
  this.store.handle(function (call) {
    return self.handle(call);
  });
}

Hub.prototype.channel = function () {
  var self = this;
  if (this.udp) return Promise.resolve(this.udp);
  if (!this.link) return Promise.reject(MideaError('bad_request', 'createHub needs link or udp'));
  if (!this._opening) {
    this._opening = this.link.datagram().then(
      function (channel) {
        self.udp = datagram.wrap(channel);
        return self.udp;
      },
      function (error) {
        self._opening = null;
        throw error;
      }
    );
  }
  return this._opening;
};

/**
 * Resolves when the gateway of the link says it sends broadcasts, and rejects
 * with `unsupported` otherwise. A hub made with `udp` does not ask.
 */
Hub.prototype.broadcastable = function () {
  if (!this.link || typeof this.link.info !== 'function') return Promise.resolve();
  return Promise.resolve(this.link.info())
    .then(null, function () {
      return null;
    })
    .then(function (info) {
      var list = (info && info.capabilities) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === 'datagram' && list[i].broadcast === true) return;
      }
      throw MideaError('unsupported', 'the gateway cannot send broadcasts');
    });
};

/** Broadcasts the discovery packets; resolves with the answers (`supported` tells which this library drives). */
Hub.prototype.discover = function (options) {
  var self = this;
  var asking = options && options.address ? Promise.resolve() : this.broadcastable();
  return asking
    .then(function () {
      return self.channel();
    })
    .then(function (udp) {
      return device.scan(udp, options).then(function (list) {
        list.forEach(function (info) {
          info.supported = !!supported(info.type);
        });
        return list;
      });
    });
};

/** Asks one address (a unicast discovery); resolves with its answer. */
Hub.prototype.identify = function (host) {
  return this.channel().then(function (udp) {
    return device.scan(udp, { address: host, timeout: 3000 }).then(function (list) {
      var found = list.filter(function (item) {
        return item.host === host;
      })[0];
      if (!found) throw MideaError('timeout', host + ' did not answer the discovery');
      found.supported = !!supported(found.type);
      return found;
    });
  });
};

/**
 * Opens an appliance: `{ host, deviceId, type, protocol, port?, name?,
 * token?, key? }` (a discovery answer, or the hints of a record). Protocol 3
 * needs the token and key: given here, or from `credentials`; without them it
 * rejects with `needs_token`. Resolves with the entry.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var kind = supported(target.type);
  if (!kind) return Promise.reject(MideaError('unsupported', 'appliance type ' + target.type + ' is not supported yet'));
  var id = String(target.deviceId);
  if (this.entries[id]) return this.entries[id].ready;
  var entry = { deviceId: id, host: target.host, name: target.name || null, info: target, kind: kind };
  this.entries[id] = entry;
  var credentials = target.protocol === 3 ? this.credentialsFor(id, target) : Promise.resolve(null);
  entry.ready = credentials
    .then(function (secret) {
      if (target.protocol === 3 && !secret) throw MideaError('needs_token', 'this appliance needs its token and key');
      entry.secret = secret;
      entry.device = new device.MideaDevice({
        connect: self.connect,
        host: target.host,
        port: target.port || protocol.TCP_PORT,
        deviceId: id,
        type: APPLIANCES[kind].type,
        protocol: target.protocol,
        token: secret && secret.token,
        key: secret && secret.key,
        onClose: function (error) {
          if (entry.closed) return;
          self.store.setAvailable(false, 'midea-' + id);
          if (typeof self.options.onError === 'function') self.options.onError(error, entry);
        }
      });
      return entry.device.open();
    })
    .then(function () {
      return entry.device.queryAppliance();
    })
    .then(function () {
      var appliance = APPLIANCES[kind];
      entry.model = new appliance.model(entry.device);
      entry.view = appliance.attach(self.store, entry.model, {
        deviceId: 'midea-' + id,
        name: entry.name || appliance.name[target.locale === 'zh' ? 'zh' : 'en'],
        model: target.model || null
      });
      return entry.model.update();
    })
    .then(function () {
      if (target.protocol === 3 && target.token && self.options.credentials) {
        return Promise.resolve(self.options.credentials.save(id, entry.secret)).catch(function () {});
      }
      return null;
    })
    .then(function () {
      self.schedule(entry);
      return entry;
    })
    .catch(function (error) {
      if (!entry.view) {
        if (entry.device) entry.device.close();
        delete self.entries[id];
      }
      throw error;
    });
  return entry.ready;
};

Hub.prototype.credentialsFor = function (id, target) {
  if (target.token && target.key) {
    var token = String(target.token).replace(/\s+/g, '').toLowerCase();
    var key = String(target.key).replace(/\s+/g, '').toLowerCase();
    if (!/^[0-9a-f]{128}$/.test(token)) return Promise.reject(MideaError('bad_request', 'the token is 128 hexadecimal digits'));
    if (!/^[0-9a-f]{64}$/.test(key)) return Promise.reject(MideaError('bad_request', 'the key is 64 hexadecimal digits'));
    return Promise.resolve({ token: token, key: key });
  }
  var store = this.options.credentials;
  if (!store) return Promise.resolve(null);
  return Promise.resolve(store.load(id)).then(
    function (value) {
      return value && typeof value.token === 'string' && typeof value.key === 'string' ? value : null;
    },
    function () {
      return null;
    }
  );
};

/** The token and key an entry was opened with (to store them with a new record). */
Hub.prototype.secretOf = function (deviceId) {
  var entry = this.entries[String(deviceId)];
  return entry && entry.secret ? entry.secret : null;
};

Hub.prototype.schedule = function (entry) {
  var self = this;
  var interval = this.options.interval === undefined ? 30000 : this.options.interval;
  if (!interval) return;
  entry.timer = setTimeout(function () {
    entry.timer = null;
    if (self.entries[entry.deviceId] !== entry) return;
    entry.model
      .update()
      .catch(function (error) {
        self.store.setAvailable(false, 'midea-' + entry.deviceId);
        if (typeof self.options.onError === 'function') self.options.onError(error, entry);
      })
      .then(function () {
        if (self.entries[entry.deviceId] === entry) self.schedule(entry);
      });
  }, interval);
};

Hub.prototype.handle = function (call) {
  var ids = Object.keys(this.entries);
  for (var i = 0; i < ids.length; i++) {
    var entry = this.entries[ids[i]];
    if (entry.view && entry.view.entityIds.indexOf(call.entityId) >= 0) return entry.view.handle(call);
  }
  return Promise.reject(MideaError('not_found', 'no appliance has ' + call.entityId));
};

Hub.prototype.list = function () {
  var self = this;
  return Object.keys(this.entries).map(function (id) {
    return self.entries[id];
  });
};

Hub.prototype.close = function () {
  var self = this;
  Object.keys(this.entries).forEach(function (id) {
    var entry = self.entries[id];
    entry.closed = true;
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.device) entry.device.close();
  });
  this.entries = {};
  if (this.udp) this.udp.close();
};

function createHub(options) {
  if (!options || !options.store) throw MideaError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = { Hub: Hub, createHub: createHub, supported: supported, APPLIANCES: APPLIANCES };
