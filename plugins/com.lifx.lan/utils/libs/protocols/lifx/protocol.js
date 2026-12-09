// The LIFX LAN protocol: little-endian binary messages on UDP port 56700,
// each with a 36-byte header (frame, frame address, protocol header) and a
// payload of its type. Written after LIFX's public LAN protocol documentation
// and products.json, and the Home Assistant integration (light.py, util.py);
// lifx-async 8.0.1 was only compared, no code of it is copied.

'use strict';

var bytes = require('../../bytes/bytes.js');

var PORT = 56700;
var HEADER = 36;
var PROTOCOL = 1024;

/** Source of the discovery probe in the declaration: "OIH1". Devices answer a non-zero source by unicast. */
var PROBE_SOURCE = 0x3148494f;

var TYPES = {
  GetService: 2,
  StateService: 3,
  GetHostFirmware: 14,
  StateHostFirmware: 15,
  GetWifiInfo: 16,
  StateWifiInfo: 17,
  GetPower: 20,
  SetPower: 21,
  StatePower: 22,
  GetLabel: 23,
  StateLabel: 25,
  GetVersion: 32,
  StateVersion: 33,
  Acknowledgement: 45,
  LightGet: 101,
  LightSetColor: 102,
  LightState: 107,
  LightSetPower: 117,
  LightStatePower: 118,
};

/** Home Assistant's neutral white, used with a colour (util.py). */
var NEUTRAL_KELVIN = 3500;

/**
 * Products that are not full-colour lights (products.json): white bulbs with
 * their colour temperature range, and switches (relays, no light).
 */
var WHITE = {
  10: [2700, 6500], 11: [2700, 6500], 18: [2500, 9000], 19: [2500, 9000],
  50: [1500, 4000], 51: [2700, 2700], 60: [1500, 4000], 61: [2700, 2700],
  66: [2700, 2700], 81: [2200, 6500], 82: [2100, 2100], 85: [2000, 2000],
  87: [2700, 2700], 88: [2700, 2700], 96: [2200, 6500], 100: [2100, 2100],
  101: [2000, 2000], 113: [1500, 4000], 114: [1500, 4000], 125: [1500, 9000],
  126: [1500, 9000], 127: [2700, 2700], 128: [2700, 2700], 131: [1500, 9000],
  132: [1500, 9000], 133: [2700, 2700], 134: [2700, 2700],
};
var SWITCHES = [70, 71, 89, 115, 116];

/** What a product can do: `{ color, kelvin: { min, max }, variableKelvin, relays }`. */
function productOf(vendor, product) {
  if (vendor === 1 && SWITCHES.indexOf(product) >= 0) {
    return { color: false, kelvin: null, variableKelvin: false, relays: true };
  }
  var white = vendor === 1 ? WHITE[product] : null;
  if (white) return { color: false, kelvin: { min: white[0], max: white[1] }, variableKelvin: white[0] !== white[1], relays: false };
  // Older colour bulbs start at 2500 K; the device clamps what it cannot show.
  var min = vendor === 1 && product < 90 ? 2500 : 1500;
  return { color: true, kelvin: { min: min, max: 9000 }, variableKelvin: true, relays: false };
}

/**
 * A message: `options` are `type`, `source`, `target` (6 bytes of the serial,
 * or null for every device: tagged), `sequence`, `ack`, `res`, `payload`.
 */
function encode(options) {
  var payload = options.payload || new Uint8Array(0);
  var out = new Uint8Array(HEADER + payload.length);
  var tagged = !options.target;
  bytes.setUint16(out, 0, out.length, true);
  bytes.setUint16(out, 2, PROTOCOL | 0x1000 | (tagged ? 0x2000 : 0), true);
  bytes.setUint32(out, 4, options.source >>> 0, true);
  if (!tagged) out.set(options.target.subarray(0, 6), 8);
  out[22] = (options.res ? 1 : 0) | (options.ack ? 2 : 0);
  out[23] = (options.sequence || 0) & 0xff;
  bytes.setUint16(out, 32, options.type, true);
  out.set(payload, HEADER);
  return out;
}

/** `{ size, tagged, source, target (6 bytes), serial (hex), sequence, type, payload }`, or null. */
function decode(data) {
  if (!data || data.length < HEADER) return null;
  var size = bytes.getUint16(data, 0, true);
  var flags = bytes.getUint16(data, 2, true);
  if ((flags & 0x0fff) !== PROTOCOL || size < HEADER || size > data.length) return null;
  var target = data.slice(8, 14);
  return {
    size: size,
    tagged: (flags & 0x2000) !== 0,
    source: bytes.getUint32(data, 4, true),
    target: target,
    serial: bytes.toHex(target),
    sequence: data[23],
    type: bytes.getUint16(data, 32, true),
    payload: data.subarray(HEADER, size),
  };
}

/** The probe of the declaration: a tagged GetService. */
function probe() {
  return encode({ type: TYPES.GetService, source: PROBE_SOURCE, target: null, sequence: 0 });
}

function label(payload, offset) {
  var raw = payload.subarray(offset, offset + 32);
  var end = raw.indexOf(0);
  return bytes.decodeText(end >= 0 ? raw.subarray(0, end) : raw);
}

/** The payload of a state message by its type, or null. */
function parse(message) {
  var p = message.payload;
  try {
    switch (message.type) {
      case TYPES.StateService:
        return { service: p[0], port: bytes.getUint32(p, 1, true) };
      case TYPES.StateHostFirmware:
        return { minor: bytes.getUint16(p, 16, true), major: bytes.getUint16(p, 18, true) };
      case TYPES.StateWifiInfo:
        return { signal: bytes.getFloat32(p, 0, true) };
      case TYPES.StatePower:
      case TYPES.LightStatePower:
        return { level: bytes.getUint16(p, 0, true) };
      case TYPES.StateLabel:
        return { label: label(p, 0) };
      case TYPES.StateVersion:
        return { vendor: bytes.getUint32(p, 0, true), product: bytes.getUint32(p, 4, true) };
      case TYPES.LightState:
        return {
          hue: bytes.getUint16(p, 0, true),
          saturation: bytes.getUint16(p, 2, true),
          brightness: bytes.getUint16(p, 4, true),
          kelvin: bytes.getUint16(p, 6, true),
          power: bytes.getUint16(p, 10, true),
          label: label(p, 12),
        };
      case TYPES.Acknowledgement:
        return {};
      default:
        return null;
    }
  } catch (error) {
    return null;
  }
}

/** The payload of LightSetColor: HSBK as 16-bit values and a duration in ms. */
function setColorPayload(hsbk, duration) {
  var out = new Uint8Array(13);
  bytes.setUint16(out, 1, hsbk.hue & 0xffff, true);
  bytes.setUint16(out, 3, hsbk.saturation & 0xffff, true);
  bytes.setUint16(out, 5, hsbk.brightness & 0xffff, true);
  bytes.setUint16(out, 7, hsbk.kelvin & 0xffff, true);
  bytes.setUint32(out, 9, Math.max(0, Math.round(duration || 0)) >>> 0, true);
  return out;
}

/** The payload of LightSetPower: 0 or 65535 and a duration in ms. */
function setPowerPayload(on, duration) {
  var out = new Uint8Array(6);
  bytes.setUint16(out, 0, on ? 65535 : 0, true);
  bytes.setUint32(out, 2, Math.max(0, Math.round(duration || 0)) >>> 0, true);
  return out;
}

/** The payload of SetPower (relays and old firmware): the level only. */
function powerPayload(on) {
  var out = new Uint8Array(2);
  bytes.setUint16(out, 0, on ? 65535 : 0, true);
  return out;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

/** Home Assistant's signal strength of StateWifiInfo: dBm, rounded. */
function rssiOf(signal) {
  if (!(signal > 0)) return null;
  return Math.floor(10 * Math.log10(signal) + 0.5);
}

/**
 * The colour a light's turn_on asks for on top of the current one, after
 * Home Assistant's parse_hsbk_changes: a hue and saturation bring the
 * neutral white, a colour temperature clears the saturation. Returns null
 * when nothing of the colour was asked for.
 */
function hsbkOf(data, current, product) {
  var hue = null;
  var saturation = null;
  var fraction = null;
  var kelvin = null;
  var hs = data.hs_color || (data.rgb_color ? rgbToHs(data.rgb_color) : null);
  if (hs) {
    hue = hs[0];
    saturation = hs[1] / 100;
    kelvin = NEUTRAL_KELVIN;
  }
  if (data.color_temp_kelvin !== undefined) {
    kelvin = data.color_temp_kelvin;
    saturation = 0;
  }
  if (data.brightness !== undefined) fraction = data.brightness / 255;
  else if (data.brightness_pct !== undefined) fraction = data.brightness_pct / 100;
  if (hue === null && saturation === null && fraction === null && kelvin === null) return null;
  var out = {
    hue: current.hue,
    saturation: current.saturation,
    brightness: current.brightness,
    kelvin: current.kelvin,
  };
  if (hue !== null) out.hue = Math.round((((hue % 360) + 360) % 360) / 360 * 65535);
  if (saturation !== null) out.saturation = Math.round(clamp(saturation, 0, 1) * 65535);
  if (fraction !== null) out.brightness = Math.round(clamp(fraction, 0, 1) * 65535);
  if (kelvin !== null) {
    var range = product.kelvin || { min: 1500, max: 9000 };
    out.kelvin = clamp(Math.round(kelvin), range.min, range.max);
  }
  if (!product.color) {
    out.hue = 0;
    out.saturation = 0;
  }
  return out;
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
  return [hue, max === 0 ? 0 : (delta / max) * 100];
}

/** The colour modes of a product, as Home Assistant gives them. */
function colorModesOf(product) {
  if (product.color) return ['color_temp', 'hs'];
  return product.variableKelvin ? ['color_temp'] : ['brightness'];
}

/** The attributes of a light entity from a LightState. */
function attributesOf(state, product) {
  var attributes = { brightness: Math.round((state.brightness / 65535) * 255) };
  if (product.color && state.saturation > 0) {
    attributes.color_mode = 'hs';
    attributes.hs_color = [Math.round((state.hue / 65535) * 3600) / 10, Math.round((state.saturation / 65535) * 1000) / 10];
  } else if (product.color || product.variableKelvin) {
    attributes.color_mode = 'color_temp';
    attributes.color_temp_kelvin = state.kelvin;
  } else {
    attributes.color_mode = 'brightness';
  }
  return attributes;
}

module.exports = {
  PORT: PORT,
  HEADER: HEADER,
  TYPES: TYPES,
  PROBE_SOURCE: PROBE_SOURCE,
  NEUTRAL_KELVIN: NEUTRAL_KELVIN,
  productOf: productOf,
  encode: encode,
  decode: decode,
  parse: parse,
  probe: probe,
  setColorPayload: setColorPayload,
  setPowerPayload: setPowerPayload,
  powerPayload: powerPayload,
  rssiOf: rssiOf,
  hsbkOf: hsbkOf,
  colorModesOf: colorModesOf,
  attributesOf: attributesOf,
};
