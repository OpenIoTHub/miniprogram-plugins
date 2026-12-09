// ESPHome entities as entities of libs/entities, after the platforms of
// Home Assistant's integration (homeassistant/components/esphome/*.py at
// 64337aea): the same states, attributes, supported_features and the same
// translation of service calls into commands. Kinds that libs/entities has
// no platform for are shown read-only as a sensor or binary_sensor (text,
// date, time, datetime, event, update, alarm_control_panel, water_heater);
// a siren is a switch; user-defined actions without arguments are buttons.

'use strict';

var entities = require('../../entities/index.js');

var LIGHT = { ON_OFF: 1, BRIGHTNESS: 2, WHITE: 4, COLOR_TEMPERATURE: 8, COLD_WARM_WHITE: 16, RGB: 32 };
var CLIMATE = { CURRENT_TEMPERATURE: 1, TWO_POINT: 2, REQUIRES_TWO_POINT: 4, CURRENT_HUMIDITY: 8, TARGET_HUMIDITY: 16, ACTION: 32 };

var HVAC_MODES = ['off', 'heat_cool', 'cool', 'heat', 'fan_only', 'dry', 'auto'];
var HVAC_ACTIONS = { 0: 'off', 2: 'cooling', 3: 'heating', 4: 'idle', 5: 'drying', 6: 'fan', 7: 'defrosting' };
var FAN_MODES = ['on', 'off', 'auto', 'low', 'medium', 'high', 'middle', 'focus', 'diffuse', 'quiet'];
var SWING_MODES = ['off', 'both', 'vertical', 'horizontal'];
var PRESETS = ['none', 'home', 'away', 'boost', 'comfort', 'eco', 'sleep', 'activity'];
var LOCK_STATES = [null, 'locked', 'unlocked', 'jammed', 'locking', 'unlocking', 'opening', 'open'];
var LOCK_COMMANDS = { unlock: 0, lock: 1, open: 2 };
var MEDIA_STATES = { 1: 'idle', 2: 'playing', 3: 'paused', 5: 'off', 6: 'on' };
var MEDIA = { PLAY: 0, PAUSE: 1, STOP: 2, MUTE: 3, UNMUTE: 4, TOGGLE: 5, VOLUME_UP: 6, VOLUME_DOWN: 7, ENQUEUE: 8, REPEAT_ONE: 9, REPEAT_OFF: 10, CLEAR_PLAYLIST: 11, TURN_ON: 12, TURN_OFF: 13 };
// Media player bits the native API has commands for (HA's _UNSUPPORTED_FEATURES removed).
var MEDIA_FEATURES = 1 | 4 | 8 | 128 | 256 | 512 | 1024 | 4096 | 8192 | 16384 | 262144 | 1048576 | 2097152;
var ALARM_STATES = ['disarmed', 'armed_home', 'armed_away', 'armed_night', 'armed_vacation', 'armed_custom_bypass', 'pending', 'arming', 'disarming', 'triggered'];
var STATE_CLASSES = [null, 'measurement', 'total_increasing', 'total', 'measurement_angle'];
var NUMBER_MODES = ['auto', 'box', 'slider'];
var FLASH_SECONDS = { short: 2, long: 10 };
var FAN_SPEEDS = 3;

function finite(value) {
  return typeof value === 'number' && isFinite(value);
}

function round(value, digits) {
  var scale = Math.pow(10, digits || 0);
  return Math.round(value * scale) / scale;
}

function bitCount(value) {
  var count = 0;
  for (var v = value; v; v >>>= 1) count += v & 1;
  return count;
}

function mapList(values, table) {
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var mapped = table[values[i]];
    if (mapped !== undefined && mapped !== null && out.indexOf(mapped) < 0) out.push(mapped);
  }
  return out;
}

function kelvinOf(mireds) {
  return mireds > 0 ? Math.round(1000000 / mireds) : Math.round(mireds);
}

function pad(value, length) {
  var text = String(value);
  while (text.length < length) text = '0' + text;
  return text;
}

// ------------------------------------------------------------------ lights

var COLOR_MODE_CAPS = [
  ['onoff', [1]],
  ['brightness', [3, 2]],
  ['color_temp', [11, 19]],
  ['rgb', [35]],
  ['rgbw', [39]],
  ['rgbww', [47, 51]],
  ['white', [7]],
];

/** HA's colour mode for an ESPHome colour mode (light.py _color_mode_to_ha). */
function colorModeToHa(mode) {
  var best = null;
  var bestBits = -1;
  for (var i = 0; i < COLOR_MODE_CAPS.length; i++) {
    var caps = COLOR_MODE_CAPS[i][1];
    for (var j = 0; j < caps.length; j++) {
      if (caps[j] === mode) return COLOR_MODE_CAPS[i][0];
      if ((mode & caps[j]) === caps[j] && bitCount(caps[j]) > bestBits) {
        best = COLOR_MODE_CAPS[i][0];
        bestBits = bitCount(caps[j]);
      }
    }
  }
  return best || 'unknown';
}

function filterModes(modes, features) {
  return modes.filter(function (mode) {
    return (mode & features) === features;
  });
}

function leastComplex(modes) {
  return modes.slice().sort(function (a, b) {
    return bitCount(a) - bitCount(b);
  })[0];
}

/** The native colour modes, with the four legacy flags of API < 1.6 turned into one mode. */
function nativeColorModes(info, api) {
  if (api.atLeast(1, 6)) return info.supportedColorModes.slice();
  var mode = LIGHT.ON_OFF;
  if (info.legacySupportsBrightness) mode |= LIGHT.BRIGHTNESS;
  if (info.legacySupportsRgb) mode |= LIGHT.RGB;
  if (info.legacySupportsWhiteValue) mode |= LIGHT.WHITE;
  if (info.legacySupportsColorTemperature) mode |= LIGHT.COLOR_TEMPERATURE;
  return [mode];
}

function haColorModes(native) {
  var supported = [];
  for (var i = 0; i < native.length; i++) {
    var mode = colorModeToHa(native[i]);
    if (mode !== 'unknown' && supported.indexOf(mode) < 0) supported.push(mode);
  }
  function drop(mode, when) {
    var index = supported.indexOf(mode);
    if (index >= 0 && when) supported.splice(index, 1);
  }
  drop('onoff', supported.length > 1);
  drop('brightness', supported.length > 1);
  drop('white', supported.length === 1);
  if (supported.length === 0) supported.push('onoff');
  return supported;
}

/** An [r, g, b] (0–255) of CIE xy at full brightness, sRGB. */
function xyToRgb(x, y) {
  if (y <= 0) return [255, 255, 255];
  var Y = 1;
  var X = (Y / y) * x;
  var Z = (Y / y) * (1 - x - y);
  var rgb = [X * 3.2406 - Y * 1.5372 - Z * 0.4986, -X * 0.9689 + Y * 1.8758 + Z * 0.0415, X * 0.0557 - Y * 0.204 + Z * 1.057];
  rgb = rgb.map(function (c) {
    c = Math.max(0, c);
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  });
  var max = Math.max(rgb[0], rgb[1], rgb[2]) || 1;
  return rgb.map(function (c) {
    return Math.round((c / max) * 255);
  });
}

// ---------------------------------------------------------------- the kinds

/**
 * Every kind: `setup(entry, api)` → `{ domain, attributes }` from the
 * ListEntities info; `state(entry, message)` → `{ state, attributes }`;
 * `call(entry, service, data, api)` → a list of `[message name, fields]`
 * to send (or a value / Promise of the mapper's own doing).
 */
var KINDS = {};

KINDS.binary_sensor = {
  setup: function (entry) {
    return { domain: 'binary_sensor', attributes: { device_class: entry.info.deviceClass || undefined } };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : m.state ? 'on' : 'off' };
  },
};

KINDS.switch = {
  setup: function (entry) {
    return { domain: 'switch', attributes: { device_class: entry.info.deviceClass || undefined, assumed_state: entry.info.assumedState || undefined } };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : m.state ? 'on' : 'off' };
  },
  call: function (entry, service) {
    var on = service === 'turn_on' || (service === 'toggle' && entry.entity().state !== 'on');
    return [['SwitchCommandRequest', { key: entry.key, state: on, deviceId: entry.espDeviceId }]];
  },
};

KINDS.siren = {
  setup: function () {
    return { domain: 'switch', attributes: {} };
  },
  state: function (entry, m) {
    return { state: m.state ? 'on' : 'off' };
  },
  call: function (entry, service) {
    var on = service === 'turn_on' || (service === 'toggle' && entry.entity().state !== 'on');
    return [['SirenCommandRequest', { key: entry.key, hasState: true, state: on, deviceId: entry.espDeviceId }]];
  },
};

KINDS.button = {
  setup: function (entry) {
    return { domain: 'button', attributes: { device_class: entry.info.deviceClass || undefined } };
  },
  call: function (entry) {
    entry.pressed = new Date().toISOString();
    return [['ButtonCommandRequest', { key: entry.key, deviceId: entry.espDeviceId }]];
  },
};

KINDS.sensor = {
  setup: function (entry) {
    var info = entry.info;
    var stateClass = STATE_CLASSES[info.stateClass] || null;
    if (info.stateClass === 1 && info.legacyLastResetType === 2) stateClass = 'total_increasing';
    return {
      domain: 'sensor',
      attributes: {
        device_class: info.deviceClass || undefined,
        unit_of_measurement: info.unitOfMeasurement || undefined,
        state_class: stateClass || undefined,
        suggested_display_precision: info.accuracyDecimals,
      },
    };
  },
  state: function (entry, m) {
    if (m.missingState || !finite(m.state)) return { state: null };
    var deviceClass = entry.info.deviceClass;
    if (deviceClass === 'timestamp' || deviceClass === 'uptime') return { state: new Date(m.state * 1000).toISOString() };
    return { state: m.state };
  },
};

KINDS.text_sensor = {
  setup: function (entry) {
    return { domain: 'sensor', attributes: { device_class: entry.info.deviceClass || undefined } };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : m.state };
  },
};

KINDS.text = {
  setup: function (entry) {
    return { domain: 'sensor', attributes: { mode: entry.info.mode === 1 ? 'password' : 'text' } };
  },
  state: function (entry, m) {
    if (m.missingState) return { state: null };
    return { state: entry.info.mode === 1 ? '••••••' : m.state };
  },
};

KINDS.date = {
  setup: function () {
    return { domain: 'sensor', attributes: { device_class: 'date' } };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : pad(m.year, 4) + '-' + pad(m.month, 2) + '-' + pad(m.day, 2) };
  },
};

KINDS.time = {
  setup: function () {
    return { domain: 'sensor', attributes: {} };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : pad(m.hour, 2) + ':' + pad(m.minute, 2) + ':' + pad(m.second, 2) };
  },
};

KINDS.datetime = {
  setup: function () {
    return { domain: 'sensor', attributes: { device_class: 'timestamp' } };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : new Date(m.epochSeconds * 1000).toISOString() };
  },
};

KINDS.event = {
  setup: function (entry) {
    return { domain: 'sensor', attributes: { device_class: 'enum', options: entry.info.eventTypes.slice(), event_class: entry.info.deviceClass || undefined } };
  },
  state: function (entry, m) {
    return { state: m.eventType || null, attributes: { last_event: new Date().toISOString() } };
  },
};

KINDS.update = {
  setup: function () {
    return { domain: 'binary_sensor', attributes: { device_class: 'update' } };
  },
  state: function (entry, m) {
    if (m.missingState) return { state: null };
    return {
      state: m.latestVersion && m.latestVersion !== m.currentVersion ? 'on' : 'off',
      attributes: {
        installed_version: m.currentVersion || undefined,
        latest_version: m.latestVersion || undefined,
        in_progress: m.inProgress,
        title: m.title || undefined,
        release_url: m.releaseUrl || undefined,
      },
    };
  },
};

KINDS.alarm_control_panel = {
  setup: function () {
    return { domain: 'sensor', attributes: { device_class: 'enum', options: ALARM_STATES.slice() } };
  },
  state: function (entry, m) {
    return { state: ALARM_STATES[m.state] || null };
  },
};

KINDS.water_heater = {
  setup: function (entry) {
    return { domain: 'sensor', attributes: { device_class: 'temperature', unit_of_measurement: entry.info.temperatureUnit === 1 ? '°F' : '°C' } };
  },
  state: function (entry, m) {
    if (m.missingState) return { state: null };
    return {
      state: finite(m.currentTemperature) ? m.currentTemperature : null,
      attributes: { temperature: finite(m.targetTemperature) ? m.targetTemperature : undefined },
    };
  },
};

KINDS.number = {
  setup: function (entry) {
    var info = entry.info;
    return {
      domain: 'number',
      attributes: {
        min: info.minValue,
        max: info.maxValue,
        step: info.step || 1,
        mode: NUMBER_MODES[info.mode] || 'auto',
        unit_of_measurement: info.unitOfMeasurement || undefined,
        device_class: info.deviceClass || undefined,
      },
    };
  },
  state: function (entry, m) {
    return { state: m.missingState || !finite(m.state) ? null : m.state };
  },
  call: function (entry, service, data) {
    return [['NumberCommandRequest', { key: entry.key, state: data.value, deviceId: entry.espDeviceId }]];
  },
};

KINDS.select = {
  setup: function (entry) {
    return { domain: 'select', attributes: { options: entry.info.options.slice() } };
  },
  state: function (entry, m) {
    return { state: m.missingState ? null : m.state };
  },
  call: function (entry, service, data) {
    var options = entry.info.options;
    var option = data.option;
    if (service === 'select_first') option = options[0];
    else if (service === 'select_last') option = options[options.length - 1];
    else if (service === 'select_next' || service === 'select_previous') {
      var index = options.indexOf(entry.entity().state);
      var step = service === 'select_next' ? 1 : -1;
      var next = index < 0 ? (step > 0 ? 0 : options.length - 1) : index + step;
      if (next < 0 || next >= options.length) {
        if (data.cycle === false) return [];
        next = (next + options.length) % options.length;
      }
      option = options[next];
    }
    if (option === undefined) return [];
    return [['SelectCommandRequest', { key: entry.key, state: option, deviceId: entry.espDeviceId }]];
  },
};

KINDS.lock = {
  setup: function (entry) {
    var info = entry.info;
    return {
      domain: 'lock',
      attributes: {
        supported_features: info.supportsOpen ? entities.FEATURES.lock.OPEN : 0,
        code_format: info.requiresCode && info.codeFormat ? info.codeFormat : undefined,
      },
    };
  },
  state: function (entry, m) {
    return { state: LOCK_STATES[m.state] || null };
  },
  call: function (entry, service, data) {
    var fields = { key: entry.key, command: LOCK_COMMANDS[service], deviceId: entry.espDeviceId };
    if (data.code !== undefined) {
      fields.hasCode = true;
      fields.code = data.code;
    }
    return [['LockCommandRequest', fields]];
  },
};

/** Cover and valve: what toggle does (HA's _get_toggle_function). */
function toggleTarget(entity, canStop) {
  if (canStop && (entity.state === 'opening' || entity.state === 'closing')) return 'stop';
  return entity.state === 'closed' ? 'open' : 'close';
}

KINDS.cover = {
  setup: function (entry, api) {
    var info = entry.info;
    var bits = entities.FEATURES.cover;
    var flags = bits.OPEN | bits.CLOSE;
    if (!api.atLeast(1, 8) || info.supportsStop) flags |= bits.STOP;
    if (info.supportsPosition) flags |= bits.SET_POSITION;
    if (info.supportsTilt) flags |= bits.OPEN_TILT | bits.CLOSE_TILT | bits.SET_TILT_POSITION;
    if (info.supportsStopTilt) flags |= bits.STOP_TILT;
    return { domain: 'cover', attributes: { supported_features: flags, device_class: info.deviceClass || undefined, assumed_state: info.assumedState || undefined } };
  },
  state: function (entry, m, api) {
    var info = entry.info;
    var closed = api.atLeast(1, 1) ? m.position === 0 : m.legacyState === 1;
    var state = m.currentOperation === 1 ? 'opening' : m.currentOperation === 2 ? 'closing' : closed ? 'closed' : 'open';
    return {
      state: state,
      attributes: {
        current_position: info.supportsPosition ? Math.round(m.position * 100) : undefined,
        current_tilt_position: info.supportsTilt ? Math.round(m.tilt * 100) : undefined,
      },
    };
  },
  call: function (entry, service, data, api) {
    var fields = { key: entry.key, deviceId: entry.espDeviceId };
    var action = service;
    if (service === 'toggle') {
      if (entry.info.supportsToggle) action = 'toggle_native';
      else action = toggleTarget(entry.entity(), (entry.entity().attributes.supported_features & entities.FEATURES.cover.STOP) !== 0) + '_cover';
    }
    if (service === 'toggle_cover_tilt') action = (entry.entity().attributes.current_tilt_position || 0) > 0 ? 'close_cover_tilt' : 'open_cover_tilt';
    if (!api.atLeast(1, 1)) {
      if (action === 'stop_cover') return [['CoverCommandRequest', { key: entry.key, hasLegacyCommand: true, legacyCommand: 2 }]];
      if (action === 'open_cover') return [['CoverCommandRequest', { key: entry.key, hasLegacyCommand: true, legacyCommand: 0 }]];
      if (action === 'close_cover') return [['CoverCommandRequest', { key: entry.key, hasLegacyCommand: true, legacyCommand: 1 }]];
    }
    switch (action) {
      case 'toggle_native':
        fields.toggle = true;
        break;
      case 'open_cover':
        fields.hasPosition = true;
        fields.position = 1;
        break;
      case 'close_cover':
        fields.hasPosition = true;
        fields.position = 0;
        break;
      case 'stop_cover':
        fields.stop = true;
        break;
      case 'set_cover_position':
        fields.hasPosition = true;
        fields.position = data.position / 100;
        break;
      case 'open_cover_tilt':
        fields.hasTilt = true;
        fields.tilt = 1;
        break;
      case 'close_cover_tilt':
        fields.hasTilt = true;
        fields.tilt = 0;
        break;
      case 'set_cover_tilt_position':
        fields.hasTilt = true;
        fields.tilt = data.tilt_position / 100;
        break;
      case 'stop_cover_tilt':
        fields.stopTilt = true;
        break;
      default:
        return [];
    }
    return [['CoverCommandRequest', fields]];
  },
};

KINDS.valve = {
  setup: function (entry) {
    var info = entry.info;
    var bits = entities.FEATURES.valve;
    var flags = bits.OPEN | bits.CLOSE;
    if (info.supportsStop) flags |= bits.STOP;
    if (info.supportsPosition) flags |= bits.SET_POSITION;
    return { domain: 'valve', attributes: { supported_features: flags, device_class: info.deviceClass || undefined } };
  },
  state: function (entry, m) {
    var state = m.currentOperation === 1 ? 'opening' : m.currentOperation === 2 ? 'closing' : m.position === 0 ? 'closed' : 'open';
    return { state: state, attributes: { current_position: entry.info.supportsPosition ? Math.round(m.position * 100) : undefined } };
  },
  call: function (entry, service, data) {
    var fields = { key: entry.key, deviceId: entry.espDeviceId };
    var action = service === 'toggle' ? toggleTarget(entry.entity(), entry.info.supportsStop) + '_valve' : service;
    if (action === 'open_valve') {
      fields.hasPosition = true;
      fields.position = 1;
    } else if (action === 'close_valve') {
      fields.hasPosition = true;
      fields.position = 0;
    } else if (action === 'stop_valve') {
      fields.stop = true;
    } else if (action === 'set_valve_position') {
      fields.hasPosition = true;
      fields.position = data.position / 100;
    } else {
      return [];
    }
    return [['ValveCommandRequest', fields]];
  },
};

function fanLevels(entry, api) {
  return api.apiVersion && api.apiVersion.major === 1 && api.apiVersion.minor > 3 ? Math.max(entry.info.supportedSpeedCount, 0) : 0;
}

KINDS.fan = {
  setup: function (entry, api) {
    var info = entry.info;
    var bits = entities.FEATURES.fan;
    var flags = bits.TURN_ON | bits.TURN_OFF;
    if (info.supportsOscillation) flags |= bits.OSCILLATE;
    if (info.supportsSpeed) flags |= bits.SET_SPEED;
    if (info.supportsDirection) flags |= bits.DIRECTION;
    if (info.supportedPresetModes.length > 0) flags |= bits.PRESET_MODE;
    var count = fanLevels(entry, api) || FAN_SPEEDS;
    return {
      domain: 'fan',
      attributes: {
        supported_features: flags,
        percentage_step: info.supportsSpeed ? 100 / count : undefined,
        preset_modes: info.supportedPresetModes.length > 0 ? info.supportedPresetModes.slice() : undefined,
      },
    };
  },
  state: function (entry, m, api) {
    var percentage;
    var levels = fanLevels(entry, api);
    if (entry.info.supportsSpeed) {
      percentage = levels > 0 ? Math.floor((m.speedLevel * 100) / levels) : Math.floor(((m.speed + 1) * 100) / FAN_SPEEDS);
      if (!m.state) percentage = 0;
    }
    return {
      state: m.state ? 'on' : 'off',
      attributes: {
        percentage: percentage,
        oscillating: entry.info.supportsOscillation ? m.oscillating : undefined,
        direction: entry.info.supportsDirection ? (m.direction === 1 ? 'reverse' : 'forward') : undefined,
        preset_mode: entry.info.supportedPresetModes.length > 0 ? m.presetMode || null : undefined,
      },
    };
  },
  call: function (entry, service, data, api) {
    var fields = { key: entry.key, deviceId: entry.espDeviceId };
    var entity = entry.entity();
    var percentage = data.percentage;
    if (service === 'toggle') service = entity.state === 'on' ? 'turn_off' : 'turn_on';
    if (service === 'increase_speed' || service === 'decrease_speed') {
      var step = data.percentage_step !== undefined ? data.percentage_step : entity.attributes.percentage_step || 100 / FAN_SPEEDS;
      var current = entity.attributes.percentage || 0;
      percentage = Math.max(0, Math.min(100, current + (service === 'increase_speed' ? step : -step)));
      service = 'set_percentage';
    }
    if (service === 'turn_off' || (service === 'set_percentage' && percentage === 0) || (service === 'turn_on' && percentage === 0)) {
      return [['FanCommandRequest', { key: entry.key, hasState: true, state: false, deviceId: entry.espDeviceId }]];
    }
    if (service === 'turn_on' || service === 'set_percentage') {
      fields.hasState = true;
      fields.state = true;
      if (percentage !== undefined) {
        var levels = fanLevels(entry, api);
        if (levels > 0) {
          fields.hasSpeedLevel = true;
          fields.speedLevel = Math.ceil((levels * percentage) / 100);
        } else {
          fields.hasSpeed = true;
          fields.speed = Math.max(0, Math.ceil((percentage * FAN_SPEEDS) / 100) - 1);
        }
      }
      if (data.preset_mode !== undefined) {
        fields.hasPresetMode = true;
        fields.presetMode = data.preset_mode;
      }
    } else if (service === 'oscillate') {
      fields.hasOscillating = true;
      fields.oscillating = data.oscillating;
    } else if (service === 'set_direction') {
      fields.hasDirection = true;
      fields.direction = data.direction === 'reverse' ? 1 : 0;
    } else if (service === 'set_preset_mode') {
      fields.hasPresetMode = true;
      fields.presetMode = data.preset_mode;
    } else {
      return [];
    }
    return [['FanCommandRequest', fields]];
  },
};

KINDS.light = {
  setup: function (entry, api) {
    var info = entry.info;
    var native = nativeColorModes(info, api);
    entry.native = native;
    entry.supportsColorMode = api.atLeast(1, 6);
    var bits = entities.FEATURES.light;
    var flags = bits.FLASH;
    for (var i = 0; i < native.length; i++) {
      if (native[i] !== 0 && native[i] !== LIGHT.ON_OFF) flags |= bits.TRANSITION;
    }
    if (info.effects.length > 0) flags |= bits.EFFECT;
    var supported = haColorModes(native);
    return {
      domain: 'light',
      attributes: {
        supported_features: flags,
        supported_color_modes: supported,
        color_mode: supported[0],
        effect_list: info.effects.length > 0 ? info.effects.slice() : undefined,
        min_color_temp_kelvin: info.maxMireds > 0 ? kelvinOf(info.maxMireds) : undefined,
        max_color_temp_kelvin: info.minMireds > 0 ? kelvinOf(info.minMireds) : undefined,
      },
    };
  },
  state: function (entry, m) {
    var supported = entry.entity().attributes.supported_color_modes || ['onoff'];
    var mode = entry.supportsColorMode ? colorModeToHa(m.colorMode) : supported[0];
    var scale = entry.supportsColorMode ? m.colorBrightness : 1;
    var rgb = [Math.round(m.red * scale * 255), Math.round(m.green * scale * 255), Math.round(m.blue * scale * 255)];
    var attributes = {
      color_mode: mode === 'unknown' ? supported[0] : mode,
      brightness: Math.round(m.brightness * 255),
      effect: entry.info.effects.length > 0 ? m.effect || null : undefined,
    };
    var hasRgb = supported.indexOf('rgb') >= 0 || supported.indexOf('rgbw') >= 0 || supported.indexOf('rgbww') >= 0;
    if (hasRgb) {
      attributes.rgb_color = rgb;
      attributes.hs_color = entities.colors.rgbToHs([m.red * 255, m.green * 255, m.blue * 255]);
    }
    if (supported.indexOf('rgbw') >= 0) attributes.rgbw_color = rgb.concat([Math.round(m.white * 255)]);
    if (supported.indexOf('rgbww') >= 0) {
      if (filterModes(entry.native, LIGHT.COLD_WARM_WHITE).length === 0) {
        var cw = coldWarm(entry, m.colorTemperature);
        attributes.rgbww_color = rgb.concat([Math.round(m.white * cw[0] * 255), Math.round(m.white * cw[1] * 255)]);
      } else {
        attributes.rgbww_color = rgb.concat([Math.round(m.coldWhite * 255), Math.round(m.warmWhite * 255)]);
      }
    }
    if (m.colorTemperature > 0 && (supported.indexOf('color_temp') >= 0 || supported.indexOf('rgbww') >= 0)) {
      attributes.color_temp_kelvin = kelvinOf(m.colorTemperature);
    }
    return { state: m.state ? 'on' : 'off', attributes: attributes };
  },
  call: function (entry, service, data) {
    var entity = entry.entity();
    if (service === 'toggle') service = entity.state === 'on' ? 'turn_off' : 'turn_on';
    var fields = { key: entry.key, hasState: true, state: service === 'turn_on', deviceId: entry.espDeviceId };
    if (data.flash !== undefined) {
      fields.hasFlashLength = true;
      fields.flashLength = FLASH_SECONDS[data.flash] * 1000;
    }
    if (data.transition !== undefined) {
      fields.hasTransitionLength = true;
      fields.transitionLength = Math.round(data.transition * 1000);
    }
    if (service === 'turn_off') return [['LightCommandRequest', fields]];
    lightOn(entry, entity, data, fields);
    return [['LightCommandRequest', fields]];
  },
};

/** (cold, warm) fractions of a colour temperature in mireds, the brighter one 1. */
function coldWarm(entry, mireds) {
  var min = entry.info.minMireds;
  var max = entry.info.maxMireds;
  if (max <= min) return [1, 1];
  var clamped = Math.min(Math.max(mireds, min), max);
  var warm = (clamped - min) / (max - min);
  var cold = 1 - warm;
  var top = Math.max(cold, warm);
  return [cold / top, warm / top];
}

function setRgb(fields, rgb) {
  var bright = Math.max(rgb[0], rgb[1], rgb[2]);
  fields.hasRgb = true;
  fields.red = rgb[0] / (bright || 1);
  fields.green = rgb[1] / (bright || 1);
  fields.blue = rgb[2] / (bright || 1);
  fields.hasColorBrightness = true;
  fields.colorBrightness = bright;
}

/** turn_on of light.py: the command fields and the colour mode that fits them. */
function lightOn(entry, entity, input, fields) {
  var data = {};
  Object.keys(input).forEach(function (key) {
    data[key] = input[key];
  });
  var supported = entity.attributes.supported_color_modes || [];
  if (data.brightness_pct !== undefined && data.brightness === undefined) data.brightness = Math.round((data.brightness_pct * 255) / 100);
  if (data.hs_color !== undefined) data.rgb_color = entities.colors.hsToRgb(data.hs_color[0], data.hs_color[1]);
  if (data.xy_color !== undefined) data.rgb_color = xyToRgb(data.xy_color[0], data.xy_color[1]);
  if (data.rgb_color !== undefined && supported.indexOf('rgb') < 0) {
    if (supported.indexOf('rgbw') >= 0) data.rgbw_color = data.rgb_color.concat([0]);
    else if (supported.indexOf('rgbww') >= 0) data.rgbww_color = data.rgb_color.concat([0, 0]);
    if (data.rgbw_color || data.rgbww_color) delete data.rgb_color;
  }
  var modes = entry.native.slice();
  var keepMode = true;
  if (data.brightness !== undefined) {
    fields.hasBrightness = true;
    fields.brightness = data.brightness / 255;
    modes = filterModes(modes, LIGHT.BRIGHTNESS);
  }
  if (data.rgb_color !== undefined) {
    setRgb(fields, data.rgb_color.map(function (v) { return v / 255; }));
    modes = filterModes(modes, LIGHT.RGB);
    keepMode = false;
  }
  if (data.rgbw_color !== undefined) {
    var w4 = data.rgbw_color.map(function (v) { return v / 255; });
    setRgb(fields, w4.slice(0, 3));
    fields.hasWhite = true;
    fields.white = w4[3];
    modes = filterModes(modes, LIGHT.RGB | LIGHT.WHITE);
    keepMode = false;
  }
  if (data.rgbww_color !== undefined) {
    var w5 = data.rgbww_color.map(function (v) { return v / 255; });
    setRgb(fields, w5.slice(0, 3));
    modes = filterModes(modes, LIGHT.RGB);
    if (filterModes(modes, LIGHT.COLD_WARM_WHITE).length > 0) {
      fields.hasColdWhite = true;
      fields.coldWhite = w5[3];
      fields.hasWarmWhite = true;
      fields.warmWhite = w5[4];
      modes = filterModes(modes, LIGHT.COLD_WARM_WHITE);
    } else {
      fields.hasWhite = true;
      fields.white = Math.max(w5[3], w5[4]);
      if (fields.white !== 0) {
        fields.hasColorTemperature = true;
        fields.colorTemperature = entry.info.minMireds + (w5[4] / (w5[3] + w5[4])) * (entry.info.maxMireds - entry.info.minMireds);
      }
      modes = filterModes(modes, LIGHT.COLOR_TEMPERATURE | LIGHT.WHITE);
    }
    keepMode = false;
  }
  if (data.color_temp_kelvin !== undefined) {
    var mireds = 1000000 / data.color_temp_kelvin;
    fields.hasColorTemperature = true;
    fields.colorTemperature = mireds;
    var temperatureModes = filterModes(modes, LIGHT.COLOR_TEMPERATURE);
    if (temperatureModes.length > 0) {
      modes = temperatureModes;
    } else {
      var cw = coldWarm(entry, mireds);
      fields.hasColdWhite = true;
      fields.coldWhite = cw[0];
      fields.hasWarmWhite = true;
      fields.warmWhite = cw[1];
      modes = filterModes(modes, LIGHT.COLD_WARM_WHITE);
    }
    keepMode = false;
  }
  if (data.effect !== undefined) {
    fields.hasEffect = true;
    fields.effect = data.effect;
  }
  if (data.white !== undefined) {
    fields.hasBrightness = true;
    fields.brightness = data.white / 255;
    fields.hasWhite = true;
    fields.white = 1;
    modes = filterModes(modes, LIGHT.BRIGHTNESS | LIGHT.WHITE);
    keepMode = false;
  }
  if (entry.supportsColorMode && modes.length > 0) {
    fields.hasColorMode = true;
    fields.colorMode = keepMode && entry.lastColorMode !== undefined && modes.indexOf(entry.lastColorMode) >= 0 ? entry.lastColorMode : leastComplex(modes);
  }
}

KINDS.climate = {
  setup: function (entry, api) {
    var info = entry.info;
    var flags = info.featureFlags;
    if (!api.atLeast(1, 13)) {
      flags = 0;
      if (info.supportsCurrentTemperature) flags |= CLIMATE.CURRENT_TEMPERATURE;
      if (info.supportsTwoPointTargetTemperature) flags |= CLIMATE.REQUIRES_TWO_POINT;
      if (info.supportsCurrentHumidity) flags |= CLIMATE.CURRENT_HUMIDITY;
      if (info.supportsTargetHumidity) flags |= CLIMATE.TARGET_HUMIDITY;
      if (info.supportsAction) flags |= CLIMATE.ACTION;
    }
    entry.flags = flags;
    var hvacModes = mapList(info.supportedModes, HVAC_MODES);
    var fanModes = mapList(info.supportedFanModes, FAN_MODES).concat(info.supportedCustomFanModes);
    var presets = api.atLeast(1, 5) ? info.supportedPresets : info.legacySupportsAway ? [1, 2] : [];
    var presetModes = mapList(presets, PRESETS).concat(info.supportedCustomPresets);
    var swingModes = mapList(info.supportedSwingModes, SWING_MODES);
    var bits = entities.FEATURES.climate;
    var features = 0;
    if (flags & CLIMATE.TARGET_HUMIDITY) features |= bits.TARGET_HUMIDITY;
    if (flags & CLIMATE.REQUIRES_TWO_POINT) features |= bits.TARGET_TEMPERATURE_RANGE;
    else {
      features |= bits.TARGET_TEMPERATURE;
      if (flags & CLIMATE.TWO_POINT) features |= bits.TARGET_TEMPERATURE_RANGE;
    }
    if (presetModes.length > 0) features |= bits.PRESET_MODE;
    if (fanModes.length > 0) features |= bits.FAN_MODE;
    if (swingModes.length > 0) features |= bits.SWING_MODE;
    if (hvacModes.length > 1 && hvacModes.indexOf('off') >= 0) features |= bits.TURN_OFF | bits.TURN_ON;
    return {
      domain: 'climate',
      attributes: {
        supported_features: features,
        hvac_modes: hvacModes,
        fan_modes: fanModes.length > 0 ? fanModes : undefined,
        preset_modes: presetModes.length > 0 ? presetModes : undefined,
        swing_modes: swingModes.length > 0 ? swingModes : undefined,
        target_temp_step: info.visualTargetTemperatureStep ? round(info.visualTargetTemperatureStep, 1) : undefined,
        min_temp: info.visualMinTemperature,
        max_temp: info.visualMaxTemperature,
        min_humidity: Math.round(info.visualMinHumidity),
        max_humidity: Math.round(info.visualMaxHumidity),
        temperature_unit: info.temperatureUnit === 1 ? '°F' : info.temperatureUnit === 2 ? 'K' : '°C',
      },
    };
  },
  state: function (entry, m, api) {
    if (m.missingState) return { state: null };
    var flags = entry.flags;
    var mode = HVAC_MODES[m.mode] || null;
    var twoPoint = (flags & (CLIMATE.REQUIRES_TWO_POINT | CLIMATE.TWO_POINT)) !== 0;
    var target = !twoPoint ? m.targetTemperature : mode === 'heat' ? m.targetTemperatureLow : mode === 'cool' ? m.targetTemperatureHigh : null;
    var preset = api.atLeast(1, 5) ? m.preset : m.unusedLegacyAway ? 2 : 1;
    function temperature(value) {
      return finite(value) ? value : null;
    }
    return {
      state: mode,
      attributes: {
        hvac_action: flags & CLIMATE.ACTION ? HVAC_ACTIONS[m.action] || null : undefined,
        current_temperature: flags & CLIMATE.CURRENT_TEMPERATURE ? temperature(m.currentTemperature) : undefined,
        temperature: target === null ? null : temperature(target),
        target_temp_low: twoPoint ? temperature(m.targetTemperatureLow) : undefined,
        target_temp_high: twoPoint ? temperature(m.targetTemperatureHigh) : undefined,
        current_humidity: flags & CLIMATE.CURRENT_HUMIDITY && finite(m.currentHumidity) ? Math.round(m.currentHumidity) : undefined,
        humidity: flags & CLIMATE.TARGET_HUMIDITY ? Math.round(m.targetHumidity) : undefined,
        fan_mode: entry.entity().attributes.fan_modes ? m.customFanMode || FAN_MODES[m.fanMode] || null : undefined,
        preset_mode: entry.entity().attributes.preset_modes ? m.customPreset || PRESETS[preset] || null : undefined,
        swing_mode: entry.entity().attributes.swing_modes ? SWING_MODES[m.swingMode] || null : undefined,
      },
    };
  },
  call: function (entry, service, data) {
    var info = entry.info;
    var entity = entry.entity();
    var fields = { key: entry.key, deviceId: entry.espDeviceId };
    var modes = entity.attributes.hvac_modes || [];
    function setMode(mode) {
      fields.hasMode = true;
      fields.mode = HVAC_MODES.indexOf(mode);
    }
    if (service === 'toggle') service = entity.state === 'off' ? 'turn_on' : 'turn_off';
    if (service === 'turn_on') {
      var on = null;
      if (modes.length === 2 && modes.indexOf('off') >= 0) on = modes[modes[0] === 'off' ? 1 : 0];
      else {
        ['heat_cool', 'heat', 'cool'].forEach(function (mode) {
          if (on === null && modes.indexOf(mode) >= 0) on = mode;
        });
      }
      if (on === null) return [];
      setMode(on);
    } else if (service === 'turn_off') {
      setMode('off');
    } else if (service === 'set_hvac_mode') {
      setMode(data.hvac_mode);
    } else if (service === 'set_temperature') {
      if (data.hvac_mode !== undefined) setMode(data.hvac_mode);
      var range = data.target_temp_low !== undefined && data.target_temp_high !== undefined;
      if (data.temperature !== undefined && !range) {
        if ((entry.flags & (CLIMATE.REQUIRES_TWO_POINT | CLIMATE.TWO_POINT)) === 0) {
          fields.hasTargetTemperature = true;
          fields.targetTemperature = data.temperature;
        } else {
          var mode = data.hvac_mode || entity.state;
          if (mode === 'heat') {
            fields.hasTargetTemperatureLow = true;
            fields.targetTemperatureLow = data.temperature;
          } else if (mode === 'cool') {
            fields.hasTargetTemperatureHigh = true;
            fields.targetTemperatureHigh = data.temperature;
          } else {
            throw entities.EntityError('bad_request', 'a single target temperature works in heat or cool mode only; give target_temp_low and target_temp_high');
          }
        }
      }
      if (data.target_temp_low !== undefined) {
        fields.hasTargetTemperatureLow = true;
        fields.targetTemperatureLow = data.target_temp_low;
      }
      if (data.target_temp_high !== undefined) {
        fields.hasTargetTemperatureHigh = true;
        fields.targetTemperatureHigh = data.target_temp_high;
      }
    } else if (service === 'set_humidity') {
      fields.hasTargetHumidity = true;
      fields.targetHumidity = data.humidity;
    } else if (service === 'set_fan_mode') {
      if (info.supportedCustomFanModes.indexOf(data.fan_mode) >= 0) {
        fields.hasCustomFanMode = true;
        fields.customFanMode = data.fan_mode;
      } else {
        fields.hasFanMode = true;
        fields.fanMode = FAN_MODES.indexOf(data.fan_mode);
      }
    } else if (service === 'set_preset_mode') {
      if (info.supportedCustomPresets.indexOf(data.preset_mode) >= 0) {
        fields.hasCustomPreset = true;
        fields.customPreset = data.preset_mode;
      } else {
        fields.hasPreset = true;
        fields.preset = PRESETS.indexOf(data.preset_mode);
      }
    } else if (service === 'set_swing_mode') {
      fields.hasSwingMode = true;
      fields.swingMode = SWING_MODES.indexOf(data.swing_mode);
    } else {
      return [];
    }
    return [['ClimateCommandRequest', fields]];
  },
};

KINDS.media_player = {
  setup: function (entry, api) {
    var info = entry.info;
    var flags = info.featureFlags;
    if (!api.atLeast(1, 11)) {
      flags = 512 | 131072 | 4096 | 4 | 8 | 1048576;
      if (info.supportsPause) flags |= 1 | 16384;
    }
    return { domain: 'media_player', attributes: { supported_features: flags & MEDIA_FEATURES, device_class: 'speaker' } };
  },
  state: function (entry, m) {
    return { state: MEDIA_STATES[m.state] || null, attributes: { volume_level: finite(m.volume) ? m.volume : undefined, is_volume_muted: m.muted } };
  },
  call: function (entry, service, data) {
    var entity = entry.entity();
    var fields = { key: entry.key, deviceId: entry.espDeviceId };
    function command(value) {
      fields.hasCommand = true;
      fields.command = value;
    }
    if (service === 'toggle') service = entity.state === 'off' ? 'turn_on' : 'turn_off';
    if (service === 'media_play_pause') service = entity.state === 'playing' ? 'media_pause' : 'media_play';
    switch (service) {
      case 'turn_on':
        command(MEDIA.TURN_ON);
        break;
      case 'turn_off':
        command(MEDIA.TURN_OFF);
        break;
      case 'volume_up':
        command(MEDIA.VOLUME_UP);
        break;
      case 'volume_down':
        command(MEDIA.VOLUME_DOWN);
        break;
      case 'volume_set':
        fields.hasVolume = true;
        fields.volume = data.volume_level;
        break;
      case 'volume_mute':
        command(data.is_volume_muted ? MEDIA.MUTE : MEDIA.UNMUTE);
        break;
      case 'media_play':
        command(MEDIA.PLAY);
        break;
      case 'media_pause':
        command(MEDIA.PAUSE);
        break;
      case 'media_stop':
        command(MEDIA.STOP);
        break;
      case 'clear_playlist':
        command(MEDIA.CLEAR_PLAYLIST);
        break;
      case 'repeat_set':
        command(data.repeat === 'one' ? MEDIA.REPEAT_ONE : MEDIA.REPEAT_OFF);
        break;
      case 'play_media':
        if (data.enqueue === 'next' || data.enqueue === 'play') {
          throw entities.EntityError('bad_request', 'the device can only add to its playlist or replace it');
        }
        if (data.enqueue === 'add') command(MEDIA.ENQUEUE);
        fields.hasMediaUrl = true;
        fields.mediaUrl = data.media_content_id;
        if (data.announce !== undefined) {
          fields.hasAnnouncement = true;
          fields.announcement = data.announce;
        }
        break;
      default:
        return [];
    }
    return [['MediaPlayerCommandRequest', fields]];
  },
};

KINDS.service = {
  setup: function () {
    return { domain: 'button', attributes: {} };
  },
  call: function (entry) {
    entry.pressed = new Date().toISOString();
    return [['ExecuteServiceRequest', { key: entry.key, args: [] }]];
  },
};

// ---------------------------------------------------------------- the mapper

/**
 * Keeps the entities of one ESPHome device in `store` (libs/entities).
 * `options`: `deviceId` (the store's id of the device, default "esphome"),
 * `name` (shown until the device says its own), `includeDisabled` (show
 * entities that are disabled by default; HA adds them disabled).
 */
function Mapper(store, options) {
  var settings = options || {};
  this.store = store;
  this.deviceId = settings.deviceId || 'esphome';
  this.name = settings.name || '';
  this.includeDisabled = !!settings.includeDisabled;
  this.entries = {};
  this.byEntityId = {};
  this.devices = [this.deviceId];
  this.api = null;
  this.info = null;
}

Mapper.prototype.storeDeviceOf = function (espDeviceId) {
  return espDeviceId ? this.deviceId + ':' + espDeviceId : this.deviceId;
};

/** The device (and its sub-devices) from DeviceInfoResponse. */
Mapper.prototype.setDevice = function (info, room) {
  this.info = info;
  var areas = {};
  for (var i = 0; i < info.areas.length; i++) areas[info.areas[i].areaId] = info.areas[i].name;
  var mainArea = (info.area && info.area.name) || info.suggestedArea || room || '';
  var name = info.friendlyName || info.name || this.name;
  this.store.setDevice({
    deviceId: this.deviceId,
    name: name,
    manufacturer: info.manufacturer || 'Espressif',
    model: info.model || undefined,
    swVersion: info.esphomeVersion ? 'ESPHome ' + info.esphomeVersion : undefined,
    room: mainArea || undefined,
  });
  this.devices = [this.deviceId];
  for (var d = 0; d < info.devices.length; d++) {
    var sub = info.devices[d];
    var id = this.storeDeviceOf(sub.deviceId);
    this.devices.push(id);
    this.store.setDevice({ deviceId: id, name: sub.name, manufacturer: info.manufacturer || undefined, room: areas[sub.areaId] || mainArea || undefined });
  }
};

/**
 * The entities of ListEntities (`list` of `{ kind, info }`, `services`),
 * for a connection `api` (`atLeast(major, minor)`, `apiVersion`). Entities
 * the device no longer lists are removed.
 */
Mapper.prototype.setEntities = function (list, services, api) {
  var self = this;
  this.api = api;
  var previous = this.byEntityId;
  this.entries = {};
  this.byEntityId = {};
  var used = {};
  var deviceName = (this.info && (this.info.friendlyName || this.info.name)) || this.name;
  var items = list.slice();
  for (var s = 0; s < (services || []).length; s++) {
    if (services[s].args.length === 0) items.push({ kind: 'service', info: services[s] });
  }
  items.forEach(function (item) {
    var kind = KINDS[item.kind];
    var info = item.info;
    if (!kind || (info.disabledByDefault && !self.includeDisabled)) return;
    var entry = {
      kind: item.kind,
      info: info,
      key: info.key,
      espDeviceId: info.deviceId || 0,
      deviceId: self.storeDeviceOf(info.deviceId || 0),
      entityId: null,
      entity: null,
    };
    var setup = kind.setup(entry, api);
    var object = entities.slug(info.objectId || info.name || item.kind);
    if (info.deviceId) object = entities.slug(String(info.deviceId)) + '_' + object;
    var entityId = setup.domain + '.' + object;
    if (used[entityId]) entityId = setup.domain + '.' + object + '_' + info.key.toString(16);
    used[entityId] = true;
    entry.entityId = entityId;
    entry.entity = function () {
      return self.store.get(entityId) || { state: null, attributes: {} };
    };
    var kept = previous[entityId] ? self.store.get(entityId) : null;
    self.store.add({
      entityId: entityId,
      domain: setup.domain,
      deviceId: entry.deviceId,
      name: info.name || deviceName || object,
      state: kept ? kept.state : null,
      attributes: cleanAttributes(merge(kept ? kept.attributes : {}, setup.attributes)),
      available: true,
    });
    self.entries[info.key] = entry;
    self.byEntityId[entityId] = entry;
  });
  Object.keys(previous).forEach(function (entityId) {
    if (!self.byEntityId[entityId]) self.store.remove(entityId);
  });
};

function merge(a, b) {
  var out = {};
  Object.keys(a || {}).forEach(function (key) {
    out[key] = a[key];
  });
  Object.keys(b || {}).forEach(function (key) {
    out[key] = b[key];
  });
  return out;
}

function cleanAttributes(attributes) {
  var out = {};
  Object.keys(attributes).forEach(function (key) {
    if (attributes[key] !== undefined) out[key] = attributes[key];
  });
  return out;
}

/** A state message (`name` of messages.STATE_KINDS). Returns whether it was one of ours. */
Mapper.prototype.state = function (name, message) {
  var entry = this.entries[message.key];
  if (!entry || !KINDS[entry.kind].state) return false;
  var update = KINDS[entry.kind].state(entry, message, this.api);
  if (entry.kind === 'light' && entry.supportsColorMode) entry.lastColorMode = message.colorMode;
  var change = { entityId: entry.entityId, available: true };
  if (update.state !== undefined) change.state = update.state;
  if (update.attributes) change.attributes = update.attributes;
  this.store.update(change);
  return true;
};

/**
 * Marks the entities available or not. A status binary sensor stays
 * available and turns off, as in HA, so it shows the connection.
 */
Mapper.prototype.setAvailable = function (available) {
  var self = this;
  Object.keys(this.byEntityId).forEach(function (entityId) {
    var entry = self.byEntityId[entityId];
    if (entry.kind === 'binary_sensor' && entry.info.isStatusBinarySensor) {
      self.store.update({ entityId: entityId, state: available ? entry.entity().state : 'off', available: true });
    } else {
      self.store.update({ entityId: entityId, available: available });
    }
  });
};

/** Whether the store's entity `entityId` belongs to this mapper. */
Mapper.prototype.owns = function (entityId) {
  return Object.prototype.hasOwnProperty.call(this.byEntityId, entityId);
};

/**
 * Carries out a call of the store (`{ entityId, service, data }`) with
 * `send(name, fields)`. Throws the store's errors for what cannot be done.
 */
Mapper.prototype.call = function (call, send) {
  var entry = this.byEntityId[call.entityId];
  if (!entry) throw entities.EntityError('not_found', call.entityId + ' is not an entity of this device');
  var kind = KINDS[entry.kind];
  if (!kind.call) throw entities.EntityError('unsupported', call.entityId + ' cannot be controlled');
  var commands = kind.call(entry, call.service, call.data || {}, this.api);
  for (var i = 0; i < commands.length; i++) send(commands[i][0], commands[i][1]);
  if (entry.pressed) {
    this.store.update({ entityId: entry.entityId, state: entry.pressed });
    entry.pressed = null;
  }
};

module.exports = {
  Mapper: Mapper,
  KINDS: KINDS,
  colorModeToHa: colorModeToHa,
  haColorModes: haColorModes,
};
