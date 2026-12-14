// libs/protocols/govee: Govee lights with the LAN API over the link's
// datagram channel. A hub keeps each light as entities of a libs/entities
// store and carries out their calls.
//
// Govee lights answer on port 4002 of the asker, whatever port it asked
// from. The hub asks the link for a channel on local port 4002
// (`link.datagram({ port: 4002 })`); while the link cannot give one, scans
// and status reads get no answer, so lights are added by address and their
// state is the one the hub last set (`assumed_state`).
//
//   var govee = require('../../utils/libs/protocols/govee/index.js');
//   var hub = govee.createHub({ link: link, store: store });
//   hub.add({ host: '192.168.1.23' });       // or hub.discover()
//   hub.close();                              // in onUnload

'use strict';

var udp = require('./udp.js');
var protocol = require('./protocol.js');

var POLL_MS = 30000;
var SETTLE_MS = 300;

function GoveeError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function delay(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * `options`: `link` (sdk/link.js of the launch), `store` (entities store),
 * `poll` (ms between status reads, default 30000; 0 to never poll),
 * `timeout` (ms a status read waits, default 3000), `onError(error, device)`.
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
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw GoveeError('not_found', 'no Govee light for ' + call.entityId);
    return self.carryOut(device, call);
  });
}

/**
 * The datagram socket of the launch, opened on first use: on local port 4002
 * when the link can bind it, otherwise on a port the system picks, so that
 * commands still go out.
 */
Hub.prototype.socket = function () {
  if (this.opening) return this.opening;
  var link = this.link;
  var bindable = !!link && typeof link.supports === 'function' && link.supports('datagram-port') === true;
  this.opening = bindable
    ? udp.open(link, { port: protocol.REPLY_PORT }).catch(function () {
        return udp.open(link);
      })
    : udp.open(link);
  return this.opening;
};

/** Whether answers can arrive: the channel is on local port 4002. */
Hub.prototype.replies = function () {
  return this.socket().then(function (socket) {
    return socket.port === protocol.REPLY_PORT;
  });
};

/** Sends one command to the light at `host`; Govee lights do not acknowledge them. */
Hub.prototype.command = function (host, message) {
  return this.socket().then(function (socket) {
    socket.send(host, protocol.COMMAND_PORT, message);
  });
};

/** devStatus of `host`: `{ on, brightness, rgb, kelvin }`. */
Hub.prototype.status = function (host, timeout) {
  var self = this;
  return this.socket().then(function (socket) {
    return socket.request({
      host: host,
      port: protocol.COMMAND_PORT,
      payload: protocol.status(),
      timeout: timeout || self.timeout,
      accept: function (event) {
        return protocol.parseStatus(protocol.decode(event.data));
      },
    });
  });
};

/**
 * Multicasts a scan and resolves with `[{ host, id, sku, firmware }]` of the
 * lights that answered within `timeout` ms (default 3000). Fails with
 * `unsupported` when the gateway cannot multicast or the link cannot receive
 * on port 4002.
 */
Hub.prototype.discover = function (options) {
  var timeout = (options && options.timeout) || 3000;
  return this.socket().then(function (socket) {
    if (!socket.multicast) throw GoveeError('unsupported', 'the gateway cannot send multicast datagrams');
    if (socket.port !== protocol.REPLY_PORT) throw GoveeError('unsupported', 'Govee lights answer on port 4002, which the link cannot receive on');
    return socket.probe({
      address: protocol.MULTICAST,
      port: protocol.SCAN_PORT,
      payload: protocol.scan(),
      timeout: timeout,
      accept: function (event) {
        return protocol.parseScan(protocol.decode(event.data));
      },
    });
  });
};

/**
 * Adds the light at `host` (`{ host, id?, sku?, name? }`). Resolves with
 * `{ id, host, mac, sku, name, assumed }`; `assumed` is true when its status
 * cannot be read. A host that is already there resolves with its device.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var host = target.host;
  var existing = this.byHost(host);
  if (existing) return Promise.resolve(existing.info());
  return this.replies().then(function (replies) {
    var reading = replies
      ? self.status(host).then(
          function (state) {
            return state;
          },
          function (error) {
            self.onError(error, { host: host });
            return null;
          }
        )
      : Promise.resolve(null);
    return reading.then(function (state) {
      if (self.closed) throw GoveeError('closed', 'the hub is closed');
      var device = new Device(self, target, !replies);
      self.devices[device.id] = device;
      device.declare();
      if (state) device.apply(state);
      else if (replies) self.store.setAvailable(false, device.id);
      self.schedule();
      return device.info();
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

/** Reads the status of every light whose status can be read. */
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

Hub.prototype.carryOut = function (device, call) {
  if (call.domain !== 'light') throw GoveeError('unsupported', call.domain + '.' + call.service + ' is not supported by Govee lights');
  var on = call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on');
  if (call.service !== 'turn_on' && call.service !== 'turn_off' && call.service !== 'toggle') {
    throw GoveeError('unsupported', 'light.' + call.service + ' is not supported by Govee lights');
  }
  if (on) {
    var plan = protocol.turnOnOf(call.service === 'turn_on' ? call.data || {} : {}, device.state);
    return device.send(plan.messages, plan.state);
  }
  var current = device.state || {};
  var state = { on: false, brightness: current.brightness, rgb: current.rgb, kelvin: current.kelvin || 0 };
  return device.send([protocol.turn(false)], state);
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

function Device(hub, target, assumed) {
  this.hub = hub;
  this.host = target.host;
  this.mac = target.id ? String(target.id).toUpperCase() : '';
  this.sku = target.sku || '';
  this.firmware = target.firmware || '';
  this.id = 'govee_' + protocol.slug(this.mac || this.host);
  this.name = target.name || 'Govee ' + (this.sku || this.host);
  this.main = 'light.' + this.id;
  this.assumed = assumed;
  this.state = null;
}

Device.prototype.info = function () {
  return { id: this.id, host: this.host, mac: this.mac, sku: this.sku, name: this.name, assumed: this.assumed };
};

Device.prototype.declare = function () {
  var store = this.hub.store;
  store.setDevice({
    deviceId: this.id,
    name: this.name,
    manufacturer: 'Govee',
    model: this.sku || undefined,
    swVersion: this.firmware || undefined,
  });
  var attributes = {
    supported_color_modes: ['color_temp', 'rgb'],
    color_mode: null,
    supported_features: 0,
    min_color_temp_kelvin: protocol.KELVIN.min,
    max_color_temp_kelvin: protocol.KELVIN.max,
  };
  if (this.assumed) attributes.assumed_state = true;
  store.add({ entityId: this.main, deviceId: this.id, name: { en: 'Light', zh: '灯' }, state: null, attributes: attributes });
};

Device.prototype.apply = function (state) {
  this.state = state;
  this.hub.store.update({ entityId: this.main, state: state.on ? 'on' : 'off', attributes: protocol.attributesOf(state), available: true });
};

Device.prototype.refresh = function () {
  var self = this;
  if (this.assumed) return Promise.resolve();
  return this.hub.status(this.host).then(
    function (state) {
      self.apply(state);
    },
    function (error) {
      self.hub.store.setAvailable(false, self.id);
      throw error;
    }
  );
};

/** Sends `messages` in order; then reads the status, or takes `expected` as it when it cannot be read. */
Device.prototype.send = function (messages, expected) {
  var self = this;
  var chain = Promise.resolve();
  messages.forEach(function (message, index) {
    chain = chain.then(function () {
      return (index > 0 ? delay(50) : Promise.resolve()).then(function () {
        return self.hub.command(self.host, message);
      });
    });
  });
  return chain.then(function () {
    if (self.assumed) {
      self.apply(expected);
      return null;
    }
    return delay(SETTLE_MS).then(function () {
      return self.refresh().catch(function () {
        self.state = expected;
      });
    });
  });
};

function createHub(options) {
  if (!options || !options.store) throw GoveeError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  Hub: Hub,
  protocol: protocol,
  udp: udp,
  PORT: protocol.COMMAND_PORT,
};
