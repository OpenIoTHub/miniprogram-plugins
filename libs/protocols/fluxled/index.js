// libs/protocols/fluxled: Magic Home devices over the link. A hub finds them
// with the discovery broadcast (UDP 48899), keeps one TCP connection to port
// 5577 of each, reads their state into a libs/entities store and carries out
// the calls of their entities.
//
//   var fluxled = require('../../utils/libs/protocols/fluxled/index.js');
//   var hub = fluxled.createHub({ link: link, store: store });
//   hub.add({ host: '192.168.1.50' });       // or hub.discover()
//   hub.close();                              // in onUnload

'use strict';

var net = require('../../net/index.js');
var udp = require('./udp.js');
var protocol = require('./protocol.js');

var POLL_MS = 10000;
var ANSWER_MS = 3000;
var SETTLE_MS = 150;

function FluxError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

/**
 * `options`: `link` (sdk/link.js of the launch), `store` (entities store),
 * `poll` (ms between state reads, default 10000; 0 to never poll),
 * `timeout` (ms, default 3000), `onError(error, device)`.
 */
function Hub(options) {
  var self = this;
  this.link = options.link;
  this.store = options.store;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.timeout = options.timeout || ANSWER_MS;
  this.onError = typeof options.onError === 'function' ? options.onError : function () {};
  this.devices = {};
  this.opening = null;
  this.timer = null;
  this.closed = false;
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw FluxError('not_found', 'no Magic Home device for ' + call.entityId);
    return device.carryOut(call);
  });
}

Hub.prototype.socket = function () {
  if (!this.opening) this.opening = udp.open(this.link);
  return this.opening;
};

/**
 * Broadcasts the discovery probe; resolves with `[{ host, mac, model }]` of
 * the devices that answered within `timeout` ms (default 3000).
 */
Hub.prototype.discover = function (options) {
  var timeout = (options && options.timeout) || 3000;
  return this.socket().then(function (socket) {
    if (!socket.broadcast) throw FluxError('unsupported', 'the gateway cannot send broadcasts');
    return socket.probe({
      address: '255.255.255.255',
      port: protocol.DISCOVERY_PORT,
      payload: protocol.probe(),
      timeout: timeout,
      accept: function (event) {
        var found = protocol.parseDiscovery(event.data);
        return found ? { host: event.host, mac: found.mac, model: found.model } : undefined;
      },
    });
  });
};

/** Asks one host for its MAC and model with the discovery probe; null when it does not answer. */
Hub.prototype.identify = function (host) {
  return this.socket()
    .then(function (socket) {
      return socket.request({
        host: host,
        port: protocol.DISCOVERY_PORT,
        payload: protocol.probe(),
        timeout: 2000,
        accept: function (event) {
          var found = protocol.parseDiscovery(event.data);
          return found ? { host: host, mac: found.mac, model: found.model } : undefined;
        },
      });
    })
    .catch(function () {
      return null;
    });
};

/**
 * Adds the device at `host` (`{ host, mac?, model?, name? }`): connects,
 * reads its state, adds its entities. Resolves with `{ id, host, mac, name,
 * model }`.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var existing = this.byHost(target.host);
  if (existing) return Promise.resolve(existing.info());
  var identified = target.mac ? Promise.resolve(target) : this.identify(target.host);
  return identified.then(function (found) {
    var mac = found && found.mac ? String(found.mac).toLowerCase().replace(/[^0-9a-f]/g, '') : null;
    var device = new Device(self, target.host, mac, (found && found.model) || target.model || null, target.name);
    return device.read().then(function (state) {
      if (self.closed) throw FluxError('closed', 'the hub is closed');
      if (self.devices[device.id]) return self.devices[device.id].info();
      self.devices[device.id] = device;
      device.declare(state);
      device.apply(state);
      self.schedule();
      return device.info();
    }, function (error) {
      device.disconnect();
      throw error;
    });
  });
};

Hub.prototype.byHost = function (host) {
  var ids = Object.keys(this.devices);
  for (var i = 0; i < ids.length; i++) if (this.devices[ids[i]].host === host) return this.devices[ids[i]];
  return null;
};

Hub.prototype.list = function () {
  var self = this;
  return Object.keys(this.devices).map(function (id) {
    return self.devices[id].info();
  });
};

Hub.prototype.remove = function (id) {
  var device = this.devices[id];
  if (!device) return;
  device.disconnect();
  delete this.devices[id];
  this.store.removeDevice(id);
};

Hub.prototype.refresh = function () {
  var self = this;
  return Promise.all(
    Object.keys(this.devices).map(function (id) {
      var device = self.devices[id];
      return device.refresh().catch(function (error) {
        self.onError(error, device.info());
      });
    })
  );
};

Hub.prototype.schedule = function () {
  var self = this;
  if (this.timer !== null || !this.poll || this.closed) return;
  this.timer = setInterval(function () {
    self.refresh();
  }, this.poll);
};

Hub.prototype.close = function () {
  var self = this;
  this.closed = true;
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
  this.store.handle(null);
  Object.keys(this.devices).forEach(function (id) {
    self.devices[id].disconnect();
  });
  if (this.opening) {
    this.opening.then(
      function (socket) {
        socket.close();
      },
      function () {}
    );
  }
};

function Device(hub, host, mac, discoveredModel, name) {
  this.hub = hub;
  this.host = host;
  this.mac = mac;
  this.discoveredModel = discoveredModel;
  this.id = 'fluxled_' + (mac || host.replace(/[^0-9a-z]/gi, '_'));
  this.name = name || 'Magic Home ' + (mac ? mac.slice(-6).toUpperCase() : host);
  this.model = null;
  this.state = null;
  this.connection = null;
  this.reader = null;
  this.waiting = [];
}

Device.prototype.info = function () {
  return { id: this.id, host: this.host, mac: this.mac, name: this.name, model: this.model ? this.model.name : this.discoveredModel };
};

/** The open connection, made on first use and after the device closed it. */
Device.prototype.connect = function () {
  var self = this;
  if (this.connection && this.connection.state !== 'closed') return this.connection;
  var connection = net.connect(this.hub.link, this.host, protocol.PORT, { timeout: this.hub.timeout });
  var reader = net.framing.custom(protocol.measure, { maxLength: 64 });
  this.connection = connection;
  connection.on('data', function (chunk) {
    var messages;
    try {
      messages = reader.push(chunk);
    } catch (error) {
      reader.reset();
      return;
    }
    messages.forEach(function (message) {
      var state = protocol.parseState(message);
      if (!state) return;
      var waiting = self.waiting;
      self.waiting = [];
      waiting.forEach(function (entry) {
        entry.resolve(state);
      });
      if (self.model) self.apply(state);
    });
  });
  connection.on('close', function (event) {
    if (self.connection === connection) self.connection = null;
    var waiting = self.waiting;
    self.waiting = [];
    waiting.forEach(function (entry) {
      entry.reject((event && event.error) || FluxError('closed', self.host + ' closed the connection'));
    });
  });
  return connection;
};

Device.prototype.disconnect = function () {
  if (this.connection) this.connection.close();
  this.connection = null;
};

/** Sends the state request and resolves with the next state the device sends. */
Device.prototype.read = function () {
  var self = this;
  var connection = this.connect();
  return new Promise(function (resolve, reject) {
    var entry = { resolve: null, reject: null };
    var timer = setTimeout(function () {
      var index = self.waiting.indexOf(entry);
      if (index >= 0) self.waiting.splice(index, 1);
      reject(FluxError('timeout', self.host + ' did not send its state'));
    }, self.hub.timeout);
    entry.resolve = function (state) {
      clearTimeout(timer);
      resolve(state);
    };
    entry.reject = function (error) {
      clearTimeout(timer);
      reject(error);
    };
    self.waiting.push(entry);
    connection.write(protocol.query());
  });
};

Device.prototype.refresh = function () {
  var self = this;
  return this.read().then(
    function (state) {
      self.apply(state);
      return state;
    },
    function (error) {
      self.hub.store.setAvailable(false, self.id);
      throw error;
    }
  );
};

Device.prototype.declare = function (state) {
  var store = this.hub.store;
  this.model = protocol.modelOf(state.model);
  this.main = (this.model.socket ? 'switch.' : 'light.') + this.id;
  store.setDevice({
    deviceId: this.id,
    name: this.name,
    manufacturer: 'Zengge',
    model: this.discoveredModel ? this.model.name + ' (' + this.discoveredModel + ')' : this.model.name,
    swVersion: String(state.version),
  });
  if (this.model.socket) {
    store.add({ entityId: this.main, deviceId: this.id, name: { en: 'Socket', zh: '插座' }, state: null, attributes: { device_class: 'outlet' } });
    return;
  }
  var colored = this.model.modes.some(function (mode) {
    return mode === 'rgb' || mode === 'rgbw' || mode === 'rgbww';
  });
  var attributes = {
    supported_color_modes: this.model.modes,
    supported_features: colored ? 4 : 0,
  };
  if (colored) attributes.effect_list = Object.keys(protocol.EFFECTS);
  if (this.model.modes.indexOf('color_temp') >= 0) {
    attributes.min_color_temp_kelvin = protocol.KELVIN.min;
    attributes.max_color_temp_kelvin = protocol.KELVIN.max;
  }
  store.add({ entityId: this.main, deviceId: this.id, name: { en: 'Light', zh: '灯' }, state: null, attributes: attributes });
};

Device.prototype.apply = function (state) {
  this.state = state;
  var update = { entityId: this.main, state: state.on ? 'on' : 'off', available: true };
  if (!this.model.socket) update.attributes = protocol.attributesOf(state, this.model);
  this.hub.store.update(update);
};

/** Writes the commands, then reads the state the device has afterwards. */
Device.prototype.send = function (commands) {
  var self = this;
  var connection = this.connect();
  commands.forEach(function (command) {
    connection.write(command);
  });
  return new Promise(function (resolve) {
    setTimeout(resolve, SETTLE_MS);
  }).then(function () {
    return self.refresh();
  });
};

Device.prototype.carryOut = function (call) {
  var on = call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on');
  if (['turn_on', 'turn_off', 'toggle'].indexOf(call.service) < 0) {
    throw FluxError('unsupported', call.domain + '.' + call.service + ' is not supported by Magic Home devices');
  }
  if (!on) return this.send([protocol.power(false)]);
  if (call.domain === 'switch') return this.send([protocol.power(true)]);
  return this.send(protocol.commandsOf(call.data, this.model, this.state));
};

function createHub(options) {
  if (!options || !options.store) throw FluxError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  Hub: Hub,
  protocol: protocol,
  udp: udp,
  PORT: protocol.PORT,
  DISCOVERY_PORT: protocol.DISCOVERY_PORT,
};
