// What a Tuya device is as entities, from its specification (the data points
// it takes, `functions`, and reports, `status`): a light made of switch_led
// and the brightness, colour temperature, colour and mode points; a cover
// made of control and the percent points; and for every other point one
// entity by its type: Boolean a switch (a binary sensor when only reported),
// Integer a number (a sensor), Enum a select (a sensor). Values are scaled by
// the point's `scale` and named by its code. Ranges and codes are those of
// Tuya's standard instruction and status sets.

'use strict';

var entities = require('../../entities/index.js');

var COVER = entities.FEATURES.cover;
var MIN_KELVIN = 2700;
var MAX_KELVIN = 6500;

/** Names of common codes; others are made from the code. */
var NAMES = {
  switch: { en: 'Power', zh: '电源' },
  switch_led: { en: 'Light', zh: '灯' },
  child_lock: { en: 'Child lock', zh: '童锁' },
  light: { en: 'Indicator', zh: '指示灯' },
  relay_status: { en: 'Power-on state', zh: '通电状态' },
  light_mode: { en: 'Indicator mode', zh: '指示灯模式' },
  mode: { en: 'Mode', zh: '模式' },
  work_mode: { en: 'Mode', zh: '模式' },
  temp_set: { en: 'Target temperature', zh: '目标温度' },
  temp_current: { en: 'Temperature', zh: '温度' },
  va_temperature: { en: 'Temperature', zh: '温度' },
  humidity_set: { en: 'Target humidity', zh: '目标湿度' },
  humidity_value: { en: 'Humidity', zh: '湿度' },
  va_humidity: { en: 'Humidity', zh: '湿度' },
  humidity_current: { en: 'Humidity', zh: '湿度' },
  battery_percentage: { en: 'Battery', zh: '电量' },
  battery_state: { en: 'Battery', zh: '电量' },
  cur_power: { en: 'Power', zh: '功率' },
  cur_voltage: { en: 'Voltage', zh: '电压' },
  cur_current: { en: 'Current', zh: '电流' },
  add_ele: { en: 'Energy', zh: '用电量' },
  fan_speed: { en: 'Fan speed', zh: '风速' },
  fan_speed_enum: { en: 'Fan speed', zh: '风速' },
  fan_speed_percent: { en: 'Fan speed', zh: '风速' },
  doorcontact_state: { en: 'Door', zh: '门' },
  pir: { en: 'Motion', zh: '有人移动' },
  watersensor_state: { en: 'Leak', zh: '漏水' },
  smoke_sensor_status: { en: 'Smoke', zh: '烟雾' },
  gas_sensor_status: { en: 'Gas', zh: '燃气' },
  co2_value: { en: 'CO₂', zh: '二氧化碳' },
  pm25_value: { en: 'PM2.5', zh: 'PM2.5' },
  bright_value: { en: 'Illuminance', zh: '照度' },
  percent_control: { en: 'Position', zh: '位置' },
};

/** Sensors by code: [pattern, device_class, state_class]. */
var SENSOR_CLASSES = [
  [/^(temp_current|va_temperature|temp_indoor|temp_value)$/, 'temperature', 'measurement'],
  [/^(humidity_value|va_humidity|humidity_current|humidity_indoor)$/, 'humidity', 'measurement'],
  [/^(battery_percentage|battery_value|residual_electricity|va_battery)$/, 'battery', 'measurement'],
  [/^cur_power$/, 'power', 'measurement'],
  [/^cur_voltage$/, 'voltage', 'measurement'],
  [/^cur_current$/, 'current', 'measurement'],
  [/^add_ele$/, 'energy', 'total_increasing'],
  [/^co2_value$/, 'carbon_dioxide', 'measurement'],
  [/^pm25_value$/, 'pm25', 'measurement'],
  [/^bright_value$/, 'illuminance', 'measurement'],
];

/** Reported Enum points that are binary sensors: code → [device_class, values that mean on]. */
var BINARY_ENUMS = {
  pir: ['motion', ['pir']],
  watersensor_state: ['moisture', ['alarm']],
  smoke_sensor_status: ['smoke', ['alarm']],
  gas_sensor_status: ['gas', ['alarm']],
  ch4_sensor_state: ['gas', ['alarm']],
  co_state: ['carbon_monoxide', ['alarm']],
};

/** Reported Boolean points with a device class. */
var BINARY_CLASSES = { doorcontact_state: 'door', temper_alarm: 'tamper', battery_low: 'battery' };

/** Points with no use as an entity of their own. */
var SKIP = /^(countdown|cycle_time|random_time|switch_inching|inching|scene_data|music_data|control_data|flash_scene|colour_data|scene|rhythm_mode|sleep_mode|wakeup_mode|power_memory|do_not_disturb)/;

var UNITS = { '℃': '°C', '℉': '°F', kwh: 'kWh', kw: 'kW', 'kw·h': 'kWh' };

function isNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function parseValues(text) {
  if (text && typeof text === 'object') return text;
  try {
    var value = JSON.parse(text || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch (error) {
    return {};
  }
}

/** code → { code, type, values, write, read } from a specification. */
function definitionsOf(spec) {
  var out = {};
  function take(list, member) {
    for (var i = 0; i < (list || []).length; i++) {
      var item = list[i];
      if (!item || !item.code) continue;
      var definition = out[item.code] || { code: item.code, type: item.type, values: parseValues(item.values), write: false, read: false };
      definition[member] = true;
      out[item.code] = definition;
    }
  }
  take(spec && spec.functions, 'write');
  take(spec && spec.status, 'read');
  return out;
}

function unitOf(values) {
  var unit = String((values && values.unit) || '').trim();
  return UNITS[unit.toLowerCase()] || UNITS[unit] || unit;
}

function scaleOf(values) {
  return Math.pow(10, Number(values && values.scale) || 0);
}

function nameOf(code) {
  if (NAMES[code]) return NAMES[code];
  var numbered = /^switch_(\d+)$/.exec(code);
  if (numbered) return { en: 'Switch ' + numbered[1], zh: '开关 ' + numbered[1] };
  var usb = /^switch_usb(\d+)$/.exec(code);
  if (usb) return { en: 'USB ' + usb[1], zh: 'USB ' + usb[1] };
  var text = code.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function firstOf(definitions, codes, type) {
  for (var i = 0; i < codes.length; i++) {
    var definition = definitions[codes[i]];
    if (definition && (!type || definition.type === type)) return definition;
  }
  return null;
}

function rangeOf(definition) {
  var values = definition.values || {};
  var min = isNumber(values.min) ? values.min : 0;
  var max = isNumber(values.max) && values.max > min ? values.max : min + 1000;
  return { code: definition.code, min: min, max: max };
}

/** The light of a device with a writable switch_led, or null. */
function lightOf(definitions) {
  var power = definitions.switch_led;
  if (!power || !power.write || power.type !== 'Boolean') return null;
  var brightness = firstOf(definitions, ['bright_value_v2', 'bright_value'], 'Integer');
  var temp = firstOf(definitions, ['temp_value_v2', 'temp_value'], 'Integer');
  var colour = firstOf(definitions, ['colour_data_v2', 'colour_data']);
  var mode = definitions.work_mode && definitions.work_mode.type === 'Enum' ? definitions.work_mode : null;
  var light = { power: 'switch_led', brightness: brightness ? rangeOf(brightness) : null, temp: temp ? rangeOf(temp) : null, colour: null, mode: mode ? 'work_mode' : null, codes: ['switch_led'] };
  if (colour) {
    var v2 = /_v2$/.test(colour.code);
    var parts = colour.values || {};
    light.colour = {
      code: colour.code,
      s: parts.s && isNumber(parts.s.max) ? parts.s.max : v2 ? 1000 : 255,
      v: parts.v && isNumber(parts.v.max) ? parts.v.max : v2 ? 1000 : 255,
    };
    light.codes.push(colour.code);
  }
  if (light.brightness) light.codes.push(light.brightness.code);
  if (light.temp) light.codes.push(light.temp.code);
  if (light.mode) light.codes.push('work_mode');
  var modes = [];
  if (light.temp) modes.push('color_temp');
  if (light.colour) modes.push('hs');
  if (modes.length === 0) modes.push(light.brightness ? 'brightness' : 'onoff');
  light.modes = modes;
  return light;
}

/** The cover of a device with a writable control point that opens and closes, or null. */
function coverOf(definitions) {
  var control = definitions.control;
  var range = control && control.write && control.type === 'Enum' && Array.isArray(control.values.range) ? control.values.range : null;
  if (!range || range.indexOf('open') < 0 || range.indexOf('close') < 0) return null;
  var set = definitions.percent_control && definitions.percent_control.write && definitions.percent_control.type === 'Integer' ? definitions.percent_control : null;
  var read = firstOf(definitions, ['percent_state', 'percent_control'], 'Integer');
  var cover = { control: 'control', stop: range.indexOf('stop') >= 0, set: set ? rangeOf(set) : null, read: read ? rangeOf(read) : null, codes: ['control'] };
  if (set) cover.codes.push(set.code);
  if (read && cover.codes.indexOf(read.code) < 0) cover.codes.push(read.code);
  return cover;
}

/**
 * The entities of a device: [{ entityId, domain, name, attributes, role,
 * code?, light?, cover?, scale?, min?, max?, step?, on? }]. `objectId` is
 * the object part of the device's entity ids.
 */
function entitiesOf(item, objectId, spec) {
  var definitions = definitionsOf(spec);
  var list = [];
  var used = {};
  function add(domain, suffix, name, attributes, role, extra) {
    var entity = { entityId: domain + '.' + objectId + (suffix ? '_' + suffix : ''), domain: domain, name: name, attributes: attributes || {}, role: role };
    if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) entity[key] = extra[key];
    list.push(entity);
  }
  var light = lightOf(definitions);
  if (light) {
    light.codes.forEach(function (code) {
      used[code] = true;
    });
    var attributes = { supported_color_modes: light.modes, color_mode: light.modes[0] };
    if (light.temp) {
      attributes.min_color_temp_kelvin = MIN_KELVIN;
      attributes.max_color_temp_kelvin = MAX_KELVIN;
    }
    add('light', '', NAMES.switch_led, attributes, 'light', { light: light });
  }
  var cover = coverOf(definitions);
  if (cover) {
    cover.codes.forEach(function (code) {
      used[code] = true;
    });
    var features = COVER.OPEN | COVER.CLOSE | (cover.stop ? COVER.STOP : 0) | (cover.set ? COVER.SET_POSITION : 0);
    add('cover', '', { en: 'Curtain', zh: '窗帘' }, { device_class: item.category === 'cl' || item.category === 'clkg' ? 'curtain' : 'shade', supported_features: features }, 'cover', { cover: cover });
  }
  Object.keys(definitions)
    .sort()
    .forEach(function (code) {
      var definition = definitions[code];
      if (used[code] || SKIP.test(code)) return;
      var values = definition.values || {};
      var suffix = entities.slug(code);
      var name = nameOf(code);
      if (definition.type === 'Boolean') {
        if (definition.write) add('switch', suffix, name, { device_class: code === 'switch' || /^switch_\d+$/.test(code) ? 'outlet' : 'switch' }, 'switch', { code: code });
        else add('binary_sensor', suffix, name, BINARY_CLASSES[code] ? { device_class: BINARY_CLASSES[code] } : {}, 'binary', { code: code, on: [true] });
      } else if (definition.type === 'Integer') {
        var scale = scaleOf(values);
        var unit = unitOf(values);
        if (definition.write) {
          var numberAttributes = {
            min: (isNumber(values.min) ? values.min : 0) / scale,
            max: (isNumber(values.max) ? values.max : 100) / scale,
            step: (isNumber(values.step) && values.step > 0 ? values.step : 1) / scale,
            mode: 'slider',
          };
          if (unit) numberAttributes.unit_of_measurement = unit;
          add('number', suffix, name, numberAttributes, 'number', { code: code, scale: scale, min: values.min, max: values.max, step: values.step });
        } else {
          var sensorAttributes = { state_class: 'measurement' };
          for (var c = 0; c < SENSOR_CLASSES.length; c++) {
            if (SENSOR_CLASSES[c][0].test(code)) {
              sensorAttributes.device_class = SENSOR_CLASSES[c][1];
              sensorAttributes.state_class = SENSOR_CLASSES[c][2];
              break;
            }
          }
          if (unit) sensorAttributes.unit_of_measurement = unit;
          add('sensor', suffix, name, sensorAttributes, 'reading', { code: code, scale: scale });
        }
      } else if (definition.type === 'Enum') {
        var options = Array.isArray(values.range) ? values.range.map(String) : [];
        if (definition.write && options.length > 0) add('select', suffix, name, { options: options }, 'select', { code: code });
        else if (BINARY_ENUMS[code]) add('binary_sensor', suffix, name, { device_class: BINARY_ENUMS[code][0] }, 'binary', { code: code, on: BINARY_ENUMS[code][1] });
        else if (!definition.write) add('sensor', suffix, name, options.length ? { device_class: 'enum', options: options } : {}, 'text', { code: code });
      }
    });
  return list;
}

/** code → value of a status list ([{ code, value }]). */
function valuesOf(status) {
  var out = {};
  for (var i = 0; i < (status || []).length; i++) if (status[i] && status[i].code) out[status[i].code] = status[i].value;
  return out;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function hsvOf(value) {
  var data = value;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (error) {
      return null;
    }
  }
  if (!data || !isNumber(Number(data.h)) || !isNumber(Number(data.s)) || !isNumber(Number(data.v))) return null;
  return { h: Number(data.h), s: Number(data.s), v: Number(data.v) };
}

/** Raw brightness of a range → 1–255. */
function brightnessOf(raw, range) {
  return Math.round(clamp(((raw - range.min) * 254) / (range.max - range.min) + 1, 1, 255));
}

/** 1–255 → raw brightness of a range. */
function rawBrightness(brightness, range) {
  return Math.round(clamp(range.min + ((brightness - 1) * (range.max - range.min)) / 254, range.min, range.max));
}

/** The colour temperature in kelvin: the largest value of the range is the coldest. */
function kelvinOf(raw, range) {
  return Math.round(MIN_KELVIN + ((clamp(raw, range.min, range.max) - range.min) * (MAX_KELVIN - MIN_KELVIN)) / (range.max - range.min));
}

function rawKelvin(kelvin, range) {
  return Math.round(range.min + ((clamp(kelvin, MIN_KELVIN, MAX_KELVIN) - MIN_KELVIN) * (range.max - range.min)) / (MAX_KELVIN - MIN_KELVIN));
}

function lightState(light, values) {
  if (typeof values[light.power] !== 'boolean') return null;
  var attributes = {};
  var mode = light.mode ? values[light.mode] : null;
  var hsv = light.colour ? hsvOf(values[light.colour.code]) : null;
  var colourMode = light.colour && (mode === 'colour' || (!light.mode && !light.temp && !light.brightness));
  if (hsv) attributes.hs_color = [hsv.h, Math.round((hsv.s * 1000) / light.colour.s) / 10];
  if (colourMode && hsv) {
    attributes.color_mode = 'hs';
    attributes.brightness = Math.round(clamp((hsv.v * 255) / light.colour.v, 1, 255));
  } else {
    if (light.brightness && isNumber(values[light.brightness.code])) attributes.brightness = brightnessOf(values[light.brightness.code], light.brightness);
    if (light.temp && isNumber(values[light.temp.code])) attributes.color_temp_kelvin = kelvinOf(values[light.temp.code], light.temp);
    // Scenes and music leave the colour mode as it was.
    if (!light.mode || mode === 'white') attributes.color_mode = light.modes[0];
  }
  return { state: values[light.power] ? 'on' : 'off', attributes: attributes };
}

function coverState(cover, values) {
  if (cover.read && isNumber(values[cover.read.code])) {
    var range = cover.read;
    var position = Math.round(clamp(((values[range.code] - range.min) * 100) / (range.max - range.min), 0, 100));
    return { state: position > 0 ? 'open' : 'closed', attributes: { current_position: position } };
  }
  if (values.control === 'open') return { state: 'open' };
  if (values.control === 'close') return { state: 'closed' };
  return null;
}

/** The store update of one entity from code → value, or null when the values say nothing about it. */
function stateOf(entity, values) {
  var value = entity.code ? values[entity.code] : undefined;
  switch (entity.role) {
    case 'light':
      return lightState(entity.light, values);
    case 'cover':
      return coverState(entity.cover, values);
    case 'switch':
      return typeof value === 'boolean' ? { state: value ? 'on' : 'off' } : null;
    case 'binary':
      return value === undefined || value === null ? null : { state: entity.on.indexOf(value) >= 0 ? 'on' : 'off' };
    case 'number':
    case 'reading':
      return isNumber(value) ? { state: value / entity.scale } : null;
    case 'select':
    case 'text':
      return value === undefined || value === null ? null : { state: String(value) };
    default:
      return null;
  }
}

function lightCommands(light, call, current) {
  var data = call.data || {};
  var service = call.service;
  var state = current ? current.state : null;
  var attributes = (current && current.attributes) || {};
  if (service === 'turn_off' || (service === 'toggle' && state === 'on') || data.brightness === 0 || data.brightness_pct === 0) {
    return [{ code: light.power, value: false }];
  }
  var commands = [{ code: light.power, value: true }];
  var brightness = null;
  if (isNumber(data.brightness_pct)) brightness = Math.round((clamp(data.brightness_pct, 1, 100) * 255) / 100);
  else if (isNumber(data.brightness)) brightness = clamp(data.brightness, 1, 255);
  var hs = data.hs_color || (data.rgb_color ? entities.colors.rgbToHs(data.rgb_color) : null);
  // In colour mode the brightness is the colour's v.
  var dimColour = brightness !== null && !isNumber(data.color_temp_kelvin) && attributes.color_mode === 'hs' && Array.isArray(attributes.hs_color);
  if (light.colour && (hs || dimColour)) {
    var h = hs ? hs[0] : attributes.hs_color[0];
    var s = hs ? hs[1] : attributes.hs_color[1];
    var level = brightness !== null ? brightness : isNumber(attributes.brightness) ? attributes.brightness : 255;
    if (light.mode) commands.push({ code: light.mode, value: 'colour' });
    commands.push({
      code: light.colour.code,
      value: { h: Math.round(clamp(h, 0, 360)), s: Math.round((clamp(s, 0, 100) * light.colour.s) / 100), v: Math.round((clamp(level, 1, 255) * light.colour.v) / 255) },
    });
    return commands;
  }
  if (isNumber(data.color_temp_kelvin) && light.temp) {
    if (light.mode) commands.push({ code: light.mode, value: 'white' });
    commands.push({ code: light.temp.code, value: rawKelvin(data.color_temp_kelvin, light.temp) });
  }
  if (brightness !== null && light.brightness) commands.push({ code: light.brightness.code, value: rawBrightness(brightness, light.brightness) });
  return commands;
}

function coverCommands(cover, call, current) {
  var service = call.service;
  if (service === 'stop_cover') return cover.stop ? [{ code: cover.control, value: 'stop' }] : [];
  if (service === 'toggle') {
    var open = current && (current.state === 'open' || current.state === 'opening');
    return [{ code: cover.control, value: open ? 'close' : 'open' }];
  }
  if (service === 'open_cover') return [{ code: cover.control, value: 'open' }];
  if (service === 'close_cover') return [{ code: cover.control, value: 'close' }];
  if (service === 'set_cover_position' && cover.set) {
    var range = cover.set;
    return [{ code: range.code, value: Math.round(range.min + (clamp(Number(call.data.position), 0, 100) * (range.max - range.min)) / 100) }];
  }
  return [];
}

/** The data points that carry out `call` ({ service, data }) on `entity`, given the entity before the call: [{ code, value }]. */
function commandsOf(entity, call, current) {
  var data = call.data || {};
  var service = call.service;
  if (entity.role === 'light') return lightCommands(entity.light, call, current);
  if (entity.role === 'cover') return coverCommands(entity.cover, call, current);
  if (entity.role === 'switch') {
    var on = service === 'turn_on' || (service === 'toggle' && (!current || current.state !== 'on'));
    return [{ code: entity.code, value: on }];
  }
  if (entity.role === 'number' && service === 'set_value') {
    var step = isNumber(entity.step) && entity.step > 0 ? entity.step : 1;
    var min = isNumber(entity.min) ? entity.min : -Infinity;
    var max = isNumber(entity.max) ? entity.max : Infinity;
    var raw = Math.round((Number(data.value) * entity.scale) / step) * step;
    return [{ code: entity.code, value: clamp(raw, min, max) }];
  }
  if (entity.role === 'select' && service === 'select_option') return [{ code: entity.code, value: data.option }];
  return [];
}

module.exports = {
  definitionsOf: definitionsOf,
  entitiesOf: entitiesOf,
  valuesOf: valuesOf,
  stateOf: stateOf,
  commandsOf: commandsOf,
  lightOf: lightOf,
  coverOf: coverOf,
  MIN_KELVIN: MIN_KELVIN,
  MAX_KELVIN: MAX_KELVIN,
};
