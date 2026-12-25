// libs/protocols/lifx: LIFX lights over the link's datagram channel. A hub
// finds them with a broadcast GetService, keeps each one as entities of a
// libs/entities store and carries out their calls.
//
//   var lifx = require('../../utils/libs/protocols/lifx/index.js');
//   var hub = lifx.createHub({ link: link, store: store });
//   hub.add({ host: '192.168.1.60' });       // or hub.discover()
//   hub.close();                              // in onUnload

'use strict';

var udp = require('./udp.js');
var protocol = require('./protocol.js');

var TYPES = protocol.TYPES;
var POLL_MS = 10000;
var WIFI_EVERY = 6;

function LifxError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

/**
 * `options`: `link` (sdk/link.js of the launch), `store` (entities store),
 * `poll` (ms between state reads, default 10000; 0 to never poll),
 * `timeout` (ms a request waits, default 3000), `onError(error, device)`.
 */
function Hub(options) {
  var self = this;
  this.link = options.link;
  this.store = options.store;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.timeout = options.timeout || 3000;
  this.onError = typeof options.onError === 'function' ? options.onError : function () {};
  this.devices = {};
  this.opening = null;
  this.timer = null;
  this.closed = false;
  this.rounds = 0;
  // A source of our own (never 0, which asks for broadcast answers, nor the probe's).
  this.source = 2 + Math.floor(Math.random() * 0x7ffffff0);
  if (this.source === protocol.PROBE_SOURCE) this.source += 1;
  this.sequence = 0;
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw LifxError('not_found', 'no LIFX light for ' + call.entityId);
    return device.carryOut(call);
  });
}

Hub.prototype.socket = function () {
  if (!this.opening) this.opening = udp.open(this.link);
  return this.opening;
};

/**
 * Sends a message of `type` to `host` (to `target`, the 6 serial bytes, or
 * to whatever answers when null) and resolves with the decoded answer of
 * type `expect`: `{ message, value }`. With `ack` it waits for the
 * acknowledgement instead.
 */
Hub.prototype.request = function (host, type, options) {
  var self = this;
  var settings = options || {};
  var sequence = (this.sequence = (this.sequence + 1) & 0xff);
  var expect = settings.ack ? TYPES.Acknowledgement : settings.expect;
  var payload = protocol.encode({
    type: type,
    source: this.source,
    target: settings.target || null,
    sequence: sequence,
    ack: settings.ack === true,
    res: settings.ack !== true,
    payload: settings.payload,
  });
  return this.socket().then(function (socket) {
    return socket.request({
      host: host,
      port: protocol.PORT,
      payload: payload,
      timeout: settings.timeout || self.timeout,
      retry: 300,
      maxRetry: 1000,
      accept: function (event) {
        var message = protocol.decode(event.data);
        if (!message || message.source !== self.source || message.sequence !== sequence || message.type !== expect) return undefined;
        var value = protocol.parse(message);
        return value === null ? undefined : { message: message, value: value };
      },
    });
  });
};

/**
 * Broadcasts GetService and resolves with `[{ host, serial, port }]` of the
 * lights that answered within `timeout` ms (default 3000).
 */
Hub.prototype.discover = function (options) {
  var timeout = (options && options.timeout) || 3000;
  return this.socket().then(function (socket) {
    if (!socket.broadcast) throw LifxError('unsupported', 'the gateway cannot send broadcasts');
    return socket.probe({
      address: '255.255.255.255',
      port: protocol.PORT,
      payload: protocol.probe(),
      timeout: timeout,
      accept: function (event) {
        var message = protocol.decode(event.data);
        if (!message || message.type !== TYPES.StateService) return undefined;
        var service = protocol.parse(message);
        if (!service || service.service !== 1) return undefined;
        return { host: event.host, serial: message.serial, mac: message.serial, port: service.port };
      },
    });
  });
};

/**
 * Adds the light at `host` (`{ host, name? }`): reads its serial, product,
 * firmware and state, adds its entities. Resolves with `{ id, host, mac,
 * serial, name, model }`. A switch (relays, no light) is refused with
 * `unsupported`, as Home Assistant does not make lights of them either.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var host = target.host;
  var existing = this.byHost(host);
  if (existing) return Promise.resolve(existing.info());
  return this.request(host, TYPES.GetService, { expect: TYPES.StateService }).then(function (service) {
    var serial = service.message.target;
    return self.request(host, TYPES.GetVersion, { expect: TYPES.StateVersion, target: serial }).then(function (version) {
      var product = protocol.productOf(version.value.vendor, version.value.product);
      if (product.relays) throw LifxError('unsupported', 'a LIFX Switch has relays, not a light');
      var firmware = self
        .request(host, TYPES.GetHostFirmware, { expect: TYPES.StateHostFirmware, target: serial, timeout: 1500 })
        .then(
          function (answer) {
            return answer.value.major + '.' + answer.value.minor;
          },
          function () {
            return null;
          }
        );
      return firmware.then(function (swVersion) {
        if (self.closed) throw LifxError('closed', 'the hub is closed');
        var device = new Device(self, host, serial, service.message.serial, version.value.product, product);
        if (self.devices[device.id]) return self.devices[device.id].info();
        self.devices[device.id] = device;
        return device.refresh(true).then(
          function () {
            device.declare(target.name, swVersion);
            self.schedule();
            return device.info();
          },
          function (error) {
            delete self.devices[device.id];
            throw error;
          }
        );
      });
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
  if (!this.devices[id]) return;
  delete this.devices[id];
  this.store.removeDevice(id);
};

Hub.prototype.refresh = function () {
  var self = this;
  var wifi = this.rounds++ % WIFI_EVERY === 0;
  return Promise.all(
    Object.keys(this.devices).map(function (id) {
      var device = self.devices[id];
      return device.refresh(wifi).catch(function (error) {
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
};

function Device(hub, host, target, serial, productId, product) {
  this.hub = hub;
  this.host = host;
  this.target = target;
  this.serial = serial;
  this.productId = productId;
  this.product = product;
  this.id = 'lifx_' + serial;
  this.main = 'light.' + this.id;
  this.state = null;
  this.name = null;
  this.declared = false;
  this.rssi = null;
}

Device.prototype.info = function () {
  return { id: this.id, host: this.host, mac: this.serial, serial: this.serial, name: this.name, model: 'LIFX product ' + this.productId };
};

Device.prototype.declare = function (name, swVersion) {
  var store = this.hub.store;
  this.name = name || (this.state && this.state.label) || 'LIFX ' + this.serial.slice(-6).toUpperCase();
  store.setDevice({ deviceId: this.id, name: this.name, manufacturer: 'LIFX', model: 'Product ' + this.productId, swVersion: swVersion || undefined });
  var modes = protocol.colorModesOf(this.product);
  var attributes = { supported_color_modes: modes, supported_features: 32 };
  if (this.product.kelvin && this.product.variableKelvin) {
    attributes.min_color_temp_kelvin = this.product.kelvin.min;
    attributes.max_color_temp_kelvin = this.product.kelvin.max;
  }
  store.add({ entityId: this.main, deviceId: this.id, name: { en: 'Light', zh: '灯' }, state: null, attributes: attributes });
  store.add({
    entityId: 'sensor.' + this.id + '_rssi',
    deviceId: this.id,
    name: { en: 'Signal strength', zh: '信号强度' },
    state: null,
    attributes: { device_class: 'signal_strength', unit_of_measurement: 'dBm', state_class: 'measurement' },
  });
  this.declared = true;
  this.apply();
};

/** Reads LightState (and, with `wifi`, the signal) into the entities. */
Device.prototype.refresh = function (wifi) {
  var self = this;
  var hub = this.hub;
  var steps = hub.request(this.host, TYPES.LightGet, { expect: TYPES.LightState, target: this.target }).then(function (answer) {
    self.state = answer.value;
  });
  if (wifi) {
    steps = steps.then(function () {
      return hub.request(self.host, TYPES.GetWifiInfo, { expect: TYPES.StateWifiInfo, target: self.target, timeout: 1500 }).then(
        function (answer) {
          self.rssi = protocol.rssiOf(answer.value.signal);
        },
        function () {}
      );
    });
  }
  return steps.then(
    function () {
      self.apply();
    },
    function (error) {
      if (self.declared) hub.store.setAvailable(false, self.id);
      throw error;
    }
  );
};

Device.prototype.apply = function () {
  if (!this.declared || !this.state) return;
  var store = this.hub.store;
  store.update({
    entityId: this.main,
    state: this.state.power > 0 ? 'on' : 'off',
    attributes: protocol.attributesOf(this.state, this.product),
    available: true,
  });
  store.update({ entityId: 'sensor.' + this.id + '_rssi', state: this.rssi, available: true });
};

/** After Home Assistant's LIFX light: the colour first (at once when fading on), then the power. */
Device.prototype.carryOut = function (call) {
  var self = this;
  var hub = this.hub;
  if (call.domain !== 'light' || ['turn_on', 'turn_off', 'toggle'].indexOf(call.service) < 0) {
    throw LifxError('unsupported', call.domain + '.' + call.service + ' is not supported by LIFX lights');
  }
  var isOn = this.state && this.state.power > 0;
  var on = call.service === 'turn_on' || (call.service === 'toggle' && !isOn);
  if (on && (call.data.brightness === 0 || call.data.brightness_pct === 0)) on = false;
  var duration = call.data.transition !== undefined ? call.data.transition * 1000 : 0;
  var steps = Promise.resolve();
  if (on) {
    var hsbk = this.state ? protocol.hsbkOf(call.data, this.state, this.product) : null;
    var fadingOn = !isOn;
    if (hsbk) {
      steps = steps.then(function () {
        return hub.request(self.host, TYPES.LightSetColor, {
          ack: true,
          target: self.target,
          payload: protocol.setColorPayload(hsbk, fadingOn ? 0 : duration),
        });
      });
    }
    steps = steps.then(function () {
      return hub.request(self.host, TYPES.LightSetPower, {
        ack: true,
        target: self.target,
        payload: protocol.setPowerPayload(true, fadingOn ? duration : 0),
      });
    });
  } else {
    steps = steps.then(function () {
      return hub.request(self.host, TYPES.LightSetPower, {
        ack: true,
        target: self.target,
        payload: protocol.setPowerPayload(false, isOn ? duration : 0),
      });
    });
  }
  return steps.then(function () {
    return self.refresh(false);
  });
};

function createHub(options) {
  if (!options || !options.store) throw LifxError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  Hub: Hub,
  protocol: protocol,
  udp: udp,
  PORT: protocol.PORT,
};
