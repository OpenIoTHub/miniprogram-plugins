// libs/protocols/wiz: WiZ lights and sockets over the link's datagram
// channel. A hub finds devices with the registration broadcast, keeps each
// one as entities of a libs/entities store and carries out their calls.
//
//   var wiz = require('../../utils/libs/protocols/wiz/index.js');
//   var hub = wiz.createHub({ link: link, store: store });
//   hub.add({ host: '192.168.1.40' });       // or hub.discover()
//   hub.close();                              // in onUnload
//
// A light pushes pilot changes to UDP 38900. When the link can bind that
// port the hub listens there and polls only once a minute; otherwise it
// keeps asking every 10 seconds.

'use strict';

var udp = require('./udp.js');
var protocol = require('./protocol.js');

var POLL_MS = 10000;
var PUSH_POLL_MS = 60000;

function WizError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

/**
 * `options`: `link` (sdk/link.js of the launch), `store` (entities store),
 * `poll` (ms between status reads, default 10000; 0 to never poll),
 * `timeout` (ms a request waits, default 5000), `onError(error, device)`.
 */
function Hub(options) {
  var self = this;
  this.link = options.link;
  this.store = options.store;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.timeout = options.timeout || 5000;
  this.onError = typeof options.onError === 'function' ? options.onError : function () {};
  this.devices = {};
  this.opening = null;
  this.pushing = null;
  this.timer = null;
  this.closed = false;
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw WizError('not_found', 'no WiZ device for ' + call.entityId);
    return self.carryOut(device, call);
  });
}

/** The datagram socket of the launch, opened on first use. */
Hub.prototype.socket = function () {
  if (!this.opening) this.opening = udp.open(this.link);
  return this.opening;
};

/** Sends `method` to `host` and resolves with its `result`. */
Hub.prototype.send = function (host, method, params, timeout) {
  var self = this;
  return this.socket().then(function (socket) {
    return socket.request({
      host: host,
      port: protocol.PORT,
      payload: protocol.encode(method, params),
      timeout: timeout || self.timeout,
      accept: function (event) {
        var message = protocol.decode(event.data);
        if (!message || message.method !== method) return undefined;
        if (message.error) {
          throw WizError(message.error.code === -32601 ? 'unsupported' : 'failed', String(message.error.message || method + ' failed'));
        }
        return message.result || {};
      },
    });
  });
};

/**
 * Broadcasts the registration message and resolves with `[{ host, mac }]`
 * of the devices that answered within `timeout` ms (default 3000). Fails
 * with `unsupported` when the gateway cannot broadcast.
 */
Hub.prototype.discover = function (options) {
  var timeout = (options && options.timeout) || 3000;
  return this.socket().then(function (socket) {
    if (!socket.broadcast) throw WizError('unsupported', 'the gateway cannot send broadcasts');
    return socket.probe({
      address: '255.255.255.255',
      port: protocol.PORT,
      payload: protocol.registration(),
      timeout: timeout,
      accept: function (event) {
        var mac = protocol.registrationMac(protocol.decode(event.data));
        return mac ? { host: event.host, mac: mac } : undefined;
      },
    });
  });
};

function optional(promise) {
  return promise.then(
    function (value) {
      return value;
    },
    function () {
      return null;
    }
  );
}

/**
 * Adds the device at `host` (`{ host, mac?, name? }`): reads its type, adds
 * its entities and starts polling. Resolves with `{ id, host, mac, name,
 * model, kind }`. A host that is already there resolves with its device.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var host = target.host;
  var existing = this.byHost(host);
  if (existing) return Promise.resolve(existing.info());
  return this.send(host, 'getSystemConfig').then(function (system) {
    return Promise.all([
      optional(self.send(host, 'getModelConfig', {}, 2000)),
      optional(self.send(host, 'getUserConfig', {}, 2000)),
    ]).then(function (configs) {
      var type = protocol.bulbType(system, configs[0], configs[1]);
      var mac = type.mac || (target.mac ? String(target.mac).toLowerCase() : host.replace(/[^0-9a-z]/gi, ''));
      var device = new Device(self, host, mac, type, target.name);
      if (self.closed) throw WizError('closed', 'the hub is closed');
      self.devices[device.id] = device;
      device.declare();
      return device.refresh().then(
        function () {
          self.schedule();
          self.listenForPushes();
          return device.info();
        },
        function (error) {
          self.schedule();
          self.listenForPushes();
          self.onError(error, device.info());
          return device.info();
        }
      );
    });
  });
};

Hub.prototype.byHost = function (host) {
  var ids = Object.keys(this.devices);
  for (var i = 0; i < ids.length; i++) if (this.devices[ids[i]].host === host) return this.devices[ids[i]];
  return null;
};

/** `[{ id, host, mac, name, model, kind }]` of the devices added. */
Hub.prototype.list = function () {
  var self = this;
  return Object.keys(this.devices).map(function (id) {
    return self.devices[id].info();
  });
};

/** Removes a device (by its id) and its entities. */
Hub.prototype.remove = function (id) {
  if (!this.devices[id]) return;
  delete this.devices[id];
  this.store.removeDevice(id);
};

/** Reads the status of every device now. */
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

/** Listens on UDP 38900 for pilot pushes. A link that cannot bind the port keeps polling. */
Hub.prototype.listenForPushes = function () {
  var self = this;
  if (this.pushing || this.closed) return;
  if (!this.link || typeof this.link.supports !== 'function' || this.link.supports('datagram-port') !== true) return;
  this.pushing = udp.open(this.link, { port: protocol.PUSH_PORT }).then(
    function (socket) {
      if (self.closed || socket.port !== protocol.PUSH_PORT) {
        socket.close();
        return false;
      }
      self.pushSocket = socket;
      socket.listen(function (event) {
        if (event) self.onPush(event);
      });
      if (self.timer !== null) {
        clearInterval(self.timer);
        self.timer = null;
      }
      self.poll = PUSH_POLL_MS;
      self.schedule();
      return true;
    },
    function () {
      return false;
    }
  );
};

/** A push is a WiZ message whose params are a pilot, matched by MAC or by the source address. */
Hub.prototype.onPush = function (event) {
  var message = protocol.decode(event.data);
  var params = message && (message.params || message.result);
  if (!params || typeof params !== 'object') return;
  var mac = String(params.mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  var device = null;
  var ids = Object.keys(this.devices);
  for (var i = 0; i < ids.length; i++) {
    var candidate = this.devices[ids[i]];
    var candidateMac = String(candidate.mac || '').toLowerCase().replace(/[^0-9a-f]/g, '');
    if (mac && candidateMac === mac) device = candidate;
    else if (!mac && event.host && event.host !== '0.0.0.0' && candidate.host === event.host) device = candidate;
  }
  if (!device) return;
  if (params.state === undefined && params.dimming === undefined && params.r === undefined && params.temp === undefined) return;
  device.apply(params);
};

Hub.prototype.carryOut = function (device, call) {
  var on = call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on');
  if (call.domain === 'light' && on && (call.data.brightness === 0 || call.data.brightness_pct === 0)) on = false;
  if (call.domain === 'light' && on) return device.pilot(protocol.pilotOf(call.data, device.type));
  if ((call.domain === 'light' || call.domain === 'switch') && ['turn_on', 'turn_off', 'toggle'].indexOf(call.service) >= 0) {
    return device.pilot({ state: on });
  }
  throw WizError('unsupported', call.domain + '.' + call.service + ' is not supported by WiZ devices');
};

Hub.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
  this.store.handle(null);
  if (this.opening) {
    this.opening.then(
      function (socket) {
        socket.close();
      },
      function () {}
    );
  }
  if (this.pushSocket) this.pushSocket.close();
};

function Device(hub, host, mac, type, name) {
  this.hub = hub;
  this.host = host;
  this.mac = mac;
  this.type = type;
  this.id = 'wiz_' + mac;
  this.name = name || 'WiZ ' + mac.slice(-6).toUpperCase();
  this.main = (type.kind === 'SOCKET' ? 'switch.' : 'light.') + this.id;
  this.modes = protocol.colorModesOf(type);
  this.hasPower = false;
}

Device.prototype.info = function () {
  return { id: this.id, host: this.host, mac: this.mac, name: this.name, model: this.type.name, kind: this.type.kind };
};

Device.prototype.declare = function () {
  var store = this.hub.store;
  var model = this.type.name.split('_');
  store.setDevice({
    deviceId: this.id,
    name: this.name,
    manufacturer: 'WiZ',
    model: model.length > 1 ? model[1] : this.type.name,
    swVersion: this.type.firmware || undefined,
  });
  if (this.type.kind === 'SOCKET') {
    store.add({ entityId: this.main, deviceId: this.id, name: { en: 'Socket', zh: '插座' }, state: null, attributes: { device_class: 'outlet' } });
  } else {
    var attributes = {
      supported_color_modes: this.modes,
      color_mode: this.modes.length === 1 ? this.modes[0] : null,
      supported_features: this.type.features.effect ? 4 : 0,
    };
    if (this.type.features.effect) attributes.effect_list = protocol.scenesOf(this.type);
    if (this.type.features.colorTemp) {
      attributes.min_color_temp_kelvin = this.type.kelvin.min;
      attributes.max_color_temp_kelvin = this.type.kelvin.max;
    }
    store.add({ entityId: this.main, deviceId: this.id, name: { en: 'Light', zh: '灯' }, state: null, attributes: attributes });
  }
  store.add({
    entityId: 'sensor.' + this.id + '_rssi',
    deviceId: this.id,
    name: { en: 'Signal strength', zh: '信号强度' },
    state: null,
    attributes: { device_class: 'signal_strength', unit_of_measurement: 'dBm', state_class: 'measurement' },
  });
};

/** Reads getPilot (and the power of a socket) into the entities. */
Device.prototype.refresh = function () {
  var self = this;
  var store = this.hub.store;
  return this.hub.send(this.host, 'getPilot').then(
    function (pilot) {
      self.apply(pilot);
      if (self.type.kind !== 'SOCKET' || typeof pilot.pc === 'number') return null;
      return optional(self.hub.send(self.host, 'getPower', {}, 2000)).then(function (result) {
        if (result && typeof result.power === 'number') self.power(result.power);
      });
    },
    function (error) {
      store.setAvailable(false, self.id);
      throw error;
    }
  );
};

Device.prototype.apply = function (pilot) {
  var store = this.hub.store;
  var state = pilot.state === true ? 'on' : pilot.state === false ? 'off' : null;
  if (this.type.kind === 'SOCKET') {
    store.update({ entityId: this.main, state: state, available: true });
  } else {
    store.update({ entityId: this.main, state: state, attributes: protocol.lightAttributes(pilot, this.type, this.modes), available: true });
  }
  store.update({ entityId: 'sensor.' + this.id + '_rssi', state: typeof pilot.rssi === 'number' ? pilot.rssi : null, available: true });
  if (typeof pilot.pc === 'number') this.power(pilot.pc);
};

/** Power in mW, as the socket reports it. */
Device.prototype.power = function (milliwatts) {
  var entityId = 'sensor.' + this.id + '_power';
  if (!this.hasPower) {
    this.hasPower = true;
    this.hub.store.add({
      entityId: entityId,
      deviceId: this.id,
      name: { en: 'Power', zh: '功率' },
      state: null,
      attributes: { device_class: 'power', unit_of_measurement: 'W', state_class: 'measurement', suggested_display_precision: 1 },
    });
  }
  this.hub.store.update({ entityId: entityId, state: milliwatts / 1000, available: true });
};

/** setPilot, then the status the device has afterwards. */
Device.prototype.pilot = function (params) {
  var self = this;
  return this.hub.send(this.host, 'setPilot', params).then(function () {
    return self.refresh();
  });
};

function createHub(options) {
  if (!options || !options.store) throw WizError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  Hub: Hub,
  protocol: protocol,
  udp: udp,
  PORT: protocol.PORT,
};
