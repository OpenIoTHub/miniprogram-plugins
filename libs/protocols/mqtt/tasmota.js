// Tasmota's own discovery (SetOption19 0, the default since Tasmota 9.2):
// `tasmota/discovery/<MAC>/config` describes a device (relays, lights,
// shutters, switches, the topic layout) and `tasmota/discovery/<MAC>/sensors`
// its sensors. Each device becomes entities of a libs/entities store that
// follow the device's stat/ and tele/ topics and send cmnd/ commands. After
// the HATasmota library 0.11.0 (MIT); no code of it is copied.

'use strict';

var util = require('./util.js');
var light = require('./light.js');
var MqttError = require('./errors.js').MqttError;

var own = util.own;
var isObject = util.isObject;
var slug = util.slug;

var TOPIC = /^([0-9A-Fa-f]{12})\/(config|sensors)$/;
var RELAY = { NONE: 0, RELAY: 1, LIGHT: 2, SHUTTER: 3 };
var LIGHT_MODES = [['onoff'], ['brightness'], ['color_temp'], ['hs'], ['hs', 'white'], ['hs', 'color_temp']];
var EFFECTS = ['Solid', 'Wake up', 'Cycle up', 'Cycle down', 'Random'];
var MIN_MIREDS = 153;
var MAX_MIREDS = 500;

/**
 * Sensor quantities Tasmota reports, as `[device_class, unit, state_class]`;
 * a unit of null is taken from the device (TempUnit, PressureUnit).
 */
var QUANTITIES = {
  Temperature: ['temperature', null, 'measurement'],
  DewPoint: ['temperature', null, 'measurement'],
  Humidity: ['humidity', '%', 'measurement'],
  Pressure: ['pressure', null, 'measurement'],
  SeaPressure: ['pressure', null, 'measurement'],
  Illuminance: ['illuminance', 'lx', 'measurement'],
  CarbonDioxide: ['carbon_dioxide', 'ppm', 'measurement'],
  eCO2: ['carbon_dioxide', 'ppm', 'measurement'],
  TVOC: ['volatile_organic_compounds_parts', 'ppb', 'measurement'],
  'PM1': ['pm1', 'µg/m³', 'measurement'],
  'PM2.5': ['pm25', 'µg/m³', 'measurement'],
  'PM10': ['pm10', 'µg/m³', 'measurement'],
  Power: ['power', 'W', 'measurement'],
  ApparentPower: ['apparent_power', 'VA', 'measurement'],
  ReactivePower: ['reactive_power', 'var', 'measurement'],
  Factor: ['power_factor', null, 'measurement'],
  Voltage: ['voltage', 'V', 'measurement'],
  Current: ['current', 'A', 'measurement'],
  Frequency: ['frequency', 'Hz', 'measurement'],
  Total: ['energy', 'kWh', 'total_increasing'],
  Today: ['energy', 'kWh', 'total_increasing'],
  Yesterday: ['energy', 'kWh', null],
  Distance: ['distance', 'cm', 'measurement'],
  Moisture: ['moisture', '%', 'measurement'],
  Weight: ['weight', 'kg', 'measurement'],
  Speed: ['wind_speed', null, 'measurement'],
};
var SKIPPED_SENSOR_KEYS = ['Time', 'TempUnit', 'PressureUnit', 'SpeedUnit', 'TotalStartTime'];

/** A colour text of Tasmota (`"FF8000"` or, with SetOption17, `"255,128,0"`) as numbers. */
function colorChannels(text) {
  if (typeof text !== 'string' || text === '') return null;
  if (text.indexOf(',') >= 0) {
    return text.split(',').map(function (part) {
      return Number(part) || 0;
    });
  }
  var out = [];
  for (var i = 0; i + 1 < text.length; i += 2) out.push(parseInt(text.substr(i, 2), 16) || 0);
  return out;
}

function onOff(value, texts) {
  if (value === texts[1] || value === 'ON') return 'on';
  if (value === texts[0] || value === 'OFF') return 'off';
  return undefined;
}

// --------------------------------------------------------------------- device

/** One Tasmota device: its topics, its entities and their state. */
function Device(owner, mac, config) {
  this.owner = owner;
  this.client = owner.client;
  this.store = owner.store;
  this.mac = mac;
  this.config = config;
  this.deviceId = 'tasmota:' + mac.toLowerCase();
  this.entities = [];
  this.offs = [];
  this.online = false;
  this.sensors = null;
  var c = config;
  var topics = Array.isArray(c.tp) && c.tp.length >= 3 ? c.tp : ['cmnd', 'stat', 'tele'];
  var full = typeof c.ft === 'string' && c.ft !== '' ? c.ft : '%prefix%/%topic%/';
  function build(prefix) {
    var out = full
      .replace('%prefix%', prefix)
      .replace('%topic%', String(c.t))
      .replace('%hostname%', String(c.hn || ''))
      .replace('%id%', mac.slice(-6).toUpperCase());
    return out.charAt(out.length - 1) === '/' ? out : out + '/';
  }
  this.cmndBase = build(topics[0]);
  this.statBase = build(topics[1]);
  this.teleBase = build(topics[2]);
  this.texts = Array.isArray(c.state) && c.state.length >= 2 ? c.state.map(String) : ['OFF', 'ON', 'TOGGLE', 'HOLD'];
  this.base = slug(c.dn || c.hn || mac);
  this.name = c.dn || c.hn || mac;
}

Device.prototype.cmnd = function (command, payload) {
  return this.client.publish(this.cmndBase + command, payload === undefined ? '' : String(payload), { qos: this.owner.qos });
};

/** `Backlog` of several commands, run at once (NoDelay between them). */
Device.prototype.backlog = function (commands) {
  if (commands.length === 0) return Promise.resolve();
  if (commands.length === 1) {
    var space = commands[0].indexOf(' ');
    return space < 0 ? this.cmnd(commands[0], '') : this.cmnd(commands[0].slice(0, space), commands[0].slice(space + 1));
  }
  return this.cmnd('Backlog', 'NoDelay;' + commands.join(';NoDelay;'));
};

Device.prototype.entityId = function (domain, suffix) {
  var object = this.base + (suffix ? '_' + slug(suffix) : '');
  var id = domain + '.' + object;
  var n = 2;
  while (this.owner.byEntityId[id] || this.store.get(id)) id = domain + '.' + object + '_' + n++;
  return id;
};

Device.prototype.start = function () {
  var c = this.config;
  this.store.setDevice({
    deviceId: this.deviceId,
    name: this.name,
    manufacturer: 'Tasmota',
    model: c.md,
    swVersion: c.sw,
  });
  this.makeRelays();
  this.makeSwitches();
  if (this.sensors) this.makeSensors(this.sensors);
  var self = this;
  var offline = String(c.ofln || 'Offline');
  var online = String(c.onln || 'Online');
  this.offs.push(
    this.client.watch(this.teleBase + 'LWT', function (message) {
      var text = message.text();
      if (text === online) self.setOnline(true);
      else if (text === offline) self.setOnline(false);
    })
  );
  this.offs.push(
    this.client.watch(this.statBase + '+', function (message) {
      self.received(message.topic.slice(self.statBase.length), message);
    })
  );
  this.offs.push(
    this.client.watch(this.teleBase + '+', function (message) {
      self.received(message.topic.slice(self.teleBase.length), message);
    })
  );
  this.poll();
};

Device.prototype.stop = function () {
  for (var i = 0; i < this.offs.length; i++) {
    try {
      this.offs[i]();
    } catch (error) {
      // The client is gone.
    }
  }
  this.offs = [];
  for (var j = 0; j < this.entities.length; j++) {
    delete this.owner.byEntityId[this.entities[j].entityId];
    this.store.remove(this.entities[j].entityId);
  }
  this.entities = [];
  this.store.removeDevice(this.deviceId);
};

/** Asks the device for its state (STATUS 11) and its sensors (STATUS 10). */
Device.prototype.poll = function () {
  if (!this.client.connected) return;
  var swallow = function () {};
  this.cmnd('STATUS', '11').catch(swallow);
  this.cmnd('STATUS', '10').catch(swallow);
};

Device.prototype.setOnline = function (online) {
  var was = this.online;
  this.online = online;
  this.refreshAvailable();
  if (online && !was) this.poll();
};

Device.prototype.refreshAvailable = function () {
  var available = this.online && this.client.connected;
  for (var i = 0; i < this.entities.length; i++) {
    this.store.update({ entityId: this.entities[i].entityId, available: available });
  }
};

Device.prototype.add = function (entity) {
  entity.device = this;
  entity.entityId = this.entityId(entity.domain, entity.suffix);
  this.entities.push(entity);
  this.owner.byEntityId[entity.entityId] = entity;
  this.store.add({
    entityId: entity.entityId,
    domain: entity.domain,
    deviceId: this.deviceId,
    name: entity.name,
    state: null,
    attributes: entity.attributes || {},
    available: this.online && this.client.connected,
  });
};

Device.prototype.set = function (entity, change) {
  var update = { entityId: entity.entityId };
  if (own(change, 'state')) update.state = change.state;
  if (change.attributes) update.attributes = change.attributes;
  this.store.update(update);
};

Device.prototype.received = function (kind, message) {
  var text = message.text();
  if (/^POWER\d*$/.test(kind)) {
    var single = {};
    single[kind] = text;
    this.state(single);
    return;
  }
  var values;
  try {
    values = JSON.parse(text);
  } catch (error) {
    return;
  }
  if (!isObject(values)) return;
  if (kind === 'RESULT' || kind === 'STATE') this.state(values);
  else if (kind === 'STATUS11' && isObject(values.StatusSTS)) this.state(values.StatusSTS);
  if (kind === 'RESULT' || kind === 'SENSOR') this.sensor(values);
  else if (kind === 'STATUS10' && isObject(values.StatusSNS)) this.sensor(values.StatusSNS);
};

Device.prototype.state = function (values) {
  for (var i = 0; i < this.entities.length; i++) {
    if (this.entities[i].state) this.entities[i].state(values);
  }
};

Device.prototype.sensor = function (values) {
  for (var i = 0; i < this.entities.length; i++) {
    if (this.entities[i].sensor) this.entities[i].sensor(values);
  }
};

Device.prototype.powerKey = function (index) {
  return 'POWER' + (index + 1);
};

/** The power value of relay `index` in a state message, if it has one. */
Device.prototype.power = function (values, index) {
  var key = this.powerKey(index);
  if (own(values, key)) return onOff(values[key], this.texts);
  if (index === 0 && own(values, 'POWER')) return onOff(values.POWER, this.texts);
  return undefined;
};

Device.prototype.relayName = function (index, count) {
  var names = Array.isArray(this.config.fn) ? this.config.fn : [];
  if (typeof names[index] === 'string' && names[index] !== '') return names[index];
  return count > 1 ? this.name + ' ' + (index + 1) : this.name;
};

Device.prototype.makeRelays = function () {
  var c = this.config;
  var relays = Array.isArray(c.rl) ? c.rl : [];
  var so = isObject(c.so) ? c.so : {};
  var count = relays.filter(function (type) {
    return type !== RELAY.NONE;
  }).length;
  var lightMade = false;
  var shutterRelays = 0;
  for (var i = 0; i < relays.length; i++) {
    if (c['if'] && i > 0 && i <= 3) continue;
    var type = relays[i];
    if (type === RELAY.RELAY) {
      if (String(so['30']) === '1') this.add(makeLight(this, i, 0, this.relayName(i, count), count > 1 ? 'light_' + (i + 1) : ''));
      else this.add(makeSwitch(this, i, this.relayName(i, count), count > 1 ? String(i + 1) : ''));
    } else if (type === RELAY.LIGHT) {
      if (!lightMade) {
        var lightType = Number(c.lt_st) || 0;
        this.add(makeLight(this, i, lightType, this.relayName(i, count), ''));
        lightMade = true;
      } else if (String(so['68']) === '1') {
        this.add(makeLight(this, i, 1, this.relayName(i, count), 'channel_' + (i + 1)));
      }
    } else if (type === RELAY.SHUTTER) {
      shutterRelays++;
      if (shutterRelays % 2 === 0) {
        var k = shutterRelays / 2;
        this.add(makeShutter(this, k));
      }
    }
  }
  if (c['if']) this.add(makeFan(this));
};

Device.prototype.makeSwitches = function () {
  var c = this.config;
  var modes = Array.isArray(c.swc) ? c.swc : [];
  var names = Array.isArray(c.swn) ? c.swn : [];
  var so = isObject(c.so) ? c.so : {};
  if (String(so['114']) !== '1') return;
  for (var i = 0; i < modes.length; i++) {
    if (modes[i] === -1 || modes[i] === null || modes[i] === undefined) continue;
    var name = typeof names[i] === 'string' && names[i] !== '' ? names[i] : 'Switch' + (i + 1);
    this.add(makeBinarySensor(this, i, name));
  }
};

/** Sensor entities for the `sn` object of the sensors discovery message. */
Device.prototype.makeSensors = function (sn) {
  var units = { temperature: sn.TempUnit === 'F' ? '°F' : '°C', pressure: sn.PressureUnit || 'hPa', wind_speed: sn.SpeedUnit || 'm/s' };
  var keys = Object.keys(sn);
  for (var i = 0; i < keys.length; i++) {
    var group = keys[i];
    if (SKIPPED_SENSOR_KEYS.indexOf(group) >= 0 || !isObject(sn[group])) continue;
    var quantities = Object.keys(sn[group]);
    for (var j = 0; j < quantities.length; j++) {
      var quantity = quantities[j];
      var value = sn[group][quantity];
      if (Array.isArray(value)) {
        for (var n = 0; n < value.length; n++) {
          if (typeof value[n] === 'number') this.add(makeSensor(this, group, quantity, n, units));
        }
      } else if (typeof value === 'number') {
        this.add(makeSensor(this, group, quantity, -1, units));
      }
    }
  }
};

/** Replaces the sensor entities after a new sensors discovery message. */
Device.prototype.setSensors = function (sn) {
  this.sensors = sn;
  var kept = [];
  for (var i = 0; i < this.entities.length; i++) {
    var entity = this.entities[i];
    if (entity.domain === 'sensor') {
      delete this.owner.byEntityId[entity.entityId];
      this.store.remove(entity.entityId);
    } else {
      kept.push(entity);
    }
  }
  this.entities = kept;
  if (sn) this.makeSensors(sn);
  this.poll();
};

// ------------------------------------------------------------------- entities

function makeSwitch(device, index, name, suffix) {
  return {
    domain: 'switch',
    name: name,
    suffix: suffix,
    attributes: {},
    state: function (values) {
      var power = device.power(values, index);
      if (power !== undefined) device.set(this, { state: power });
    },
    call: function (service) {
      var texts = device.texts;
      var payload = service === 'turn_on' ? texts[1] : service === 'turn_off' ? texts[0] : texts[2] || 'TOGGLE';
      return device.cmnd(device.powerKey(index), payload);
    },
  };
}

function makeLight(device, index, lightType, name, suffix) {
  var modes = LIGHT_MODES[lightType] || LIGHT_MODES[0];
  var features = 0;
  if (lightType >= 1) features |= 32;
  if (lightType >= 3) features |= 4;
  var attributes = { supported_color_modes: modes, color_mode: modes.length === 1 ? modes[0] : null, supported_features: features };
  if (modes.indexOf('color_temp') >= 0) {
    attributes.min_color_temp_kelvin = util.miredToKelvin(MAX_MIREDS);
    attributes.max_color_temp_kelvin = util.miredToKelvin(MIN_MIREDS);
  }
  if (lightType >= 3) attributes.effect_list = EFFECTS.slice();
  var separate = suffix.indexOf('channel_') === 0;
  return {
    domain: 'light',
    name: name,
    suffix: suffix,
    attributes: attributes,
    state: function (values) {
      var change = { attributes: {} };
      var power = device.power(values, index);
      if (power !== undefined) change.state = power;
      var dimmerKey = separate ? 'Channel' + (index + 1) : 'Dimmer';
      if (lightType >= 1 && typeof values[dimmerKey] === 'number') {
        change.attributes.brightness = Math.round((util.clamp(values[dimmerKey], 0, 100) * 255) / 100);
      }
      if (!separate && modes.indexOf('color_temp') >= 0 && typeof values.CT === 'number') {
        change.attributes.color_temp_kelvin = util.miredToKelvin(values.CT);
      }
      if (!separate && modes.indexOf('hs') >= 0 && typeof values.HSBColor === 'string') {
        var hsb = values.HSBColor.split(',').map(Number);
        if (hsb.length >= 2 && !isNaN(hsb[0]) && !isNaN(hsb[1])) change.attributes.hs_color = [hsb[0], hsb[1]];
      }
      if (!separate && lightType >= 3 && typeof values.Scheme === 'number' && EFFECTS[values.Scheme]) {
        change.attributes.effect = EFFECTS[values.Scheme];
      }
      if (!separate && modes.length > 1) {
        var channels = colorChannels(values.Color);
        if (channels && channels.length >= 4) {
          var white = channels[0] === 0 && channels[1] === 0 && channels[2] === 0;
          change.attributes.color_mode = white ? modes[1] : 'hs';
        }
      }
      if (change.state !== undefined || Object.keys(change.attributes).length > 0) device.set(this, change);
    },
    call: function (service, data, before) {
      var on = service === 'turn_on' || (service === 'toggle' && !(before && before.state === 'on'));
      if (on && (data.brightness === 0 || data.brightness_pct === 0)) on = false;
      var commands = [];
      if (data.transition !== undefined && lightType >= 1) {
        if (data.transition > 0) {
          commands.push('Fade2 1');
          commands.push('Speed2 ' + util.clamp(Math.round(data.transition * 2), 1, 40));
        } else {
          commands.push('Fade2 0');
        }
      }
      if (!on) {
        commands.push('Power' + (index + 1) + ' ' + device.texts[0]);
        return device.backlog(commands);
      }
      commands.push('Power' + (index + 1) + ' ' + device.texts[1]);
      if (modes.indexOf('hs') >= 0 && (data.hs_color || data.rgb_color || data.xy_color)) {
        var hs = data.hs_color || (data.rgb_color ? light.rgbToHs(data.rgb_color) : light.xyToHs(data.xy_color));
        commands.push('HsbColor1 ' + Math.round(hs[0]));
        commands.push('HsbColor2 ' + Math.round(hs[1]));
      }
      if (data.color_temp_kelvin !== undefined && modes.indexOf('color_temp') >= 0) {
        commands.push('CT ' + util.clamp(util.kelvinToMired(data.color_temp_kelvin), MIN_MIREDS, MAX_MIREDS));
      }
      if (data.white !== undefined && modes.indexOf('white') >= 0) {
        commands.push('White ' + util.clamp(Math.round((data.white * 100) / 255), 1, 100));
      }
      var brightness = data.brightness !== undefined ? data.brightness : data.brightness_pct !== undefined ? (data.brightness_pct * 255) / 100 : undefined;
      if (brightness !== undefined && lightType >= 1) {
        var level = util.clamp(Math.round((brightness * 100) / 255), 1, 100);
        commands.push((separate ? 'Channel' + (index + 1) : 'Dimmer') + ' ' + level);
      }
      if (data.effect !== undefined && lightType >= 3) {
        var scheme = EFFECTS.indexOf(data.effect);
        if (scheme < 0) return Promise.reject(MqttError('bad_request', 'unknown effect ' + data.effect));
        commands.push('Scheme ' + scheme);
      }
      return device.backlog(commands);
    },
  };
}

function makeShutter(device, k) {
  var key = 'Shutter' + k;
  return {
    domain: 'cover',
    name: device.name + (k > 1 || device.config.rl.filter(function (t) { return t === RELAY.SHUTTER; }).length > 2 ? ' Shutter ' + k : ''),
    suffix: 'shutter_' + k,
    attributes: { device_class: 'shutter', supported_features: 1 | 2 | 4 | 8 },
    apply: function (values) {
      var info = values[key];
      if (!isObject(info)) return;
      var position = typeof info.Position === 'number' ? util.clamp(info.Position, 0, 100) : undefined;
      var change = { attributes: {} };
      if (position !== undefined) change.attributes.current_position = position;
      if (info.Direction === 1) change.state = 'opening';
      else if (info.Direction === -1) change.state = 'closing';
      else if (position !== undefined) change.state = position === 0 ? 'closed' : 'open';
      device.set(this, change);
    },
    state: function (values) {
      this.apply(values);
    },
    sensor: function (values) {
      this.apply(values);
    },
    call: function (service, data, before) {
      if (service === 'open_cover') return device.cmnd('ShutterOpen' + k, '');
      if (service === 'close_cover') return device.cmnd('ShutterClose' + k, '');
      if (service === 'stop_cover') return device.cmnd('ShutterStop' + k, '');
      if (service === 'set_cover_position') return device.cmnd('ShutterPosition' + k, String(Math.round(data.position)));
      if (service === 'toggle') {
        var state = before ? before.state : null;
        if (state === 'opening' || state === 'closing') return device.cmnd('ShutterStop' + k, '');
        return device.cmnd(state === 'closed' ? 'ShutterOpen' + k : 'ShutterClose' + k, '');
      }
      return Promise.reject(MqttError('unsupported', 'a Tasmota shutter has no ' + service));
    },
  };
}

/** The fan of a Sonoff iFan (`if` in the discovery message): FanSpeed 0–3. */
function makeFan(device) {
  var speeds = 3;
  function speedOf(percentage) {
    return percentage <= 0 ? 0 : Math.min(speeds, Math.ceil((percentage * speeds) / 100));
  }
  return {
    domain: 'fan',
    name: device.name + ' Fan',
    suffix: 'fan',
    attributes: { supported_features: 1 | 16 | 32, speed_count: speeds, percentage_step: 100 / speeds },
    state: function (values) {
      if (typeof values.FanSpeed !== 'number') return;
      var speed = util.clamp(values.FanSpeed, 0, speeds);
      device.set(this, { state: speed > 0 ? 'on' : 'off', attributes: { percentage: Math.round((speed * 100) / speeds) } });
    },
    call: function (service, data, before) {
      var current = before && before.attributes ? before.attributes.percentage || 0 : 0;
      var speed;
      if (service === 'turn_on') speed = data.percentage !== undefined ? speedOf(data.percentage) : 2;
      else if (service === 'turn_off') speed = 0;
      else if (service === 'toggle') speed = before && before.state === 'on' ? 0 : 2;
      else if (service === 'set_percentage') speed = speedOf(data.percentage);
      else if (service === 'increase_speed') speed = speedOf(current + (data.percentage_step || 100 / speeds));
      else if (service === 'decrease_speed') speed = speedOf(current - (data.percentage_step || 100 / speeds));
      else return Promise.reject(MqttError('unsupported', 'a Tasmota fan has no ' + service));
      return device.cmnd('FanSpeed', String(speed));
    },
  };
}

/** A switch input detached from the relays (SetOption114 1). */
function makeBinarySensor(device, index, name) {
  var key = 'Switch' + (index + 1);
  return {
    domain: 'binary_sensor',
    name: name,
    suffix: 'switch_' + (index + 1),
    attributes: {},
    sensor: function (values) {
      var value = values[key];
      if (isObject(value)) value = value.Action;
      var state = onOff(value, device.texts);
      if (state !== undefined) device.set(this, { state: state });
    },
  };
}

function makeSensor(device, group, quantity, index, units) {
  var known = own(QUANTITIES, quantity) ? QUANTITIES[quantity] : null;
  var attributes = {};
  if (known) {
    attributes.device_class = known[0];
    var unit = known[1] === null ? units[known[0]] : known[1];
    if (unit) attributes.unit_of_measurement = unit;
    if (known[2]) attributes.state_class = known[2];
  } else {
    attributes.state_class = 'measurement';
  }
  var label = (group === 'ENERGY' ? 'Energy' : group) + ' ' + quantity + (index >= 0 ? ' ' + (index + 1) : '');
  return {
    domain: 'sensor',
    name: device.name + ' ' + label,
    suffix: group + '_' + quantity + (index >= 0 ? '_' + (index + 1) : ''),
    attributes: attributes,
    sensor: function (values) {
      if (!isObject(values[group])) return;
      var value = values[group][quantity];
      if (index >= 0) value = Array.isArray(value) ? value[index] : undefined;
      if (typeof value === 'number') device.set(this, { state: value });
    },
  };
}

// -------------------------------------------------------------- discovery

/**
 * Follows Tasmota discovery under `options.prefix` (default
 * `tasmota/discovery`) with `client` (client.js) and keeps the entities in
 * `store` (libs/entities). Options: `prefix`, `qos` (of the commands and the
 * subscriptions, default 0), `onChange()`.
 */
function Tasmota(client, store, options) {
  var settings = options || {};
  this.client = client;
  this.store = store;
  this.prefix = String(settings.prefix || 'tasmota/discovery').replace(/\/+$/, '');
  this.qos = settings.qos === 1 ? 1 : 0;
  this.onChange = typeof settings.onChange === 'function' ? settings.onChange : null;
  this.devicesByMac = {};
  this.payloads = {};
  this.sensorPayloads = {};
  this.byEntityId = {};
  this.offs = [];
  this.started = false;
}

Tasmota.prototype.start = function () {
  if (this.started) return this;
  this.started = true;
  var self = this;
  this.offs.push(
    this.client.watch(
      this.prefix + '/+/+',
      function (message) {
        self.received(message);
      },
      { qos: this.qos }
    )
  );
  this.offs.push(
    this.client.on('connect', function () {
      self.connection();
    })
  );
  this.offs.push(
    this.client.on('close', function () {
      self.connection();
    })
  );
  return this;
};

Tasmota.prototype.stop = function () {
  for (var i = 0; i < this.offs.length; i++) this.offs[i]();
  this.offs = [];
  var macs = Object.keys(this.devicesByMac);
  for (var j = 0; j < macs.length; j++) this.devicesByMac[macs[j]].stop();
  this.devicesByMac = {};
  this.payloads = {};
  this.sensorPayloads = {};
  this.started = false;
  this.changed();
};

Tasmota.prototype.connection = function () {
  var macs = Object.keys(this.devicesByMac);
  for (var i = 0; i < macs.length; i++) {
    var device = this.devicesByMac[macs[i]];
    device.refreshAvailable();
    if (this.client.connected && device.online) device.poll();
  }
};

Tasmota.prototype.changed = function () {
  if (!this.onChange) return;
  try {
    this.onChange();
  } catch (error) {
    if (typeof console !== 'undefined') console.error(error);
  }
};

Tasmota.prototype.received = function (message) {
  var match = TOPIC.exec(message.topic.slice(this.prefix.length + 1));
  if (!match) return;
  var mac = match[1].toUpperCase();
  var text = message.text();
  var payload = null;
  if (text !== '') {
    try {
      payload = JSON.parse(text);
    } catch (error) {
      return;
    }
    if (!isObject(payload)) return;
  }
  if (match[2] === 'config') this.configMessage(mac, text, payload);
  else this.sensorsMessage(mac, text, payload);
  this.changed();
};

Tasmota.prototype.configMessage = function (mac, text, payload) {
  if (this.payloads[mac] === text) return;
  this.payloads[mac] = text;
  var previous = this.devicesByMac[mac];
  if (previous) {
    previous.stop();
    delete this.devicesByMac[mac];
  }
  if (!payload || typeof payload.t !== 'string' || payload.t === '') return;
  var device = new Device(this, mac, payload);
  var sensors = this.sensorPayloads[mac];
  if (sensors && isObject(sensors.sn)) device.sensors = sensors.sn;
  this.devicesByMac[mac] = device;
  try {
    device.start();
  } catch (error) {
    if (typeof console !== 'undefined') console.warn('tasmota ' + mac + ': ' + error.message);
    device.stop();
    delete this.devicesByMac[mac];
  }
};

Tasmota.prototype.sensorsMessage = function (mac, text, payload) {
  var before = this.sensorPayloads[mac];
  if (before && before.text === text) return;
  this.sensorPayloads[mac] = { text: text, sn: payload && isObject(payload.sn) ? payload.sn : null };
  var device = this.devicesByMac[mac];
  if (device) device.setSensors(this.sensorPayloads[mac].sn);
};

Tasmota.prototype.owns = function (entityId) {
  return own(this.byEntityId, entityId);
};

/** Carries out a call of the store on an entity it owns. */
Tasmota.prototype.call = function (call) {
  var entity = this.byEntityId[call.entityId];
  if (!entity) return Promise.reject(MqttError('not_found', 'no Tasmota entity ' + call.entityId));
  if (!entity.call) return Promise.reject(MqttError('unsupported', call.entityId + ' takes no calls'));
  return Promise.resolve()
    .then(function () {
      return entity.call(call.service, call.data || {}, call.entity);
    })
    .then(function () {
      return null;
    });
};

/**
 * The devices found: `[{ deviceId, source: 'tasmota', name, manufacturer,
 * model, sw_version, identifiers, connections, ip, configuration_url, topic,
 * entities }]`.
 */
Tasmota.prototype.devices = function () {
  var self = this;
  return Object.keys(this.devicesByMac).map(function (mac) {
    var device = self.devicesByMac[mac];
    var c = device.config;
    var pretty = String(c.mac || mac).toUpperCase().replace(/[^0-9A-F]/g, '').replace(/(..)(?!$)/g, '$1:');
    return {
      source: 'tasmota',
      deviceId: device.deviceId,
      name: device.name,
      manufacturer: 'Tasmota',
      model: c.md,
      sw_version: c.sw,
      identifiers: [mac],
      connections: [['mac', pretty.toLowerCase()]],
      ip: c.ip,
      hostname: c.hn,
      configuration_url: c.ip ? 'http://' + c.ip + '/' : undefined,
      topic: c.t,
      online: device.online,
      entities: device.entities.map(function (entity) {
        return entity.entityId;
      }),
    };
  });
};

module.exports = {
  Tasmota: Tasmota,
  TOPIC: TOPIC,
  QUANTITIES: QUANTITIES,
  colorChannels: colorChannels,
};
