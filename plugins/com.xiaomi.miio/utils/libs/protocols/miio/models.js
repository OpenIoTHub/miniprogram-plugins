// What the common miIO devices are as entities. One spec per family of
// models, written after Home Assistant's xiaomi_miio (const.py, switch.py,
// light.py, fan.py, vacuum.py at 64337aea) and the device classes of
// python-miio 0.5.12 (chuangmi_plug, powerstrip, philips_bulb, airpurifier,
// airpurifier_miot, vacuum) for the commands, property names and MIoT
// service and property ids.
//
// A spec:
//   models     the model names it covers; `prefixes` for whole families
//   props      { key: miIO property { get, set, encode } or MIoT { siid, piid } }
//   read       optional function (device, context) → Promise<values>, instead of props
//   setup      optional function (context): fills context before the entities are made
//   batch      miIO properties per get_prop (default all at once)
//   entities   [{ key, domain, name, attributes, optional, state(values, context),
//                 attrs(values, context), services: { name: function (data, values, context) → [op] } }]
// An op is { set: key, value }, { send: method, params }, { action: [siid, aiid], in }
// or { wait: ms }. driver.js runs them.

'use strict';

function onOff(value) {
  return value === true || value === 1 || value === 'on' || value === 'true';
}

function word(value) {
  return value ? 'on' : 'off';
}

function powerProp(name) {
  return {
    get: name || 'power',
    set: 'set_power',
    encode: function (value) {
      return [word(value)];
    },
  };
}

function onOffProp(name, setter) {
  return {
    get: name,
    set: setter,
    encode: function (value) {
      return [word(value)];
    },
  };
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  var number = Number(value);
  return isFinite(number) ? number : null;
}

function powerSwitch(key, name, prop, deviceClass, optional) {
  return {
    key: key,
    domain: 'switch',
    name: name,
    optional: optional === true,
    source: prop,
    attributes: deviceClass ? { device_class: deviceClass } : {},
    state: function (v) {
      return v[prop] === null || v[prop] === undefined ? null : onOff(v[prop]) ? 'on' : 'off';
    },
    services: {
      turn_on: function () {
        return [{ set: prop, value: true }];
      },
      turn_off: function () {
        return [{ set: prop, value: false }];
      },
    },
  };
}

function measurement(key, name, prop, deviceClass, unit, scale, optional) {
  var attributes = { state_class: 'measurement' };
  if (deviceClass) attributes.device_class = deviceClass;
  if (unit) attributes.unit_of_measurement = unit;
  return {
    key: key,
    domain: 'sensor',
    name: name,
    optional: optional !== false,
    source: prop,
    attributes: attributes,
    state: function (v) {
      var value = numberOrNull(v[prop]);
      if (value === null) return null;
      return scale ? Math.round((value / scale) * 100) / 100 : value;
    },
  };
}

var TEXT = {
  outlet: { en: 'Outlet', zh: '插座' },
  usb: { en: 'USB', zh: 'USB' },
  temperature: { en: 'Temperature', zh: '温度' },
  humidity: { en: 'Humidity', zh: '湿度' },
  pm25: { en: 'PM2.5', zh: 'PM2.5' },
  power: { en: 'Power', zh: '功率' },
  light: { en: 'Light', zh: '灯' },
  purifier: { en: 'Air purifier', zh: '空气净化器' },
  filter: { en: 'Filter life', zh: '滤芯剩余' },
  favorite: { en: 'Favorite level', zh: '喜爱档位' },
  favoriteRpm: { en: 'Favorite speed', zh: '喜爱转速' },
  buzzer: { en: 'Buzzer', zh: '提示音' },
  childLock: { en: 'Child lock', zh: '童锁' },
  led: { en: 'Display light', zh: '指示灯' },
  vacuum: { en: 'Vacuum', zh: '扫地机' },
  battery: { en: 'Battery', zh: '电量' },
  area: { en: 'Last clean area', zh: '上次清扫面积' },
  model: { en: 'Model', zh: '型号' },
};

// ------------------------------------------------------------------ plugs

var PLUG_POWER = {
  kind: 'plug',
  models: ['chuangmi.plug.m1', 'chuangmi.plug.m3', 'chuangmi.plug.v2', 'chuangmi.plug.hmi205', 'chuangmi.plug.hmi206', 'chuangmi.plug.hmi208'],
  props: { power: powerProp('power'), temperature: { get: 'temperature' } },
  entities: [powerSwitch('outlet', TEXT.outlet, 'power', 'outlet'), measurement('temperature', TEXT.temperature, 'temperature', 'temperature', '°C')],
};

/** chuangmi.plug.v1 reports `on` and turns with set_on / set_off; v3 reports `on` and turns with set_power. */
var PLUG_ON = {
  kind: 'plug',
  models: ['chuangmi.plug.v1', 'chuangmi.plug.v3'],
  props: {
    on: {
      get: 'on',
      set: function (value, context) {
        if (context.model === 'chuangmi.plug.v1') return { method: value ? 'set_on' : 'set_off', params: [] };
        return { method: 'set_power', params: [word(value)] };
      },
    },
    usb_on: {
      get: 'usb_on',
      set: function (value) {
        return { method: value ? 'set_usb_on' : 'set_usb_off', params: [] };
      },
    },
    temperature: { get: 'temperature' },
  },
  entities: [
    powerSwitch('outlet', TEXT.outlet, 'on', 'outlet'),
    powerSwitch('usb', TEXT.usb, 'usb_on', 'outlet', true),
    measurement('temperature', TEXT.temperature, 'temperature', 'temperature', '°C'),
  ],
};

var POWER_STRIP = {
  kind: 'plug',
  models: ['qmi.powerstrip.v1', 'zimi.powerstrip.v2'],
  props: { power: powerProp('power'), temperature: { get: 'temperature' }, load: { get: 'power_consume_rate' } },
  entities: [
    powerSwitch('outlet', TEXT.outlet, 'power', 'outlet'),
    measurement('temperature', TEXT.temperature, 'temperature', 'temperature', '°C'),
    measurement('load', TEXT.power, 'load', 'power', 'W'),
  ],
};

/** Plugs on the MIoT spec: service 2 is the switch, property 1 its state (urn:miot-spec-v2:service:switch). */
var MIOT_PLUG = {
  kind: 'plug',
  models: ['chuangmi.plug.212a01'],
  prefixes: ['cuco.plug.'],
  props: { on: { siid: 2, piid: 1 } },
  entities: [powerSwitch('outlet', TEXT.outlet, 'on', 'outlet')],
};

// ----------------------------------------------------------------- lights

/** Philips lights take cct and bright as 1–100; Home Assistant maps cct 1–100 to 333–175 mired. */
var MIRED_WARM = 333;
var MIRED_COLD = 175;

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function cctToKelvin(cct) {
  var mired = MIRED_WARM + ((clamp(cct, 1, 100) - 1) / 99) * (MIRED_COLD - MIRED_WARM);
  return Math.round(1000000 / mired);
}

function kelvinToCct(kelvin) {
  var mired = clamp(1000000 / kelvin, MIRED_COLD, MIRED_WARM);
  return clamp(Math.round(1 + ((mired - MIRED_WARM) / (MIRED_COLD - MIRED_WARM)) * 99), 1, 100);
}

function brightnessOf(data) {
  if (data.brightness !== undefined) return clamp(Math.round((data.brightness * 100) / 255), 1, 100);
  if (data.brightness_pct !== undefined) return clamp(Math.round(data.brightness_pct), 1, 100);
  return null;
}

function philipsLight(withCct) {
  return {
    key: 'light',
    domain: 'light',
    name: TEXT.light,
    attributes: withCct
      ? {
          supported_color_modes: ['color_temp'],
          color_mode: 'color_temp',
          min_color_temp_kelvin: Math.round(1000000 / MIRED_WARM),
          max_color_temp_kelvin: Math.round(1000000 / MIRED_COLD),
          supported_features: 0,
        }
      : { supported_color_modes: ['brightness'], color_mode: 'brightness', supported_features: 0 },
    state: function (v) {
      return v.power === null ? null : onOff(v.power) ? 'on' : 'off';
    },
    attrs: function (v) {
      var out = {};
      var bright = numberOrNull(v.bright);
      if (bright !== null) out.brightness = Math.ceil((255 / 100) * bright);
      var cct = numberOrNull(v.cct);
      if (withCct && cct !== null) out.color_temp_kelvin = cctToKelvin(cct);
      return out;
    },
    services: {
      turn_on: function (data, v) {
        var ops = [];
        if (!onOff(v.power)) ops.push({ set: 'power', value: true });
        var bright = brightnessOf(data);
        if (bright !== null) ops.push({ set: 'bright', value: bright });
        if (withCct && data.color_temp_kelvin !== undefined) ops.push({ set: 'cct', value: kelvinToCct(data.color_temp_kelvin) });
        if (ops.length === 0) ops.push({ set: 'power', value: true });
        return ops;
      },
      turn_off: function () {
        return [{ set: 'power', value: false }];
      },
    },
  };
}

var PHILIPS_CCT = {
  kind: 'light',
  models: ['philips.light.bulb', 'philips.light.candle', 'philips.light.candle2', 'philips.light.downlight', 'philips.light.ceiling', 'philips.light.zyceiling'],
  props: { power: powerProp('power'), bright: { get: 'bright', set: 'set_bright' }, cct: { get: 'cct', set: 'set_cct' } },
  entities: [philipsLight(true)],
};

var PHILIPS_MONO = {
  kind: 'light',
  models: ['philips.light.mono1', 'philips.light.hbulb'],
  props: { power: powerProp('power'), bright: { get: 'bright', set: 'set_bright' } },
  entities: [philipsLight(false)],
};

// ---------------------------------------------------------- air purifiers

var FAN_FEATURES = { SET_SPEED: 1, PRESET_MODE: 8, TURN_OFF: 16, TURN_ON: 32 };

function presetIndex(list, name) {
  for (var i = 0; i < list.length; i++) if (list[i].name === name) return list[i].value;
  return null;
}

function presetName(list, value) {
  for (var i = 0; i < list.length; i++) if (String(list[i].value) === String(value)) return list[i].name;
  return null;
}

/**
 * The purifier as a fan, as Home Assistant shows it: power, the modes as
 * presets, and with `speed` ({ prop, levels, mode }) the manual fan levels as
 * a percentage, which only apply in that mode.
 */
function purifierFan(modes, speed) {
  var features = FAN_FEATURES.PRESET_MODE | FAN_FEATURES.TURN_ON | FAN_FEATURES.TURN_OFF | (speed ? FAN_FEATURES.SET_SPEED : 0);
  var names = modes.map(function (mode) {
    return mode.name;
  });
  function levelOf(percentage) {
    return clamp(Math.ceil((percentage * speed.levels) / 100), 1, speed.levels);
  }
  return {
    key: 'purifier',
    domain: 'fan',
    name: TEXT.purifier,
    attributes: speed
      ? { supported_features: features, preset_modes: names, percentage_step: 100 / speed.levels }
      : { supported_features: features, preset_modes: names },
    state: function (v) {
      return v.power === null ? null : onOff(v.power) ? 'on' : 'off';
    },
    attrs: function (v) {
      var out = { preset_mode: presetName(modes, v.mode) };
      if (speed) {
        var level = numberOrNull(v[speed.prop]);
        out.percentage = String(v.mode) === String(speed.mode) && level !== null ? Math.round((level * 100) / speed.levels) : null;
      }
      return out;
    },
    services: {
      turn_on: function (data) {
        var ops = [{ set: 'power', value: true }];
        if (data.preset_mode !== undefined) ops.push({ set: 'mode', value: presetIndex(modes, data.preset_mode) });
        if (speed && data.percentage !== undefined && data.percentage > 0) {
          ops.push({ set: 'mode', value: speed.mode }, { set: speed.prop, value: levelOf(data.percentage) });
        }
        return ops;
      },
      turn_off: function () {
        return [{ set: 'power', value: false }];
      },
      set_preset_mode: function (data) {
        return [{ set: 'mode', value: presetIndex(modes, data.preset_mode) }];
      },
      set_percentage: function (data) {
        if (data.percentage === 0) return [{ set: 'power', value: false }];
        return [{ set: 'mode', value: speed.mode }, { set: speed.prop, value: levelOf(data.percentage) }];
      },
    },
  };
}

function levelNumber(key, name, prop, min, max, step) {
  return {
    key: key,
    domain: 'number',
    name: name,
    optional: true,
    source: prop,
    attributes: { min: min, max: max, step: step, mode: 'slider' },
    state: function (v) {
      return numberOrNull(v[prop]);
    },
    services: {
      set_value: function (data) {
        return [{ set: prop, value: clamp(Math.round(data.value / step) * step, min, max) }];
      },
    },
  };
}

var MIIO_PURIFIER_MODES = [
  { name: 'Auto', value: 'auto' },
  { name: 'Silent', value: 'silent' },
  { name: 'Favorite', value: 'favorite' },
  { name: 'Idle', value: 'idle' },
];

var PURIFIER_MIIO = {
  kind: 'purifier',
  models: [
    'zhimi.airpurifier.v1',
    'zhimi.airpurifier.v2',
    'zhimi.airpurifier.v3',
    'zhimi.airpurifier.v5',
    'zhimi.airpurifier.v6',
    'zhimi.airpurifier.v7',
    'zhimi.airpurifier.m1',
    'zhimi.airpurifier.m2',
    'zhimi.airpurifier.ma1',
    'zhimi.airpurifier.ma2',
    'zhimi.airpurifier.sa1',
    'zhimi.airpurifier.sa2',
    'zhimi.airpurifier.mc1',
    'zhimi.airpurifier.mc2',
  ],
  batch: 15,
  props: {
    power: powerProp('power'),
    mode: { get: 'mode', set: 'set_mode' },
    aqi: { get: 'aqi' },
    humidity: { get: 'humidity' },
    temp_dec: { get: 'temp_dec' },
    favorite_level: { get: 'favorite_level', set: 'set_level_favorite' },
    filter1_life: { get: 'filter1_life' },
    buzzer: onOffProp('buzzer', 'set_buzzer'),
    child_lock: onOffProp('child_lock', 'set_child_lock'),
    led: onOffProp('led', 'set_led'),
  },
  entities: [
    purifierFan(MIIO_PURIFIER_MODES, null),
    measurement('pm25', TEXT.pm25, 'aqi', 'pm25', 'µg/m³'),
    measurement('humidity', TEXT.humidity, 'humidity', 'humidity', '%'),
    measurement('temperature', TEXT.temperature, 'temp_dec', 'temperature', '°C', 10),
    measurement('filter', TEXT.filter, 'filter1_life', null, '%'),
    levelNumber('favorite', TEXT.favorite, 'favorite_level', 0, 17, 1),
    powerSwitch('buzzer', TEXT.buzzer, 'buzzer', null, true),
    powerSwitch('child_lock', TEXT.childLock, 'child_lock', null, true),
    powerSwitch('led', TEXT.led, 'led', null, true),
  ],
};

var MIOT_PURIFIER_MODES = [
  { name: 'Auto', value: 0 },
  { name: 'Silent', value: 1 },
  { name: 'Favorite', value: 2 },
  { name: 'Fan', value: 3 },
];

/** Air Purifier 3, 3H and Pro H (urn:miot-spec-v2:device:air-purifier, zhimi). */
var PURIFIER_MIOT = {
  kind: 'purifier',
  models: ['zhimi.airpurifier.ma4', 'zhimi.airpurifier.mb3', 'zhimi.airpurifier.va1', 'zhimi.airpurifier.vb2'],
  props: {
    power: { siid: 2, piid: 2 },
    fan_level: { siid: 2, piid: 4 },
    mode: { siid: 2, piid: 5 },
    aqi: { siid: 3, piid: 6 },
    humidity: { siid: 3, piid: 7 },
    temperature: { siid: 3, piid: 8 },
    filter_life: { siid: 4, piid: 3 },
    buzzer: { siid: 5, piid: 1 },
    child_lock: { siid: 7, piid: 1 },
    favorite_level: { siid: 10, piid: 10 },
  },
  entities: [
    purifierFan(MIOT_PURIFIER_MODES, { prop: 'fan_level', levels: 3, mode: 3 }),
    measurement('pm25', TEXT.pm25, 'aqi', 'pm25', 'µg/m³'),
    measurement('humidity', TEXT.humidity, 'humidity', 'humidity', '%'),
    measurement('temperature', TEXT.temperature, 'temperature', 'temperature', '°C'),
    measurement('filter', TEXT.filter, 'filter_life', null, '%'),
    levelNumber('favorite', TEXT.favorite, 'favorite_level', 0, 14, 1),
    powerSwitch('buzzer', TEXT.buzzer, 'buzzer', null, true),
    powerSwitch('child_lock', TEXT.childLock, 'child_lock', null, true),
  ],
};

/** Air Purifier 3C (zhimi.airpurifier.mb4, zhimi.airp.mb4a): another layout of services. */
var PURIFIER_MB4 = {
  kind: 'purifier',
  models: ['zhimi.airpurifier.mb4', 'zhimi.airp.mb4a'],
  props: {
    power: { siid: 2, piid: 1 },
    mode: { siid: 2, piid: 4 },
    aqi: { siid: 3, piid: 4 },
    filter_life: { siid: 4, piid: 1 },
    buzzer: { siid: 6, piid: 1 },
    child_lock: { siid: 8, piid: 1 },
    favorite_rpm: { siid: 9, piid: 3 },
  },
  entities: [
    purifierFan(MIOT_PURIFIER_MODES.slice(0, 3), null),
    measurement('pm25', TEXT.pm25, 'aqi', 'pm25', 'µg/m³'),
    measurement('filter', TEXT.filter, 'filter_life', null, '%'),
    levelNumber('favorite_rpm', TEXT.favoriteRpm, 'favorite_rpm', 300, 2200, 10),
    powerSwitch('buzzer', TEXT.buzzer, 'buzzer', null, true),
    powerSwitch('child_lock', TEXT.childLock, 'child_lock', null, true),
  ],
};

// ---------------------------------------------------------------- vacuums

/** Home Assistant's state codes of Roborock (vacuum.py STATE_CODE_TO_STATE). */
var VACUUM_STATES = {
  1: 'idle',
  2: 'idle',
  3: 'idle',
  4: 'cleaning',
  5: 'cleaning',
  6: 'returning',
  7: 'cleaning',
  8: 'docked',
  9: 'error',
  10: 'paused',
  11: 'cleaning',
  12: 'error',
  13: 'idle',
  14: 'docked',
  15: 'returning',
  16: 'cleaning',
  17: 'cleaning',
  18: 'cleaning',
  22: 'docked',
  23: 'docked',
  26: 'returning',
  100: 'docked',
  101: 'error',
};

/** Fan speed presets of python-miio's roborock vacuum, by model and firmware. */
var FAN_V1 = { Silent: 38, Standard: 60, Medium: 77, Turbo: 90 };
var FAN_V2 = { Silent: 101, Standard: 102, Medium: 103, Turbo: 104, Gentle: 105, Auto: 106 };
var FAN_E2 = { Gentle: 41, Silent: 50, Standard: 68, Medium: 79, Turbo: 100 };
var FAN_S7 = { Silent: 101, Standard: 102, Medium: 103, Turbo: 104 };
var FAN_S7_MAXV = { Off: 105, Silent: 101, Standard: 102, Medium: 103, Turbo: 104, Max: 108 };

function versionAtLeast(text, wanted) {
  var parts = String(text || '').split('_')[0].split('.');
  for (var i = 0; i < wanted.length; i++) {
    var value = Number(parts[i] || 0);
    if (value !== wanted[i]) return value > wanted[i];
  }
  return true;
}

function fanPresets(model, firmware) {
  if (model === 'rockrobo.vacuum.v1') return versionAtLeast(firmware, [3, 5, 7]) ? FAN_V2 : FAN_V1;
  if (model === 'roborock.vacuum.e2') return FAN_E2;
  if (model === 'roborock.vacuum.a15') return FAN_S7;
  if (model === 'roborock.vacuum.a27') return FAN_S7_MAXV;
  return FAN_V2;
}

var VACUUM_FEATURES = { PAUSE: 4, STOP: 8, RETURN_HOME: 16, FAN_SPEED: 32, SEND_COMMAND: 256, LOCATE: 512, CLEAN_SPOT: 1024, START: 8192 };

var VACUUM = {
  kind: 'vacuum',
  models: [],
  prefixes: ['rockrobo.vacuum.', 'roborock.vacuum.'],
  setup: function (context) {
    context.fanSpeeds = fanPresets(context.model, context.info && context.info.fw_ver);
  },
  read: function (device) {
    return device.send('get_status').then(function (result) {
      var status = Array.isArray(result) ? result[0] : result;
      return status && typeof status === 'object' ? status : {};
    });
  },
  entities: [
    {
      key: 'vacuum',
      domain: 'vacuum',
      name: TEXT.vacuum,
      attributes: {
        supported_features:
          VACUUM_FEATURES.PAUSE |
          VACUUM_FEATURES.STOP |
          VACUUM_FEATURES.RETURN_HOME |
          VACUUM_FEATURES.FAN_SPEED |
          VACUUM_FEATURES.SEND_COMMAND |
          VACUUM_FEATURES.LOCATE |
          VACUUM_FEATURES.CLEAN_SPOT |
          VACUUM_FEATURES.START,
      },
      state: function (v) {
        return VACUUM_STATES[v.state] || null;
      },
      attrs: function (v, context) {
        var speeds = context.fanSpeeds;
        var name = null;
        Object.keys(speeds).forEach(function (key) {
          if (speeds[key] === v.fan_power) name = key;
        });
        return {
          fan_speed_list: Object.keys(speeds),
          fan_speed: name !== null ? name : v.fan_power === undefined ? null : String(v.fan_power),
          battery_level: numberOrNull(v.battery),
        };
      },
      services: {
        start: function (data, v) {
          if (v.state === 10 && v.in_cleaning === 3) return [{ send: 'resume_segment_clean', params: [] }];
          if (v.state === 10 && v.in_cleaning === 2) return [{ send: 'resume_zoned_clean', params: [] }];
          return [{ send: 'app_start', params: [] }];
        },
        pause: function () {
          return [{ send: 'app_pause', params: [] }];
        },
        stop: function () {
          return [{ send: 'app_stop', params: [] }];
        },
        return_to_base: function (data, v, context) {
          var first = context.model === 'rockrobo.vacuum.v1' ? 'app_pause' : 'app_stop';
          return [{ send: first, params: [] }, { send: 'app_charge', params: [] }];
        },
        clean_spot: function () {
          return [{ send: 'app_spot', params: [] }];
        },
        locate: function () {
          return [{ send: 'find_me', params: [''] }];
        },
        set_fan_speed: function (data, v, context) {
          return [{ send: 'set_custom_mode', params: [context.fanSpeeds[data.fan_speed]] }];
        },
        send_command: function (data) {
          var params = data.params === undefined || data.params === null ? [] : data.params;
          return [{ send: data.command, params: params }];
        },
      },
    },
    measurement('battery', TEXT.battery, 'battery', 'battery', '%'),
    measurement('area', TEXT.area, 'clean_area', 'area', 'm²', 1000000),
  ],
};

// ---------------------------------------------------------------- the rest

/** A model this library has no spec for: the model as a sensor; the page offers raw commands. */
var GENERIC = {
  kind: 'generic',
  models: [],
  read: function () {
    return Promise.resolve({});
  },
  entities: [
    {
      key: 'model',
      domain: 'sensor',
      name: TEXT.model,
      attributes: {},
      state: function (v, context) {
        return context.model || null;
      },
    },
  ],
};

var SPECS = [PLUG_POWER, PLUG_ON, POWER_STRIP, MIOT_PLUG, PHILIPS_CCT, PHILIPS_MONO, PURIFIER_MIIO, PURIFIER_MIOT, PURIFIER_MB4, VACUUM];

/** The spec for `model`, or GENERIC. */
function specOf(model) {
  var name = String(model || '').toLowerCase();
  for (var i = 0; i < SPECS.length; i++) {
    if (SPECS[i].models.indexOf(name) >= 0) return SPECS[i];
  }
  for (var j = 0; j < SPECS.length; j++) {
    var prefixes = SPECS[j].prefixes || [];
    for (var k = 0; k < prefixes.length; k++) if (name.indexOf(prefixes[k]) === 0) return SPECS[j];
  }
  return GENERIC;
}

/** Every model name this library knows, and the families by prefix. */
function knownModels() {
  var models = [];
  var prefixes = [];
  SPECS.forEach(function (spec) {
    models = models.concat(spec.models);
    prefixes = prefixes.concat(spec.prefixes || []);
  });
  return { models: models, prefixes: prefixes };
}

module.exports = {
  SPECS: SPECS,
  GENERIC: GENERIC,
  specOf: specOf,
  knownModels: knownModels,
  onOff: onOff,
  cctToKelvin: cctToKelvin,
  kelvinToCct: kelvinToCct,
  fanPresets: fanPresets,
  VACUUM_STATES: VACUUM_STATES,
};
