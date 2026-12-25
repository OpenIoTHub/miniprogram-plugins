// The Magic Home (LEDENET) local protocol. Discovery: the text
// "HF-A11ASSISTHREAD" to UDP port 48899, answered with "ip,MAC,model".
// Control: binary commands on TCP port 5577, each followed by the low byte
// of the sum of its bytes. Written after flux_led 1.2.0 (protocol.py,
// models_db.py, pattern.py, scanner.py); no code of it is copied.

'use strict';

var bytes = require('../../bytes/bytes.js');

var PORT = 5577;
var DISCOVERY_PORT = 48899;
var PROBE = 'HF-A11ASSISTHREAD';

var POWER_ON = 0x23;
var POWER_OFF = 0x24;
var STATE_LENGTH = 14;

/** Write modes of the levels command: which channels it sets. */
var WRITE = { ALL: 0x00, COLORS: 0xf0, WHITES: 0x0f };

/** Built-in patterns, with the names flux_led gives them. */
var EFFECTS = {
  colorloop: 0x25,
  red_fade: 0x26,
  green_fade: 0x27,
  blue_fade: 0x28,
  yellow_fade: 0x29,
  cyan_fade: 0x2a,
  purple_fade: 0x2b,
  white_fade: 0x2c,
  rg_cross_fade: 0x2d,
  rb_cross_fade: 0x2e,
  gb_cross_fade: 0x2f,
  colorstrobe: 0x30,
  red_strobe: 0x31,
  green_strobe: 0x32,
  blue_strobe: 0x33,
  yellow_strobe: 0x34,
  cyan_strobe: 0x35,
  purple_strobe: 0x36,
  white_strobe: 0x37,
  colorjump: 0x38,
};

/**
 * The models this library knows (byte 1 of the state answer): `name`,
 * `modes` (Home Assistant colour modes), `bytes` (8 or 9: the levels command
 * without or with a cool white channel), `socket` for plugs and switches.
 */
var MODELS = {
  0x03: { name: 'Smart Switch', modes: ['onoff'], socket: true },
  0x04: { name: 'UFO Controller RGBW', modes: ['rgbw'], bytes: 8 },
  0x06: { name: 'Controller RGBW', modes: ['rgbw'], bytes: 8 },
  0x07: { name: 'Controller RGBCW', modes: ['rgbww'], bytes: 9 },
  0x08: { name: 'Controller RGB with MIC', modes: ['rgb'], bytes: 8 },
  0x0e: { name: 'Floor Lamp RGBCW', modes: ['rgbww'], bytes: 9 },
  0x21: { name: 'Bulb Dimmable', modes: ['brightness'], bytes: 8 },
  0x25: { name: 'Controller RGB/WW/CW', modes: ['rgbww'], bytes: 9 },
  0x33: { name: 'Controller RGB', modes: ['rgb'], bytes: 8 },
  0x35: { name: 'Bulb RGBCW', modes: ['rgb', 'color_temp'], bytes: 9 },
  0x41: { name: 'Controller Dimmable', modes: ['brightness'], bytes: 8 },
  0x44: { name: 'Bulb RGBW', modes: ['rgb', 'white'], bytes: 8 },
  0x52: { name: 'Bulb CCT', modes: ['color_temp'], bytes: 9 },
  0x62: { name: 'Controller CCT', modes: ['color_temp'], bytes: 9 },
  0x93: { name: 'Smart Switch 1 Channel', modes: ['onoff'], socket: true },
  0x97: { name: 'Smart Socket', modes: ['onoff'], socket: true },
};

/** Colour temperature range of the white channels (flux_led's defaults). */
var KELVIN = { min: 2700, max: 6500 };

function checksum(list) {
  var sum = 0;
  for (var i = 0; i < list.length; i++) sum = (sum + list[i]) & 0xff;
  return sum;
}

/** A command: the bytes and their checksum. */
function frame(list) {
  var out = new Uint8Array(list.length + 1);
  out.set(list, 0);
  out[list.length] = checksum(list);
  return out;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, Math.round(value)));
}

function modelOf(number) {
  var known = MODELS[number];
  if (known) return { number: number, name: known.name, modes: known.modes, bytes: known.bytes || 8, socket: known.socket === true };
  return { number: number, name: 'Model 0x' + (number < 16 ? '0' : '') + number.toString(16), modes: ['rgbw'], bytes: 8, socket: false };
}

/** The state request (81 8a 8b). */
function query() {
  return frame([0x81, 0x8a, 0x8b]);
}

function power(on) {
  return frame([0x71, on ? POWER_ON : POWER_OFF, 0x0f]);
}

/** The levels command (31 …) of a model: red, green, blue, warm white, cool white, write mode. */
function levels(model, r, g, b, warm, cool, mode) {
  var write = mode === undefined ? WRITE.ALL : mode;
  if (model.bytes === 9) return frame([0x31, clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp(warm, 0, 255), clamp(cool, 0, 255), write, 0x0f]);
  return frame([0x31, clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp(warm, 0, 255), write, 0x0f]);
}

/** Effect speed 0–100 % as the delay byte of the pattern command (1 fastest, 31 slowest). */
function delayOf(speed) {
  return clamp(1 + ((100 - clamp(speed, 0, 100)) * 30) / 100, 1, 31);
}

function speedOf(delay) {
  return clamp(((31 - clamp(delay, 1, 31)) * 100) / 30, 0, 100);
}

/** The pattern command (61 pattern delay 0f). */
function pattern(name, speed) {
  var code = EFFECTS[name];
  if (code === undefined) return null;
  return frame([0x61, code, delayOf(speed === undefined ? 50 : speed), 0x0f]);
}

/**
 * Measures the first message of the stream for net.framing.custom: the
 * 14-byte state, a 4-byte acknowledgement, or one stray byte to drop.
 */
function measure(buffer) {
  if (buffer.length === 0) return -1;
  if (buffer[0] === 0x81) return buffer.length >= STATE_LENGTH ? STATE_LENGTH : -1;
  if (buffer[0] === 0xf0 || buffer[0] === 0x0f) return buffer.length >= 4 ? 4 : -1;
  return 1;
}

/**
 * A state answer: `{ model, on, pattern, effect, speed, red, green, blue,
 * warm, cool, version }`, or null when it is not one or the checksum is wrong.
 */
function parseState(message) {
  if (!message || message.length < STATE_LENGTH || message[0] !== 0x81) return null;
  if (checksum(message.subarray(0, STATE_LENGTH - 1)) !== message[STATE_LENGTH - 1]) return null;
  var effect = null;
  var keys = Object.keys(EFFECTS);
  for (var i = 0; i < keys.length; i++) if (EFFECTS[keys[i]] === message[3]) effect = keys[i];
  return {
    model: message[1],
    on: message[2] === POWER_ON,
    pattern: message[3],
    effect: effect,
    speed: speedOf(message[5]),
    red: message[6],
    green: message[7],
    blue: message[8],
    warm: message[9],
    version: message[10],
    cool: message[11],
  };
}

/** A discovery answer "ip,MAC,model" as `{ host, mac, model }`, or null. */
function parseDiscovery(data) {
  var text = typeof data === 'string' ? data : bytes.toText(data);
  if (text === null) return null;
  var parts = text.trim().split(',');
  if (parts.length < 3 || !/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(parts[0]) || !/^[0-9A-Fa-f]{12}$/.test(parts[1])) return null;
  return { host: parts[0], mac: parts[1].toLowerCase(), model: parts.slice(2).join(',') };
}

function hsToRgb(hue, saturation) {
  var h = (((hue % 360) + 360) % 360) / 60;
  var s = Math.max(0, Math.min(100, saturation)) / 100;
  var x = s * (1 - Math.abs((h % 2) - 1));
  var m = 1 - s;
  var rgb = h < 1 ? [s, x, 0] : h < 2 ? [x, s, 0] : h < 3 ? [0, s, x] : h < 4 ? [0, x, s] : h < 5 ? [x, 0, s] : [s, 0, x];
  return rgb.map(function (part) {
    return Math.round((part + m) * 255);
  });
}

function rgbToHs(rgb) {
  var r = rgb[0] / 255;
  var g = rgb[1] / 255;
  var b = rgb[2] / 255;
  var max = Math.max(r, g, b);
  var delta = max - Math.min(r, g, b);
  var hue = 0;
  if (delta > 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
  }
  if (hue < 0) hue += 360;
  return [Math.round(hue), max === 0 ? 0 : Math.round((delta / max) * 100)];
}

/** A colour scaled so its largest channel is `brightness` (0–255). */
function scale(rgb, brightness) {
  var max = Math.max(rgb[0], rgb[1], rgb[2]);
  if (max === 0) return [brightness, brightness, brightness];
  return rgb.map(function (part) {
    return Math.round((part * brightness) / max);
  });
}

/** Warm and cool white levels of a colour temperature at a brightness. */
function whites(kelvin, brightness) {
  var ratio = (clamp(kelvin, KELVIN.min, KELVIN.max) - KELVIN.min) / (KELVIN.max - KELVIN.min);
  return { warm: Math.round(brightness * (1 - ratio)), cool: Math.round(brightness * ratio) };
}

/**
 * The colour mode and attributes of a state for a model, after flux_led's
 * colour mode and brightness: colour channels when any of them is on,
 * otherwise the whites.
 */
function attributesOf(state, model) {
  var modes = model.modes;
  var rgb = [state.red, state.green, state.blue];
  var colorOn = rgb[0] + rgb[1] + rgb[2] > 0;
  var attributes = { effect: state.effect };
  var hasColor = modes.indexOf('rgb') >= 0 || modes.indexOf('rgbw') >= 0 || modes.indexOf('rgbww') >= 0;
  if (modes.length === 1 && modes[0] === 'brightness') {
    attributes.color_mode = 'brightness';
    attributes.brightness = state.warm;
  } else if (modes.length === 1 && modes[0] === 'color_temp') {
    attributes.color_mode = 'color_temp';
    attributes.brightness = Math.min(255, state.warm + state.cool);
    attributes.color_temp_kelvin = kelvinOf(state);
  } else if (modes.indexOf('rgbww') >= 0) {
    attributes.color_mode = 'rgbww';
    attributes.rgbww_color = rgb.concat([state.cool, state.warm]);
    attributes.brightness = Math.max(rgb[0], rgb[1], rgb[2], state.cool, state.warm);
    attributes.hs_color = rgbToHs(rgb);
  } else if (modes.indexOf('rgbw') >= 0) {
    attributes.color_mode = 'rgbw';
    attributes.rgbw_color = rgb.concat([state.warm]);
    attributes.brightness = Math.max(rgb[0], rgb[1], rgb[2], state.warm);
    attributes.hs_color = rgbToHs(rgb);
  } else if (hasColor && (colorOn || state.warm + state.cool === 0)) {
    attributes.color_mode = 'rgb';
    attributes.rgb_color = rgb;
    attributes.hs_color = rgbToHs(rgb);
    attributes.brightness = Math.max(rgb[0], rgb[1], rgb[2]);
  } else if (modes.indexOf('white') >= 0) {
    attributes.color_mode = 'white';
    attributes.brightness = state.warm;
  } else if (modes.indexOf('color_temp') >= 0) {
    attributes.color_mode = 'color_temp';
    attributes.brightness = Math.min(255, state.warm + state.cool);
    attributes.color_temp_kelvin = kelvinOf(state);
  } else {
    attributes.color_mode = modes[0];
  }
  if (state.effect !== null && hasColor) attributes.color_mode = modes.indexOf('rgbww') >= 0 ? 'rgbww' : modes.indexOf('rgbw') >= 0 ? 'rgbw' : 'rgb';
  return attributes;
}

function kelvinOf(state) {
  var total = state.warm + state.cool;
  if (total === 0) return KELVIN.min;
  return Math.round(KELVIN.min + (state.cool / total) * (KELVIN.max - KELVIN.min));
}

/**
 * The commands for a light's turn_on (`data` checked by the entity store),
 * given the model and the current state, after Home Assistant's flux_led
 * light: an effect, a colour temperature, a colour, white, or the brightness
 * of the current mode. The power command comes first when the light is off.
 */
function commandsOf(data, model, state) {
  var out = [];
  if (!state || !state.on) out.push(power(true));
  var current = state ? attributesOf(state, model) : { color_mode: model.modes[0], brightness: 255 };
  var brightness =
    data.brightness !== undefined
      ? data.brightness
      : data.brightness_pct !== undefined
      ? Math.round((data.brightness_pct * 255) / 100)
      : typeof current.brightness === 'number' && current.brightness > 0
      ? current.brightness
      : 255;
  brightness = clamp(Math.max(1, brightness), 1, 255);
  var rgb = state ? [state.red, state.green, state.blue] : [255, 255, 255];
  if (data.effect !== undefined) {
    var command = pattern(data.effect, state ? state.speed : 50);
    if (command) out.push(command);
    return out;
  }
  if (data.color_temp_kelvin !== undefined && model.modes.indexOf('color_temp') >= 0) {
    var level = whites(data.color_temp_kelvin, brightness);
    out.push(levels(model, 0, 0, 0, level.warm, level.cool, model.modes.length > 1 ? WRITE.WHITES : WRITE.ALL));
    return out;
  }
  var hasBrightness = data.brightness !== undefined || data.brightness_pct !== undefined;
  if (data.rgbww_color) {
    var rgbww = hasBrightness ? scaleAll(data.rgbww_color, brightness) : data.rgbww_color;
    out.push(levels(model, rgbww[0], rgbww[1], rgbww[2], rgbww[4], rgbww[3], WRITE.ALL));
    return out;
  }
  if (data.rgbw_color) {
    var rgbw = hasBrightness ? scaleAll(data.rgbw_color, brightness) : data.rgbw_color;
    out.push(levels(model, rgbw[0], rgbw[1], rgbw[2], rgbw[3], 0, WRITE.ALL));
    return out;
  }
  var color = data.rgb_color ? data.rgb_color : data.hs_color ? hsToRgb(data.hs_color[0], data.hs_color[1]) : null;
  if (color) {
    var scaled = scale(color, brightness);
    out.push(levels(model, scaled[0], scaled[1], scaled[2], 0, 0, model.modes.length > 1 ? WRITE.COLORS : WRITE.ALL));
    return out;
  }
  if (data.white !== undefined) {
    out.push(levels(model, 0, 0, 0, data.white, 0, WRITE.WHITES));
    return out;
  }
  if (data.brightness === undefined && data.brightness_pct === undefined) return out;
  var mode = current.color_mode;
  if (mode === 'brightness' || mode === 'white') {
    out.push(levels(model, 0, 0, 0, brightness, 0, mode === 'white' ? WRITE.WHITES : WRITE.ALL));
  } else if (mode === 'color_temp') {
    var white = whites(current.color_temp_kelvin || KELVIN.min, brightness);
    out.push(levels(model, 0, 0, 0, white.warm, white.cool, model.modes.length > 1 ? WRITE.WHITES : WRITE.ALL));
  } else if (mode === 'rgbww') {
    var all = scaleAll(current.rgbww_color, brightness);
    out.push(levels(model, all[0], all[1], all[2], all[4], all[3], WRITE.ALL));
  } else if (mode === 'rgbw') {
    var four = scaleAll(current.rgbw_color, brightness);
    out.push(levels(model, four[0], four[1], four[2], four[3], 0, WRITE.ALL));
  } else {
    var three = scale(rgb, brightness);
    out.push(levels(model, three[0], three[1], three[2], 0, 0, model.modes.length > 1 ? WRITE.COLORS : WRITE.ALL));
  }
  return out;
}

/** Every channel scaled so the largest is `brightness`. */
function scaleAll(list, brightness) {
  var max = Math.max.apply(null, list);
  if (max === 0) return list.map(function () {
    return brightness;
  });
  return list.map(function (part) {
    return Math.round((part * brightness) / max);
  });
}

module.exports = {
  PORT: PORT,
  DISCOVERY_PORT: DISCOVERY_PORT,
  PROBE: PROBE,
  EFFECTS: EFFECTS,
  MODELS: MODELS,
  KELVIN: KELVIN,
  WRITE: WRITE,
  checksum: checksum,
  frame: frame,
  modelOf: modelOf,
  query: query,
  power: power,
  levels: levels,
  pattern: pattern,
  delayOf: delayOf,
  speedOf: speedOf,
  measure: measure,
  parseState: parseState,
  parseDiscovery: parseDiscovery,
  attributesOf: attributesOf,
  commandsOf: commandsOf,
  probe: function () {
    return bytes.fromText(PROBE);
  },
};
