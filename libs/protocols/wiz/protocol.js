// The WiZ local protocol: one JSON object per UDP datagram on port 38899,
// {"method", "params"} to the device and {"method", "env", "result"} or
// {"method", "error"} back. Written after pywizlight 0.6.7 (bulb.py,
// bulblibrary.py, scenes.py, discovery.py); no code of it is copied.

'use strict';

var bytes = require('../../bytes/bytes.js');

var PORT = 38899;

/** Devices push pilot changes here, not back to the port that asked. */
var PUSH_PORT = 38900;

/** The broadcast pywizlight sends to find devices; they answer with their MAC. */
var REGISTRATION = '{"method":"registration","params":{"phoneMac":"AAAAAAAAAAAA","register":false,"phoneIp":"1.2.3.4","id":"1"}}';

/** Scene ids and names, as the WiZ app and Home Assistant show them. */
var SCENES = {
  1: 'Ocean',
  2: 'Romance',
  3: 'Sunset',
  4: 'Party',
  5: 'Fireplace',
  6: 'Cozy',
  7: 'Forest',
  8: 'Pastel Colors',
  9: 'Wake up',
  10: 'Bedtime',
  11: 'Warm White',
  12: 'Daylight',
  13: 'Cool white',
  14: 'Night light',
  15: 'Focus',
  16: 'Relax',
  17: 'True colors',
  18: 'TV time',
  19: 'Plantgrowth',
  20: 'Spring',
  21: 'Summer',
  22: 'Fall',
  23: 'Deepdive',
  24: 'Jungle',
  25: 'Mojito',
  26: 'Club',
  27: 'Christmas',
  28: 'Halloween',
  29: 'Candlelight',
  30: 'Golden white',
  31: 'Pulse',
  32: 'Steampunk',
  33: 'Diwali',
  34: 'White',
  35: 'Alarm',
  36: 'Snowy sky',
  1000: 'Rhythm',
};

/** The scenes of tunable white and of dimmable white bulbs. */
var TW_SCENES = [6, 9, 10, 11, 12, 13, 14, 15, 16, 18, 29, 30, 31, 32];
var DW_SCENES = [9, 10, 13, 14, 29, 30, 31, 32];

var CLASSES = {
  RGB: { color: true, colorTemp: true, effect: true, brightness: true },
  TW: { color: false, colorTemp: true, effect: true, brightness: true },
  DW: { color: false, colorTemp: false, effect: true, brightness: true },
  SOCKET: { color: false, colorTemp: false, effect: false, brightness: false },
};

function encode(method, params) {
  return bytes.fromText(JSON.stringify({ method: method, params: params || {} }));
}

/** The message of a datagram, or null when it is not a WiZ message. */
function decode(data) {
  var text = bytes.toText(data);
  if (text === null) return null;
  try {
    var message = JSON.parse(text);
    return message && typeof message === 'object' && typeof message.method === 'string' ? message : null;
  } catch (error) {
    return null;
  }
}

/** The MAC of a registration answer (lower-case hex without separators), or null. */
function registrationMac(message) {
  if (!message || message.method !== 'registration' || !message.result) return null;
  var mac = message.result.mac;
  return typeof mac === 'string' && /^[0-9a-fA-F]{12}$/.test(mac) ? mac.toLowerCase() : null;
}

function range(list) {
  if (!Array.isArray(list) || list.length < 2) return null;
  var low = Number(list[0]);
  var high = Number(list[list.length - 1]);
  if (!(low > 1000) || !(high >= low)) return null;
  return { min: low, max: high };
}

/**
 * The bulb type of a device from getSystemConfig (`system`) and, when they
 * answered, getModelConfig (`model`) and getUserConfig (`user`) results:
 * `{ name, kind ('RGB', 'TW', 'DW', 'SOCKET'), features, kelvin: { min, max },
 * whiteChannels, firmware }`.
 */
function bulbType(system, model, user) {
  var name = system && typeof system.moduleName === 'string' ? system.moduleName : '';
  var parts = name.toUpperCase().split('_');
  var identifier = parts.length > 1 ? parts[1] : parts[0];
  var kind;
  if (name.toUpperCase().indexOf('SOCKET') >= 0) kind = 'SOCKET';
  else if (identifier.indexOf('RGB') >= 0) kind = 'RGB';
  else if (identifier.indexOf('TW') >= 0) kind = 'TW';
  else kind = 'DW';
  var kelvin =
    (model && range(model.cctRange)) ||
    (user && (range(user.extRange) || range(user.whiteRange))) ||
    (kind === 'RGB' ? { min: 2200, max: 6500 } : { min: 2700, max: 6500 });
  var whiteChannels = 2;
  if (model && typeof model.nowc === 'number') whiteChannels = model.nowc;
  else if (system && Array.isArray(system.drvConf) && typeof system.drvConf[1] === 'number') whiteChannels = system.drvConf[1];
  return {
    name: name,
    kind: kind,
    features: CLASSES[kind],
    kelvin: kelvin,
    whiteChannels: whiteChannels === 1 ? 1 : 2,
    firmware: system && typeof system.fwVersion === 'string' ? system.fwVersion : null,
    mac: system && typeof system.mac === 'string' ? system.mac.toLowerCase() : null,
  };
}

/** The scene names a bulb type offers. */
function scenesOf(type) {
  var ids;
  if (type.kind === 'RGB') {
    ids = Object.keys(SCENES).map(Number);
  } else if (type.kind === 'TW') {
    ids = TW_SCENES;
  } else if (type.kind === 'DW') {
    ids = DW_SCENES;
  } else {
    ids = [];
  }
  return ids.map(function (id) {
    return SCENES[id];
  });
}

function sceneId(name) {
  var keys = Object.keys(SCENES);
  for (var i = 0; i < keys.length; i++) {
    if (SCENES[keys[i]] === name) return Number(keys[i]);
  }
  return null;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

/** Home Assistant's brightness (0–255) as WiZ dimming (10–100 %). */
function dimmingOf(brightness) {
  return clamp(Math.round((brightness * 100) / 255), 10, 100);
}

/** [r, g, b] of a hue (0–360) and saturation (0–100) at full value. */
function hsToRgb(hue, saturation) {
  var h = (((hue % 360) + 360) % 360) / 60;
  var s = clamp(saturation, 0, 100) / 100;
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
  var min = Math.min(r, g, b);
  var delta = max - min;
  var hue = 0;
  if (delta > 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
  }
  if (hue < 0) hue += 360;
  return [Math.round(hue), max === 0 ? 0 : Math.round((delta / max) * 100)];
}

/**
 * The params of setPilot for a light's turn_on call (`data` as Home
 * Assistant's light.turn_on, checked by the entity store) on a bulb `type`.
 * Like Home Assistant's WiZ light: one of rgbww, rgbw, colour temperature,
 * scene, with the brightness.
 */
function pilotOf(data, type) {
  var params = { state: true };
  if (data.brightness !== undefined) params.dimming = dimmingOf(data.brightness);
  else if (data.brightness_pct !== undefined) params.dimming = clamp(Math.round(data.brightness_pct), 10, 100);
  var rgb = null;
  var white = [0, 0];
  if (data.rgbww_color) {
    rgb = data.rgbww_color.slice(0, 3);
    white = [data.rgbww_color[3], data.rgbww_color[4]];
  } else if (data.rgbw_color) {
    rgb = data.rgbw_color.slice(0, 3);
    white = [0, data.rgbw_color[3]];
  } else if (data.rgb_color) {
    rgb = data.rgb_color.slice(0, 3);
  } else if (data.hs_color) {
    rgb = hsToRgb(data.hs_color[0], data.hs_color[1]);
  }
  if (rgb && type.features.color) {
    params.r = clamp(Math.round(rgb[0]), 0, 255);
    params.g = clamp(Math.round(rgb[1]), 0, 255);
    params.b = clamp(Math.round(rgb[2]), 0, 255);
    params.c = clamp(Math.round(white[0]), 0, 255);
    params.w = clamp(Math.round(white[1]), 0, 255);
  } else if (data.color_temp_kelvin !== undefined && type.features.colorTemp) {
    params.temp = clamp(Math.round(data.color_temp_kelvin), type.kelvin.min, type.kelvin.max);
  } else if (data.effect !== undefined) {
    var id = sceneId(data.effect);
    // Rhythm follows the WiZ app's music; Home Assistant only turns the bulb on.
    if (id !== null && id !== 1000) params.sceneId = id;
  }
  return params;
}

/**
 * The attributes of a light entity from a getPilot result, after Home
 * Assistant's WiZ light: colour temperature first, then rgbww or rgbw; a
 * scene shows as the effect with the brightness colour mode.
 */
function lightAttributes(pilot, type, modes) {
  var attributes = {};
  var brightness = null;
  if (typeof pilot.dimming === 'number') {
    brightness = clamp(Math.round((pilot.dimming * 255) / 100), 0, 255);
    attributes.brightness = brightness;
  }
  var scene = typeof pilot.sceneId === 'number' && pilot.sceneId !== 0 ? SCENES[pilot.sceneId] || null : null;
  var hasRgb = typeof pilot.r === 'number' && typeof pilot.g === 'number' && typeof pilot.b === 'number';
  if (modes.indexOf('color_temp') >= 0 && typeof pilot.temp === 'number' && pilot.temp > 0) {
    attributes.color_mode = 'color_temp';
    attributes.color_temp_kelvin = pilot.temp;
  } else if (hasRgb && (modes.indexOf('rgbww') >= 0 || modes.indexOf('rgbw') >= 0)) {
    var rgb = [pilot.r, pilot.g, pilot.b];
    attributes.hs_color = rgbToHs(rgb);
    attributes.rgb_color = rgb;
    if (modes.indexOf('rgbww') >= 0) {
      attributes.color_mode = 'rgbww';
      attributes.rgbww_color = rgb.concat([pilot.c || 0, pilot.w || 0]);
    } else {
      attributes.color_mode = 'rgbw';
      attributes.rgbw_color = rgb.concat([pilot.w || 0]);
    }
  } else if (modes.length === 1) {
    attributes.color_mode = modes[0];
  } else {
    attributes.color_mode = null;
  }
  attributes.effect = scene;
  if (scene !== null) attributes.color_mode = brightness !== null ? 'brightness' : 'onoff';
  return attributes;
}

/** The colour modes of a bulb type, as Home Assistant filters them. */
function colorModesOf(type) {
  var modes = [];
  if (type.features.color) modes.push(type.whiteChannels === 1 ? 'rgbw' : 'rgbww');
  if (type.features.colorTemp) modes.push('color_temp');
  if (modes.length === 0 && type.features.brightness) modes.push('brightness');
  if (modes.length === 0) modes.push('onoff');
  return modes;
}

module.exports = {
  PORT: PORT,
  PUSH_PORT: PUSH_PORT,
  REGISTRATION: REGISTRATION,
  SCENES: SCENES,
  encode: encode,
  decode: decode,
  registration: function () {
    return bytes.fromText(REGISTRATION);
  },
  registrationMac: registrationMac,
  bulbType: bulbType,
  scenesOf: scenesOf,
  sceneId: sceneId,
  pilotOf: pilotOf,
  lightAttributes: lightAttributes,
  colorModesOf: colorModesOf,
  dimmingOf: dimmingOf,
  hsToRgb: hsToRgb,
  rgbToHs: rgbToHs,
};
