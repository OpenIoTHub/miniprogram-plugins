// The IOT protocol of Kasa devices (over XOR or KLAP): `{ module: { method:
// params } }` requests, the sysinfo of plugs, power strips, dimmers, bulbs
// and light strips, the energy meter, and the light and relay commands.

'use strict';

var KELVIN = [
  [/^LB130/, 2500, 9000],
  [/^LB120/, 2700, 6500],
  [/^LB230/, 2500, 9000],
  [/^KB130/, 2500, 9000],
  [/^KL130/, 2500, 9000],
  [/^KL125/, 2500, 6500],
  [/^KL135/, 2500, 9000],
  [/^KL120\(EU\)/, 2700, 6500],
  [/^KL120\(US\)/, 2700, 5000],
  [/^KL400/, 2500, 9000],
  [/^KL420/, 2500, 9000],
  [/^KL430/, 2500, 9000],
];
var FALLBACK_KELVIN = { min: 2700, max: 5000 };

function IotError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) error[key] = extra[key];
  return error;
}

/** 'plug', 'wallswitch', 'strip', 'dimmer', 'bulb' or 'lightstrip', as python-kasa tells them apart. */
function kindOf(sysinfo) {
  var type = String(sysinfo.type || sysinfo.mic_type || '').toLowerCase();
  var name = String(sysinfo.dev_name || '');
  if (name.indexOf('Dimmer') >= 0) return 'dimmer';
  if (type.indexOf('smartplug') >= 0) {
    if (Array.isArray(sysinfo.children)) return 'strip';
    if (name.toLowerCase().indexOf('light') >= 0) return 'wallswitch';
    return 'plug';
  }
  if (type.indexOf('smartbulb') >= 0) return sysinfo.length !== undefined ? 'lightstrip' : 'bulb';
  return 'plug';
}

function isLight(kind) {
  return kind === 'bulb' || kind === 'lightstrip';
}

function hasEmeter(sysinfo, kind) {
  if (isLight(kind)) return true;
  return String(sysinfo.feature || '').split(':').indexOf('ENE') >= 0;
}

function emeterModule(kind) {
  return isLight(kind) ? 'smartlife.iot.common.emeter' : 'emeter';
}

function lightService(kind) {
  return kind === 'lightstrip'
    ? { module: 'smartlife.iot.lightStrip', method: 'set_light_state' }
    : { module: 'smartlife.iot.smartbulb.lightingservice', method: 'transition_light_state' };
}

/** The request of one status read. */
function query(kind, emeter) {
  var request = { system: { get_sysinfo: {} } };
  if (emeter) request[emeterModule(kind)] = { get_realtime: {} };
  return request;
}

/** The result of `module.method` in an answer; throws when the device refused it. */
function resultOf(answer, module, method) {
  var part = answer && answer[module];
  if (!part) throw IotError('protocol', 'the answer has no ' + module);
  if (typeof part.err_code === 'number' && part.err_code !== 0) {
    throw IotError(part.err_code === -1 || part.err_code === -2 ? 'unsupported' : 'device', module + ': ' + (part.err_msg || 'error ' + part.err_code), { errorCode: part.err_code });
  }
  var result = part[method];
  if (!result) throw IotError('protocol', 'the answer has no ' + module + '.' + method);
  if (typeof result.err_code === 'number' && result.err_code !== 0) {
    throw IotError('device', module + '.' + method + ': ' + (result.err_msg || 'error ' + result.err_code), { errorCode: result.err_code });
  }
  return result;
}

function optionalResult(answer, module, method) {
  try {
    return resultOf(answer, module, method);
  } catch (error) {
    return null;
  }
}

function number(value) {
  return typeof value === 'number' && isFinite(value) ? value : null;
}

/** `{ power (W), voltage (V), current (A), total (kWh) }` of get_realtime; older hardware reports W, newer mW. */
function realtimeOf(result) {
  if (!result) return null;
  function pick(plain, milli) {
    if (number(result[plain]) !== null) return result[plain];
    if (number(result[milli]) !== null) return result[milli] / 1000;
    return null;
  }
  return {
    power: pick('power', 'power_mw'),
    voltage: pick('voltage', 'voltage_mv'),
    current: pick('current', 'current_ma'),
    total: pick('total', 'total_wh'),
  };
}

function macOf(sysinfo) {
  var value = sysinfo.mac || sysinfo.mic_mac || sysinfo.ethernet_mac || '';
  return String(value).replace(/[^0-9a-f]/gi, '').toLowerCase();
}

/** `{ color, temperature, dimmable, kelvin }` of a bulb or light strip. */
function lightOf(sysinfo) {
  var kelvin = null;
  if (sysinfo.is_variable_color_temp) {
    var model = String(sysinfo.model || '');
    for (var i = 0; i < KELVIN.length && !kelvin; i++) {
      if (KELVIN[i][0].test(model)) kelvin = { min: KELVIN[i][1], max: KELVIN[i][2] };
    }
    kelvin = kelvin || FALLBACK_KELVIN;
  }
  return { color: !!sysinfo.is_color, temperature: !!sysinfo.is_variable_color_temp, dimmable: !!sysinfo.is_dimmable, kelvin: kelvin };
}

function colorModesOf(light) {
  if (light.color && light.temperature) return ['color_temp', 'hs'];
  if (light.color) return ['hs'];
  if (light.temperature) return ['color_temp'];
  if (light.dimmable) return ['brightness'];
  return ['onoff'];
}

/** The light state of a bulb; when it is off its values are under dft_on_state. */
function lightStateOf(sysinfo) {
  var state = sysinfo.light_state;
  if (!state) return null;
  if (state.on_off) return state;
  var out = { on_off: 0 };
  var saved = state.dft_on_state || {};
  for (var key in saved) if (Object.prototype.hasOwnProperty.call(saved, key)) out[key] = saved[key];
  out.on_off = 0;
  return out;
}

function toBrightness(percent) {
  return typeof percent === 'number' ? Math.round((percent * 255) / 100) : null;
}

function toPercent(brightness) {
  return Math.max(1, Math.min(100, Math.round((brightness * 100) / 255)));
}

/** Light attributes of a bulb, as Home Assistant reports them. */
function bulbAttributes(state, light, modes) {
  var attributes = { color_mode: null, brightness: null, hs_color: null, color_temp_kelvin: null };
  if (!state || !state.on_off) return attributes;
  if (modes.indexOf('onoff') < 0) attributes.brightness = toBrightness(state.brightness);
  if (light.temperature && state.color_temp > 0) {
    attributes.color_mode = 'color_temp';
    attributes.color_temp_kelvin = state.color_temp;
  } else if (light.color) {
    attributes.color_mode = 'hs';
    attributes.hs_color = [state.hue || 0, state.saturation || 0];
  } else {
    attributes.color_mode = modes[modes.length - 1];
  }
  return attributes;
}

function rgbToHs(rgb) {
  var r = Math.max(0, Math.min(255, rgb[0])) / 255;
  var g = Math.max(0, Math.min(255, rgb[1])) / 255;
  var b = Math.max(0, Math.min(255, rgb[2])) / 255;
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

/** The light state request of a turn_on or turn_off, after Home Assistant and python-kasa. */
function bulbRequest(kind, light, on, data) {
  var state = { on_off: on ? 1 : 0 };
  data = data || {};
  if (typeof data.transition === 'number') state.transition_period = Math.round(data.transition * 1000);
  if (on) {
    if (typeof data.brightness === 'number') state.brightness = toPercent(data.brightness);
    else if (typeof data.brightness_pct === 'number') state.brightness = Math.max(1, Math.min(100, Math.round(data.brightness_pct)));
    var hs = Array.isArray(data.hs_color) ? data.hs_color : Array.isArray(data.rgb_color) ? rgbToHs(data.rgb_color) : null;
    if (hs && light.color) {
      state.hue = Math.max(0, Math.min(360, Math.round(hs[0])));
      state.saturation = Math.max(0, Math.min(100, Math.round(hs[1])));
      state.color_temp = 0;
    } else if (typeof data.color_temp_kelvin === 'number' && light.temperature) {
      state.color_temp = Math.max(light.kelvin.min, Math.min(light.kelvin.max, Math.round(data.color_temp_kelvin)));
    }
  }
  var keys = Object.keys(state).filter(function (key) {
    return key !== 'on_off' && key !== 'transition_period';
  });
  state.ignore_default = on && keys.length === 0 ? 0 : 1;
  var service = lightService(kind);
  var request = {};
  request[service.module] = {};
  request[service.module][service.method] = state;
  return request;
}

function withContext(request, childId) {
  if (childId) request.context = { child_ids: [childId] };
  return request;
}

function relayRequest(on, childId) {
  return withContext({ system: { set_relay_state: { state: on ? 1 : 0 } } }, childId);
}

/** The requests of a dimmer's turn_on or turn_off, in order. */
function dimmerRequests(on, data, current) {
  data = data || {};
  var transition = typeof data.transition === 'number' ? Math.round(data.transition * 1000) : null;
  var brightness =
    typeof data.brightness === 'number'
      ? toPercent(data.brightness)
      : typeof data.brightness_pct === 'number'
      ? Math.max(1, Math.min(100, Math.round(data.brightness_pct)))
      : null;
  if (!on) {
    if (transition !== null) return [{ 'smartlife.iot.dimmer': { set_dimmer_transition: { brightness: 0, duration: transition } } }];
    return [relayRequest(false)];
  }
  if (transition !== null) {
    var target = brightness !== null ? brightness : current || 100;
    return [{ 'smartlife.iot.dimmer': { set_dimmer_transition: { brightness: target, duration: transition } } }];
  }
  var requests = [];
  if (brightness !== null) requests.push({ 'smartlife.iot.dimmer': { set_brightness: { brightness: brightness } } });
  requests.push(relayRequest(true));
  return requests;
}

module.exports = {
  KELVIN: KELVIN,
  IotError: IotError,
  kindOf: kindOf,
  isLight: isLight,
  hasEmeter: hasEmeter,
  emeterModule: emeterModule,
  lightService: lightService,
  query: query,
  resultOf: resultOf,
  optionalResult: optionalResult,
  realtimeOf: realtimeOf,
  macOf: macOf,
  lightOf: lightOf,
  colorModesOf: colorModesOf,
  lightStateOf: lightStateOf,
  toBrightness: toBrightness,
  toPercent: toPercent,
  bulbAttributes: bulbAttributes,
  bulbRequest: bulbRequest,
  relayRequest: relayRequest,
  dimmerRequests: dimmerRequests,
};
