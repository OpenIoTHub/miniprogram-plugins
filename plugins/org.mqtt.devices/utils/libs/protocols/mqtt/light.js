// The light platform of HA MQTT discovery in its two common schemas:
// `default` (one topic per property: brightness, colour temperature, hs, rgb,
// rgbw, rgbww, xy, white, effect) and `json` (one JSON message each way).
// The `template` schema is not supported (discovery.js lists it as skipped).
// After HA's components/mqtt/light/schema_basic.py and schema_json.py at
// 64337aea.

'use strict';

var util = require('./util.js');
var listen = require('./platforms.js').listen;
var has = require('./platforms.js').has;
var MqttError = require('./errors.js').MqttError;

var str = util.str;
var num = util.num;
var PAYLOAD_NONE = util.PAYLOAD_NONE;

var BRIGHTNESS_MODES = ['brightness', 'color_temp', 'hs', 'xy', 'rgb', 'rgbw', 'rgbww', 'white'];
var COLOR_MODES = BRIGHTNESS_MODES.concat(['onoff']);
var DEFAULT_MIN_KELVIN = 2000;
var DEFAULT_MAX_KELVIN = 6535;
var FEATURE = { EFFECT: 4, FLASH: 8, TRANSITION: 32 };

function brightnessSupported(modes) {
  for (var i = 0; i < modes.length; i++) if (BRIGHTNESS_MODES.indexOf(modes[i]) >= 0) return true;
  return false;
}

// ----------------------------------------------------------------- colours

/** Hue 0–360 and saturation 0–100 at full value as [r, g, b] 0–255. */
function hsToRgb(hs) {
  var h = (((hs[0] % 360) + 360) % 360) / 60;
  var s = util.clamp(hs[1], 0, 100) / 100;
  var c = s;
  var x = c * (1 - Math.abs((h % 2) - 1));
  var m = 1 - c;
  var rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return rgb.map(function (v) {
    return Math.round((v + m) * 255);
  });
}

function rgbToHs(rgb) {
  var r = rgb[0] / 255;
  var g = rgb[1] / 255;
  var b = rgb[2] / 255;
  var max = Math.max(r, g, b);
  var min = Math.min(r, g, b);
  var d = max - min;
  var h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  h = (h * 60 + 360) % 360;
  return [Math.round(h * 10) / 10, Math.round((max === 0 ? 0 : d / max) * 1000) / 10];
}

/** sRGB to CIE xy (the Wide RGB D65 conversion HA uses for xy lights). */
function rgbToXy(rgb) {
  function linear(v) {
    var c = v / 255;
    return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
  }
  var r = linear(rgb[0]);
  var g = linear(rgb[1]);
  var b = linear(rgb[2]);
  var X = r * 0.664511 + g * 0.154324 + b * 0.162028;
  var Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  var Z = r * 0.000088 + g * 0.07231 + b * 0.986039;
  var sum = X + Y + Z;
  if (sum === 0) return [0, 0];
  return [Math.round((X / sum) * 10000) / 10000, Math.round((Y / sum) * 10000) / 10000];
}

function xyToHs(xy) {
  var x = xy[0];
  var y = xy[1];
  if (y === 0) return [0, 0];
  var Y = 1;
  var X = (Y / y) * x;
  var Z = (Y / y) * (1 - x - y);
  var r = X * 1.656492 - Y * 0.354851 - Z * 0.255038;
  var g = -X * 0.707196 + Y * 1.655397 + Z * 0.036152;
  var b = X * 0.051713 - Y * 0.121364 + Z * 1.01153;
  var max = Math.max(r, g, b, 1e-9);
  function gamma(v) {
    var c = Math.max(0, v / max);
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }
  return rgbToHs([gamma(r) * 255, gamma(g) * 255, gamma(b) * 255]);
}

/** The colour of a call as the representation a light takes: hs, rgb or xy. */
function colorFor(data, wanted) {
  var hs = data.hs_color || (data.rgb_color ? rgbToHs(data.rgb_color) : data.xy_color ? xyToHs(data.xy_color) : null);
  if (wanted === 'hs') return hs;
  if (wanted === 'rgb') return data.rgb_color || (hs ? hsToRgb(hs) : null);
  if (wanted === 'xy') return data.xy_color || (hs ? rgbToXy(hsToRgb(hs)) : null);
  return null;
}

function numbers(text, count) {
  var parts = String(text).split(',');
  if (parts.length !== count) return null;
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var n = util.parseNumber(parts[i]);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

function kelvinRange(c) {
  return {
    min: c.max_mireds ? util.miredToKelvin(num(c.max_mireds, 500)) : num(c.min_kelvin, DEFAULT_MIN_KELVIN),
    max: c.min_mireds ? util.miredToKelvin(num(c.min_mireds, 153)) : num(c.max_kelvin, DEFAULT_MAX_KELVIN),
  };
}

function brightnessOf(data) {
  if (data.brightness !== undefined) return data.brightness;
  if (data.brightness_pct !== undefined) return Math.round((data.brightness_pct * 255) / 100);
  return undefined;
}

// ---------------------------------------------------------- default schema

var basic = {
  setup: function (e) {
    var c = e.config;
    e.payloadOn = str(c.payload_on, 'ON');
    e.payloadOff = str(c.payload_off, 'OFF');
    e.brightnessScale = num(c.brightness_scale, 255);
    e.whiteScale = num(c.white_scale, 255);
    e.kelvin = c.color_temp_kelvin === true;
    var modes = [];
    var mode = null;
    var byTopic = [
      ['color_temp_command_topic', 'color_temp'],
      ['hs_command_topic', 'hs'],
      ['rgb_command_topic', 'rgb'],
      ['rgbw_command_topic', 'rgbw'],
      ['rgbww_command_topic', 'rgbww'],
      ['white_command_topic', 'white'],
      ['xy_command_topic', 'xy'],
    ];
    for (var i = 0; i < byTopic.length; i++) {
      if (!has(e, byTopic[i][0])) continue;
      modes.push(byTopic[i][1]);
      if (byTopic[i][1] !== 'white') mode = byTopic[i][1];
    }
    if (modes.length > 1) mode = null;
    if (modes.length === 0) {
      mode = has(e, 'brightness_command_topic') ? 'brightness' : 'onoff';
      modes.push(mode);
    }
    e.modes = modes;
    var range = kelvinRange(c);
    var attributes = { supported_color_modes: modes, color_mode: mode, supported_features: 0 };
    if (modes.indexOf('color_temp') >= 0) {
      attributes.min_color_temp_kelvin = range.min;
      attributes.max_color_temp_kelvin = range.max;
    }
    if (has(e, 'effect_command_topic') && Array.isArray(c.effect_list)) {
      attributes.effect_list = c.effect_list.map(String);
      attributes.supported_features |= FEATURE.EFFECT;
    }
    return { attributes: attributes };
  },
  subscribe: function (e) {
    var optimisticMode = e.config.optimistic === true || !has(e, 'color_mode_state_topic');
    function color(mode, attributes) {
      if (optimisticMode && e.modes.indexOf(mode) >= 0) attributes.color_mode = mode;
      e.set({ attributes: attributes });
    }
    listen(e, 'state_topic', 'state_value_template', function (value) {
      if (value === e.payloadOn) e.set({ state: 'on' });
      else if (value === e.payloadOff) e.set({ state: 'off' });
      else if (value === PAYLOAD_NONE) e.set({ state: null });
    });
    listen(e, 'brightness_state_topic', 'brightness_value_template', function (value) {
      var n = util.parseNumber(value);
      if (n === null || n === 0) return;
      e.set({ attributes: { brightness: Math.round(util.clamp((n * 255) / e.brightnessScale, 0, 255)) } });
    });
    listen(e, 'color_mode_state_topic', 'color_mode_value_template', function (value) {
      if (e.modes.indexOf(value) >= 0) e.set({ attributes: { color_mode: value } });
    });
    listen(e, 'color_temp_state_topic', 'color_temp_value_template', function (value) {
      var n = util.parseNumber(value);
      if (n === null || n === 0) return;
      color('color_temp', { color_temp_kelvin: e.kelvin ? Math.round(n) : util.miredToKelvin(n) });
    });
    listen(e, 'hs_state_topic', 'hs_value_template', function (value) {
      var hs = numbers(value, 2);
      if (hs) color('hs', { hs_color: hs });
    });
    listen(e, 'rgb_state_topic', 'rgb_value_template', function (value) {
      var rgb = numbers(value, 3);
      if (rgb) color('rgb', { rgb_color: rgb });
    });
    listen(e, 'rgbw_state_topic', 'rgbw_value_template', function (value) {
      var rgbw = numbers(value, 4);
      if (rgbw) color('rgbw', { rgbw_color: rgbw });
    });
    listen(e, 'rgbww_state_topic', 'rgbww_value_template', function (value) {
      var rgbww = numbers(value, 5);
      if (rgbww) color('rgbww', { rgbww_color: rgbww });
    });
    listen(e, 'xy_state_topic', 'xy_value_template', function (value) {
      var xy = numbers(value, 2);
      if (xy) color('xy', { xy_color: xy });
    });
    listen(e, 'effect_state_topic', 'effect_value_template', function (value) {
      e.set({ attributes: { effect: value } });
    });
  },
  turnOn: function (e, data, before) {
    var c = e.config;
    var steps = [];
    var optimistic = {};
    var type = c.on_command_type || 'last';
    var brightness = brightnessOf(data);
    if (type === 'brightness' && brightness === undefined) {
      brightness = (before && before.attributes.brightness) || 255;
    }
    function send(topicKey, payload, stateKey, apply) {
      steps.push(function () {
        return e.publish(topicKey, payload).then(function () {
          if (e.config.optimistic === true || !has(e, stateKey)) apply();
        });
      });
    }
    function sendOn() {
      send('command_topic', e.payloadOn, 'state_topic', function () {
        optimistic.state = 'on';
      });
    }
    if (type === 'first') sendOn();
    var wantsColor = data.hs_color || data.rgb_color || data.xy_color;
    if (wantsColor && has(e, 'hs_command_topic')) {
      var hs = colorFor(data, 'hs');
      send('hs_command_topic', e.command('hs_command_template', hs[0] + ',' + hs[1], { hue: hs[0], sat: hs[1] }), 'hs_state_topic', function () {
        optimistic.hs_color = hs;
        optimistic.color_mode = 'hs';
      });
    } else if (wantsColor && has(e, 'rgb_command_topic')) {
      var rgb = colorFor(data, 'rgb');
      send(
        'rgb_command_topic',
        e.command('rgb_command_template', rgb.join(','), { red: rgb[0], green: rgb[1], blue: rgb[2] }),
        'rgb_state_topic',
        function () {
          optimistic.rgb_color = rgb;
          optimistic.color_mode = 'rgb';
        }
      );
    } else if (wantsColor && has(e, 'xy_command_topic')) {
      var xy = colorFor(data, 'xy');
      send('xy_command_topic', e.command('xy_command_template', xy.join(','), { x: xy[0], y: xy[1] }), 'xy_state_topic', function () {
        optimistic.xy_color = xy;
        optimistic.color_mode = 'xy';
      });
    }
    if (data.rgbw_color && has(e, 'rgbw_command_topic')) {
      var w4 = data.rgbw_color;
      send(
        'rgbw_command_topic',
        e.command('rgbw_command_template', w4.join(','), { red: w4[0], green: w4[1], blue: w4[2], white: w4[3] }),
        'rgbw_state_topic',
        function () {
          optimistic.rgbw_color = w4;
          optimistic.color_mode = 'rgbw';
        }
      );
    }
    if (data.rgbww_color && has(e, 'rgbww_command_topic')) {
      var w5 = data.rgbww_color;
      send(
        'rgbww_command_topic',
        e.command('rgbww_command_template', w5.join(','), { red: w5[0], green: w5[1], blue: w5[2], cold_white: w5[3], warm_white: w5[4] }),
        'rgbww_state_topic',
        function () {
          optimistic.rgbww_color = w5;
          optimistic.color_mode = 'rgbww';
        }
      );
    }
    if (brightness !== undefined && has(e, 'brightness_command_topic')) {
      var level = Math.max(1, Math.round((brightness * e.brightnessScale) / 255));
      send('brightness_command_topic', e.command('brightness_command_template', level), 'brightness_state_topic', function () {
        optimistic.brightness = brightness;
      });
    }
    if (data.color_temp_kelvin !== undefined && has(e, 'color_temp_command_topic')) {
      var kelvin = data.color_temp_kelvin;
      var temperature = e.kelvin ? kelvin : util.kelvinToMired(kelvin);
      send('color_temp_command_topic', e.command('color_temp_command_template', temperature), 'color_temp_state_topic', function () {
        optimistic.color_temp_kelvin = kelvin;
        optimistic.color_mode = 'color_temp';
      });
    }
    if (data.effect !== undefined && has(e, 'effect_command_topic')) {
      send('effect_command_topic', e.command('effect_command_template', data.effect), 'effect_state_topic', function () {
        optimistic.effect = data.effect;
      });
    }
    if (data.white !== undefined && has(e, 'white_command_topic')) {
      var white = Math.max(1, Math.min(e.whiteScale, Math.round((data.white * e.whiteScale) / 255)));
      send('white_command_topic', String(white), 'brightness_state_topic', function () {
        optimistic.brightness = data.white;
        optimistic.color_mode = 'white';
      });
    }
    if (type === 'last' || (type === 'brightness' && !has(e, 'brightness_command_topic'))) sendOn();
    var chain = Promise.resolve();
    steps.forEach(function (step) {
      chain = chain.then(step);
    });
    return chain.then(function () {
      var change = { attributes: {} };
      var keys = Object.keys(optimistic);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] === 'state') change.state = optimistic.state;
        else change.attributes[keys[i]] = optimistic[keys[i]];
      }
      if (keys.length > 0) e.set(change);
    });
  },
  turnOff: function (e) {
    return e.publish('command_topic', e.payloadOff).then(function () {
      if (e.optimistic()) e.set({ state: 'off' });
    });
  },
};

// ------------------------------------------------------------- json schema

var json = {
  setup: function (e) {
    var c = e.config;
    e.brightnessScale = num(c.brightness_scale, 255);
    e.whiteScale = num(c.white_scale, 255);
    e.kelvin = c.color_temp_kelvin === true;
    var modes;
    if (Array.isArray(c.supported_color_modes) && c.supported_color_modes.length > 0) {
      modes = c.supported_color_modes.filter(function (mode) {
        return COLOR_MODES.indexOf(mode) >= 0;
      });
    } else {
      modes = [c.brightness === true ? 'brightness' : 'onoff'];
    }
    if (modes.length === 0) modes = ['onoff'];
    e.modes = modes;
    var features = 0;
    if (c.effect === true) features |= FEATURE.EFFECT;
    if (c.flash !== false) features |= FEATURE.FLASH;
    if (c.transition !== false) features |= FEATURE.TRANSITION;
    var attributes = {
      supported_color_modes: modes,
      color_mode: modes.length === 1 ? modes[0] : null,
      supported_features: features,
    };
    if (c.effect === true && Array.isArray(c.effect_list)) attributes.effect_list = c.effect_list.map(String);
    if (modes.indexOf('color_temp') >= 0) {
      var range = kelvinRange(c);
      attributes.min_color_temp_kelvin = range.min;
      attributes.max_color_temp_kelvin = range.max;
    }
    return { attributes: attributes };
  },
  subscribe: function (e) {
    e.watch('state_topic', function (payload) {
      var values;
      try {
        values = JSON.parse(payload);
      } catch (error) {
        return;
      }
      if (!util.isObject(values)) return;
      var change = { attributes: {} };
      if (values.state === 'ON') change.state = 'on';
      else if (values.state === 'OFF') change.state = 'off';
      else if (values.state === null) change.state = null;
      if (typeof values.color_mode === 'string') json.color(e, values, change.attributes);
      if (brightnessSupported(e.modes) && values.brightness) {
        var n = Number(values.brightness);
        if (!isNaN(n)) change.attributes.brightness = Math.round(util.clamp((n * 255) / e.brightnessScale, 0, 255));
      }
      if (e.config.effect === true && util.own(values, 'effect')) change.attributes.effect = values.effect;
      e.set(change);
    });
  },
  color: function (e, values, attributes) {
    var mode = values.color_mode;
    if (e.modes.indexOf(mode) < 0) return;
    var color = util.isObject(values.color) ? values.color : {};
    function all(keys) {
      var out = [];
      for (var i = 0; i < keys.length; i++) {
        var n = Number(color[keys[i]]);
        if (color[keys[i]] === undefined || color[keys[i]] === null || isNaN(n)) return null;
        out.push(n);
      }
      return out;
    }
    var value = null;
    if (mode === 'color_temp') {
      var t = Number(values.color_temp);
      if (!t) return;
      attributes.color_temp_kelvin = e.kelvin ? Math.round(t) : util.miredToKelvin(t);
    } else if (mode === 'hs') {
      value = all(['h', 's']);
      if (!value) return;
      attributes.hs_color = value;
    } else if (mode === 'rgb') {
      value = all(['r', 'g', 'b']);
      if (!value) return;
      attributes.rgb_color = value;
    } else if (mode === 'rgbw') {
      value = all(['r', 'g', 'b', 'w']);
      if (!value) return;
      attributes.rgbw_color = value;
    } else if (mode === 'rgbww') {
      value = all(['r', 'g', 'b', 'c', 'w']);
      if (!value) return;
      attributes.rgbww_color = value;
    } else if (mode === 'xy') {
      value = all(['x', 'y']);
      if (!value) return;
      attributes.xy_color = value;
    }
    attributes.color_mode = mode;
  },
  flashAndTransition: function (e, data, message) {
    if (data.transition !== undefined && e.config.transition !== false) message.transition = data.transition;
    if (data.flash !== undefined && e.config.flash !== false) {
      message.flash = data.flash === 'long' ? num(e.config.flash_time_long, 10) : num(e.config.flash_time_short, 2);
    }
  },
  turnOn: function (e, data) {
    var modes = e.modes;
    var message = { state: 'ON' };
    var guess = { attributes: {} };
    var wantsColor = data.hs_color || data.rgb_color || data.xy_color;
    if (wantsColor && modes.indexOf('hs') >= 0) {
      var hs = colorFor(data, 'hs');
      message.color = { h: hs[0], s: hs[1] };
      guess.attributes.hs_color = hs;
      guess.attributes.color_mode = 'hs';
    } else if (wantsColor && modes.indexOf('rgb') >= 0) {
      var rgb = colorFor(data, 'rgb');
      message.color = { r: rgb[0], g: rgb[1], b: rgb[2] };
      guess.attributes.rgb_color = rgb;
      guess.attributes.color_mode = 'rgb';
    } else if (wantsColor && modes.indexOf('xy') >= 0) {
      var xy = colorFor(data, 'xy');
      message.color = { x: xy[0], y: xy[1] };
      guess.attributes.xy_color = xy;
      guess.attributes.color_mode = 'xy';
    }
    if (data.rgbw_color && modes.indexOf('rgbw') >= 0) {
      var w4 = data.rgbw_color;
      message.color = { r: w4[0], g: w4[1], b: w4[2], w: w4[3] };
      guess.attributes.rgbw_color = w4;
      guess.attributes.color_mode = 'rgbw';
    }
    if (data.rgbww_color && modes.indexOf('rgbww') >= 0) {
      var w5 = data.rgbww_color;
      message.color = { r: w5[0], g: w5[1], b: w5[2], c: w5[3], w: w5[4] };
      guess.attributes.rgbww_color = w5;
      guess.attributes.color_mode = 'rgbww';
    }
    json.flashAndTransition(e, data, message);
    var brightness = brightnessOf(data);
    if (brightness !== undefined && brightnessSupported(modes)) {
      message.brightness = Math.max(1, Math.round((brightness * e.brightnessScale) / 255));
      guess.attributes.brightness = brightness;
    }
    if (data.color_temp_kelvin !== undefined) {
      message.color_temp = e.kelvin ? data.color_temp_kelvin : util.kelvinToMired(data.color_temp_kelvin);
      guess.attributes.color_temp_kelvin = data.color_temp_kelvin;
      guess.attributes.color_mode = 'color_temp';
    }
    if (data.effect !== undefined) {
      message.effect = data.effect;
      guess.attributes.effect = data.effect;
    }
    if (data.white !== undefined && modes.indexOf('white') >= 0) {
      message.white = Math.max(1, Math.min(e.whiteScale, Math.round((data.white / 255) * e.whiteScale)));
      guess.attributes.brightness = data.white;
      guess.attributes.color_mode = 'white';
    }
    return e.publish('command_topic', JSON.stringify(message)).then(function () {
      if (!e.optimistic()) return;
      guess.state = 'on';
      e.set(guess);
    });
  },
  turnOff: function (e, data) {
    var message = { state: 'OFF' };
    json.flashAndTransition(e, data, message);
    return e.publish('command_topic', JSON.stringify(message)).then(function () {
      if (e.optimistic()) e.set({ state: 'off' });
    });
  },
};

function schemaOf(e) {
  return e.config.schema === 'json' ? json : basic;
}

var platform = {
  setup: function (e) {
    if (!has(e, 'command_topic')) throw MqttError('bad_request', 'a light needs a command_topic');
    return schemaOf(e).setup(e);
  },
  subscribe: function (e) {
    schemaOf(e).subscribe(e);
  },
  call: function (e, service, data, before) {
    var schema = schemaOf(e);
    var on = service === 'turn_on' || (service === 'toggle' && !(before && before.state === 'on'));
    if (on && (data.brightness === 0 || data.brightness_pct === 0)) on = false;
    return on ? schema.turnOn(e, data, before) : schema.turnOff(e, data);
  },
};

module.exports = {
  platform: platform,
  hsToRgb: hsToRgb,
  rgbToHs: rgbToHs,
  rgbToXy: rgbToXy,
  xyToHs: xyToHs,
};
