// Several Broadlink devices in one entities store over one link datagram
// channel: discovery, authentication, polling, the learned codes of the
// remotes (as button entities, one store device per remote) and the plugs
// and sensors as Home Assistant's broadlink integration shows them.

'use strict';

var bytes = require('../../bytes/bytes.js');
var datagram = require('./datagram.js');
var packet = require('./packet.js');
var device = require('./device.js');

var BroadlinkError = packet.BroadlinkError;

/** `text` as the object part of an entity id; text without Latin letters or digits gets a hash. */
function slug(text) {
  var value = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (value !== '' && value.replace(/_/g, '').length * 2 >= String(text).length) return value;
  var hash = 5381;
  for (var i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return (value ? value + '_' : 'x') + hash.toString(16);
}

function sensor(id, deviceId, name, attributes) {
  return { entityId: id, deviceId: deviceId, name: name, state: null, attributes: attributes, available: false };
}

var SENSORS = {
  temperature: { name: { en: 'Temperature', zh: '温度' }, attributes: { device_class: 'temperature', unit_of_measurement: '°C', state_class: 'measurement' } },
  humidity: { name: { en: 'Humidity', zh: '湿度' }, attributes: { device_class: 'humidity', unit_of_measurement: '%', state_class: 'measurement' } },
  light: { name: { en: 'Light', zh: '光照' }, attributes: { device_class: 'enum', options: device.A1_LIGHT.concat(['unknown']) } },
  air_quality: { name: { en: 'Air quality', zh: '空气质量' }, attributes: { device_class: 'enum', options: device.A1_AIR.concat(['unknown']) } },
  noise: { name: { en: 'Noise', zh: '噪声' }, attributes: { device_class: 'enum', options: device.A1_NOISE.concat(['unknown']) } },
  power: { name: { en: 'Power', zh: '功率' }, attributes: { device_class: 'power', unit_of_measurement: 'W', state_class: 'measurement' } },
  volt: { name: { en: 'Voltage', zh: '电压' }, attributes: { device_class: 'voltage', unit_of_measurement: 'V', state_class: 'measurement' } },
  current: { name: { en: 'Current', zh: '电流' }, attributes: { device_class: 'current', unit_of_measurement: 'A', state_class: 'measurement' } },
  overload: { name: { en: 'Overload', zh: '过载' }, attributes: { device_class: 'current', unit_of_measurement: 'A', state_class: 'measurement' } },
  totalconsum: { name: { en: 'Total consumption', zh: '累计用电' }, attributes: { device_class: 'energy', unit_of_measurement: 'kWh', state_class: 'total_increasing' } }
};

/**
 * `options`: `link` (link.of(context)) or `udp`, `store`, `codes`
 * (`{ load(mac) → Promise<library | null>, save(mac, library) → Promise }`;
 * a library is Home Assistant's `{ remote: { command: code | [codes] } }`
 * with base64 codes), `interval` (ms between polls, 60000; the A1 every
 * 10000), `onError(error, entry)`.
 */
function Hub(options) {
  this.options = options;
  this.store = options.store;
  this.link = options.link || null;
  this.udp = options.udp ? datagram.wrap(options.udp) : null;
  this.entries = {};
  var self = this;
  this.store.handle(function (call) {
    return self.handle(call);
  });
}

Hub.prototype.channel = function () {
  var self = this;
  if (this.udp) return Promise.resolve(this.udp);
  if (!this.link) return Promise.reject(BroadlinkError('bad_request', 'createHub needs link or udp'));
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
      throw BroadlinkError('unsupported', 'the gateway cannot send broadcasts');
    });
};

/** Broadcasts the hello; resolves with the answers. `options` as for scan(). */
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

/**
 * Adds a device (`{ host, mac?, devtype?, name? }` or a hello answer):
 * asks it who it is when the type or MAC is missing, authenticates and reads
 * its state. Resolves with the entry `{ mac, host, name, info, device, codes }`.
 */
Hub.prototype.add = function (target) {
  var self = this;
  var mac = target.mac ? packet.macText(target.mac) : null;
  if (mac && this.entries[mac]) {
    if (target.host) this.entries[mac].device.host = target.host;
    return this.entries[mac].ready;
  }
  var entry = { mac: mac, host: target.host, name: target.name || null, info: null, codes: {}, toggles: {} };
  entry.ready = this.channel()
    .then(function (udp) {
      if (mac && typeof target.devtype === 'number') {
        return { devtype: target.devtype, mac: mac, name: target.name || '', host: target.host, port: target.port || packet.PORT, locked: !!target.locked };
      }
      return device.scan(udp, { address: target.host, timeout: 3000 }).then(function (list) {
        var found = list.filter(function (item) {
          return item.host === target.host;
        })[0];
        if (!found) throw BroadlinkError('timeout', target.host + ' did not answer the hello');
        return found;
      });
    })
    .then(function (info) {
      entry.info = info;
      entry.mac = info.mac;
      if (self.entries[info.mac] && self.entries[info.mac] !== entry) return self.entries[info.mac].ready;
      if (info.locked) throw BroadlinkError('locked', 'the device is locked; unlock it in the Broadlink app');
      entry.device = new device.BroadlinkDevice({ udp: self.udp, host: info.host, port: info.port, devtype: info.devtype, mac: info.mac });
      self.entries[info.mac] = entry;
      return entry.device
        .auth()
        .then(function () {
          return self.loadCodes(entry);
        })
        .then(function () {
          self.build(entry);
          return self.refresh(entry).catch(function () {});
        })
        .then(function () {
          self.schedule(entry);
          return entry;
        });
    })
    .catch(function (error) {
      if (entry.mac && self.entries[entry.mac] === entry && !entry.built) delete self.entries[entry.mac];
      throw error;
    });
  return entry.ready;
};

Hub.prototype.deviceIdOf = function (entry) {
  return 'broadlink-' + entry.mac;
};

Hub.prototype.loadCodes = function (entry) {
  var codes = this.options.codes;
  if (!codes || entry.device.type.kind !== 'remote') return Promise.resolve();
  return Promise.resolve(codes.load(entry.mac)).then(
    function (library) {
      entry.codes = library && typeof library === 'object' && !Array.isArray(library) ? library : {};
    },
    function () {
      entry.codes = {};
    }
  );
};

/** Adds the entities of a device to the store. */
Hub.prototype.build = function (entry) {
  var store = this.store;
  var type = entry.device.type;
  var deviceId = this.deviceIdOf(entry);
  var base = 'broadlink_' + entry.mac;
  entry.built = true;
  entry.entityIds = [];
  store.setDevice({
    deviceId: deviceId,
    name: entry.name || entry.info.name || type.model,
    manufacturer: type.manufacturer,
    model: type.model
  });
  function add(spec) {
    entry.entityIds.push(spec.entityId);
    store.add(spec);
  }
  var names = [];
  if (type.kind === 'remote') {
    if (type.temperature) names.push('temperature');
    if (type.humidity) names.push('humidity');
  } else if (type.kind === 'sensor') {
    names = ['temperature', 'humidity', 'light', 'air_quality', 'noise'];
  } else {
    add({ entityId: 'switch.' + base, deviceId: deviceId, name: null, state: null, attributes: { device_class: 'outlet' }, available: false });
    if (type.nightlight) {
      add({
        entityId: 'switch.' + base + '_night_light',
        deviceId: deviceId,
        name: { en: 'Night light', zh: '夜灯' },
        state: null,
        attributes: { device_class: 'switch' },
        available: false
      });
    }
    if (type.energy) names.push('power');
    if (type.sensors) names = names.concat(['power', 'volt', 'current', 'overload', 'totalconsum']);
  }
  entry.sensors = [];
  names.forEach(function (name) {
    if (entry.sensors.indexOf(name) >= 0) return;
    entry.sensors.push(name);
    add(sensor('sensor.' + base + '_' + name, deviceId, SENSORS[name].name, SENSORS[name].attributes));
  });
  if (type.kind === 'remote') this.buildRemotes(entry);
};

/** One store device per remote of the code library, one button per command. */
Hub.prototype.buildRemotes = function (entry) {
  var store = this.store;
  var self = this;
  (entry.buttons || []).forEach(function (id) {
    store.remove(id);
  });
  entry.buttons = [];
  entry.commands = {};
  Object.keys(entry.codes).forEach(function (remote) {
    var commands = entry.codes[remote];
    if (!commands || typeof commands !== 'object') return;
    var remoteId = self.deviceIdOf(entry) + '-' + slug(remote);
    store.setDevice({ deviceId: remoteId, name: remote, manufacturer: entry.device.type.manufacturer, model: entry.device.type.model, viaDevice: self.deviceIdOf(entry) });
    Object.keys(commands).forEach(function (command) {
      var id = 'button.broadlink_' + entry.mac + '_' + slug(remote) + '_' + slug(command);
      entry.buttons.push(id);
      entry.commands[id] = { remote: remote, command: command };
      store.add({ entityId: id, deviceId: remoteId, name: command, state: null, attributes: {}, available: true });
    });
  });
};

Hub.prototype.show = function (entry, state) {
  var store = this.store;
  var base = 'broadlink_' + entry.mac;
  var type = entry.device.type;
  store.setAvailable(true, this.deviceIdOf(entry));
  if (type.kind === 'switch' && state.pwr !== undefined) {
    store.update({ entityId: 'switch.' + base, state: state.pwr ? 'on' : 'off', available: true });
  }
  if (type.nightlight && state.ntlight !== undefined) {
    store.update({ entityId: 'switch.' + base + '_night_light', state: state.ntlight ? 'on' : 'off', available: true });
  }
  (entry.sensors || []).forEach(function (name) {
    if (state[name] === undefined) return;
    store.update({ entityId: 'sensor.' + base + '_' + name, state: state[name], available: true });
  });
};

/** Reads the state of a device into its entities. */
Hub.prototype.refresh = function (entry) {
  var self = this;
  var api = entry.device;
  var type = api.type;
  var read;
  if (type.kind === 'remote') {
    read = api.rmSensors().then(function (values) {
      // A model without the sensor cable answers zeros.
      if (values.temperature === 0 && !values.humidity) return {};
      return values;
    });
  } else if (type.kind === 'sensor') {
    read = api.a1Sensors();
  } else if (type.read) {
    read = api.getState();
  } else {
    read = Promise.resolve({});
  }
  return read.then(
    function (state) {
      entry.failures = 0;
      self.show(entry, state);
      return state;
    },
    function (error) {
      entry.failures = (entry.failures || 0) + 1;
      // Home Assistant marks a device unavailable after three missed updates.
      if (entry.failures >= 3) self.store.setAvailable(false, self.deviceIdOf(entry));
      if (typeof self.options.onError === 'function') self.options.onError(error, entry);
      throw error;
    }
  );
};

Hub.prototype.schedule = function (entry) {
  var self = this;
  var interval = entry.device.type.kind === 'sensor' ? 10000 : this.options.interval === undefined ? 60000 : this.options.interval;
  if (!interval || entry.device.type.family === 'sp1') return;
  entry.timer = setTimeout(function () {
    entry.timer = null;
    if (!self.entries[entry.mac]) return;
    self
      .refresh(entry)
      .catch(function () {})
      .then(function () {
        if (self.entries[entry.mac]) self.schedule(entry);
      });
  }, interval);
};

Hub.prototype.entryOf = function (mac) {
  var entry = this.entries[packet.macText(mac)];
  if (!entry || !entry.device) throw BroadlinkError('not_found', 'no device ' + mac);
  return entry;
};

/**
 * Learns a code on a remote: `options.kind` `ir` or `rf`, `onStep(step)`.
 * Returns a promise of the base64 code with `cancel()`.
 */
Hub.prototype.learn = function (mac, options) {
  var entry = this.entryOf(mac);
  if (entry.device.type.kind !== 'remote') return Promise.reject(BroadlinkError('unsupported', 'the device is not a remote'));
  var run = entry.device.learn(options);
  var result = run.then(function (code) {
    return bytes.toBase64(code);
  });
  result.cancel = run.cancel;
  return result;
};

Hub.prototype.saveCodes = function (entry) {
  this.buildRemotes(entry);
  var codes = this.options.codes;
  return codes ? Promise.resolve(codes.save(entry.mac, entry.codes)) : Promise.resolve();
};

/** Stores a code (base64, or a list of codes sent in turn) as `remote` › `command`. */
Hub.prototype.saveCode = function (mac, remote, command, code) {
  var entry = this.entryOf(mac);
  if (typeof remote !== 'string' || remote.trim() === '' || typeof command !== 'string' || command.trim() === '') {
    return Promise.reject(BroadlinkError('bad_request', 'a code needs a remote and a command name'));
  }
  if (!entry.codes[remote.trim()]) entry.codes[remote.trim()] = {};
  entry.codes[remote.trim()][command.trim()] = code;
  return this.saveCodes(entry);
};

/** Removes a command, or a whole remote when `command` is not given. */
Hub.prototype.removeCode = function (mac, remote, command) {
  var entry = this.entryOf(mac);
  if (!entry.codes[remote]) return Promise.resolve();
  if (command === undefined) delete entry.codes[remote];
  else {
    delete entry.codes[remote][command];
    if (Object.keys(entry.codes[remote]).length === 0) delete entry.codes[remote];
  }
  return this.saveCodes(entry);
};

/** Sends a stored command; a list of codes is sent one per press, in turn. */
Hub.prototype.sendCommand = function (mac, remote, command) {
  var entry = this.entryOf(mac);
  var code = entry.codes[remote] && entry.codes[remote][command];
  if (code === undefined) return Promise.reject(BroadlinkError('not_found', 'no command ' + remote + ' › ' + command));
  if (Array.isArray(code)) {
    var key = remote + '\u0000' + command;
    var index = (entry.toggles[key] || 0) % code.length;
    entry.toggles[key] = index + 1;
    code = code[index];
  }
  return entry.device.sendData(code);
};

Hub.prototype.handle = function (call) {
  var macs = Object.keys(this.entries);
  for (var i = 0; i < macs.length; i++) {
    var entry = this.entries[macs[i]];
    if (!entry.built) continue;
    if (entry.commands && entry.commands[call.entityId]) {
      var target = entry.commands[call.entityId];
      return this.sendCommand(entry.mac, target.remote, target.command);
    }
    if (entry.entityIds.indexOf(call.entityId) >= 0) return this.handleSwitch(entry, call);
  }
  return Promise.reject(BroadlinkError('not_found', 'no device has ' + call.entityId));
};

Hub.prototype.handleSwitch = function (entry, call) {
  var self = this;
  var light = /_night_light$/.test(call.entityId);
  var current = call.entity || this.store.get(call.entityId);
  var on = call.service === 'toggle' ? !(current && current.state === 'on') : call.service === 'turn_on';
  if (call.domain !== 'switch') return Promise.reject(BroadlinkError('unsupported', call.entityId + ' has no ' + call.service));
  var change = light ? { ntlight: on } : { pwr: on };
  return entry.device.setState(change).then(function (state) {
    self.show(entry, state);
  });
};

Hub.prototype.list = function () {
  var self = this;
  return Object.keys(this.entries).map(function (mac) {
    return self.entries[mac];
  });
};

Hub.prototype.close = function () {
  var self = this;
  Object.keys(this.entries).forEach(function (mac) {
    var entry = self.entries[mac];
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.device) entry.device.close();
  });
  this.entries = {};
  this.store.handle(null);
  if (this.udp) this.udp.close();
};

function createHub(options) {
  if (!options || !options.store) throw BroadlinkError('bad_request', 'createHub({ link, store })');
  return new Hub(options);
}

module.exports = { Hub: Hub, createHub: createHub, slug: slug, SENSORS: SENSORS };
