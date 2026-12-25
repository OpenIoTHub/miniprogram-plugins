// The Govee LAN API: JSON messages `{"msg":{"cmd":…,"data":…}}` over UDP.
// A scan goes to the multicast group 239.255.255.250 port 4001, commands to
// port 4003 of a device, and every answer to port 4002 of the asker.

'use strict';

var bytes = require('../../bytes/bytes.js');

var MULTICAST = '239.255.255.250';
var SCAN_PORT = 4001;
var REPLY_PORT = 4002;
var COMMAND_PORT = 4003;
var KELVIN = { min: 2000, max: 9000 };

function encode(cmd, data) {
  return bytes.fromText(JSON.stringify({ msg: { cmd: cmd, data: data || {} } }));
}

/** `{ cmd, data }` of an answer, or null when it is not one. */
function decode(data) {
  var message;
  try {
    message = JSON.parse(bytes.toText(data));
  } catch (error) {
    return null;
  }
  if (!message || typeof message !== 'object' || !message.msg || typeof message.msg.cmd !== 'string') return null;
  return { cmd: message.msg.cmd, data: message.msg.data && typeof message.msg.data === 'object' ? message.msg.data : {} };
}

function scan() {
  return encode('scan', { account_topic: 'reserve' });
}

function status() {
  return encode('devStatus', {});
}

function turn(on) {
  return encode('turn', { value: on ? 1 : 0 });
}

/** `percent` 1..100. */
function brightness(percent) {
  return encode('brightness', { value: Math.max(1, Math.min(100, Math.round(percent))) });
}

function color(rgb) {
  return encode('colorwc', { color: { r: rgb[0], g: rgb[1], b: rgb[2] }, colorTemInKelvin: 0 });
}

function temperature(kelvin) {
  var value = Math.max(KELVIN.min, Math.min(KELVIN.max, Math.round(kelvin)));
  return encode('colorwc', { color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: value });
}

/** `{ host, id, sku, firmware }` of a scan answer, or undefined. */
function parseScan(message) {
  if (!message || message.cmd !== 'scan' || typeof message.data.ip !== 'string') return undefined;
  var data = message.data;
  return {
    host: data.ip,
    id: typeof data.device === 'string' ? data.device : '',
    sku: typeof data.sku === 'string' ? data.sku : '',
    firmware: typeof data.wifiVersionSoft === 'string' ? data.wifiVersionSoft : '',
  };
}

/** Device id `1F:80:C5:32:32:36:72:4E` (or a host) as an entity id part. */
function slug(value) {
  return String(value).toLowerCase().replace(/[^0-9a-z]/g, '');
}

function hsToRgb(hue, saturation) {
  var h = (((hue % 360) + 360) % 360) / 60;
  var s = Math.max(0, Math.min(100, saturation)) / 100;
  var c = s;
  var x = c * (1 - Math.abs((h % 2) - 1));
  var m = 1 - c;
  var rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return rgb.map(function (value) {
    return Math.round((value + m) * 255);
  });
}

/** The state of a devStatus answer: `{ on, brightness (0..100), rgb, kelvin }`. */
function parseStatus(message) {
  if (!message || message.cmd !== 'devStatus') return undefined;
  var data = message.data;
  var rgb = data.color && typeof data.color === 'object' ? [data.color.r | 0, data.color.g | 0, data.color.b | 0] : null;
  return {
    on: data.onOff === 1 || data.onOff === true,
    brightness: typeof data.brightness === 'number' ? data.brightness : null,
    rgb: rgb,
    kelvin: typeof data.colorTemInKelvin === 'number' ? data.colorTemInKelvin : 0,
  };
}

/** Light attributes of a state, as Home Assistant reports them. */
function attributesOf(state) {
  var attributes = { color_mode: null, brightness: null, rgb_color: null, color_temp_kelvin: null };
  if (!state || !state.on) return attributes;
  if (typeof state.brightness === 'number') attributes.brightness = Math.floor((state.brightness / 100) * 255);
  if (state.kelvin > 0) {
    attributes.color_mode = 'color_temp';
    attributes.color_temp_kelvin = state.kelvin;
  } else {
    attributes.color_mode = 'rgb';
    attributes.rgb_color = state.rgb;
  }
  return attributes;
}

/**
 * The messages of a turn_on, in the order Home Assistant sends them, and the
 * state the light has afterwards: `{ messages, state }`.
 */
function turnOnOf(data, current) {
  var state = {
    on: true,
    brightness: current && typeof current.brightness === 'number' ? current.brightness : 100,
    rgb: current ? current.rgb : null,
    kelvin: current ? current.kelvin : 0,
  };
  var messages = [];
  if (!current || !current.on) messages.push(turn(true));
  if (typeof data.brightness === 'number') {
    var percent = Math.max(1, Math.round((data.brightness / 255) * 100));
    messages.push(brightness(percent));
    state.brightness = percent;
  } else if (typeof data.brightness_pct === 'number') {
    var pct = Math.max(1, Math.min(100, Math.round(data.brightness_pct)));
    messages.push(brightness(pct));
    state.brightness = pct;
  }
  var rgb = null;
  if (Array.isArray(data.rgb_color)) rgb = data.rgb_color;
  else if (Array.isArray(data.hs_color)) rgb = hsToRgb(data.hs_color[0], data.hs_color[1]);
  if (rgb) {
    messages.push(color(rgb));
    state.rgb = rgb;
    state.kelvin = 0;
  } else if (typeof data.color_temp_kelvin === 'number') {
    var kelvin = Math.max(KELVIN.min, Math.min(KELVIN.max, Math.round(data.color_temp_kelvin)));
    messages.push(temperature(kelvin));
    state.kelvin = kelvin;
  }
  if (messages.length === 0) messages.push(turn(true));
  return { messages: messages, state: state };
}

module.exports = {
  MULTICAST: MULTICAST,
  SCAN_PORT: SCAN_PORT,
  REPLY_PORT: REPLY_PORT,
  COMMAND_PORT: COMMAND_PORT,
  KELVIN: KELVIN,
  encode: encode,
  decode: decode,
  scan: scan,
  status: status,
  turn: turn,
  brightness: brightness,
  color: color,
  temperature: temperature,
  parseScan: parseScan,
  parseStatus: parseStatus,
  slug: slug,
  hsToRgb: hsToRgb,
  attributesOf: attributesOf,
  turnOnOf: turnOnOf,
};
