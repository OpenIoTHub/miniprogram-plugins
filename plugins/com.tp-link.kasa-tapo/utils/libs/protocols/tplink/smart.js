// The SMART protocol of Tapo and newer Kasa devices (over KLAP or AES):
// `{ method, params, request_time_milis, terminal_uuid }` requests,
// multipleRequest batches, control_child for the sockets of a power strip,
// get_device_info of plugs, switches and bulbs, and the energy readings.

'use strict';

var util = require('../../crypto/util.js');
var hash = require('../../crypto/hash.js');

var DEFAULT_KELVIN = { min: 2500, max: 6500 };
var UNKNOWN_METHOD = -1002;

function SmartError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) error[key] = extra[key];
  return error;
}

/** The terminal_uuid of a launch: base64 of the MD5 of 16 random bytes, as python-kasa makes it. */
function terminalUuid(seed) {
  return util.toBase64(hash.md5(seed));
}

function request(method, params, uuid) {
  var out = { method: method, request_time_milis: Date.now(), terminal_uuid: uuid };
  if (params) out.params = params;
  return out;
}

/** `[[method, params], ...]` in one multipleRequest. */
function multiple(calls, uuid) {
  return request(
    'multipleRequest',
    {
      requests: calls.map(function (call) {
        return call[1] ? { method: call[0], params: call[1] } : { method: call[0] };
      }),
    },
    uuid
  );
}

function check(answer, what) {
  if (!answer || typeof answer !== 'object') throw SmartError('protocol', what + ': no answer');
  var code = answer.error_code;
  if (code !== 0 && code !== undefined) {
    throw SmartError(code === UNKNOWN_METHOD ? 'unsupported' : 'device', what + ' failed (error_code ' + code + ')', { errorCode: code });
  }
  return answer.result === undefined ? {} : answer.result;
}

/** `{ method: result }` of a multipleRequest answer; a failed method maps to an error. */
function resultsOf(answer) {
  var result = check(answer, 'multipleRequest');
  var out = {};
  (result.responses || []).forEach(function (response) {
    if (!response || typeof response.method !== 'string') return;
    try {
      out[response.method] = check(response, response.method);
    } catch (error) {
      out[response.method] = error;
    }
  });
  return out;
}

/** The control_child request that runs `method` on a socket of a strip. */
function childRequest(deviceId, method, params, uuid) {
  return request('control_child', { device_id: deviceId, requestData: params ? { method: method, params: params } : { method: method } }, uuid);
}

function childResultOf(answer, method) {
  var result = check(answer, 'control_child');
  var data = result.responseData;
  if (!data) return {};
  return check(data, method);
}

function decodeName(value) {
  if (typeof value !== 'string' || value === '') return '';
  try {
    return util.toText(util.fromBase64(value));
  } catch (error) {
    return value;
  }
}

/** `{ id: version }` of a component_nego result. */
function componentsOf(result) {
  var out = {};
  ((result && result.component_list) || []).forEach(function (component) {
    if (component && typeof component.id === 'string') out[component.id] = component.ver_code;
  });
  return out;
}

/**
 * 'plug', 'strip', 'switch', 'dimmer', 'bulb' or 'hub' for a device type
 * (`SMART.TAPOPLUG`, ...), its info and its components.
 */
function kindOf(type, info, components) {
  type = String(type || info.type || '').toUpperCase();
  if (type.indexOf('HUB') >= 0) return 'hub';
  if (type.indexOf('BULB') >= 0) return 'bulb';
  if (components.control_child !== undefined || components.child_device !== undefined) return 'strip';
  if (type.indexOf('SWITCH') >= 0) return components.brightness !== undefined || typeof info.brightness === 'number' ? 'dimmer' : 'switch';
  if (type.indexOf('PLUG') >= 0) return 'plug';
  if (typeof info.brightness === 'number') return 'dimmer';
  return typeof info.device_on === 'boolean' ? 'plug' : 'unknown';
}

function lightOf(info, components) {
  var temperature = components.color_temperature !== undefined || typeof info.color_temp === 'number';
  var range = Array.isArray(info.color_temp_range) && info.color_temp_range.length === 2 ? info.color_temp_range : null;
  return {
    color: components.color !== undefined || typeof info.hue === 'number',
    temperature: temperature,
    dimmable: components.brightness !== undefined || typeof info.brightness === 'number',
    kelvin: temperature ? (range ? { min: range[0], max: range[1] } : DEFAULT_KELVIN) : null,
  };
}

function colorModesOf(light) {
  if (light.color && light.temperature) return ['color_temp', 'hs'];
  if (light.color) return ['hs'];
  if (light.temperature) return ['color_temp'];
  if (light.dimmable) return ['brightness'];
  return ['onoff'];
}

function lightAttributes(info, light, modes) {
  var attributes = { color_mode: null, brightness: null, hs_color: null, color_temp_kelvin: null };
  if (!info.device_on) return attributes;
  if (light.dimmable && typeof info.brightness === 'number') attributes.brightness = Math.round((info.brightness * 255) / 100);
  if (light.temperature && info.color_temp > 0) {
    attributes.color_mode = 'color_temp';
    attributes.color_temp_kelvin = info.color_temp;
  } else if (light.color) {
    attributes.color_mode = 'hs';
    attributes.hs_color = [info.hue || 0, info.saturation || 0];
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

/** set_device_info parameters of a turn_on or turn_off. */
function setParams(on, data, light) {
  var params = { device_on: !!on };
  data = data || {};
  if (!on || !light) return params;
  if (typeof data.brightness === 'number' && light.dimmable) {
    params.brightness = Math.max(1, Math.min(100, Math.round((data.brightness * 100) / 255)));
  } else if (typeof data.brightness_pct === 'number' && light.dimmable) {
    params.brightness = Math.max(1, Math.min(100, Math.round(data.brightness_pct)));
  }
  var hs = Array.isArray(data.hs_color) ? data.hs_color : Array.isArray(data.rgb_color) ? rgbToHs(data.rgb_color) : null;
  if (hs && light.color) {
    params.hue = Math.max(0, Math.min(360, Math.round(hs[0])));
    params.saturation = Math.max(0, Math.min(100, Math.round(hs[1])));
    params.color_temp = 0;
  } else if (typeof data.color_temp_kelvin === 'number' && light.temperature) {
    params.color_temp = Math.max(light.kelvin.min, Math.min(light.kelvin.max, Math.round(data.color_temp_kelvin)));
  }
  return params;
}

/** `{ power (W), today (kWh), month (kWh) }` of get_energy_usage, with get_current_power as the fallback. */
function energyOf(usage, current) {
  var out = { power: null, today: null, month: null };
  if (usage && !(usage instanceof Error)) {
    if (typeof usage.current_power === 'number') out.power = usage.current_power / 1000;
    if (typeof usage.today_energy === 'number') out.today = usage.today_energy / 1000;
    if (typeof usage.month_energy === 'number') out.month = usage.month_energy / 1000;
  }
  if (out.power === null && current && !(current instanceof Error) && typeof current.current_power === 'number') out.power = current.current_power;
  return out;
}

function macOf(info) {
  return String(info.mac || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
}

module.exports = {
  DEFAULT_KELVIN: DEFAULT_KELVIN,
  SmartError: SmartError,
  terminalUuid: terminalUuid,
  request: request,
  multiple: multiple,
  check: check,
  resultsOf: resultsOf,
  childRequest: childRequest,
  childResultOf: childResultOf,
  decodeName: decodeName,
  componentsOf: componentsOf,
  kindOf: kindOf,
  lightOf: lightOf,
  colorModesOf: colorModesOf,
  lightAttributes: lightAttributes,
  setParams: setParams,
  energyOf: energyOf,
  macOf: macOf,
};
