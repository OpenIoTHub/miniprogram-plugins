// Several Gree air conditioners in one entities store over one link datagram
// channel: discovery, binding with stored keys, polling and the store's calls.

'use strict';

var datagram = require('./datagram.js');
var protocol = require('./protocol.js');
var device = require('./device.js');
var climate = require('./climate.js');

/**
 * `options`: `link` (link.of(context)) or `udp` (a channel), `store`,
 * `keys` (`{ load(mac) → Promise<{ key, cipher } | null>, save(mac, value) → Promise }`;
 * without it the keys are kept for this launch only), `interval` (ms between
 * status polls, 60000), `onError(error, entry)`.
 */
function Hub(options) {
  this.options = options;
  this.store = options.store;
  this.link = options.link || null;
  this.udp = options.udp ? datagram.wrap(options.udp) : null;
  this.keys = options.keys || null;
  this.memory = {};
  this.entries = {};
  this.closed = false;
  var self = this;
  this.store.handle(function (call) {
    return self.handle(call);
  });
}

Hub.prototype.channel = function () {
  var self = this;
  if (this.udp) return Promise.resolve(this.udp);
  if (!this.link) return Promise.reject(protocol.GreeError('bad_request', 'createHub needs link or udp'));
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
      throw protocol.GreeError('unsupported', 'the gateway cannot send broadcasts');
    });
};

/** Broadcasts the scan; resolves with the scan answers. `options` as for scan(). */
Hub.prototype.discover = function (options) {
  var self = this;
  var asking = options && options.address ? Promise.resolve() : this.broadcastable();
  return asking
    .then(function () {
      return self.channel();
    })
    .then(function (udp) {
      return device.scan(udp, options);
    });
};

Hub.prototype.loadKey = function (mac) {
  var self = this;
  if (this.memory[mac]) return Promise.resolve(this.memory[mac]);
  if (!this.keys) return Promise.resolve(null);
  return Promise.resolve(this.keys.load(mac)).then(function (value) {
    if (value && typeof value.key === 'string') self.memory[mac] = { key: value.key, cipher: value.cipher === 2 ? 2 : 1 };
    return self.memory[mac] || null;
  }, function () {
    return null;
  });
};

Hub.prototype.saveKey = function (mac, value) {
  this.memory[mac] = value;
  if (!this.keys) return Promise.resolve();
  return Promise.resolve(this.keys.save(mac, value)).catch(function () {});
};

/** The key bound for this MAC in this launch, or null (to store it with a new record). */
Hub.prototype.keyOf = function (mac) {
  return this.memory[protocol.canonicalMac(mac)] || null;
};

/**
 * Adds a device (`{ host, mac?, name?, port? }` or a scan answer), binds it
 * when no key is stored and reads its state. Resolves with the entry
 * `{ mac, host, name, info, device, ac, view }`.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var mac = protocol.canonicalMac(target.mac);
  if (mac && this.entries[mac]) {
    var known = this.entries[mac];
    if (target.host && target.host !== known.device.host) known.device.host = target.host;
    return known.ready;
  }
  var entry = { mac: mac, host: target.host, name: target.name || null, info: target.version !== undefined ? target : null };
  entry.ready = this.channel()
    .then(function (udp) {
      entry.device = new device.GreeDevice({ udp: udp, host: target.host, port: target.port, mac: mac });
      if (entry.info) return entry.info;
      return entry.device.hello();
    })
    .then(function (info) {
      entry.info = info;
      entry.mac = info.mac;
      entry.device.mac = info.mac;
      if (self.entries[info.mac] && self.entries[info.mac] !== entry) throw protocol.GreeError('exists', 'the device is open already');
      self.entries[info.mac] = entry;
      return self.loadKey(info.mac);
    })
    .then(function (saved) {
      if (saved) {
        entry.device.key = saved.key;
        entry.device.cipher = saved.cipher;
        return null;
      }
      return self.bind(entry);
    })
    .then(function () {
      entry.ac = new climate.AirConditioner(entry.device);
      entry.view = climate.attach(self.store, entry.ac, {
        deviceId: 'gree-' + entry.mac,
        name: entry.name || entry.info.name,
        info: entry.info,
        interval: self.options.interval === undefined ? 60000 : self.options.interval,
        onError: function (error) {
          self.failed(error, entry);
        }
      });
      return self.refresh(entry);
    })
    .then(
      function () {
        return entry;
      },
      function (error) {
        if (entry.mac && self.entries[entry.mac] === entry && !entry.view) delete self.entries[entry.mac];
        throw error;
      }
    );
  return entry.ready;
};

Hub.prototype.bind = function (entry) {
  var self = this;
  return entry.device.bind().then(function (result) {
    return self.saveKey(entry.mac, result);
  });
};

/** Reads the state; a stored key that no longer opens the answers is bound again once. */
Hub.prototype.refresh = function (entry) {
  var self = this;
  return entry.view.refresh().catch(function (error) {
    if (error.code !== 'timeout' || entry.rebound) throw error;
    entry.rebound = true;
    return self.bind(entry).then(function () {
      return entry.view.refresh();
    });
  });
};

Hub.prototype.failed = function (error, entry) {
  if (typeof this.options.onError === 'function') this.options.onError(error, entry);
};

Hub.prototype.handle = function (call) {
  var macs = Object.keys(this.entries);
  for (var i = 0; i < macs.length; i++) {
    var entry = this.entries[macs[i]];
    if (entry.view && entry.view.entityIds.indexOf(call.entityId) >= 0) return entry.view.handle(call);
  }
  return Promise.reject(protocol.GreeError('not_found', 'no device has ' + call.entityId));
};

Hub.prototype.list = function () {
  var self = this;
  return Object.keys(this.entries).map(function (mac) {
    return self.entries[mac];
  });
};

Hub.prototype.close = function () {
  this.closed = true;
  var self = this;
  Object.keys(this.entries).forEach(function (mac) {
    var entry = self.entries[mac];
    if (entry.view) entry.view.close();
    if (entry.device) entry.device.close();
  });
  this.entries = {};
  if (this.udp) this.udp.close();
};

function createHub(options) {
  if (!options || !options.store) throw protocol.GreeError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = { Hub: Hub, createHub: createHub };
