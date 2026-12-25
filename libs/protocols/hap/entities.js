// HomeKit services and characteristics as libs/entities entities, after Home
// Assistant's homekit_controller platforms (light, switch, climate, cover,
// lock, fan, sensor, binary_sensor, select, number, button at 64337aea): the
// same platforms, states, attributes, feature bits and value conversions.
// Written here as tables of builders; no HA code is copied.
//
// A service builder gets a view of one service (`s.has(type)`, `s.value(type)`,
// `s.char(type)`) and returns `{ domain, deviceClass?, read(), call(service,
// data, entity) }`; read() returns `{ state, attributes }` and call() the
// characteristic values to write as `{ TYPE: value }`. A characteristic entity
// works on one characteristic the same way.

'use strict';

var lib = require('../../entities/index.js');
var types = require('./types.js');
var HapError = require('./errors.js').HapError;

var C = types.CHARACTERISTIC;
var S = types.SERVICE;
var F = lib.FEATURES;

var DEFAULT_MIN_KELVIN = 2000;
var DEFAULT_MAX_KELVIN = 6535;
var DEFAULT_MIN_TEMP = 7;
var DEFAULT_MAX_TEMP = 35;

// ------------------------------------------------------------------ helpers

/** A view of a service over the current values ("aid.iid" → value). */
function View(service, values) {
  this.service = service;
  this.values = values;
}

View.prototype.char = function (type) {
  return this.service.get(type);
};

View.prototype.has = function (type) {
  return this.service.has(type);
};

View.prototype.value = function (type) {
  var c = this.service.get(type);
  if (!c) return null;
  if (Object.prototype.hasOwnProperty.call(this.values, c.key)) return this.values[c.key];
  return c.value === undefined ? null : c.value;
};

/** The values of a characteristic that are allowed: valid-values, else minValue to maxValue, within `all`. */
function allowed(c, all) {
  if (!c) return [];
  return all.filter(function (v) {
    if (c.validValues) return c.validValues.indexOf(v) >= 0;
    if (c.minValue !== null && v < c.minValue) return false;
    if (c.maxValue !== null && v > c.maxValue) return false;
    return true;
  });
}

function invert(map) {
  var out = {};
  Object.keys(map).forEach(function (k) {
    out[map[k]] = Number(k);
  });
  return out;
}

function onOff(value) {
  if (value === null || value === undefined) return null;
  return value === true || value === 1 ? 'on' : 'off';
}

/** HA's ranged_value_to_percentage and percentage_to_ranged_value for a speed range low..high. */
function toPercentage(low, high, value) {
  var states = high - low + 1;
  return Math.floor(((value - (low - 1)) * 100) / states);
}

function fromPercentage(low, high, percentage) {
  return (high - low + 1) * percentage / 100 + (low - 1);
}

function speedRange(c) {
  return [Math.round(c && c.minValue !== null ? c.minValue : 0) + 1, Math.round(c && c.maxValue !== null ? c.maxValue : 100)];
}

function trunc(value) {
  return value < 0 ? Math.ceil(value) : Math.floor(value);
}

function miredToKelvin(mired) {
  return mired > 0 ? Math.round(1000000 / mired) : null;
}

function kelvinToMired(kelvin) {
  return Math.round(1000000 / kelvin);
}

function unsupported(service) {
  return HapError('unsupported', 'this HomeKit service has no ' + service);
}

// --------------------------------------------------------------- services

function light(s) {
  var hs = s.has(C.HUE) || s.has(C.SATURATION);
  var ct = s.has(C.COLOR_TEMPERATURE);
  var modes = hs ? ['hs', 'color_temp'] : ct ? ['color_temp'] : s.has(C.BRIGHTNESS) ? ['brightness'] : ['onoff'];
  var mode = hs ? 'hs' : ct ? 'color_temp' : s.has(C.BRIGHTNESS) ? 'brightness' : 'onoff';
  var temp = s.char(C.COLOR_TEMPERATURE);
  var maxKelvin = temp && temp.minValue ? miredToKelvin(temp.minValue) : DEFAULT_MAX_KELVIN;
  var minKelvin = temp && temp.maxValue ? miredToKelvin(temp.maxValue) : DEFAULT_MIN_KELVIN;
  function turnOn(data) {
    var out = {};
    var brightness = data.brightness;
    if (brightness === undefined && data.brightness_pct !== undefined) brightness = Math.round((data.brightness_pct * 255) / 100);
    if (brightness !== undefined) {
      if (brightness === 0) {
        out[C.ON] = false;
        return out;
      }
      out[C.BRIGHTNESS] = Math.max(1, Math.floor((brightness * 100) / 255));
    }
    if (data.color_temp_kelvin !== undefined) {
      if (ct) {
        out[C.COLOR_TEMPERATURE] = kelvinToMired(data.color_temp_kelvin);
      } else if (data.hs_color === undefined && hs) {
        var converted = lib.colors.rgbToHs(lib.colors.kelvinToRgb(data.color_temp_kelvin));
        out[C.HUE] = converted[0];
        out[C.SATURATION] = converted[1];
      }
    }
    if (data.hs_color !== undefined) {
      out[C.HUE] = data.hs_color[0];
      out[C.SATURATION] = data.hs_color[1];
    }
    out[C.ON] = true;
    return out;
  }
  return {
    domain: 'light',
    read: function () {
      var a = { supported_color_modes: modes, color_mode: mode, min_color_temp_kelvin: minKelvin, max_color_temp_kelvin: maxKelvin };
      if (s.has(C.BRIGHTNESS) && s.value(C.BRIGHTNESS) !== null) a.brightness = Math.round((s.value(C.BRIGHTNESS) * 255) / 100);
      if (hs) a.hs_color = [s.value(C.HUE) || 0, s.value(C.SATURATION) || 0];
      if (ct && s.value(C.COLOR_TEMPERATURE)) a.color_temp_kelvin = miredToKelvin(s.value(C.COLOR_TEMPERATURE));
      return { state: onOff(s.value(C.ON)), attributes: a };
    },
    call: function (service, data, entity) {
      if (service === 'turn_off' || (service === 'toggle' && entity.state === 'on')) {
        var off = {};
        off[C.ON] = false;
        return off;
      }
      return turnOn(data);
    },
  };
}

/** Switch, outlet (ON) and faucet, valve (ACTIVE): switch entities as HA has them. */
function onSwitch(onType, extra) {
  return function (s) {
    return {
      domain: 'switch',
      deviceClass: onType === C.ON && s.service.type === S.OUTLET ? 'outlet' : undefined,
      read: function () {
        var a = {};
        if (extra) extra(s, a);
        return { state: onOff(s.value(onType)), attributes: a };
      },
      call: function (service, data, entity) {
        var out = {};
        out[onType] = service === 'turn_on' || (service === 'toggle' && entity.state !== 'on');
        if (onType === C.ACTIVE) out[onType] = out[onType] ? 1 : 0;
        return out;
      },
    };
  };
}

function outletExtra(s, a) {
  if (s.has(C.OUTLET_IN_USE)) a.outlet_in_use = s.value(C.OUTLET_IN_USE) === true || s.value(C.OUTLET_IN_USE) === 1;
}

function valveExtra(s, a) {
  if (s.has(C.IN_USE)) a.in_use = s.value(C.IN_USE) === 1;
  if (s.has(C.IS_CONFIGURED)) a.is_configured = s.value(C.IS_CONFIGURED) === 1;
  if (s.has(C.REMAINING_DURATION)) a.remaining_duration = s.value(C.REMAINING_DURATION);
}

var THERMOSTAT_MODES = { 0: 'off', 1: 'heat', 2: 'cool', 3: 'heat_cool' };
var THERMOSTAT_ACTIONS = { 0: 'idle', 1: 'heating', 2: 'cooling' };
var THERMOSTAT_MODE_VALUES = invert(THERMOSTAT_MODES);
var HC_TARGETS = { 0: 'heat_cool', 1: 'heat', 2: 'cool' };
var HC_TARGET_VALUES = invert(HC_TARGETS);
var HC_ACTIONS = { 0: 'off', 1: 'idle', 2: 'heating', 3: 'cooling' };
var SWING = { 0: 'off', 1: 'vertical' };
var FAN_ROTATION = { off: 0, low: 33, medium: 66, high: 100 };

function thermostat(s) {
  var range = s.has(C.TEMPERATURE_COOLING_THRESHOLD) && s.has(C.TEMPERATURE_HEATING_THRESHOLD);
  var features = F.climate.TURN_OFF | F.climate.TURN_ON;
  if (s.has(C.TEMPERATURE_TARGET)) features |= F.climate.TARGET_TEMPERATURE;
  if (range) features |= F.climate.TARGET_TEMPERATURE_RANGE;
  if (s.has(C.RELATIVE_HUMIDITY_TARGET)) features |= F.climate.TARGET_HUMIDITY;
  if (s.has(C.FAN_STATE_TARGET)) features |= F.climate.FAN_MODE;
  var modes = allowed(s.char(C.HEATING_COOLING_TARGET), [0, 1, 2, 3]).map(function (v) {
    return THERMOSTAT_MODES[v];
  });
  function limit(type, fallback, which) {
    var c = s.char(type);
    var v = c ? c[which] : null;
    return v !== null && v !== undefined ? v : fallback;
  }
  return {
    domain: 'climate',
    read: function () {
      var target = s.value(C.HEATING_COOLING_TARGET);
      var mode = THERMOSTAT_MODES[target] || null;
      var a = { hvac_modes: modes, supported_features: features, current_temperature: s.value(C.TEMPERATURE_CURRENT) };
      var action = THERMOSTAT_ACTIONS[s.value(C.HEATING_COOLING_CURRENT)] || null;
      if (action === 'idle' && s.has(C.FAN_STATE_CURRENT) && s.value(C.FAN_STATE_CURRENT) === 2) action = 'fan';
      if (target === 0) action = 'idle';
      a.hvac_action = action;
      var useRange = mode === 'heat_cool' && range;
      if (mode === 'heat' || mode === 'cool' || (mode === 'heat_cool' && !range)) a.temperature = s.value(C.TEMPERATURE_TARGET);
      else a.temperature = null;
      a.target_temp_low = useRange ? s.value(C.TEMPERATURE_HEATING_THRESHOLD) : null;
      a.target_temp_high = useRange ? s.value(C.TEMPERATURE_COOLING_THRESHOLD) : null;
      if (useRange) {
        a.min_temp = limit(C.TEMPERATURE_HEATING_THRESHOLD, DEFAULT_MIN_TEMP, 'minValue');
        a.max_temp = limit(C.TEMPERATURE_COOLING_THRESHOLD, DEFAULT_MAX_TEMP, 'maxValue');
      } else if (mode && mode !== 'off') {
        a.min_temp = limit(C.TEMPERATURE_TARGET, DEFAULT_MIN_TEMP, 'minValue');
        a.max_temp = limit(C.TEMPERATURE_TARGET, DEFAULT_MAX_TEMP, 'maxValue');
      } else {
        a.min_temp = DEFAULT_MIN_TEMP;
        a.max_temp = DEFAULT_MAX_TEMP;
      }
      a.target_temp_step = limit(C.TEMPERATURE_TARGET, 0.5, 'minStep');
      if (s.has(C.RELATIVE_HUMIDITY_CURRENT)) a.current_humidity = s.value(C.RELATIVE_HUMIDITY_CURRENT);
      if (s.has(C.RELATIVE_HUMIDITY_TARGET)) {
        a.humidity = s.value(C.RELATIVE_HUMIDITY_TARGET);
        a.min_humidity = Math.floor(limit(C.RELATIVE_HUMIDITY_TARGET, 30, 'minValue'));
        a.max_humidity = Math.floor(limit(C.RELATIVE_HUMIDITY_TARGET, 99, 'maxValue'));
      }
      if (s.has(C.FAN_STATE_TARGET)) {
        a.fan_modes = ['on', 'auto'];
        a.fan_mode = s.value(C.FAN_STATE_TARGET) ? 'auto' : 'on';
      }
      return { state: mode, attributes: a };
    },
    call: function (service, data, entity) {
      var out = {};
      var current = THERMOSTAT_MODES[s.value(C.HEATING_COOLING_TARGET)] || 'off';
      if (service === 'set_hvac_mode') {
        out[C.HEATING_COOLING_TARGET] = THERMOSTAT_MODE_VALUES[data.hvac_mode];
      } else if (service === 'turn_off') {
        out[C.HEATING_COOLING_TARGET] = 0;
      } else if (service === 'turn_on' || service === 'toggle') {
        if (service === 'toggle' && entity.state !== 'off') out[C.HEATING_COOLING_TARGET] = 0;
        else out[C.HEATING_COOLING_TARGET] = THERMOSTAT_MODE_VALUES[modes.indexOf('heat_cool') >= 0 ? 'heat_cool' : modes.indexOf('heat') >= 0 ? 'heat' : 'cool'];
      } else if (service === 'set_temperature') {
        var mode = current;
        if (data.hvac_mode !== undefined && data.hvac_mode !== mode) {
          if (THERMOSTAT_MODE_VALUES[data.hvac_mode] === undefined) throw HapError('bad_request', 'this thermostat has no mode ' + data.hvac_mode);
          mode = data.hvac_mode;
          out[C.HEATING_COOLING_TARGET] = THERMOSTAT_MODE_VALUES[mode];
        }
        var temp = data.temperature;
        if (mode === 'heat_cool' && range && data.target_temp_low !== undefined && data.target_temp_high !== undefined) {
          if (temp === undefined) temp = (data.target_temp_low + data.target_temp_high) / 2;
          out[C.TEMPERATURE_HEATING_THRESHOLD] = data.target_temp_low;
          out[C.TEMPERATURE_COOLING_THRESHOLD] = data.target_temp_high;
          if (s.has(C.TEMPERATURE_TARGET)) out[C.TEMPERATURE_TARGET] = temp;
        } else if (temp !== undefined) {
          out[C.TEMPERATURE_TARGET] = temp;
        }
      } else if (service === 'set_humidity') {
        out[C.RELATIVE_HUMIDITY_TARGET] = data.humidity;
      } else if (service === 'set_fan_mode') {
        out[C.FAN_STATE_TARGET] = data.fan_mode === 'auto' ? 1 : 0;
      } else {
        throw unsupported(service);
      }
      return out;
    },
  };
}

function heaterCooler(s) {
  var features = F.climate.TURN_OFF | F.climate.TURN_ON;
  if (s.has(C.TEMPERATURE_COOLING_THRESHOLD) || s.has(C.TEMPERATURE_HEATING_THRESHOLD)) features |= F.climate.TARGET_TEMPERATURE;
  if (s.has(C.SWING_MODE)) features |= F.climate.SWING_MODE;
  if (s.has(C.ROTATION_SPEED)) features |= F.climate.FAN_MODE;
  var modes = allowed(s.char(C.TARGET_HEATER_COOLER_STATE), [0, 1, 2]).map(function (v) {
    return HC_TARGETS[v];
  });
  modes.push('off');
  var swings = allowed(s.char(C.SWING_MODE), [0, 1]).map(function (v) {
    return SWING[v];
  });
  var speeds = speedRange(s.char(C.ROTATION_SPEED));
  function threshold() {
    var target = s.value(C.TARGET_HEATER_COOLER_STATE);
    if (target === 2 && s.has(C.TEMPERATURE_COOLING_THRESHOLD)) return s.char(C.TEMPERATURE_COOLING_THRESHOLD);
    if (target === 1 && s.has(C.TEMPERATURE_HEATING_THRESHOLD)) return s.char(C.TEMPERATURE_HEATING_THRESHOLD);
    return null;
  }
  return {
    domain: 'climate',
    read: function () {
      var active = s.value(C.ACTIVE);
      var mode = active === 0 ? 'off' : HC_TARGETS[s.value(C.TARGET_HEATER_COOLER_STATE)] || null;
      var c = threshold();
      var a = {
        hvac_modes: modes,
        supported_features: features,
        current_temperature: s.value(C.TEMPERATURE_CURRENT),
        hvac_action: active === 0 ? 'off' : HC_ACTIONS[s.value(C.CURRENT_HEATER_COOLER_STATE)] || null,
        temperature: c ? s.value(c.type) : null,
        min_temp: c && c.minValue !== null && c.minValue !== undefined ? c.minValue : DEFAULT_MIN_TEMP,
        max_temp: c && c.maxValue !== null && c.maxValue !== undefined ? c.maxValue : DEFAULT_MAX_TEMP,
        target_temp_step: c && c.minStep ? c.minStep : 1,
      };
      if (s.has(C.SWING_MODE)) {
        a.swing_modes = swings;
        a.swing_mode = SWING[s.value(C.SWING_MODE)] || null;
      }
      if (s.has(C.ROTATION_SPEED)) {
        var pct = toPercentage(speeds[0], speeds[1], s.value(C.ROTATION_SPEED) || 0);
        a.fan_modes = ['off', 'low', 'medium', 'high'];
        a.fan_mode = pct > 66 ? 'high' : pct > 33 ? 'medium' : pct > 0 ? 'low' : 'off';
      }
      return { state: mode, attributes: a };
    },
    call: function (service, data, entity) {
      var out = {};
      if (service === 'turn_off' || (service === 'toggle' && entity.state !== 'off')) {
        out[C.ACTIVE] = 0;
      } else if (service === 'turn_on' || service === 'toggle') {
        out[C.ACTIVE] = 1;
      } else if (service === 'set_hvac_mode') {
        if (data.hvac_mode === 'off') {
          out[C.ACTIVE] = 0;
        } else {
          if (HC_TARGET_VALUES[data.hvac_mode] === undefined) throw HapError('bad_request', 'this heater-cooler has no mode ' + data.hvac_mode);
          out[C.ACTIVE] = 1;
          out[C.TARGET_HEATER_COOLER_STATE] = HC_TARGET_VALUES[data.hvac_mode];
        }
      } else if (service === 'set_temperature') {
        var c = threshold();
        if (!c || data.temperature === undefined) throw HapError('unsupported', 'a temperature is set in heat or cool mode');
        out[c.type] = data.temperature;
      } else if (service === 'set_swing_mode') {
        out[C.SWING_MODE] = data.swing_mode === 'vertical' ? 1 : 0;
      } else if (service === 'set_fan_mode') {
        out[C.ROTATION_SPEED] = Math.round(fromPercentage(speeds[0], speeds[1], FAN_ROTATION[data.fan_mode] || 0));
      } else {
        throw unsupported(service);
      }
      return out;
    },
  };
}

var GARAGE_STATES = { 0: 'open', 1: 'closed', 2: 'opening', 3: 'closing', 4: 'open' };

function garage(s) {
  return {
    domain: 'cover',
    deviceClass: 'garage',
    read: function () {
      var a = { supported_features: F.cover.OPEN | F.cover.CLOSE };
      if (s.has(C.OBSTRUCTION_DETECTED)) a.obstruction_detected = s.value(C.OBSTRUCTION_DETECTED) === true;
      var current = s.value(C.DOOR_STATE_CURRENT);
      return { state: current === null ? null : GARAGE_STATES[current] || null, attributes: a };
    },
    call: function (service, data, entity) {
      var open = service === 'open_cover' || (service === 'toggle' && (entity.state === 'closed' || entity.state === 'closing'));
      if (service !== 'open_cover' && service !== 'close_cover' && service !== 'toggle') throw unsupported(service);
      var out = {};
      out[C.DOOR_STATE_TARGET] = open ? 0 : 1;
      return out;
    },
  };
}

function windowCover(deviceClass) {
  return function (s) {
    var features = F.cover.OPEN | F.cover.CLOSE | F.cover.SET_POSITION;
    if (s.has(C.POSITION_HOLD)) features |= F.cover.STOP;
    var tilt = s.has(C.VERTICAL_TILT_CURRENT) ? C.VERTICAL_TILT_CURRENT : s.has(C.HORIZONTAL_TILT_CURRENT) ? C.HORIZONTAL_TILT_CURRENT : null;
    var tiltTarget = tilt === C.VERTICAL_TILT_CURRENT ? C.VERTICAL_TILT_TARGET : C.HORIZONTAL_TILT_TARGET;
    if (tilt) features |= F.cover.OPEN_TILT | F.cover.CLOSE_TILT | F.cover.SET_TILT_POSITION;
    function tiltPercent() {
      var c = s.char(tilt);
      var v = s.value(tilt);
      if (v === null || c.minValue === null || c.maxValue === null) return null;
      var total = trunc(c.maxValue) - trunc(c.minValue);
      if (total <= 0) return null;
      if (c.minValue === -90 && c.maxValue === 0) return Math.abs(trunc((100 / total) * (v - c.maxValue)));
      return Math.abs(trunc((100 / total) * (v - c.minValue)));
    }
    function tiltValue(percent) {
      var c = s.char(tiltTarget);
      if (!c || c.minValue === null || c.maxValue === null) throw HapError('unsupported', 'the tilt has no minValue and maxValue');
      if (c.minValue === -90 && c.maxValue === 0) return trunc((percent / 100) * (c.minValue - c.maxValue) + c.maxValue);
      return trunc((percent / 100) * (c.maxValue - c.minValue) + c.minValue);
    }
    return {
      domain: 'cover',
      deviceClass: deviceClass,
      read: function () {
        var position = s.value(C.POSITION_CURRENT);
        var moving = s.value(C.POSITION_STATE);
        var state = moving === 0 ? 'closing' : moving === 1 ? 'opening' : position === null ? null : position === 0 ? 'closed' : 'open';
        var a = { supported_features: features, current_position: position };
        if (tilt) a.current_tilt_position = tiltPercent();
        if (s.has(C.OBSTRUCTION_DETECTED)) a.obstruction_detected = s.value(C.OBSTRUCTION_DETECTED) === true;
        return { state: state, attributes: a };
      },
      call: function (service, data, entity) {
        var out = {};
        if (service === 'stop_cover') out[C.POSITION_HOLD] = 1;
        else if (service === 'open_cover') out[C.POSITION_TARGET] = 100;
        else if (service === 'close_cover') out[C.POSITION_TARGET] = 0;
        else if (service === 'toggle') out[C.POSITION_TARGET] = entity.state === 'closed' || entity.state === 'closing' ? 100 : 0;
        else if (service === 'set_cover_position') out[C.POSITION_TARGET] = data.position;
        else if (service === 'set_cover_tilt_position') out[tiltTarget] = tiltValue(data.tilt_position);
        else if (service === 'open_cover_tilt') out[tiltTarget] = tiltValue(100);
        else if (service === 'close_cover_tilt') out[tiltTarget] = tiltValue(0);
        else if (service === 'toggle_cover_tilt') out[tiltTarget] = tiltValue(entity.attributes.current_tilt_position > 0 ? 0 : 100);
        else throw unsupported(service);
        return out;
      },
    };
  };
}

var LOCK_CURRENT = { 0: 'unlocked', 1: 'locked', 2: 'jammed' };

function lock(s) {
  return {
    domain: 'lock',
    read: function () {
      var current = s.value(C.LOCK_MECHANISM_CURRENT_STATE);
      var target = s.value(C.LOCK_MECHANISM_TARGET_STATE);
      var state = LOCK_CURRENT[current] || null;
      if (current === 1 && target === 0) state = 'unlocking';
      else if (current === 0 && target === 1) state = 'locking';
      return { state: state, attributes: { supported_features: 0 } };
    },
    call: function (service) {
      if (service !== 'lock' && service !== 'unlock') throw unsupported(service);
      var out = {};
      out[C.LOCK_MECHANISM_TARGET_STATE] = service === 'lock' ? 1 : 0;
      return out;
    },
  };
}

/** Fan (ON), fan v2 (ACTIVE) and air purifier (ACTIVE, preset from its target state). */
function fan(onType, presetType) {
  return function (s) {
    var features = F.fan.TURN_OFF | F.fan.TURN_ON;
    if (s.has(C.ROTATION_DIRECTION)) features |= F.fan.DIRECTION;
    if (s.has(C.ROTATION_SPEED)) features |= F.fan.SET_SPEED;
    if (s.has(C.SWING_MODE)) features |= F.fan.OSCILLATE;
    var preset = s.has(presetType);
    if (preset) features |= F.fan.PRESET_MODE;
    var speeds = speedRange(s.char(C.ROTATION_SPEED));
    var step = s.char(C.ROTATION_SPEED) && s.char(C.ROTATION_SPEED).minStep ? s.char(C.ROTATION_SPEED).minStep : 1;
    var count = Math.round(Math.min(speeds[1], 100) / Math.max(1, step));
    function isOn() {
      var v = s.value(onType);
      return v === true || v === 1;
    }
    function on(value) {
      return onType === C.ACTIVE ? (value ? 1 : 0) : !!value;
    }
    function speed(percentage) {
      return Math.round(fromPercentage(speeds[0], speeds[1], percentage));
    }
    return {
      domain: 'fan',
      read: function () {
        var a = { supported_features: features };
        if (s.has(C.ROTATION_SPEED)) {
          a.percentage = isOn() ? toPercentage(speeds[0], speeds[1], s.value(C.ROTATION_SPEED) || 0) : 0;
          a.percentage_step = 100 / Math.max(1, count);
        }
        if (s.has(C.ROTATION_DIRECTION)) a.direction = s.value(C.ROTATION_DIRECTION) === 1 ? 'reverse' : 'forward';
        if (s.has(C.SWING_MODE)) a.oscillating = s.value(C.SWING_MODE) === 1;
        if (preset) {
          a.preset_modes = ['auto'];
          a.preset_mode = s.value(presetType) === 1 ? 'auto' : null;
        }
        return { state: s.value(onType) === null ? null : isOn() ? 'on' : 'off', attributes: a };
      },
      call: function (service, data, entity) {
        var out = {};
        if (service === 'turn_off' || (service === 'toggle' && entity.state === 'on') || (service === 'set_percentage' && data.percentage === 0)) {
          out[onType] = on(false);
        } else if (service === 'turn_on' || service === 'toggle') {
          if (!isOn()) out[onType] = on(true);
          if (data.preset_mode === 'auto') {
            out[presetType] = 1;
          } else if (data.percentage !== undefined && s.has(C.ROTATION_SPEED)) {
            out[C.ROTATION_SPEED] = speed(data.percentage);
            if (preset) out[presetType] = 0;
          }
        } else if (service === 'set_percentage') {
          out[C.ROTATION_SPEED] = speed(data.percentage);
          if (preset) out[presetType] = 0;
        } else if (service === 'increase_speed' || service === 'decrease_speed') {
          var stepPct = data.percentage_step !== undefined ? data.percentage_step : 100 / Math.max(1, count);
          var now = entity.attributes.percentage || 0;
          var next = Math.max(0, Math.min(100, service === 'increase_speed' ? now + stepPct : now - stepPct));
          if (next === 0) out[onType] = on(false);
          else out[C.ROTATION_SPEED] = speed(next);
        } else if (service === 'set_direction') {
          out[C.ROTATION_DIRECTION] = data.direction === 'reverse' ? 1 : 0;
        } else if (service === 'oscillate') {
          out[C.SWING_MODE] = data.oscillating ? 1 : 0;
        } else if (service === 'set_preset_mode') {
          out[presetType] = data.preset_mode === 'auto' ? 1 : 0;
        } else {
          throw unsupported(service);
        }
        return out;
      },
    };
  };
}

function binary(type, deviceClass, isOn) {
  return function (s) {
    return {
      domain: 'binary_sensor',
      deviceClass: deviceClass,
      read: function () {
        var v = s.value(type);
        return { state: v === null ? null : isOn(v) ? 'on' : 'off', attributes: {} };
      },
    };
  };
}

function truthy(v) {
  return v === true || v === 1;
}

function sensor(type, deviceClass, unit) {
  return function (s) {
    return {
      domain: 'sensor',
      deviceClass: deviceClass,
      read: function () {
        var a = { state_class: 'measurement' };
        if (unit) a.unit_of_measurement = unit;
        return { state: s.value(type), attributes: a };
      },
    };
  };
}

/** Builders by service type; `requires` and `rejects` are characteristics the service must or must not have. */
var SERVICES = {};
SERVICES[S.LIGHTBULB] = { build: light };
SERVICES[S.SWITCH] = { build: onSwitch(C.ON) };
SERVICES[S.OUTLET] = { build: onSwitch(C.ON, outletExtra) };
SERVICES[S.FAUCET] = { build: onSwitch(C.ACTIVE) };
SERVICES[S.VALVE] = { build: onSwitch(C.ACTIVE, valveExtra) };
SERVICES[S.THERMOSTAT] = { build: thermostat };
SERVICES[S.HEATER_COOLER] = { build: heaterCooler };
SERVICES[S.GARAGE_DOOR_OPENER] = { build: garage };
SERVICES[S.WINDOW_COVERING] = { build: windowCover('shade') };
SERVICES[S.WINDOW] = { build: windowCover('window') };
SERVICES[S.LOCK_MECHANISM] = { build: lock };
SERVICES[S.FAN] = { build: fan(C.ON, C.FAN_STATE_TARGET) };
SERVICES[S.FAN_V2] = { build: fan(C.ACTIVE, C.FAN_STATE_TARGET) };
SERVICES[S.AIR_PURIFIER] = { build: fan(C.ACTIVE, C.AIR_PURIFIER_STATE_TARGET) };
SERVICES[S.MOTION_SENSOR] = { build: binary(C.MOTION_DETECTED, 'motion', truthy) };
SERVICES[S.CONTACT_SENSOR] = {
  build: binary(C.CONTACT_STATE, 'opening', function (v) {
    return v === 1;
  }),
};
SERVICES[S.SMOKE_SENSOR] = { build: binary(C.SMOKE_DETECTED, 'smoke', truthy) };
SERVICES[S.CARBON_MONOXIDE_SENSOR] = { build: binary(C.CARBON_MONOXIDE_DETECTED, 'carbon_monoxide', truthy) };
SERVICES[S.OCCUPANCY_SENSOR] = { build: binary(C.OCCUPANCY_DETECTED, 'occupancy', truthy) };
SERVICES[S.LEAK_SENSOR] = { build: binary(C.LEAK_DETECTED, 'moisture', truthy) };
SERVICES[S.BATTERY_SERVICE] = [
  { build: sensor(C.BATTERY_LEVEL, 'battery', '%'), requires: C.BATTERY_LEVEL },
  { build: binary(C.STATUS_LO_BATT, 'battery', truthy), requires: C.STATUS_LO_BATT, rejects: C.BATTERY_LEVEL },
];
SERVICES[S.TEMPERATURE_SENSOR] = { build: sensor(C.TEMPERATURE_CURRENT, 'temperature', '°C') };
SERVICES[S.HUMIDITY_SENSOR] = { build: sensor(C.RELATIVE_HUMIDITY_CURRENT, 'humidity', '%') };
SERVICES[S.LIGHT_SENSOR] = { build: sensor(C.LIGHT_LEVEL_CURRENT, 'illuminance', 'lx') };
SERVICES[S.CARBON_DIOXIDE_SENSOR] = { build: sensor(C.CARBON_DIOXIDE_LEVEL, 'carbon_dioxide', 'ppm') };

// --------------------------------------------------------- characteristics

var AIR_PURIFIER_STATES = { 0: 'inactive', 1: 'idle', 2: 'purifying' };

/**
 * Entities of single characteristics, by characteristic type: `name` ({ en,
 * zh }), `domain`, `deviceClass`, `unit`, `probe(service)` (when false the
 * characteristic is left to its service's entity), and for select `options`
 * (option → value).
 */
var CHARACTERISTICS = {};
CHARACTERISTICS[C.TEMPERATURE_CURRENT] = {
  name: { en: 'Current temperature', zh: '当前温度' },
  domain: 'sensor',
  deviceClass: 'temperature',
  unit: '°C',
  probe: function (service) {
    return service.type !== S.TEMPERATURE_SENSOR && service.type !== S.THERMOSTAT && service.type !== S.HEATER_COOLER;
  },
};
CHARACTERISTICS[C.RELATIVE_HUMIDITY_CURRENT] = {
  name: { en: 'Current humidity', zh: '当前湿度' },
  domain: 'sensor',
  deviceClass: 'humidity',
  unit: '%',
  probe: function (service) {
    return service.type !== S.HUMIDITY_SENSOR && service.type !== S.THERMOSTAT;
  },
};
CHARACTERISTICS[C.CARBON_DIOXIDE_LEVEL] = {
  name: { en: 'Carbon dioxide', zh: '二氧化碳' },
  domain: 'sensor',
  deviceClass: 'carbon_dioxide',
  unit: 'ppm',
  probe: function (service) {
    return service.type !== S.CARBON_DIOXIDE_SENSOR;
  },
};
CHARACTERISTICS[C.AIR_QUALITY] = { name: { en: 'Air quality', zh: '空气质量' }, domain: 'sensor', deviceClass: 'aqi' };
CHARACTERISTICS[C.DENSITY_PM25] = { name: { en: 'PM2.5 density', zh: 'PM2.5 浓度' }, domain: 'sensor', deviceClass: 'pm25', unit: 'µg/m³' };
CHARACTERISTICS[C.DENSITY_PM10] = { name: { en: 'PM10 density', zh: 'PM10 浓度' }, domain: 'sensor', deviceClass: 'pm10', unit: 'µg/m³' };
CHARACTERISTICS[C.DENSITY_OZONE] = { name: { en: 'Ozone density', zh: '臭氧浓度' }, domain: 'sensor', deviceClass: 'ozone', unit: 'µg/m³' };
CHARACTERISTICS[C.DENSITY_NO2] = { name: { en: 'Nitrogen dioxide density', zh: '二氧化氮浓度' }, domain: 'sensor', deviceClass: 'nitrogen_dioxide', unit: 'µg/m³' };
CHARACTERISTICS[C.DENSITY_SO2] = { name: { en: 'Sulphur dioxide density', zh: '二氧化硫浓度' }, domain: 'sensor', deviceClass: 'sulphur_dioxide', unit: 'µg/m³' };
CHARACTERISTICS[C.DENSITY_VOC] = { name: { en: 'Volatile organic compound density', zh: 'VOC 浓度' }, domain: 'sensor', deviceClass: 'volatile_organic_compounds', unit: 'µg/m³' };
CHARACTERISTICS[C.FILTER_LIFE_LEVEL] = { name: { en: 'Filter lifetime', zh: '滤芯寿命' }, domain: 'sensor', unit: '%' };
CHARACTERISTICS[C.AIR_PURIFIER_STATE_CURRENT] = {
  name: { en: 'Air purifier status', zh: '净化器状态' },
  domain: 'sensor',
  deviceClass: 'enum',
  states: AIR_PURIFIER_STATES,
};
CHARACTERISTICS[C.FILTER_CHANGE_INDICATION] = { name: { en: 'Filter status', zh: '滤芯状态' }, domain: 'binary_sensor', deviceClass: 'problem' };
CHARACTERISTICS[C.STATUS_LO_BATT] = {
  name: { en: 'Low battery', zh: '电量低' },
  domain: 'binary_sensor',
  deviceClass: 'battery',
  probe: function (service) {
    return service.type !== S.BATTERY_SERVICE || service.has(C.BATTERY_LEVEL);
  },
};
CHARACTERISTICS[C.STATUS_FAULT] = { name: { en: 'Fault', zh: '故障' }, domain: 'binary_sensor', deviceClass: 'problem' };
CHARACTERISTICS[C.LOCK_PHYSICAL_CONTROLS] = { name: { en: 'Lock physical controls', zh: '童锁' }, domain: 'switch' };
CHARACTERISTICS[C.MUTE] = { name: { en: 'Mute', zh: '静音' }, domain: 'switch' };
CHARACTERISTICS[C.SET_DURATION] = { name: { en: 'Duration', zh: '时长' }, domain: 'number', unit: 's' };
CHARACTERISTICS[C.TEMPERATURE_UNITS] = {
  name: { en: 'Temperature display units', zh: '温度显示单位' },
  domain: 'select',
  options: { celsius: 0, fahrenheit: 1 },
};
CHARACTERISTICS[C.AIR_PURIFIER_STATE_TARGET] = {
  name: { en: 'Air purifier mode', zh: '净化器模式' },
  domain: 'select',
  options: { automatic: 1, manual: 0 },
};
CHARACTERISTICS[C.IDENTIFY] = {
  name: { en: 'Identify', zh: '识别' },
  domain: 'button',
  deviceClass: 'identify',
  probe: function (service) {
    return service.type === S.ACCESSORY_INFORMATION;
  },
};

function characteristicEntity(c, spec, values) {
  function value() {
    return Object.prototype.hasOwnProperty.call(values, c.key) ? values[c.key] : c.value === undefined ? null : c.value;
  }
  return {
    domain: spec.domain,
    deviceClass: spec.deviceClass,
    read: function () {
      var v = value();
      var a = {};
      if (spec.unit) a.unit_of_measurement = spec.unit;
      if (spec.domain === 'sensor') {
        if (spec.states) {
          a.options = Object.keys(spec.states).map(function (k) {
            return spec.states[k];
          });
          return { state: v === null ? null : spec.states[v] || null, attributes: a };
        }
        a.state_class = 'measurement';
        return { state: v, attributes: a };
      }
      if (spec.domain === 'binary_sensor' || spec.domain === 'switch') return { state: v === null ? null : truthy(v) ? 'on' : 'off', attributes: a };
      if (spec.domain === 'number') {
        a.min = c.minValue !== null ? c.minValue : 0;
        a.max = c.maxValue !== null ? c.maxValue : 100;
        a.step = c.minStep !== null ? c.minStep : 1;
        a.mode = 'box';
        return { state: v, attributes: a };
      }
      if (spec.domain === 'select') {
        var names = Object.keys(spec.options).filter(function (name) {
          return allowed(c, [spec.options[name]]).length > 0;
        });
        a.options = names;
        var current = null;
        for (var i = 0; i < names.length; i++) if (spec.options[names[i]] === v) current = names[i];
        return { state: current, attributes: a };
      }
      return { state: null, attributes: a };
    },
    call: function (service, data, entity) {
      var out = {};
      if (spec.domain === 'switch') out[c.type] = service === 'turn_on' || (service === 'toggle' && entity.state !== 'on');
      else if (spec.domain === 'number') out[c.type] = data.value;
      else if (spec.domain === 'button') out[c.type] = true;
      else if (spec.domain === 'select') {
        var names = entity.attributes.options || [];
        var index = names.indexOf(entity.state);
        var option = data.option;
        if (service === 'select_first') option = names[0];
        else if (service === 'select_last') option = names[names.length - 1];
        else if (service === 'select_next') option = names[index + 1 < names.length ? index + 1 : data.cycle === false ? index : 0];
        else if (service === 'select_previous') option = names[index > 0 ? index - 1 : data.cycle === false ? 0 : names.length - 1];
        if (!Object.prototype.hasOwnProperty.call(spec.options, option)) throw HapError('bad_request', 'no option ' + option);
        out[c.type] = spec.options[option];
      } else throw unsupported(service);
      return out;
    },
  };
}

// ------------------------------------------------------------------ build

/**
 * The entities of an accessory database. `options`: `id` (the accessory's
 * pairing id, part of every entityId and deviceId), `name` (for the first
 * accessory when it has no name of its own). Returns `{ devices, entities }`:
 * devices for store.setDevice, entities `{ entityId, deviceId, domain, name,
 * keys, spec }` where `keys` are the "aid.iid" the entity reads and `spec`
 * has read() and call().
 */
function build(db, values, options) {
  var settings = options || {};
  var prefix = 'hk_' + lib.slug(settings.id || 'accessory');
  var devices = [];
  var list = [];
  for (var a = 0; a < db.accessories.length; a++) {
    var accessory = db.accessories[a];
    var deviceId = (settings.id || 'accessory') + ':' + accessory.aid;
    var deviceName = accessory.info.name || (a === 0 ? settings.name : '') || 'Accessory ' + accessory.aid;
    devices.push({
      deviceId: deviceId,
      name: deviceName,
      manufacturer: accessory.info.manufacturer || undefined,
      model: accessory.info.model || undefined,
      swVersion: accessory.info.firmware || undefined,
    });
    for (var s = 0; s < accessory.services.length; s++) {
      var service = accessory.services[s];
      var view = new View(service, values);
      var keys = service.characteristics.map(function (c) {
        return c.key;
      });
      var serviceName = service.name(values) || deviceName;
      var entries = SERVICES[service.type];
      entries = !entries ? [] : Array.isArray(entries) ? entries : [entries];
      for (var e = 0; e < entries.length; e++) {
        if (entries[e].requires && !service.has(entries[e].requires)) continue;
        if (entries[e].rejects && service.has(entries[e].rejects)) continue;
        var spec = entries[e].build(view);
        list.push({
          entityId: spec.domain + '.' + prefix + '_' + accessory.aid + '_' + service.iid,
          deviceId: deviceId,
          domain: spec.domain,
          name: serviceName,
          keys: keys,
          spec: spec,
        });
      }
      for (var c = 0; c < service.characteristics.length; c++) {
        var ch = service.characteristics[c];
        var known = CHARACTERISTICS[ch.type];
        if (!known || (known.probe && !known.probe(service))) continue;
        if (known.domain !== 'button' && !ch.can('pr')) continue;
        if ((known.domain === 'switch' || known.domain === 'number' || known.domain === 'select' || known.domain === 'button') && !ch.can('pw')) continue;
        var label = known.name;
        var own = service.type === S.ACCESSORY_INFORMATION ? '' : service.name(values);
        list.push({
          entityId: known.domain + '.' + prefix + '_' + accessory.aid + '_' + ch.iid,
          deviceId: deviceId,
          domain: known.domain,
          name: own ? { en: own + ' ' + label.en, zh: own + ' ' + label.zh } : label,
          keys: [ch.key],
          spec: characteristicEntity(ch, known, values),
        });
      }
    }
  }
  return { devices: devices, entities: list };
}

/** `{ state, attributes }` of an entity built by build(), with its device_class. */
function read(entry) {
  var out = entry.spec.read();
  if (entry.spec.deviceClass) out.attributes.device_class = entry.spec.deviceClass;
  return out;
}

/**
 * The writes for a call: `[{ key: "aid.iid", value }]`, in the order the
 * builder gave them, for the service the entity reads.
 */
function writesFor(entry, db, service, data, entity) {
  if (!entry.spec.call) throw HapError('unsupported', entry.entityId + ' takes no calls');
  var byType = entry.spec.call(service, data || {}, entity);
  var out = [];
  var types_ = Object.keys(byType);
  for (var i = 0; i < types_.length; i++) {
    var key = null;
    for (var k = 0; k < entry.keys.length; k++) {
      var c = db.characteristics[entry.keys[k]];
      if (c && c.type === types_[i]) key = c.key;
    }
    if (!key) throw HapError('unsupported', entry.entityId + ' has no characteristic ' + types_[i]);
    if (byType[types_[i]] === undefined || byType[types_[i]] === null) continue;
    out.push({ key: key, value: byType[types_[i]] });
  }
  return out;
}

module.exports = {
  build: build,
  read: read,
  writesFor: writesFor,
  SERVICES: SERVICES,
  CHARACTERISTICS: CHARACTERISTICS,
};
