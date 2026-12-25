// From values to entity states and from entity services to `node.set_value`,
// for the kinds discovery.js produces. Rewritten after the platform files of
// Home Assistant's zwave_js integration (switch.py, light.py, cover.py,
// fan.py, climate.py, lock.py, sensor.py, binary_sensor.py, button.py,
// number.py at 64337aea).
//
// render(info, node) → { state, attributes } for store.add / store.update.
// call(info, node, call, setValue) → a Promise; `setValue(valueId, value,
// options)` sends `node.set_value` for a value of this node.

'use strict';

var constants = require('./const.js');
var entities = require('../../entities/index.js');

var MAX = constants.MULTILEVEL_MAX;
var TM = constants.THERMOSTAT_MODE;
var SP = constants.SETPOINT_TYPE;
var F = entities.FEATURES;

var MIN_KELVIN = 2700;
var MAX_KELVIN = 6500;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function valueOf(node, id) {
  var value = id ? node.values[id] : null;
  return value && value.value !== undefined ? value.value : null;
}

function metaOf(node, id) {
  var value = id ? node.values[id] : null;
  return (value && value.metadata) || {};
}

function unsupported(message) {
  var error = new Error(message);
  error.name = 'OihError';
  error.code = 'unsupported';
  return error;
}

/** The `transitionDuration` option when the target takes it and the call gives one. */
function transitionOptions(node, targetId, data) {
  var options = metaOf(node, targetId).valueChangeOptions;
  if (!Array.isArray(options) || options.indexOf('transitionDuration') < 0) return undefined;
  if (data && typeof data.transition === 'number') return { transitionDuration: data.transition + 's' };
  return undefined;
}

function maxOf(node, id) {
  var max = metaOf(node, id).max;
  return typeof max === 'number' && max > 0 && max < 255 ? max : MAX;
}

// ----------------------------------------------------------------- switch

var switchPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    return { state: value === true ? 'on' : value === false ? 'off' : null, attributes: {} };
  },
  call: function (info, node, call, setValue) {
    var on = call.service === 'turn_on' || (call.service === 'toggle' && valueOf(node, info.primary) !== true);
    return setValue(info.values.target || info.primary, on);
  },
};

// ------------------------------------------------------------------ light

/** The colour components as `{ red, green, … }` from the combined value or the per-component ones. */
function colorsOf(info, node) {
  var combined = valueOf(node, info.values.color);
  var out = {};
  constants.COLOR_KEYS.forEach(function (name, index) {
    if (!info.components[name]) return;
    var part = combined && typeof combined === 'object' ? combined[name] : undefined;
    if (typeof part !== 'number') {
      var single = node.values[info.values.color + '-' + index];
      part = single && typeof single.value === 'number' ? single.value : 0;
    }
    out[name] = part;
  });
  return out;
}

function colorModes(info) {
  var c = info.components;
  var modes = [];
  if (c.red && c.green && c.blue) modes.push('hs');
  if (c.warmWhite && c.coldWhite) modes.push('color_temp');
  if (modes.length > 0) return modes;
  return [info.mode === 'binary' ? 'onoff' : 'brightness'];
}

var lightPlatform = {
  render: function (info, node) {
    var attributes = {};
    var modes = colorModes(info);
    attributes.supported_color_modes = modes;
    var changeOptions = metaOf(node, info.values.target).valueChangeOptions;
    attributes.supported_features =
      Array.isArray(changeOptions) && changeOptions.indexOf('transitionDuration') >= 0 ? F.light.TRANSITION : 0;
    var state = null;
    var level = valueOf(node, info.primary);
    var colors = info.values.color ? colorsOf(info, node) : {};
    if (info.mode === 'dimmer') {
      if (typeof level === 'number') {
        state = level > 0 ? 'on' : 'off';
        attributes.brightness = Math.round((clamp(level, 0, MAX) * 255) / MAX);
      }
    } else if (info.mode === 'binary') {
      state = level === true ? 'on' : level === false ? 'off' : null;
    } else {
      var any = Object.keys(colors).some(function (name) {
        return colors[name] > 0;
      });
      state = info.values.color && valueOf(node, info.values.color) !== null ? (any ? 'on' : 'off') : null;
      var rgbMax = Math.max(colors.red || 0, colors.green || 0, colors.blue || 0, colors.warmWhite || 0, colors.coldWhite || 0);
      if (any) attributes.brightness = rgbMax;
    }
    attributes.color_mode = modes[0];
    if (modes.indexOf('hs') >= 0 || modes.indexOf('color_temp') >= 0) {
      var rgbOn = (colors.red || 0) + (colors.green || 0) + (colors.blue || 0) > 0;
      var white = (colors.warmWhite || 0) + (colors.coldWhite || 0);
      if (modes.indexOf('color_temp') >= 0) {
        attributes.min_color_temp_kelvin = MIN_KELVIN;
        attributes.max_color_temp_kelvin = MAX_KELVIN;
        if (white > 0) {
          attributes.color_temp_kelvin = Math.round(MIN_KELVIN + ((colors.coldWhite || 0) / white) * (MAX_KELVIN - MIN_KELVIN));
        }
      }
      if (modes.indexOf('hs') >= 0 && rgbOn) {
        attributes.hs_color = entities.colors.rgbToHs([colors.red || 0, colors.green || 0, colors.blue || 0]);
        attributes.rgb_color = [colors.red || 0, colors.green || 0, colors.blue || 0];
        attributes.color_mode = 'hs';
      } else if (modes.indexOf('color_temp') >= 0 && white > 0) {
        attributes.color_mode = 'color_temp';
      }
    }
    return { state: state, attributes: attributes };
  },

  call: function (info, node, call, setValue) {
    var data = call.data || {};
    var service = call.service;
    var isOn = lightPlatform.render(info, node).state === 'on';
    if (service === 'toggle') service = isOn ? 'turn_off' : 'turn_on';
    var target = info.values.target;
    var options = transitionOptions(node, target, data);

    if (service === 'turn_off') return lightOff(info, node, setValue, options);

    var brightness = data.brightness;
    if (brightness === undefined && typeof data.brightness_pct === 'number') brightness = Math.round((data.brightness_pct * 255) / 100);
    if (brightness === 0) return lightOff(info, node, setValue, options);

    var color = null;
    var c = info.components;
    if (data.hs_color || data.rgb_color) {
      var rgb = data.rgb_color || entities.colors.hsToRgb(data.hs_color[0], data.hs_color[1]);
      color = { red: rgb[0], green: rgb[1], blue: rgb[2] };
      if (c.warmWhite) color.warmWhite = 0;
      if (c.coldWhite) color.coldWhite = 0;
    } else if (typeof data.color_temp_kelvin === 'number' && c.warmWhite && c.coldWhite) {
      var kelvin = clamp(data.color_temp_kelvin, MIN_KELVIN, MAX_KELVIN);
      var cold = Math.round((255 * (kelvin - MIN_KELVIN)) / (MAX_KELVIN - MIN_KELVIN));
      color = { warmWhite: 255 - cold, coldWhite: cold };
      if (c.red) color.red = 0;
      if (c.green) color.green = 0;
      if (c.blue) color.blue = 0;
    } else if (info.mode === 'color' && (!isOn || brightness !== undefined)) {
      color = {};
      Object.keys(c).forEach(function (name) {
        if (name !== 'index') color[name] = 255;
      });
    }
    if (color && info.mode === 'color' && typeof brightness === 'number') {
      Object.keys(color).forEach(function (name) {
        color[name] = Math.round((color[name] * brightness) / 255);
      });
    }

    var steps = Promise.resolve();
    if (color) {
      if (!info.values.colorTarget) return Promise.reject(unsupported('this light has no target colour'));
      steps = steps.then(function () {
        return setValue(info.values.colorTarget, color, options);
      });
    }
    if (info.mode === 'dimmer') {
      var level;
      if (typeof brightness === 'number') level = clamp(Math.round((brightness * MAX) / 255), 1, MAX);
      else if (!color || !isOn) level = constants.SET_TO_PREVIOUS_VALUE;
      if (level !== undefined) {
        steps = steps.then(function () {
          return setValue(target, level, options);
        });
      }
    } else if (info.mode === 'binary') {
      steps = steps.then(function () {
        return setValue(target || info.primary, true);
      });
    }
    return steps;
  },
};

function lightOff(info, node, setValue, options) {
  if (info.mode === 'dimmer') return setValue(info.values.target, 0, options);
  if (info.mode === 'binary') return setValue(info.values.target || info.primary, false);
  var color = {};
  Object.keys(info.components).forEach(function (name) {
    if (name !== 'index') color[name] = 0;
  });
  return setValue(info.values.colorTarget, color, options);
}

// ------------------------------------------------------------------ cover

var coverPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    var max = maxOf(node, info.values.target);
    var features = F.cover.OPEN | F.cover.CLOSE | F.cover.SET_POSITION;
    if (info.values.stop) features |= F.cover.STOP;
    var attributes = { supported_features: features };
    if (typeof value !== 'number') return { state: null, attributes: attributes };
    var position = Math.round((clamp(value, 0, max) * 100) / max);
    attributes.current_position = position;
    return { state: position === 0 ? 'closed' : 'open', attributes: attributes };
  },
  call: function (info, node, call, setValue) {
    var target = info.values.target;
    var max = maxOf(node, target);
    var service = call.service;
    if (service === 'toggle') service = coverPlatform.render(info, node).state === 'closed' ? 'open_cover' : 'close_cover';
    if (service === 'open_cover') return setValue(target, max);
    if (service === 'close_cover') return setValue(target, 0);
    if (service === 'set_cover_position') return setValue(target, Math.round((call.data.position * max) / 100));
    if (service === 'stop_cover') return setValue(info.values.stop, false);
    return Promise.reject(unsupported(service));
  },
};

var windowCoveringPlatform = {
  render: function (info, node) {
    var features = 0;
    var attributes = {};
    if (info.values.up && info.values.down) features |= F.cover.OPEN | F.cover.CLOSE | F.cover.STOP;
    if (info.positionKey !== null && info.positionKey % 2 === 1 && info.values.target) features |= F.cover.SET_POSITION;
    if (info.tiltKey !== null) {
      if (info.values.tiltTarget) features |= F.cover.OPEN_TILT | F.cover.CLOSE_TILT;
      if (info.values.tiltUp) features |= F.cover.STOP_TILT;
      if (info.tiltKey % 2 === 1 && info.values.tiltTarget) features |= F.cover.SET_TILT_POSITION;
    }
    attributes.supported_features = features;
    var state = null;
    var position = valueOf(node, info.values.position);
    if (typeof position === 'number') {
      var max = maxOf(node, info.values.target);
      attributes.current_position = Math.round((clamp(position, 0, max) * 100) / max);
      state = attributes.current_position === 0 ? 'closed' : 'open';
    }
    var tilt = valueOf(node, info.values.tilt);
    if (typeof tilt === 'number') {
      attributes.current_tilt_position = Math.round((clamp(tilt, 0, MAX) * 100) / MAX);
      if (state === null) state = tilt === 0 || tilt === MAX ? 'closed' : 'open';
    }
    return { state: state, attributes: attributes };
  },
  call: function (info, node, call, setValue) {
    var v = info.values;
    var service = call.service;
    if (service === 'toggle') service = windowCoveringPlatform.render(info, node).state === 'closed' ? 'open_cover' : 'close_cover';
    if (service === 'toggle_cover_tilt') {
      var tilt = valueOf(node, v.tilt);
      service = tilt === constants.WINDOW_COVERING.SLAT_OPEN ? 'close_cover_tilt' : 'open_cover_tilt';
    }
    switch (service) {
      case 'open_cover':
        return setValue(v.up, true);
      case 'close_cover':
        return setValue(v.down, true);
      case 'stop_cover':
        return setValue(v.up, false);
      case 'set_cover_position':
        return setValue(v.target, Math.round((call.data.position * maxOf(node, v.target)) / 100));
      case 'open_cover_tilt':
        return setValue(v.tiltTarget, constants.WINDOW_COVERING.SLAT_OPEN);
      case 'close_cover_tilt':
        return setValue(v.tiltTarget, 0);
      case 'stop_cover_tilt':
        return setValue(v.tiltUp, false);
      case 'set_cover_tilt_position':
        return setValue(v.tiltTarget, Math.round((call.data.tilt_position * MAX) / 100));
      default:
        return Promise.reject(unsupported(service));
    }
  },
};

// -------------------------------------------------------------------- fan

var fanPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    var attributes = { supported_features: F.fan.SET_SPEED | F.fan.TURN_ON | F.fan.TURN_OFF, percentage_step: 1 };
    if (typeof value !== 'number') return { state: null, attributes: attributes };
    attributes.percentage = Math.round((clamp(value, 0, MAX) * 100) / MAX);
    return { state: value > 0 ? 'on' : 'off', attributes: attributes };
  },
  call: function (info, node, call, setValue) {
    var target = info.values.target;
    var data = call.data || {};
    var current = fanPlatform.render(info, node).attributes.percentage || 0;
    var service = call.service;
    if (service === 'toggle') service = current > 0 ? 'turn_off' : 'turn_on';
    var percentage;
    if (service === 'turn_off') percentage = 0;
    else if (service === 'turn_on') percentage = data.percentage;
    else if (service === 'set_percentage') percentage = data.percentage;
    else if (service === 'increase_speed') percentage = Math.min(100, current + (data.percentage_step || 10));
    else if (service === 'decrease_speed') percentage = Math.max(0, current - (data.percentage_step || 10));
    else return Promise.reject(unsupported(service));
    if (percentage === undefined) return setValue(target, constants.SET_TO_PREVIOUS_VALUE);
    var level = percentage === 0 ? 0 : clamp(Math.round((percentage * MAX) / 100), 1, MAX);
    return setValue(target, level);
  },
};

// ------------------------------------------------------------- sensors etc.

var sensorPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    if (info.enumerated) {
      var states = metaOf(node, info.primary).states || {};
      return { state: value === null ? null : states[String(value)] !== undefined ? String(states[String(value)]) : String(value), attributes: {} };
    }
    return { state: typeof value === 'number' || typeof value === 'string' ? value : null, attributes: {} };
  },
};

var binarySensorPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    if (value === null) return { state: null, attributes: {} };
    var on;
    if (info.test === 'boolean') on = value === true;
    else if (info.test === 'open_text') on = String(value).toLowerCase() === 'open';
    else if (info.test === 'open_state') {
      var label = String((metaOf(node, info.primary).states || {})[String(value)] || '');
      on = /open/i.test(label) && !/closed/i.test(label);
    } else on = value !== 0;
    return { state: on ? 'on' : 'off', attributes: {} };
  },
};

var lockPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    var state = null;
    if (info.lockClass === constants.COMMAND_CLASS.DOOR_LOCK) {
      if (typeof value === 'number' && value !== constants.DOOR_LOCK_MODE.UNKNOWN) {
        state = value === constants.DOOR_LOCK_MODE.SECURED ? 'locked' : 'unlocked';
      }
    } else if (typeof value === 'boolean') state = value ? 'locked' : 'unlocked';
    return { state: state, attributes: { supported_features: 0 } };
  },
  call: function (info, node, call, setValue) {
    if (call.service !== 'lock' && call.service !== 'unlock') return Promise.reject(unsupported(call.service));
    var lock = call.service === 'lock';
    if (!info.values.target) return Promise.reject(unsupported('this lock has no target'));
    if (info.lockClass === constants.COMMAND_CLASS.DOOR_LOCK) {
      return setValue(info.values.target, lock ? constants.DOOR_LOCK_MODE.SECURED : constants.DOOR_LOCK_MODE.UNSECURED);
    }
    return setValue(info.values.target, lock);
  },
};

var buttonPlatform = {
  render: function () {
    return { attributes: {} };
  },
  call: function (info, node, call, setValue) {
    return setValue(info.primary, info.pressValue === undefined ? true : info.pressValue);
  },
};

var levelNumberPlatform = {
  render: function (info, node) {
    var value = valueOf(node, info.primary);
    return { state: typeof value === 'number' ? value : null, attributes: {} };
  },
  call: function (info, node, call, setValue) {
    return setValue(info.values.target || info.primary, clamp(Math.round(call.data.value), 0, MAX));
  },
};

// ---------------------------------------------------------------- climate

/** Thermostat modes that are HVAC modes; the others are presets. */
var HVAC_MODES = [TM.OFF, TM.HEAT, TM.COOL, TM.AUTO, TM.AUTO_CHANGE_OVER, TM.FAN, TM.DRY];

var HVAC_OF = {};
HVAC_OF[TM.OFF] = 'off';
HVAC_OF[TM.HEAT] = 'heat';
HVAC_OF[TM.COOL] = 'cool';
HVAC_OF[TM.AUTO] = 'heat_cool';
HVAC_OF[TM.AUXILIARY] = 'heat';
HVAC_OF[TM.FAN] = 'fan_only';
HVAC_OF[TM.FURNACE] = 'heat';
HVAC_OF[TM.DRY] = 'dry';
HVAC_OF[TM.AUTO_CHANGE_OVER] = 'heat_cool';
HVAC_OF[TM.HEATING_ECON] = 'heat';
HVAC_OF[TM.COOLING_ECON] = 'cool';
HVAC_OF[TM.AWAY] = 'heat_cool';
HVAC_OF[TM.FULL_POWER] = 'heat';

var ACTION_OF = ['idle', 'heating', 'cooling', 'fan', 'idle', 'idle', 'fan', 'heating', 'heating', 'cooling', 'heating', 'heating'];

var SETPOINTS_OF = {};
SETPOINTS_OF[TM.OFF] = [];
SETPOINTS_OF[TM.HEAT] = [SP.HEATING];
SETPOINTS_OF[TM.COOL] = [SP.COOLING];
SETPOINTS_OF[TM.AUTO] = [SP.HEATING, SP.COOLING];
SETPOINTS_OF[TM.AUXILIARY] = [SP.HEATING];
SETPOINTS_OF[TM.FURNACE] = [SP.FURNACE];
SETPOINTS_OF[TM.DRY] = [SP.DRY_AIR];
SETPOINTS_OF[TM.MOIST] = [SP.MOIST_AIR];
SETPOINTS_OF[TM.AUTO_CHANGE_OVER] = [SP.AUTO_CHANGEOVER];
SETPOINTS_OF[TM.HEATING_ECON] = [SP.ENERGY_SAVE_HEATING];
SETPOINTS_OF[TM.COOLING_ECON] = [SP.ENERGY_SAVE_COOLING];
SETPOINTS_OF[TM.AWAY] = [SP.AWAY_HEATING, SP.AWAY_COOLING];
SETPOINTS_OF[TM.FULL_POWER] = [SP.FULL_POWER];

/** `{ hvac: { 'heat': 1, … }, presets: { 'none': null, 'Energy heat': 11, … } }` from the mode value's states. */
function modesOf(info, node) {
  var hvac = {};
  var presets = { none: null };
  if (!info.values.mode) {
    hvac.heat = TM.HEAT;
    return { hvac: hvac, presets: presets };
  }
  var states = metaOf(node, info.values.mode).states || {};
  Object.keys(states).forEach(function (key) {
    var id = Number(key);
    if (HVAC_MODES.indexOf(id) >= 0) {
      var name = HVAC_OF[id];
      if (name && hvac[name] === undefined) hvac[name] = id;
    } else {
      presets[String(states[key])] = id;
    }
  });
  return { hvac: hvac, presets: presets };
}

function currentSetpointTypes(info, node) {
  if (!info.values.mode) return [SP.HEATING];
  var mode = valueOf(node, info.values.mode);
  if (typeof mode !== 'number') return [];
  return SETPOINTS_OF[mode] || [];
}

function setpointValue(info, node, type) {
  var id = info.setpoints[type];
  return id ? valueOf(node, id) : null;
}

function unitOf(info, node) {
  var ids = Object.keys(info.setpoints)
    .filter(function (type) {
      return Number(type) !== SP.NA;
    })
    .map(function (type) {
      return info.setpoints[type];
    });
  if (info.values.temperature) ids.push(info.values.temperature);
  for (var i = 0; i < ids.length; i++) {
    var unit = metaOf(node, ids[i]).unit;
    if (unit) return /f/i.test(unit) ? '°F' : '°C';
  }
  return '°C';
}

var climatePlatform = {
  render: function (info, node) {
    var modes = modesOf(info, node);
    var hvacModes = Object.keys(modes.hvac);
    var presetNames = Object.keys(modes.presets);
    var unit = unitOf(info, node);
    var attributes = { hvac_modes: hvacModes, temperature_unit: unit, target_temp_step: unit === '°F' ? 1 : 0.5 };
    var features = 0;
    if (Object.keys(info.setpoints).length > 0) features |= F.climate.TARGET_TEMPERATURE;
    if (hvacModes.indexOf('heat_cool') >= 0) features |= F.climate.TARGET_TEMPERATURE_RANGE;
    if (hvacModes.indexOf('off') >= 0) {
      features |= F.climate.TURN_OFF;
      if (hvacModes.length > 1) features |= F.climate.TURN_ON;
    }
    if (info.values.mode && presetNames.length > 1) features |= F.climate.PRESET_MODE;
    if (info.values.fanMode) features |= F.climate.FAN_MODE;
    attributes.supported_features = features;

    var state;
    var mode = info.values.mode ? valueOf(node, info.values.mode) : null;
    if (!info.values.mode || typeof mode !== 'number') state = 'heat';
    else {
      state = HVAC_OF[mode] || null;
      if (state !== null && hvacModes.indexOf(state) < 0) state = null;
    }
    if (features & F.climate.PRESET_MODE) {
      attributes.preset_modes = presetNames;
      attributes.preset_mode = typeof mode === 'number' && HVAC_MODES.indexOf(mode) < 0 ? String((metaOf(node, info.values.mode).states || {})[String(mode)]) : 'none';
    }

    var types = currentSetpointTypes(info, node);
    if (types.length === 1) attributes.temperature = setpointValue(info, node, types[0]);
    else if (types.length === 2) {
      attributes.target_temp_low = setpointValue(info, node, types[0]);
      attributes.target_temp_high = setpointValue(info, node, types[1]);
    }
    var first = types.length > 0 ? metaOf(node, info.setpoints[types[0]]) : {};
    attributes.min_temp = typeof first.min === 'number' ? first.min : unit === '°F' ? 32 : 0;
    attributes.max_temp = typeof first.max === 'number' ? first.max : unit === '°F' ? 122 : 50;

    var operating = valueOf(node, info.values.operatingState);
    if (typeof operating === 'number' && ACTION_OF[operating]) attributes.hvac_action = state === 'off' ? 'off' : ACTION_OF[operating];
    var temperature = valueOf(node, info.values.temperature);
    if (typeof temperature === 'number') attributes.current_temperature = temperature;
    var humidity = valueOf(node, info.values.humidity);
    if (typeof humidity === 'number') attributes.current_humidity = humidity;
    if (info.values.fanMode) {
      var fanStates = metaOf(node, info.values.fanMode).states || {};
      attributes.fan_modes = Object.keys(fanStates).map(function (key) {
        return String(fanStates[key]);
      });
      var fan = valueOf(node, info.values.fanMode);
      if (fan !== null && fanStates[String(fan)] !== undefined) attributes.fan_mode = String(fanStates[String(fan)]);
    }
    if (info.values.fanState) {
      var fanState = valueOf(node, info.values.fanState);
      var fanStateNames = metaOf(node, info.values.fanState).states || {};
      if (fanState !== null && fanStateNames[String(fanState)] !== undefined) attributes.fan_state = String(fanStateNames[String(fanState)]);
    }
    return { state: state, attributes: attributes };
  },

  call: function (info, node, call, setValue) {
    var data = call.data || {};
    var modes = modesOf(info, node);
    var mode = info.values.mode ? valueOf(node, info.values.mode) : null;
    if (typeof mode === 'number' && mode !== TM.OFF) info.lastMode = mode;

    function setMode(id) {
      if (!info.values.mode) return Promise.reject(unsupported('this thermostat has no modes'));
      return setValue(info.values.mode, id);
    }

    function turnOn() {
      if (typeof info.lastMode === 'number') return setMode(info.lastMode);
      var states = metaOf(node, info.values.mode).states || {};
      if (states[String(TM.RESUME_ON)] !== undefined) return setMode(TM.RESUME_ON);
      var name = Object.keys(modes.hvac).filter(function (hvac) {
        return hvac !== 'off';
      })[0];
      return name ? setMode(modes.hvac[name]) : Promise.reject(unsupported('no mode to turn on'));
    }

    var service = call.service;
    if (service === 'toggle') service = mode === TM.OFF ? 'turn_on' : 'turn_off';
    switch (service) {
      case 'set_hvac_mode':
        if (modes.hvac[data.hvac_mode] === undefined) return Promise.reject(unsupported(data.hvac_mode));
        return setMode(modes.hvac[data.hvac_mode]);
      case 'turn_off':
        return setMode(TM.OFF);
      case 'turn_on':
        return turnOn();
      case 'set_preset_mode': {
        if (data.preset_mode === 'none') return turnOn();
        if (modes.presets[data.preset_mode] === undefined) return Promise.reject(unsupported(data.preset_mode));
        return setMode(modes.presets[data.preset_mode]);
      }
      case 'set_fan_mode': {
        var fanStates = metaOf(node, info.values.fanMode).states || {};
        var key = Object.keys(fanStates).filter(function (k) {
          return String(fanStates[k]) === data.fan_mode;
        })[0];
        if (key === undefined) return Promise.reject(unsupported(data.fan_mode));
        return setValue(info.values.fanMode, Number(key));
      }
      case 'set_temperature': {
        var steps = Promise.resolve();
        var types = currentSetpointTypes(info, node);
        if (data.hvac_mode !== undefined && modes.hvac[data.hvac_mode] !== undefined) {
          var newMode = modes.hvac[data.hvac_mode];
          steps = steps.then(function () {
            return setMode(newMode);
          });
          types = SETPOINTS_OF[newMode] || [];
        }
        var writes = [];
        if (types.length === 1 && typeof data.temperature === 'number') writes.push([types[0], data.temperature]);
        if (types.length === 2) {
          if (typeof data.target_temp_low === 'number') writes.push([types[0], data.target_temp_low]);
          if (typeof data.target_temp_high === 'number') writes.push([types[1], data.target_temp_high]);
        }
        writes.forEach(function (write) {
          var id = info.setpoints[write[0]];
          if (!id) return;
          steps = steps.then(function () {
            return setValue(id, write[1]);
          });
        });
        return steps;
      }
      default:
        return Promise.reject(unsupported(service));
    }
  },
};

var PLATFORMS = {
  switch: switchPlatform,
  light: lightPlatform,
  cover: coverPlatform,
  window_covering: windowCoveringPlatform,
  fan: fanPlatform,
  sensor: sensorPlatform,
  binary_sensor: binarySensorPlatform,
  lock: lockPlatform,
  button: buttonPlatform,
  level_number: levelNumberPlatform,
  climate: climatePlatform,
};

function render(info, node) {
  var platform = PLATFORMS[info.kind];
  var out = platform.render(info, node);
  var attributes = {};
  var keys = Object.keys(info.attributes || {});
  for (var i = 0; i < keys.length; i++) attributes[keys[i]] = info.attributes[keys[i]];
  keys = Object.keys(out.attributes || {});
  for (i = 0; i < keys.length; i++) attributes[keys[i]] = out.attributes[keys[i]];
  var result = { attributes: attributes };
  if (out.state !== undefined) result.state = out.state;
  return result;
}

function call(info, node, entityCall, setValue) {
  var platform = PLATFORMS[info.kind];
  if (!platform || !platform.call) return Promise.reject(unsupported(info.entityId + ' is read-only'));
  try {
    return Promise.resolve(platform.call(info, node, entityCall, setValue));
  } catch (error) {
    return Promise.reject(error);
  }
}

module.exports = {
  render: render,
  call: call,
  PLATFORMS: PLATFORMS,
};
