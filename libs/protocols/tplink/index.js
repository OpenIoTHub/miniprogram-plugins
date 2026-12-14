// libs/protocols/tplink: TP-Link Kasa and Tapo plugs, power strips, wall
// switches, dimmers, bulbs and light strips on the local network. A hub
// finds devices by the two UDP discoveries, talks to each over the
// transport it announces (XOR on TCP 9999, KLAP or AES over HTTP), keeps it
// as entities of a libs/entities store and carries out their calls.
//
//   var tplink = require('../../utils/libs/protocols/tplink/index.js');
//   var hub = tplink.createHub({ link: link, store: store, credentials: { username, password } });
//   hub.add({ host: '192.168.1.50' });       // or hub.discover()
//   hub.close();                              // in onUnload

'use strict';

var net = require('../../net/index.js');
var random = require('../../crypto/random.js');
var udp = require('./udp.js');
var xor = require('./xor.js');
var discovery = require('./discovery.js');
var legacy = require('./legacy.js');
var klap = require('./klap.js');
var passthrough = require('./passthrough.js');
var rsa = require('./rsa.js');
var iot = require('./iot.js');
var smart = require('./smart.js');

var POLL_MS = 10000;

function TplinkError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

/**
 * `options`: `link` (sdk/link.js of the launch), `store` (entities store),
 * `credentials` ({ username, password } of the TP-Link account, or null),
 * `poll` (ms between status reads, default 10000; 0 to never poll),
 * `timeout` (ms a request waits, default 10000), `onError(error, device)`.
 */
function Hub(options) {
  var self = this;
  this.link = options.link;
  this.store = options.store;
  this.credentials = options.credentials || null;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.timeout = options.timeout || 10000;
  this.onError = typeof options.onError === 'function' ? options.onError : function () {};
  this.http = net.create(this.link, { timeout: this.timeout });
  this.devices = {};
  this.opening = null;
  this.timer = null;
  this.closed = false;
  this.uuid = null;
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw TplinkError('not_found', 'no TP-Link device for ' + call.entityId);
    return device.carryOut(call);
  });
}

/** The datagram socket of the launch, opened on first use. */
Hub.prototype.socket = function () {
  if (!this.opening) this.opening = udp.open(this.link);
  return this.opening;
};

/** Uses another TP-Link account for the devices added from now on and those that refused the last one. */
Hub.prototype.setCredentials = function (credentials) {
  this.credentials = credentials || null;
  var self = this;
  Object.keys(this.devices).forEach(function (id) {
    self.devices[id].credentialsChanged();
  });
};

function accept(event) {
  return discovery.parseAny(event.data, event.host, event.port);
}

/**
 * Merges the answers of one host: the 20002 answer names the transport, so it
 * wins; the 9999 one fills in the alias and sysinfo it lacks.
 */
function merge(legacy, current) {
  var byHost = {};
  var order = [];
  function put(item) {
    if (!item) return;
    if (!byHost[item.host]) order.push(item.host);
    byHost[item.host] = item;
  }
  current.forEach(put);
  legacy.forEach(function (item) {
    if (!item) return;
    var known = byHost[item.host];
    if (!known) return put(item);
    if (!known.alias && item.alias) known.alias = item.alias;
    if (!known.sysinfo && item.sysinfo) known.sysinfo = item.sysinfo;
    if (!known.mac && item.mac) known.mac = item.mac;
    if (!known.model && item.model) known.model = item.model;
  });
  return order.map(function (host) {
    return byHost[host];
  });
}

/**
 * Broadcasts both discoveries and resolves with `[{ host, family, type,
 * encryption, https, httpPort, loginVersion, model, mac, alias }]` of the
 * devices that answered within `timeout` ms (default 3000). Fails with
 * `unsupported` when the gateway cannot broadcast.
 */
Hub.prototype.discover = function (options) {
  var timeout = (options && options.timeout) || 3000;
  return this.socket().then(function (socket) {
    if (!socket.broadcast) throw TplinkError('unsupported', 'the gateway cannot send broadcasts');
    var probes = [
      socket.probe({ address: '255.255.255.255', port: discovery.LEGACY_PORT, payload: discovery.legacyQuery(), timeout: timeout, accept: function (event) {
        return event.port === discovery.LEGACY_PORT ? accept(event) : undefined;
      } }),
      socket.probe({ address: '255.255.255.255', port: discovery.PORT, payload: discovery.query(), timeout: timeout, accept: function (event) {
        return event.port === discovery.PORT ? accept(event) : undefined;
      } }),
    ];
    return Promise.all(probes).then(function (lists) {
      return merge(lists[0], lists[1]);
    });
  });
};

/** Asks one host both discoveries and resolves with its answer (the 9999 one when both come). */
Hub.prototype.identify = function (host, timeout) {
  return this.socket().then(function (socket) {
    var wait = timeout || 3000;
    var ask = function (port, payload) {
      return socket
        .request({ host: host, port: port, payload: payload, timeout: wait, accept: function (event) {
          return event.port === port ? accept(event) : undefined;
        } })
        .then(
          function (value) {
            return value;
          },
          function () {
            return null;
          }
        );
    };
    return Promise.all([ask(discovery.LEGACY_PORT, discovery.legacyQuery()), ask(discovery.PORT, discovery.query())]).then(function (answers) {
      var found = answers[0] || answers[1];
      if (!found) throw TplinkError('timeout', host + ' did not answer the TP-Link discovery on ports 9999 and 20002');
      return found;
    });
  });
};

/** The terminal_uuid of the launch (SMART requests carry it). */
Hub.prototype.terminal = function () {
  if (!this.uuid) {
    try {
      this.uuid = smart.terminalUuid(random.bytes(16));
    } catch (error) {
      this.uuid = smart.terminalUuid(String(Date.now()) + String(Math.random()));
    }
  }
  return this.uuid;
};

/** The transport a discovered device announces. */
Hub.prototype.transportFor = function (target) {
  var host = target.host;
  if (target.encryption === 'XOR' || (!target.encryption && target.family === 'IOT')) {
    return new legacy.XorTransport({ link: this.link, host: host, port: target.port || xor.PORT, timeout: Math.min(this.timeout, 5000) });
  }
  var secure = target.https === true;
  if (secure && (!this.link || typeof this.link.supports !== 'function' || this.link.supports('tls') !== true)) {
    throw TplinkError('unsupported', host + ' only speaks HTTPS, and this app cannot make TLS connections; update the OpenIoTHub app');
  }
  var port = secure ? (target.httpPort && target.httpPort !== 80 ? target.httpPort : 443) : target.httpPort || 80;
  if (target.encryption === 'KLAP') {
    var version = target.family === 'IOT' && !(target.loginVersion >= 2) ? 1 : 2;
    return new klap.KlapTransport({ http: this.http, link: this.link, host: host, port: port, version: version, credentials: this.credentials, timeout: this.timeout, tls: secure || undefined });
  }
  if (target.encryption === 'AES' && target.family === 'SMART') {
    if (!rsa.available()) throw TplinkError('unsupported', host + ' needs the RSA handshake, and this runtime has no BigInt');
    return new passthrough.AesTransport({ http: this.http, link: this.link, host: host, port: port, loginVersion: target.loginVersion, credentials: this.credentials, timeout: this.timeout, tls: secure || undefined });
  }
  throw TplinkError('unsupported', host + ' uses ' + (target.family || '?') + '.' + (target.encryption || '?') + ', which this mini program does not know');
};

/**
 * Adds the device at `host`. `target`: `{ host, name? }` and, from a
 * discovery or a saved record, `family`, `encryption`, `https`, `httpPort`,
 * `loginVersion`. Without them the host is asked first. Resolves with
 * `{ id, host, mac, name, model, kind, family, encryption, loginVersion,
 * httpPort }`. Fails with `auth` when the device needs the TP-Link account.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var existing = this.byHost(target.host);
  if (existing) return Promise.resolve(existing.info());
  var known = target.family && (target.encryption || target.family === 'IOT') ? Promise.resolve(target) : this.identify(target.host);
  return known.then(function (found) {
    var merged = {};
    [found, target].forEach(function (source) {
      Object.keys(source).forEach(function (key) {
        if (source[key] !== undefined && source[key] !== null && source[key] !== '') merged[key] = source[key];
      });
    });
    var device = new Device(self, merged);
    return device.start().then(function () {
      if (self.closed) throw TplinkError('closed', 'the hub is closed');
      var other = self.devices[device.id];
      if (other) return other.info();
      self.devices[device.id] = device;
      device.declare();
      device.apply();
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
  var device = this.devices[id];
  if (!device) return;
  delete this.devices[id];
  device.transport.reset();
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
    self.devices[id].transport.reset();
  });
  this.http.close();
  if (this.opening) {
    this.opening.then(
      function (socket) {
        socket.close();
      },
      function () {}
    );
  }
};

// ------------------------------------------------------------------ devices

function slug(value) {
  return String(value).toLowerCase().replace(/[^0-9a-z]/g, '');
}

function Device(hub, target) {
  this.hub = hub;
  this.target = target;
  this.host = target.host;
  this.family = target.family === 'SMART' ? 'SMART' : 'IOT';
  this.transport = hub.transportFor(target);
  this.name = target.name || '';
  this.id = null;
  this.kind = null;
  this.model = target.model || '';
  this.mac = target.mac ? slug(target.mac) : '';
  this.light = null;
  this.modes = null;
  this.children = [];
  this.state = null;
  this.components = {};
  this.sensors = {};
}

Device.prototype.info = function () {
  return {
    id: this.id,
    host: this.host,
    mac: this.mac,
    name: this.name,
    model: this.model,
    kind: this.kind,
    family: this.family,
    encryption: this.target.encryption || (this.family === 'IOT' ? 'XOR' : ''),
    loginVersion: this.target.loginVersion || null,
    httpPort: this.target.httpPort || null,
  };
};

Device.prototype.credentialsChanged = function () {
  if (this.transport.credentials === undefined) return;
  this.transport.credentials = this.hub.credentials;
  this.transport.reset();
};

/** Reads the device once and works out what it is. */
Device.prototype.start = function () {
  return this.family === 'SMART' ? this.startSmart() : this.startIot();
};

Device.prototype.startIot = function () {
  var self = this;
  return this.transport.send(iot.query('plug', false)).then(function (answer) {
    var sysinfo = iot.resultOf(answer, 'system', 'get_sysinfo');
    self.kind = iot.kindOf(sysinfo);
    self.model = String(sysinfo.model || self.model);
    self.mac = iot.macOf(sysinfo) || self.mac || slug(self.host);
    self.name = self.name || sysinfo.alias || 'Kasa ' + self.model;
    self.firmware = sysinfo.sw_ver || '';
    self.emeter = iot.hasEmeter(sysinfo, self.kind);
    if (iot.isLight(self.kind)) {
      self.light = iot.lightOf(sysinfo);
      self.modes = iot.colorModesOf(self.light);
    } else if (self.kind === 'dimmer') {
      self.light = { color: false, temperature: false, dimmable: true, kelvin: null };
      self.modes = ['brightness'];
    }
    if (self.kind === 'strip') {
      self.children = sysinfo.children.map(function (child, index) {
        var id = String(child.id);
        return { id: id, index: index + 1, alias: child.alias || '', suffix: id.length > 2 ? id.slice(-2) : id };
      });
    }
    self.id = 'tplink_' + self.mac;
    self.state = { sysinfo: sysinfo, energy: null };
    return self.emeter ? self.readIot().catch(function () {}) : null;
  });
};

Device.prototype.readIot = function () {
  var self = this;
  return this.transport.send(iot.query(this.kind, this.emeter)).then(function (answer) {
    var sysinfo = iot.resultOf(answer, 'system', 'get_sysinfo');
    var energy = self.emeter ? iot.realtimeOf(iot.optionalResult(answer, iot.emeterModule(self.kind), 'get_realtime')) : null;
    self.state = { sysinfo: sysinfo, energy: energy };
    return self.state;
  });
};

/** SMART requests in one multipleRequest; a device that does not batch gets them one by one. */
Device.prototype.smartQuery = function (calls) {
  var self = this;
  var uuid = this.hub.terminal();
  if (this.single) return this.smartOneByOne(calls);
  return this.transport.send(smart.multiple(calls, uuid)).then(
    function (answer) {
      return smart.resultsOf(answer);
    },
    function (error) {
      if (error.code === 'auth' || error.code === 'timeout') throw error;
      self.single = true;
      return self.smartOneByOne(calls);
    }
  );
};

Device.prototype.smartOneByOne = function (calls) {
  var self = this;
  var uuid = this.hub.terminal();
  var out = {};
  var chain = Promise.resolve();
  calls.forEach(function (call) {
    chain = chain.then(function () {
      return self.transport.send(smart.request(call[0], call[1], uuid)).then(function (answer) {
        try {
          out[call[0]] = smart.check(answer, call[0]);
        } catch (error) {
          out[call[0]] = error;
        }
      });
    });
  });
  return chain.then(function () {
    return out;
  });
};

Device.prototype.smartCall = function (method, params) {
  return this.transport.send(smart.request(method, params, this.hub.terminal())).then(function (answer) {
    return smart.check(answer, method);
  });
};

Device.prototype.startSmart = function () {
  var self = this;
  return this.smartQuery([['component_nego'], ['get_device_info']]).then(function (results) {
    var info = results.get_device_info;
    if (!info || info instanceof Error) throw info || TplinkError('protocol', self.host + ' sent no device info');
    self.components = results.component_nego instanceof Error ? {} : smart.componentsOf(results.component_nego);
    self.kind = smart.kindOf(self.target.type || info.type, info, self.components);
    if (self.kind === 'hub' || self.kind === 'unknown') {
      throw TplinkError('unsupported', (info.model || self.host) + ' is a ' + (self.kind === 'hub' ? 'hub, whose sensors this mini program does not show yet' : 'device this mini program does not know'));
    }
    self.model = String(info.model || self.model);
    self.mac = smart.macOf(info) || self.mac || slug(self.host);
    self.name = self.name || smart.decodeName(info.nickname) || 'Tapo ' + self.model;
    self.firmware = info.fw_ver || '';
    self.emeter = self.components.energy_monitoring !== undefined;
    if (self.kind === 'bulb' || self.kind === 'dimmer') {
      self.light = smart.lightOf(info, self.components);
      self.modes = smart.colorModesOf(self.light);
    }
    self.id = 'tplink_' + self.mac;
    self.state = { info: info, energy: null, children: [] };
    return self.readSmart();
  });
};

Device.prototype.readSmart = function () {
  var self = this;
  var calls = [['get_device_info']];
  if (this.emeter) calls.push(['get_energy_usage']);
  if (this.kind === 'strip') calls.push(['get_child_device_list', { start_index: 0 }]);
  return this.smartQuery(calls).then(function (results) {
    var info = results.get_device_info;
    if (!info || info instanceof Error) throw info || TplinkError('protocol', self.host + ' sent no device info');
    var state = { info: info, energy: null, children: self.state ? self.state.children : [] };
    if (self.emeter) state.energy = smart.energyOf(results.get_energy_usage, null);
    var list = results.get_child_device_list;
    if (list && !(list instanceof Error) && Array.isArray(list.child_device_list)) {
      state.children = list.child_device_list.filter(function (child) {
        return child && typeof child.device_on === 'boolean';
      });
      if (self.children.length === 0) {
        self.children = state.children.map(function (child, index) {
          var position = typeof child.position === 'number' ? child.position : index + 1;
          return { id: child.device_id, index: position, alias: smart.decodeName(child.nickname), suffix: String(position) };
        });
      }
    }
    self.state = state;
    return state;
  });
};

Device.prototype.refresh = function () {
  var self = this;
  var read = this.family === 'SMART' ? this.readSmart() : this.readIot();
  return read.then(
    function () {
      self.apply();
    },
    function (error) {
      self.hub.store.setAvailable(false, self.id);
      throw error;
    }
  );
};

Device.prototype.mainId = function () {
  var domain = this.light ? 'light.' : 'switch.';
  return domain + this.id;
};

Device.prototype.childEntity = function (child) {
  return 'switch.' + this.id + '_' + slug(child.suffix);
};

Device.prototype.declare = function () {
  var self = this;
  var store = this.hub.store;
  store.setDevice({
    deviceId: this.id,
    name: this.name,
    manufacturer: 'TP-Link',
    model: this.model || undefined,
    swVersion: this.firmware || undefined,
  });
  if (this.kind === 'strip') {
    this.children.forEach(function (child) {
      store.add({
        entityId: self.childEntity(child),
        deviceId: self.id,
        name: child.alias || { en: 'Socket ' + child.index, zh: '插座 ' + child.index },
        state: null,
        attributes: { device_class: 'outlet' },
      });
    });
  } else if (this.light) {
    var attributes = {
      supported_color_modes: this.modes,
      color_mode: this.modes.length === 1 ? this.modes[0] : null,
      // Kasa bulbs and dimmers take a transition; Tapo ones fade by their own setting.
      supported_features: this.family === 'IOT' ? 32 : 0,
    };
    if (this.light.kelvin) {
      attributes.min_color_temp_kelvin = this.light.kelvin.min;
      attributes.max_color_temp_kelvin = this.light.kelvin.max;
    }
    store.add({ entityId: this.mainId(), deviceId: this.id, name: { en: 'Light', zh: '灯' }, state: null, attributes: attributes });
  } else {
    var outlet = this.kind === 'plug';
    store.add({
      entityId: this.mainId(),
      deviceId: this.id,
      name: outlet ? { en: 'Socket', zh: '插座' } : { en: 'Switch', zh: '开关' },
      state: null,
      attributes: { device_class: outlet ? 'outlet' : 'switch' },
    });
  }
  this.sensor('rssi', { en: 'Signal strength', zh: '信号强度' }, { device_class: 'signal_strength', unit_of_measurement: 'dBm', state_class: 'measurement' });
};

/** Adds a sensor the first time it has a value. */
Device.prototype.sensor = function (key, name, attributes) {
  if (this.sensors[key]) return this.sensors[key];
  var entityId = 'sensor.' + this.id + '_' + key;
  this.sensors[key] = entityId;
  this.hub.store.add({ entityId: entityId, deviceId: this.id, name: name, state: null, attributes: attributes });
  return entityId;
};

var ENERGY_SENSORS = {
  power: [{ en: 'Current consumption', zh: '当前功率' }, { device_class: 'power', unit_of_measurement: 'W', state_class: 'measurement', suggested_display_precision: 1 }],
  voltage: [{ en: 'Voltage', zh: '电压' }, { device_class: 'voltage', unit_of_measurement: 'V', state_class: 'measurement', suggested_display_precision: 1 }],
  current: [{ en: 'Current', zh: '电流' }, { device_class: 'current', unit_of_measurement: 'A', state_class: 'measurement', suggested_display_precision: 2 }],
  total: [{ en: 'Total consumption', zh: '累计用电' }, { device_class: 'energy', unit_of_measurement: 'kWh', state_class: 'total_increasing', suggested_display_precision: 3 }],
  today: [{ en: "Today's consumption", zh: '今日用电' }, { device_class: 'energy', unit_of_measurement: 'kWh', state_class: 'total_increasing', suggested_display_precision: 3 }],
  month: [{ en: "This month's consumption", zh: '本月用电' }, { device_class: 'energy', unit_of_measurement: 'kWh', state_class: 'total_increasing', suggested_display_precision: 3 }],
};

Device.prototype.applyEnergy = function (energy) {
  var self = this;
  if (!energy) return;
  Object.keys(ENERGY_SENSORS).forEach(function (key) {
    if (typeof energy[key] !== 'number') return;
    var entityId = self.sensor(key, ENERGY_SENSORS[key][0], ENERGY_SENSORS[key][1]);
    self.hub.store.update({ entityId: entityId, state: energy[key], available: true });
  });
};

/** Writes the last state read into the entities. */
Device.prototype.apply = function () {
  var self = this;
  var store = this.hub.store;
  var state = this.state;
  if (!state) return;
  var rssi = null;
  if (this.family === 'IOT') {
    var sysinfo = state.sysinfo;
    rssi = typeof sysinfo.rssi === 'number' ? sysinfo.rssi : null;
    if (this.kind === 'strip') {
      this.children.forEach(function (child) {
        var current = null;
        (sysinfo.children || []).forEach(function (item) {
          if (String(item.id) === child.id) current = item;
        });
        store.update({ entityId: self.childEntity(child), state: current ? (current.state ? 'on' : 'off') : null, available: !!current });
      });
    } else if (this.kind === 'dimmer') {
      this.applyDimmer(sysinfo.relay_state === 1, sysinfo.brightness);
    } else if (this.light) {
      var light = iot.lightStateOf(sysinfo);
      store.update({ entityId: this.mainId(), state: light ? (light.on_off ? 'on' : 'off') : null, attributes: iot.bulbAttributes(light, this.light, this.modes), available: true });
    } else {
      store.update({ entityId: this.mainId(), state: sysinfo.relay_state === 1 ? 'on' : 'off', available: true });
    }
  } else {
    var info = state.info;
    rssi = typeof info.rssi === 'number' ? info.rssi : null;
    if (this.kind === 'strip') {
      this.children.forEach(function (child) {
        var current = null;
        state.children.forEach(function (item) {
          if (item.device_id === child.id) current = item;
        });
        store.update({ entityId: self.childEntity(child), state: current ? (current.device_on ? 'on' : 'off') : null, available: !!current });
      });
    } else if (this.light) {
      store.update({ entityId: this.mainId(), state: info.device_on ? 'on' : 'off', attributes: smart.lightAttributes(info, this.light, this.modes), available: true });
    } else {
      store.update({ entityId: this.mainId(), state: info.device_on ? 'on' : 'off', available: true });
    }
  }
  store.update({ entityId: 'sensor.' + this.id + '_rssi', state: rssi, available: true });
  this.applyEnergy(state.energy);
};

Device.prototype.applyDimmer = function (on, percent) {
  this.hub.store.update({
    entityId: this.mainId(),
    state: on ? 'on' : 'off',
    attributes: { color_mode: on ? 'brightness' : null, brightness: on ? iot.toBrightness(percent) : null },
    available: true,
  });
};

function wantsOn(call) {
  return call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on');
}

Device.prototype.childOf = function (entityId) {
  for (var i = 0; i < this.children.length; i++) if (this.childEntity(this.children[i]) === entityId) return this.children[i];
  return null;
};

Device.prototype.carryOut = function (call) {
  var self = this;
  if (['turn_on', 'turn_off', 'toggle'].indexOf(call.service) < 0 || (call.domain !== 'light' && call.domain !== 'switch')) {
    throw TplinkError('unsupported', call.domain + '.' + call.service + ' is not supported by TP-Link devices');
  }
  var on = wantsOn(call);
  var data = call.service === 'toggle' ? {} : call.data || {};
  var child = this.kind === 'strip' ? this.childOf(call.entityId) : null;
  if (this.kind === 'strip' && !child) throw TplinkError('not_found', 'no socket for ' + call.entityId);
  var done;
  if (this.family === 'IOT') {
    var requests;
    if (child) requests = [iot.relayRequest(on, child.id)];
    else if (this.kind === 'dimmer') requests = iot.dimmerRequests(on, data, this.state && this.state.sysinfo.brightness);
    else if (this.light) requests = [iot.bulbRequest(this.kind, this.light, on, data)];
    else requests = [iot.relayRequest(on)];
    done = requests.reduce(function (chain, request) {
      return chain.then(function () {
        return self.transport.send(request).then(function (answer) {
          var modules = Object.keys(request).filter(function (key) {
            return key !== 'context';
          });
          modules.forEach(function (module) {
            iot.resultOf(answer, module, Object.keys(request[module])[0]);
          });
        });
      });
    }, Promise.resolve());
  } else {
    var params = smart.setParams(on, data, this.light);
    done = child
      ? this.transport.send(smart.childRequest(child.id, 'set_device_info', params, this.hub.terminal())).then(function (answer) {
          smart.childResultOf(answer, 'set_device_info');
        })
      : this.smartCall('set_device_info', params);
  }
  return done.then(function () {
    return self.refresh();
  });
};

function createHub(options) {
  if (!options || !options.store) throw TplinkError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  Hub: Hub,
  udp: udp,
  xor: xor,
  discovery: discovery,
  klap: klap,
  passthrough: passthrough,
  rsa: rsa,
  iot: iot,
  smart: smart,
  legacy: legacy,
  merge: merge,
  PORT: xor.PORT,
};
