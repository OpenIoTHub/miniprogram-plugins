// The deCONZ REST API and its WebSocket (dresden elektronik's ConBee /
// RaspBee gateway, the Phoscon app), after Home Assistant's deconz
// integration (pydeconz 120): lights, groups, scenes, sensors, covers,
// locks, fans and switches as entities of libs/entities. deCONZ is found by
// SSDP but is not UPnP: it answers JSON on its HTTP port and pushes changes
// on a WebSocket port of its own.

'use strict';

var entities = require('./libs/entities/index.js');

var F = entities.FEATURES;
var GATEWAY = 'gateway';
var POLL_MS = 5000;
var REFRESH_WITH_SOCKET_MS = 60000;
var RECONNECT_MS = 5000;

var POWER_PLUGS = ['On/Off light', 'On/Off output', 'On/Off plug-in unit', 'Smart plug'];
var COVERS = { 'Level controllable output': 'damper', 'Window covering controller': 'shade', 'Window covering device': 'shade' };
var SKIPPED_LIGHTS = ['Configuration tool', 'Range extender'];
var FAN_PERCENT = [25, 50, 75, 100];

// Sensors: type → the values that become entities. `scale` divides the raw
// value; `binary` makes a binary_sensor of a boolean.
var SENSORS = {
  ZHATemperature: [{ field: 'temperature', deviceClass: 'temperature', unit: '°C', scale: 100, precision: 1 }],
  ZHAHumidity: [{ field: 'humidity', deviceClass: 'humidity', unit: '%', scale: 100, precision: 1 }],
  ZHAPressure: [{ field: 'pressure', deviceClass: 'pressure', unit: 'hPa' }],
  ZHALightLevel: [{ field: 'lux', deviceClass: 'illuminance', unit: 'lx' }],
  ZHAPower: [
    { field: 'power', deviceClass: 'power', unit: 'W' },
    { field: 'voltage', deviceClass: 'voltage', unit: 'V' },
    { field: 'current', deviceClass: 'current', unit: 'mA' },
  ],
  ZHAConsumption: [{ field: 'consumption', deviceClass: 'energy', unit: 'kWh', scale: 1000, precision: 3, stateClass: 'total_increasing' }],
  ZHABattery: [{ field: 'battery', deviceClass: 'battery', unit: '%' }],
  ZHAAirQuality: [
    { field: 'airqualityppb', deviceClass: 'volatile_organic_compounds_parts', unit: 'ppb' },
    { field: 'airquality', name: { en: 'Air quality', zh: '空气质量' } },
    { field: 'pm2_5', deviceClass: 'pm25', unit: 'µg/m³' },
  ],
  ZHAParticulateMatter: [{ field: 'measured_value', deviceClass: 'pm25', unit: 'µg/m³' }],
  ZHACarbonDioxide: [{ field: 'measured_value', deviceClass: 'carbon_dioxide', unit: 'ppm' }],
  ZHAMoisture: [{ field: 'moisture', deviceClass: 'moisture', unit: '%', scale: 100, precision: 1 }],
  ZHASwitch: [{ field: 'buttonevent', name: { en: 'Last button event', zh: '最近的按键' }, plain: true }],
  ZHAOpenClose: [{ field: 'open', binary: 'opening' }],
  ZHAPresence: [{ field: 'presence', binary: 'motion' }],
  ZHAWater: [{ field: 'water', binary: 'moisture' }],
  ZHAFire: [{ field: 'fire', binary: 'smoke' }],
  ZHACarbonMonoxide: [{ field: 'carbonmonoxide', binary: 'carbon_monoxide' }],
  ZHAVibration: [{ field: 'vibration', binary: 'vibration' }],
  ZHAAlarm: [{ field: 'alarm', binary: 'safety' }],
};

var THERMOSTAT_MODES = { auto: 'auto', cool: 'cool', heat: 'heat', off: 'off', 'fan only': 'fan_only', dry: 'dry' };

// ------------------------------------------------------------------ colours

function gamma(v) {
  return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
}

function ungamma(v) {
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** sRGB 0–255 → CIE xy (wide gamut, as Zigbee lights take it). */
function rgbToXy(rgb) {
  var r = gamma(rgb[0] / 255);
  var g = gamma(rgb[1] / 255);
  var b = gamma(rgb[2] / 255);
  var X = r * 0.664511 + g * 0.154324 + b * 0.162028;
  var Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  var Z = r * 0.000088 + g * 0.07231 + b * 0.986039;
  var sum = X + Y + Z;
  if (sum === 0) return [0.3127, 0.329];
  return [Math.round((X / sum) * 10000) / 10000, Math.round((Y / sum) * 10000) / 10000];
}

/** CIE xy → sRGB 0–255 at full brightness. */
function xyToRgb(xy) {
  var x = xy[0];
  var y = xy[1] || 0.0001;
  var Y = 1;
  var X = (Y / y) * x;
  var Z = (Y / y) * (1 - x - y);
  var rgb = [
    X * 1.656492 - Y * 0.354851 - Z * 0.255038,
    -X * 0.707196 + Y * 1.655397 + Z * 0.036152,
    X * 0.051713 - Y * 0.121364 + Z * 1.01153,
  ].map(function (v) {
    return Math.max(0, v);
  });
  var max = Math.max(rgb[0], rgb[1], rgb[2]) || 1;
  return rgb.map(function (v) {
    return Math.round(Math.max(0, Math.min(1, ungamma(v / max))) * 255);
  });
}

// ---------------------------------------------------------------- mapping

function deviceKeyOf(resource, fallback) {
  var uid = String(resource.uniqueid || '');
  return uid ? uid.split('-')[0] : fallback;
}

function lightPlatform(light) {
  var type = light.type || '';
  if (SKIPPED_LIGHTS.indexOf(type) >= 0) return null;
  if (POWER_PLUGS.indexOf(type) >= 0) return 'switch';
  if (Object.prototype.hasOwnProperty.call(COVERS, type)) return 'cover';
  if (type === 'Door Lock') return 'lock';
  if (type === 'Warning device') return 'siren';
  var state = light.state || {};
  if (state.speed !== undefined) return 'fan';
  return 'light';
}

function lightAttributes(source) {
  var state = source.state || {};
  var action = source.action || state;
  var modes = [];
  if (action.ct !== undefined) modes.push('color_temp');
  if (action.hue !== undefined && action.sat !== undefined) modes.push('hs');
  if (action.xy !== undefined) modes.push('xy');
  if (!modes.length && action.bri !== undefined) modes.push('brightness');
  if (!modes.length) modes.push('onoff');
  var colormode = { ct: 'color_temp', hs: 'hs', xy: 'xy', gradient: 'xy' }[action.colormode];
  var mode = colormode && modes.indexOf(colormode) >= 0 ? colormode : modes.indexOf('brightness') >= 0 ? 'brightness' : modes[0];
  var features = 0;
  if (action.bri !== undefined) features |= F.light.FLASH | F.light.TRANSITION;
  if (action.effect !== undefined) features |= F.light.EFFECT;
  var a = {
    supported_color_modes: modes,
    color_mode: mode,
    supported_features: features,
    brightness: typeof action.bri === 'number' ? action.bri : undefined,
    min_color_temp_kelvin: source.ctmax ? Math.round(1000000 / source.ctmax) : 2000,
    max_color_temp_kelvin: source.ctmin ? Math.round(1000000 / source.ctmin) : 6535,
    color_temp_kelvin: action.ct ? Math.round(1000000 / action.ct) : undefined,
    xy_color: Array.isArray(action.xy) ? action.xy : undefined,
    effect_list: action.effect !== undefined ? ['none', 'colorloop'] : undefined,
    effect: action.effect !== undefined ? action.effect : undefined,
  };
  if (typeof action.hue === 'number' && typeof action.sat === 'number' && mode === 'hs') {
    a.hs_color = [Math.round((action.hue / 65535) * 360), Math.round((action.sat / 255) * 100)];
  } else if (Array.isArray(action.xy)) {
    a.hs_color = entities.colors.rgbToHs(xyToRgb(action.xy));
  }
  return a;
}

function coverOf(light) {
  var state = light.state || {};
  var legacy = light.type === 'Level controllable output';
  var lift = legacy ? (typeof state.bri === 'number' ? Math.round(state.bri / 2.54) : 0) : state.lift;
  var isOpen = legacy ? !state.on : state.open;
  var features = F.cover.OPEN | F.cover.CLOSE | F.cover.STOP | F.cover.SET_POSITION;
  if (state.tilt !== undefined) features |= F.cover.OPEN_TILT | F.cover.CLOSE_TILT | F.cover.STOP_TILT | F.cover.SET_TILT_POSITION;
  return {
    state: isOpen === undefined ? null : isOpen ? 'open' : 'closed',
    attributes: {
      supported_features: features,
      device_class: COVERS[light.type],
      current_position: typeof lift === 'number' ? 100 - lift : undefined,
      current_tilt_position: typeof state.tilt === 'number' ? 100 - state.tilt : undefined,
    },
  };
}

function fanPercent(speed) {
  if (speed === 0) return 0;
  return speed >= 1 && speed <= 4 ? FAN_PERCENT[speed - 1] : undefined;
}

function nameOf(resource, fallback) {
  return resource && resource.name ? String(resource.name) : fallback;
}

/** The entities of one light resource: `[{ entityId, domain, name, state, attributes, available }]`. */
function lightEntities(id, light) {
  var platform = lightPlatform(light);
  if (!platform) return [];
  var state = light.state || {};
  var available = state.reachable !== false;
  var base = { name: nameOf(light, 'Light ' + id), available: available };
  var out;
  switch (platform) {
    case 'switch':
      out = { entityId: 'switch.deconz_light_' + id, domain: 'switch', state: state.on ? 'on' : 'off', attributes: { device_class: 'outlet' } };
      break;
    case 'siren':
      out = { entityId: 'switch.deconz_siren_' + id, domain: 'switch', state: state.alert === 'lselect' || state.alert === 'blink' ? 'on' : 'off', attributes: {} };
      break;
    case 'cover':
      var cover = coverOf(light);
      out = { entityId: 'cover.deconz_light_' + id, domain: 'cover', state: cover.state, attributes: cover.attributes };
      break;
    case 'lock':
      out = { entityId: 'lock.deconz_light_' + id, domain: 'lock', state: state.on ? 'locked' : 'unlocked', attributes: {} };
      break;
    case 'fan':
      out = {
        entityId: 'fan.deconz_light_' + id,
        domain: 'fan',
        state: state.speed ? 'on' : 'off',
        attributes: {
          supported_features: F.fan.SET_SPEED | F.fan.TURN_ON | F.fan.TURN_OFF,
          percentage: fanPercent(state.speed),
          percentage_step: 25,
        },
      };
      break;
    default:
      out = { entityId: 'light.deconz_light_' + id, domain: 'light', state: state.on ? 'on' : 'off', attributes: lightAttributes(light) };
  }
  out.name = base.name;
  out.available = base.available;
  out.kind = platform;
  return [out];
}

function scaled(value, spec) {
  if (typeof value !== 'number') return value === undefined ? null : value;
  var v = spec.scale ? value / spec.scale : value;
  return spec.precision !== undefined ? Number(v.toFixed(spec.precision)) : v;
}

/** The entities of one sensor resource. CLIP sensors and Daylight are left out, as Home Assistant does by default. */
function sensorEntities(id, sensor) {
  var type = sensor.type || '';
  if (/^CLIP/.test(type) || type === 'Daylight') return [];
  var state = sensor.state || {};
  var config = sensor.config || {};
  var available = config.reachable !== false && config.on !== false;
  var name = nameOf(sensor, 'Sensor ' + id);
  var out = [];
  if (type === 'ZHAThermostat') {
    var mode = config.mode !== undefined ? THERMOSTAT_MODES[config.mode] || 'heat' : 'heat';
    var modes = config.mode !== undefined ? ['auto', 'heat', 'off'] : ['heat'];
    if (config.coolsetpoint !== undefined) modes.push('cool');
    var cooling = mode === 'cool' && config.coolsetpoint !== undefined;
    out.push({
      entityId: 'climate.deconz_sensor_' + id,
      domain: 'climate',
      kind: 'thermostat',
      name: name,
      available: available,
      state: mode,
      attributes: {
        supported_features: F.climate.TARGET_TEMPERATURE | (modes.indexOf('off') >= 0 ? F.climate.TURN_OFF | F.climate.TURN_ON : 0),
        hvac_modes: modes,
        hvac_action: state.on === true ? (cooling ? 'cooling' : 'heating') : state.on === false ? 'idle' : undefined,
        current_temperature: typeof state.temperature === 'number' ? state.temperature / 100 : undefined,
        temperature: cooling ? config.coolsetpoint / 100 : typeof config.heatsetpoint === 'number' ? config.heatsetpoint / 100 : undefined,
        min_temp: 5,
        max_temp: 35,
        target_temp_step: 0.5,
      },
    });
  } else if (type === 'ZHADoorLock') {
    out.push({
      entityId: 'lock.deconz_sensor_' + id,
      domain: 'lock',
      kind: 'doorlock',
      name: name,
      available: available,
      state: state.lockstate === 'locked' ? 'locked' : state.lockstate === 'unlocked' ? 'unlocked' : state.lockstate === 'not fully locked' ? 'jammed' : null,
      attributes: {},
    });
  } else {
    (SENSORS[type] || []).forEach(function (spec, index) {
      var value = state[spec.field];
      if (type === 'ZHALightLevel' && value === undefined && typeof state.lightlevel === 'number') {
        value = Math.round(Math.pow(10, (state.lightlevel - 1) / 10000) * 10) / 10;
      }
      if (value === undefined) return;
      var suffix = index === 0 ? '' : '_' + spec.field;
      if (spec.binary) {
        out.push({
          entityId: 'binary_sensor.deconz_sensor_' + id + suffix,
          domain: 'binary_sensor',
          name: name,
          available: available,
          state: value ? 'on' : 'off',
          attributes: { device_class: spec.binary },
        });
      } else {
        out.push({
          entityId: 'sensor.deconz_sensor_' + id + suffix,
          domain: 'sensor',
          name: index === 0 && !spec.name ? name : spec.name || name + ' ' + spec.field,
          available: available,
          state: spec.plain ? value : scaled(value, spec),
          attributes: spec.plain
            ? {}
            : {
                device_class: spec.deviceClass,
                unit_of_measurement: spec.unit,
                state_class: spec.unit ? spec.stateClass || 'measurement' : undefined,
              },
        });
      }
    });
  }
  if (typeof config.battery === 'number' && type !== 'ZHABattery') {
    out.push({
      entityId: 'sensor.deconz_sensor_' + id + '_battery',
      domain: 'sensor',
      name: { en: name + ' battery', zh: name + ' 电量' },
      available: available,
      state: config.battery,
      attributes: { device_class: 'battery', unit_of_measurement: '%', state_class: 'measurement' },
    });
  }
  if (typeof state.lowbattery === 'boolean') {
    out.push({
      entityId: 'binary_sensor.deconz_sensor_' + id + '_low_battery',
      domain: 'binary_sensor',
      name: { en: name + ' low battery', zh: name + ' 电量低' },
      available: available,
      state: state.lowbattery ? 'on' : 'off',
      attributes: { device_class: 'battery' },
    });
  }
  if (typeof state.tampered === 'boolean') {
    out.push({
      entityId: 'binary_sensor.deconz_sensor_' + id + '_tampered',
      domain: 'binary_sensor',
      name: { en: name + ' tampered', zh: name + ' 被拆' },
      available: available,
      state: state.tampered ? 'on' : 'off',
      attributes: { device_class: 'tamper' },
    });
  }
  return out;
}

/** A group with lights is a light (on when any light is on); its scenes are buttons. */
function groupEntities(id, group) {
  if (!group.lights || !group.lights.length) return [];
  var state = group.state || {};
  var name = nameOf(group, 'Group ' + id);
  var out = [
    {
      entityId: 'light.deconz_group_' + id,
      domain: 'light',
      kind: 'group',
      name: name,
      available: true,
      state: state.any_on ? 'on' : 'off',
      attributes: lightAttributes(group),
    },
  ];
  (group.scenes || []).forEach(function (scene) {
    out.push({
      entityId: 'button.deconz_scene_' + id + '_' + scene.id,
      domain: 'button',
      kind: 'scene',
      scene: scene.id,
      name: name + ' · ' + (scene.name || scene.id),
      available: true,
      state: undefined,
      attributes: {},
    });
  });
  return out;
}

// -------------------------------------------------------------- the gateway

function DeconzError(code, message) {
  var error = new Error(message);
  error.name = 'OihError';
  error.code = code;
  return error;
}

/** The first `error` of a deCONZ answer (`[{ error: { type, description } }]`), or null. */
function errorOf(answer) {
  if (!Array.isArray(answer)) return null;
  for (var i = 0; i < answer.length; i++) {
    if (answer[i] && answer[i].error) return answer[i].error;
  }
  return null;
}

/**
 * `options`: `client` (net.create(link)), `host` and `port` (where the REST
 * API is reached: the endpoint), `deviceHost` (its address in its own network,
 * for the WebSocket), `openSocket(port)` (resolves with `{ open() }`, where
 * `open` returns a WebSocket task, or with null), `store`,
 * `onStatus({ live, error })`.
 */
function Gateway(options) {
  this.client = options.client;
  this.host = options.host;
  this.port = options.port;
  this.deviceHost = options.deviceHost || options.host;
  this.openSocket = options.openSocket;
  this.store = options.store;
  this.onStatus = options.onStatus || function () {};
  this.key = '';
  this.data = { lights: {}, sensors: {}, groups: {} };
  this.ids = { lights: {}, sensors: {}, groups: {} };
  this.calls = {};
  this.config = {};
  this.socket = null;
  this.closed = false;
  this.timer = null;
  this.live = false;
}

Gateway.prototype.request = function (method, path, body) {
  return this.client
    .request({ host: this.host, port: this.port, method: method, path: path, json: body, headers: { Accept: 'application/json' } })
    .then(function (response) {
      var answer = null;
      try {
        answer = response.json();
      } catch (error) {
        answer = null;
      }
      var problem = errorOf(answer);
      if (response.status === 403 || (problem && problem.type === 1)) {
        throw DeconzError('unauthorized', (problem && problem.description) || 'the API key is not valid');
      }
      if (!response.ok) throw DeconzError('http_' + response.status, (problem && problem.description) || 'HTTP ' + response.status);
      if (problem) throw DeconzError('deconz_' + problem.type, problem.description || 'deCONZ error ' + problem.type);
      return answer;
    });
};

/** The configuration without a key: `{ bridgeid, name, modelid, swversion, … }`. */
Gateway.prototype.probe = function () {
  return this.request('GET', '/api/config');
};

/**
 * Asks for an API key. The gateway gives one for 60 s after the user
 * unlocked it (Phoscon: Gateway → Advanced → Authenticate app); before that
 * it answers error 101, which rejects with `link_button`.
 */
Gateway.prototype.pair = function (deviceType) {
  return this.request('POST', '/api', { devicetype: deviceType }).then(
    function (answer) {
      for (var i = 0; Array.isArray(answer) && i < answer.length; i++) {
        if (answer[i] && answer[i].success && answer[i].success.username) return answer[i].success.username;
      }
      throw DeconzError('protocol', 'the gateway did not give an API key');
    },
    function (error) {
      if (error.code === 'deconz_101' || error.code === 'unauthorized') {
        throw DeconzError('link_button', 'the gateway is not unlocked');
      }
      throw error;
    }
  );
};

Gateway.prototype.api = function (path) {
  return '/api/' + encodeURIComponent(this.key) + path;
};

/** Starts with an API key: reads everything, then follows the WebSocket (or polls). */
Gateway.prototype.start = function (key) {
  var self = this;
  this.key = key;
  this.store.handle(function (call) {
    return self.handle(call);
  });
  return this.refresh().then(function () {
    self.connect();
    return self;
  });
};

Gateway.prototype.refresh = function () {
  var self = this;
  return this.request('GET', this.api('')).then(function (all) {
    var answer = all || {};
    self.config = answer.config || {};
    self.store.setDevice({
      deviceId: GATEWAY,
      name: self.config.name || 'deCONZ',
      manufacturer: 'dresden elektronik',
      model: self.config.modelid || 'deCONZ',
      swVersion: self.config.swversion,
    });
    ['lights', 'sensors', 'groups'].forEach(function (resource) {
      var incoming = answer[resource] || {};
      Object.keys(self.data[resource]).forEach(function (id) {
        if (!incoming[id]) self.remove(resource, id);
      });
      Object.keys(incoming).forEach(function (id) {
        self.data[resource][id] = incoming[id];
        self.apply(resource, id);
      });
    });
  });
};

Gateway.prototype.remove = function (resource, id) {
  var self = this;
  (this.ids[resource][id] || []).forEach(function (entityId) {
    self.store.remove(entityId);
    delete self.calls[entityId];
  });
  delete this.ids[resource][id];
  delete this.data[resource][id];
};

/** Writes the entities of one resource into the store. */
Gateway.prototype.apply = function (resource, id) {
  var self = this;
  var item = this.data[resource][id];
  if (!item) return;
  var list = resource === 'lights' ? lightEntities(id, item) : resource === 'sensors' ? sensorEntities(id, item) : groupEntities(id, item);
  var deviceId = resource === 'groups' ? GATEWAY : deviceKeyOf(item, resource + '-' + id);
  if (resource !== 'groups' && !this.store.device(deviceId)) {
    this.store.setDevice({ deviceId: deviceId, name: nameOf(item, deviceId), manufacturer: item.manufacturername, model: item.modelid, swVersion: item.swversion });
  }
  var before = this.ids[resource][id] || [];
  var now = [];
  list.forEach(function (entity) {
    now.push(entity.entityId);
    self.calls[entity.entityId] = { resource: resource, id: id, kind: entity.kind, scene: entity.scene };
    if (self.store.get(entity.entityId)) {
      self.store.update({ entityId: entity.entityId, state: entity.state, attributes: entity.attributes, available: entity.available, name: entity.name });
    } else {
      self.store.add({
        entityId: entity.entityId,
        domain: entity.domain,
        deviceId: deviceId,
        name: entity.name,
        state: entity.state === undefined ? null : entity.state,
        attributes: entity.attributes,
        available: entity.available,
      });
    }
  });
  before.forEach(function (entityId) {
    if (now.indexOf(entityId) < 0) {
      self.store.remove(entityId);
      delete self.calls[entityId];
    }
  });
  this.ids[resource][id] = now;
};

function merge(target, change) {
  var keys = Object.keys(change || {});
  for (var i = 0; i < keys.length; i++) target[keys[i]] = change[keys[i]];
}

/** One WebSocket message: `{ t: 'event', e: 'changed' | 'added' | 'deleted', r, id, state?, config?, attr? }`. */
Gateway.prototype.event = function (message) {
  if (!message || message.t !== 'event') return;
  var resource = message.r;
  if (resource !== 'lights' && resource !== 'sensors' && resource !== 'groups') return;
  var id = String(message.id);
  if (message.e === 'deleted') {
    this.remove(resource, id);
    return;
  }
  if (message.e === 'added') {
    var item = message.light || message.sensor || message.group;
    if (item) {
      this.data[resource][id] = item;
      this.apply(resource, id);
    }
    return;
  }
  if (message.e !== 'changed') return;
  var current = this.data[resource][id];
  if (!current) return;
  if (message.state) {
    current.state = current.state || {};
    merge(current.state, message.state);
  }
  if (message.config) {
    current.config = current.config || {};
    merge(current.config, message.config);
  }
  if (message.action) {
    current.action = current.action || {};
    merge(current.action, message.action);
  }
  if (message.attr) merge(current, message.attr);
  this.apply(resource, id);
};

Gateway.prototype.status = function (live, error) {
  this.live = live;
  this.onStatus({ live: live, error: error || null });
};

Gateway.prototype.schedule = function (delay, run) {
  var self = this;
  if (this.closed) return;
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = setTimeout(function () {
    self.timer = null;
    run.call(self);
  }, delay);
};

/** Polls the whole state, every 5 s without a WebSocket, every 60 s with one. */
Gateway.prototype.poll = function () {
  var self = this;
  this.refresh()
    .then(
      function () {
        if (!self.live) self.status(false, null);
      },
      function (error) {
        self.store.setAvailable(false);
        self.status(self.live, error);
      }
    )
    .then(function () {
      if (!self.socket) self.connect();
      else self.schedule(REFRESH_WITH_SOCKET_MS, self.poll);
    });
};

Gateway.prototype.connect = function () {
  var self = this;
  var port = this.config.websocketport;
  if (this.closed) return;
  if (!port || typeof this.openSocket !== 'function') {
    this.schedule(POLL_MS, this.poll);
    return;
  }
  Promise.resolve(this.openSocket(port))
    .then(function (target) {
      if (!target || self.closed) {
        self.schedule(POLL_MS, self.poll);
        return;
      }
      var socket = target.open();
      self.socket = socket;
      socket.onOpen(function () {
        self.status(true, null);
        self.schedule(REFRESH_WITH_SOCKET_MS, self.poll);
      });
      socket.onMessage(function (event) {
        if (typeof event.data !== 'string') return;
        try {
          self.event(JSON.parse(event.data));
        } catch (error) {
          // Not JSON; deCONZ only sends JSON events.
        }
      });
      socket.onClose(function () {
        if (self.socket !== socket) return;
        self.socket = null;
        self.status(false, null);
        self.schedule(RECONNECT_MS, self.poll);
      });
    })
    .catch(function () {
      self.schedule(POLL_MS, self.poll);
    });
};

Gateway.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  if (this.socket) this.socket.close({});
  this.socket = null;
  this.store.handle(null);
};

// ------------------------------------------------------------------ calls

Gateway.prototype.put = function (path, body) {
  return this.request('PUT', this.api(path), body);
};

function lightBody(call, entry) {
  var data = call.data || {};
  if (call.service === 'turn_off' || (call.service === 'toggle' && call.entity.state === 'on')) {
    var off = { on: false };
    if (data.transition !== undefined) {
      off.bri = 0;
      off.transitiontime = Math.round(data.transition * 10);
    }
    if (data.flash) {
      off = { alert: data.flash === 'long' ? 'lselect' : 'select' };
    }
    return off;
  }
  var body = { on: true };
  var modes = call.entity.attributes.supported_color_modes || [];
  if (data.brightness !== undefined) body.bri = Math.round(data.brightness);
  if (data.brightness_pct !== undefined) body.bri = Math.round((data.brightness_pct * 255) / 100);
  if (data.color_temp_kelvin !== undefined) body.ct = Math.round(1000000 / data.color_temp_kelvin);
  var hs = data.hs_color || (data.rgb_color ? entities.colors.rgbToHs(data.rgb_color) : null);
  if (hs) {
    if (modes.indexOf('xy') >= 0) body.xy = rgbToXy(entities.colors.hsToRgb(hs[0], hs[1]));
    else {
      body.hue = Math.round((hs[0] / 360) * 65535);
      body.sat = Math.round((hs[1] / 100) * 255);
    }
  }
  if (data.xy_color) body.xy = data.xy_color;
  if (data.transition !== undefined) body.transitiontime = Math.round(data.transition * 10);
  else if (/IKEA/i.test(entry.manufacturer || '')) body.transitiontime = 0;
  if (data.flash) {
    body.alert = data.flash === 'long' ? 'lselect' : 'select';
    delete body.on;
  }
  if (data.effect !== undefined) body.effect = data.effect;
  return body;
}

function coverBody(service, data, legacy) {
  switch (service) {
    case 'open_cover':
      return legacy ? { on: false } : { open: true };
    case 'close_cover':
      return legacy ? { on: true } : { open: false };
    case 'stop_cover':
    case 'stop_cover_tilt':
      return legacy ? { bri_inc: 0 } : { stop: true };
    case 'set_cover_position':
      return legacy ? { bri: Math.round((100 - data.position) * 2.54) } : { lift: 100 - data.position };
    case 'open_cover_tilt':
      return { tilt: 0 };
    case 'close_cover_tilt':
      return { tilt: 100 };
    case 'set_cover_tilt_position':
      return { tilt: 100 - data.tilt_position };
    default:
      return null;
  }
}

/** Carries out a call of libs/entities. */
Gateway.prototype.handle = function (call) {
  var entry = this.calls[call.entityId];
  if (!entry) return Promise.reject(DeconzError('not_found', call.entityId));
  var item = this.data[entry.resource][entry.id] || {};
  var data = call.data || {};
  var service = call.service;
  var path = '/' + entry.resource + '/' + entry.id;
  var on = service === 'turn_on' || (service === 'toggle' && call.entity.state !== 'on');
  switch (entry.kind) {
    case 'light':
      return this.put(path + '/state', lightBody(call, { manufacturer: item.manufacturername }));
    case 'group':
      return this.put(path + '/action', lightBody(call, {}));
    case 'scene':
      return this.put('/groups/' + entry.id + '/scenes/' + entry.scene + '/recall', {});
    case 'switch':
      return this.put(path + '/state', { on: on });
    case 'siren':
      return this.put(path + '/state', { alert: on ? 'lselect' : 'none' });
    case 'lock':
      return this.put(path + '/state', { on: service === 'lock' });
    case 'doorlock':
      return this.put(path + '/config', { lock: service === 'lock' });
    case 'cover':
      var body = coverBody(service, data, item.type === 'Level controllable output');
      if (service === 'toggle') body = coverBody(call.entity.state === 'closed' ? 'open_cover' : 'close_cover', data, item.type === 'Level controllable output');
      if (!body) return Promise.reject(DeconzError('unsupported', service));
      return this.put(path + '/state', body);
    case 'fan':
      var percentage = service === 'set_percentage' || data.percentage !== undefined ? data.percentage : null;
      if (service === 'turn_off' || (service === 'toggle' && !on) || percentage === 0) return this.put(path + '/state', { speed: 0 });
      if (percentage !== null && percentage !== undefined) {
        return this.put(path + '/state', { speed: Math.max(1, Math.min(4, Math.ceil((percentage * 4) / 100))) });
      }
      return this.put(path + '/state', { speed: (item.state && item.state.speed) || 2 });
    case 'thermostat':
      if (service === 'set_hvac_mode') return this.put(path + '/config', { mode: data.hvac_mode === 'fan_only' ? 'fan only' : data.hvac_mode });
      if (service === 'turn_off') return this.put(path + '/config', { mode: 'off' });
      if (service === 'turn_on' || service === 'toggle') {
        return this.put(path + '/config', { mode: service === 'toggle' && call.entity.state !== 'off' ? 'off' : 'auto' });
      }
      if (service === 'set_temperature') {
        var config = {};
        var targetMode = data.hvac_mode || call.entity.state;
        var cooling = targetMode === 'cool' && (item.config || {}).coolsetpoint !== undefined;
        config[cooling ? 'coolsetpoint' : 'heatsetpoint'] = Math.round(data.temperature * 100);
        if (data.hvac_mode) config.mode = data.hvac_mode === 'fan_only' ? 'fan only' : data.hvac_mode;
        return this.put(path + '/config', config);
      }
      return Promise.reject(DeconzError('unsupported', service));
    default:
      return Promise.reject(DeconzError('unsupported', service));
  }
};

module.exports = {
  Gateway: Gateway,
  lightEntities: lightEntities,
  sensorEntities: sensorEntities,
  groupEntities: groupEntities,
  rgbToXy: rgbToXy,
  xyToRgb: xyToRgb,
  errorOf: errorOf,
};
