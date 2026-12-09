// The entities of a second-generation device, after the RPC entity
// descriptions of Home Assistant's shelly integration (switch.py, cover.py,
// light.py, sensor.py, binary_sensor.py, number.py, select.py, button.py):
// one entity per component (`switch:0`, `cover:0`, `light:0`, `rgbw:0`, …)
// and one sensor per measured value of a component that has it.

'use strict';

var common = require('./common.js');

var label = common.label;
var pick = common.pick;
var round = common.round;
var isNumber = common.isNumber;

var KELVIN_MIN = 2700;
var KELVIN_MAX = 6500;
var MIN_TRANSITION = 0.5;

/** Components in the order their entities are listed. */
var ORDER = [
  'switch', 'cover', 'light', 'cct', 'rgb', 'rgbw', 'rgbcct',
  'boolean', 'number', 'enum', 'button',
  'input', 'pm1', 'em1', 'em1data', 'em', 'emdata',
  'temperature', 'humidity', 'illuminance', 'voltmeter', 'devicepower', 'smoke', 'flood',
  'cloud', 'wifi',
];

function kwh(value) {
  return isNumber(Number(value)) ? round(Number(value) / 1000, 3) : null;
}

function number(value) {
  var n = Number(value);
  return value === null || value === undefined || !isNumber(n) ? null : n;
}

var POWER = { device_class: 'power', state_class: 'measurement', unit_of_measurement: 'W' };
var APPARENT = { device_class: 'apparent_power', state_class: 'measurement', unit_of_measurement: 'VA' };
var VOLTAGE = { device_class: 'voltage', state_class: 'measurement', unit_of_measurement: 'V', suggested_display_precision: 1 };
var CURRENT = { device_class: 'current', state_class: 'measurement', unit_of_measurement: 'A', suggested_display_precision: 2 };
var FACTOR = { device_class: 'power_factor', state_class: 'measurement' };
var FREQUENCY = { device_class: 'frequency', state_class: 'measurement', unit_of_measurement: 'Hz' };
var ENERGY = { device_class: 'energy', state_class: 'total_increasing', unit_of_measurement: 'kWh', suggested_display_precision: 2 };
var TEMPERATURE = { device_class: 'temperature', state_class: 'measurement', unit_of_measurement: '°C', suggested_display_precision: 1 };

var LOADS = ['switch', 'cover', 'light', 'pm1', 'cct', 'rgb', 'rgbw', 'rgbcct'];

/**
 * Sensors of a component: [suffix, path in its status, en, zh, attributes,
 * components, convert?]. A sensor is made only when its value is in the
 * status.
 */
var SENSORS = [
  ['power', ['apower'], 'Power', '功率', POWER, LOADS],
  ['power', ['act_power'], 'Power', '功率', POWER, ['em1']],
  ['apparent_power', ['aprt_power'], 'Apparent power', '视在功率', APPARENT, ['em1']],
  ['voltage', ['voltage'], 'Voltage', '电压', VOLTAGE, ['switch', 'cover', 'em1', 'light', 'pm1', 'cct', 'rgb', 'rgbw', 'rgbcct'], number],
  ['current', ['current'], 'Current', '电流', CURRENT, ['switch', 'cover', 'em1', 'light', 'pm1', 'cct', 'rgb', 'rgbw', 'rgbcct'], number],
  ['power_factor', ['pf'], 'Power factor', '功率因数', FACTOR, ['switch', 'cover', 'em1']],
  ['frequency', ['freq'], 'Frequency', '频率', FREQUENCY, ['switch', 'pm1', 'em1']],
  ['energy', ['aenergy', 'total'], 'Energy', '电量', ENERGY, LOADS, kwh],
  ['returned_energy', ['ret_aenergy', 'total'], 'Returned energy', '回馈电量', ENERGY, ['switch', 'pm1'], kwh],
  ['temperature', ['temperature', 'tC'], 'Device temperature', '设备温度', TEMPERATURE, ['switch', 'cover', 'light', 'cct', 'rgb', 'rgbw', 'rgbcct']],
  ['energy', ['total_act_energy'], 'Energy', '电量', ENERGY, ['em1data'], kwh],
  ['returned_energy', ['total_act_ret_energy'], 'Returned energy', '回馈电量', ENERGY, ['em1data'], kwh],
  ['total_power', ['total_act_power'], 'Total power', '总功率', POWER, ['em']],
  ['total_apparent_power', ['total_aprt_power'], 'Total apparent power', '总视在功率', APPARENT, ['em']],
  ['total_current', ['total_current'], 'Total current', '总电流', CURRENT, ['em'], number],
  ['neutral_current', ['n_current'], 'Neutral current', '零线电流', CURRENT, ['em'], number],
  ['energy', ['total_act'], 'Energy', '电量', ENERGY, ['emdata'], kwh],
  ['returned_energy', ['total_act_ret'], 'Returned energy', '回馈电量', ENERGY, ['emdata'], kwh],
  ['temperature', ['tC'], 'Temperature', '温度', TEMPERATURE, ['temperature']],
  ['humidity', ['rh'], 'Humidity', '湿度', { device_class: 'humidity', state_class: 'measurement', unit_of_measurement: '%', suggested_display_precision: 1 }, ['humidity']],
  ['illuminance', ['lux'], 'Illuminance', '照度', { device_class: 'illuminance', state_class: 'measurement', unit_of_measurement: 'lx' }, ['illuminance']],
  ['voltage', ['voltage'], 'Voltmeter', '电压计', VOLTAGE, ['voltmeter'], number],
  ['battery', ['battery', 'percent'], 'Battery', '电池', { device_class: 'battery', state_class: 'measurement', unit_of_measurement: '%' }, ['devicepower']],
  ['rssi', ['rssi'], 'Signal strength', '信号强度', { device_class: 'signal_strength', state_class: 'measurement', unit_of_measurement: 'dBm' }, ['wifi']],
];

/** The phases of a three-phase meter (`em`): [prefix, en, zh]. */
var PHASES = [['a', 'Phase A', 'A 相'], ['b', 'Phase B', 'B 相'], ['c', 'Phase C', 'C 相']];
var PHASE_SENSORS = [
  ['act_power', 'Power', '功率', POWER],
  ['aprt_power', 'Apparent power', '视在功率', APPARENT],
  ['voltage', 'Voltage', '电压', VOLTAGE, number],
  ['current', 'Current', '电流', CURRENT, number],
  ['pf', 'Power factor', '功率因数', FACTOR],
  ['freq', 'Frequency', '频率', FREQUENCY],
];
var PHASE_ENERGY = [
  ['total_act_energy', 'Energy', '电量'],
  ['total_act_ret_energy', 'Returned energy', '回馈电量'],
];

/** `switch:0` → { key, type: 'switch', id: 0 }; `wifi` → { key, type: 'wifi', id: null }. */
function parseKey(key) {
  var match = /^([a-z0-9_]+)(?::(\d+))?$/.exec(key);
  if (!match) return null;
  return { key: key, type: match[1], id: match[2] === undefined ? null : parseInt(match[2], 10) };
}

/** The components of a device, in ORDER and by id. */
function componentsOf(status, config) {
  var seen = {};
  var list = [];
  [status || {}, config || {}].forEach(function (source) {
    Object.keys(source).forEach(function (key) {
      if (seen[key]) return;
      var parsed = parseKey(key);
      if (!parsed || ORDER.indexOf(parsed.type) < 0) return;
      seen[key] = true;
      list.push(parsed);
    });
  });
  list.sort(function (a, b) {
    var byType = ORDER.indexOf(a.type) - ORDER.indexOf(b.type);
    if (byType !== 0) return byType;
    return (a.id === null ? -1 : a.id) - (b.id === null ? -1 : b.id);
  });
  return list;
}

/** The consumption type of a switch channel the user chose in the device's app (`light`, `socket`, …), lower case. */
function consumptionType(config, id) {
  var types = pick(config, ['sys', 'ui_data', 'consumption_types']);
  if (!Array.isArray(types) || id === null || id >= types.length) return '';
  return String(types[id] || '').toLowerCase();
}

/**
 * The entity descriptions (common.Binding) of a device. `device`: `{ key }`
 * (lower-case MAC), `config` (Shelly.GetConfig), `status`
 * (Shelly.GetStatus), `call(method, params)` → Promise.
 */
function describe(device) {
  var config = device.config || {};
  var status = device.status || {};
  var prefix = 'shelly_' + device.key;
  var components = componentsOf(status, config);
  var counts = {};
  components.forEach(function (c) {
    counts[c.type] = (counts[c.type] || 0) + 1;
  });
  var specs = [];

  function entityId(domain, component, suffix) {
    return domain + '.' + prefix + '_' + component.type + (component.id === null ? '' : '_' + component.id) + (suffix ? '_' + suffix : '');
  }

  function channelOf(component) {
    var custom = config[component.key] && config[component.key].name;
    var count = counts[component.type] || 0;
    if (component.type === 'switch' || component.type === 'cover' || component.type === 'light' || component.type === 'input') {
      return common.channelName(component.id || 0, count, custom);
    }
    if (custom) return { en: String(custom), zh: String(custom) };
    if (count > 1 || (component.id !== null && component.id >= 100)) {
      var n = component.id === null ? '' : ' ' + (component.id >= 100 ? component.id : component.id + 1);
      return { en: component.type + n, zh: component.type + n };
    }
    return null;
  }

  function named(en, zh, channel) {
    return channel ? label(en, zh, channel.en, channel.zh) : label(en, zh);
  }

  function statusOf(component) {
    return function (current) {
      return current[component.key];
    };
  }

  function sensorsOf(component, channel) {
    var own = statusOf(component);
    var current = status[component.key];
    if (!current || typeof current !== 'object') return;
    SENSORS.forEach(function (row) {
      if (row[5].indexOf(component.type) < 0) return;
      if (pick(current, row[1]) === undefined) return;
      var convert = row[6];
      specs.push({
        entityId: entityId('sensor', component, row[0]),
        domain: 'sensor',
        name: named(row[2], row[3], channel),
        attributes: row[4],
        read: function (now) {
          var value = pick(own(now), row[1]);
          if (value === undefined) return null;
          return { state: convert ? convert(value) : value === null ? null : value };
        },
      });
    });
    if (component.type === 'em') {
      PHASES.forEach(function (phase) {
        PHASE_SENSORS.forEach(function (row) {
          var field = phase[0] + '_' + row[0];
          if (current[field] === undefined) return;
          specs.push({
            entityId: entityId('sensor', component, field),
            domain: 'sensor',
            name: named(phase[1] + ' ' + row[1].toLowerCase(), phase[2] + row[2], channel),
            attributes: row[3],
            read: function (now) {
              var value = (own(now) || {})[field];
              return value === undefined ? null : { state: row[4] ? row[4](value) : value };
            },
          });
        });
      });
    }
    if (component.type === 'emdata') {
      PHASES.forEach(function (phase) {
        PHASE_ENERGY.forEach(function (row) {
          var field = phase[0] + '_' + row[0];
          if (current[field] === undefined) return;
          specs.push({
            entityId: entityId('sensor', component, field),
            domain: 'sensor',
            name: named(phase[1] + ' ' + row[1].toLowerCase(), phase[2] + row[2], channel),
            attributes: ENERGY,
            read: function (now) {
              var value = (own(now) || {})[field];
              return value === undefined ? null : { state: kwh(value) };
            },
          });
        });
      });
    }
  }

  function call(method, params) {
    return device.call(method, params);
  }

  components.forEach(function (component) {
    var cfg = config[component.key] || {};
    var channel = channelOf(component);
    var own = statusOf(component);
    var id = component.id;
    var type = component.type;

    if (type === 'switch') {
      var asLight = consumptionType(config, id).indexOf('light') === 0;
      specs.push({
        entityId: entityId(asLight ? 'light' : 'switch', component),
        domain: asLight ? 'light' : 'switch',
        name: channel || label('Switch', '开关'),
        attributes: asLight ? { supported_color_modes: ['onoff'], color_mode: 'onoff', supported_features: 0 } : {},
        read: function (now) {
          var s = own(now);
          return s && s.output !== undefined ? { state: s.output ? 'on' : 'off' } : null;
        },
        act: function (service, data, entity) {
          if (service === 'toggle') return call('Switch.Toggle', { id: id });
          return call('Switch.Set', { id: id, on: common.wantsOn(service, entity) });
        },
      });
    } else if (type === 'cover') {
      specs.push(coverSpec(entityId('cover', component), channel || label('Cover', '窗帘'), id, cfg, status[component.key] || {}, own, call));
    } else if (type === 'light' || type === 'cct' || type === 'rgb' || type === 'rgbw' || type === 'rgbcct') {
      specs.push(lightSpec(entityId('light', component), channel || label('Light', '灯'), type, id, cfg, own, call));
    } else if (type === 'boolean') {
      specs.push({
        entityId: entityId('switch', component),
        domain: 'switch',
        name: channel || label('Boolean', '布尔值'),
        attributes: {},
        read: function (now) {
          var s = own(now);
          return s && s.value !== undefined ? { state: s.value ? 'on' : 'off' } : null;
        },
        act: function (service, data, entity) {
          return call('Boolean.Set', { id: id, value: common.wantsOn(service, entity) });
        },
      });
    } else if (type === 'number') {
      var ui = (cfg.meta && cfg.meta.ui) || {};
      var attributes = {
        min: isNumber(cfg.min) ? cfg.min : 0,
        max: isNumber(cfg.max) ? cfg.max : 100,
        step: isNumber(ui.step) ? ui.step : 1,
        mode: ui.view === 'field' ? 'box' : 'slider',
      };
      if (ui.unit) attributes.unit_of_measurement = ui.unit;
      specs.push({
        entityId: entityId('number', component),
        domain: 'number',
        name: channel || label('Number', '数值'),
        attributes: attributes,
        read: function (now) {
          var s = own(now);
          return s && s.value !== undefined ? { state: s.value } : null;
        },
        act: function (service, data) {
          return call('Number.Set', { id: id, value: data.value });
        },
      });
    } else if (type === 'enum') {
      var options = Array.isArray(cfg.options) ? cfg.options.map(String) : [];
      specs.push({
        entityId: entityId('select', component),
        domain: 'select',
        name: channel || label('Option', '选项'),
        attributes: { options: options },
        read: function (now) {
          var s = own(now);
          return s && s.value !== undefined ? { state: s.value === null ? null : String(s.value) } : null;
        },
        act: function (service, data, entity) {
          var list = options;
          var at = list.indexOf(entity ? entity.state : null);
          var value = data.option;
          if (service === 'select_first') value = list[0];
          else if (service === 'select_last') value = list[list.length - 1];
          else if (service === 'select_next') value = list[at < 0 ? 0 : data.cycle === false ? Math.min(at + 1, list.length - 1) : (at + 1) % list.length];
          else if (service === 'select_previous') value = list[at < 0 ? list.length - 1 : data.cycle === false ? Math.max(at - 1, 0) : (at - 1 + list.length) % list.length];
          return call('Enum.Set', { id: id, value: value });
        },
      });
    } else if (type === 'button') {
      specs.push({
        entityId: entityId('button', component),
        domain: 'button',
        name: channel || label('Button', '按钮'),
        attributes: {},
        act: function () {
          return call('Button.Trigger', { id: id, event: 'single_push' });
        },
      });
    } else if (type === 'input') {
      if (cfg.enable === false) return;
      var current = status[component.key] || {};
      if (cfg.type === 'switch' || (cfg.type === undefined && typeof current.state === 'boolean')) {
        specs.push({
          entityId: entityId('binary_sensor', component),
          domain: 'binary_sensor',
          name: named('Input', '输入', channelOf(component)),
          attributes: {},
          read: function (now) {
            var s = own(now);
            return s && typeof s.state === 'boolean' ? { state: s.state ? 'on' : 'off' } : null;
          },
        });
      } else if (cfg.type === 'analog' && current.percent !== undefined) {
        specs.push({
          entityId: entityId('sensor', component, 'analog'),
          domain: 'sensor',
          name: named('Analog input', '模拟输入', channelOf(component)),
          attributes: { state_class: 'measurement', unit_of_measurement: '%' },
          read: function (now) {
            var s = own(now);
            return s && s.percent !== undefined ? { state: s.percent } : null;
          },
        });
      } else if (cfg.type === 'count' && pick(current, ['counts', 'total']) !== undefined) {
        specs.push({
          entityId: entityId('sensor', component, 'count'),
          domain: 'sensor',
          name: named('Pulse counter', '脉冲计数', channelOf(component)),
          attributes: { state_class: 'total' },
          read: function (now) {
            var total = pick(own(now), ['counts', 'total']);
            return total === undefined ? null : { state: total };
          },
        });
      }
      return;
    } else if (type === 'smoke' || type === 'flood') {
      specs.push({
        entityId: entityId('binary_sensor', component),
        domain: 'binary_sensor',
        name: named(type === 'smoke' ? 'Smoke' : 'Flood', type === 'smoke' ? '烟雾' : '漏水', channel),
        attributes: { device_class: type === 'smoke' ? 'smoke' : 'moisture' },
        read: function (now) {
          var s = own(now);
          return s && s.alarm !== undefined ? { state: s.alarm ? 'on' : 'off' } : null;
        },
      });
    } else if (type === 'cloud') {
      specs.push({
        entityId: entityId('binary_sensor', component),
        domain: 'binary_sensor',
        name: label('Cloud', '云端连接'),
        attributes: { device_class: 'connectivity' },
        read: function (now) {
          var s = own(now);
          return s && s.connected !== undefined ? { state: s.connected ? 'on' : 'off' } : null;
        },
      });
    }
    sensorsOf(component, channel);
  });
  return specs;
}

/** HA's cover state of a Shelly cover status. */
function coverState(s) {
  if (!s) return null;
  switch (s.state) {
    case 'opening':
    case 'closing':
    case 'open':
    case 'closed':
      return s.state;
    case 'stopped':
      if (s.pos_control && isNumber(s.current_pos)) return s.current_pos === 0 ? 'closed' : 'open';
      if (s.last_direction === 'close') return 'closed';
      if (s.last_direction === 'open') return 'open';
      return null;
    default:
      return null;
  }
}

function coverSpec(entityId, name, id, cfg, current, own, call) {
  var FEATURES = { OPEN: 1, CLOSE: 2, SET_POSITION: 4, STOP: 8, OPEN_TILT: 16, CLOSE_TILT: 32, STOP_TILT: 64, SET_TILT_POSITION: 128 };
  var features = FEATURES.OPEN | FEATURES.CLOSE | FEATURES.STOP;
  if (current.pos_control) features |= FEATURES.SET_POSITION;
  var tilt = !!(cfg.slat && cfg.slat.enable);
  if (tilt) features |= FEATURES.OPEN_TILT | FEATURES.CLOSE_TILT | FEATURES.STOP_TILT | FEATURES.SET_TILT_POSITION;
  return {
    entityId: entityId,
    domain: 'cover',
    name: name,
    attributes: { supported_features: features, device_class: 'shutter' },
    read: function (now) {
      var s = own(now);
      if (!s) return null;
      var attributes = {};
      if (s.pos_control && isNumber(s.current_pos)) attributes.current_position = s.current_pos;
      if (isNumber(s.slat_pos)) attributes.current_tilt_position = s.slat_pos;
      return { state: coverState(s), attributes: attributes };
    },
    act: function (service, data, entity) {
      switch (service) {
        case 'open_cover':
          return call('Cover.Open', { id: id });
        case 'close_cover':
          return call('Cover.Close', { id: id });
        case 'stop_cover':
        case 'stop_cover_tilt':
          return call('Cover.Stop', { id: id });
        case 'set_cover_position':
          return call('Cover.GoToPosition', { id: id, pos: Math.round(data.position) });
        case 'open_cover_tilt':
          return call('Cover.GoToPosition', { id: id, slat_pos: 100 });
        case 'close_cover_tilt':
          return call('Cover.GoToPosition', { id: id, slat_pos: 0 });
        case 'set_cover_tilt_position':
          return call('Cover.GoToPosition', { id: id, slat_pos: Math.round(data.tilt_position) });
        case 'toggle_cover_tilt':
          var slat = entity && entity.attributes ? entity.attributes.current_tilt_position : 0;
          return call('Cover.GoToPosition', { id: id, slat_pos: slat > 0 ? 0 : 100 });
        case 'toggle':
          var state = entity ? entity.state : null;
          if (state === 'opening' || state === 'closing') return call('Cover.Stop', { id: id });
          return call(state === 'closed' ? 'Cover.Open' : 'Cover.Close', { id: id });
        default:
          throw common.ShellyError('unsupported', 'cover.' + service + ' is not supported');
      }
    },
  };
}

var LIGHT_METHODS = { light: 'Light', cct: 'CCT', rgb: 'RGB', rgbw: 'RGBW', rgbcct: 'RGBCCT' };

function lightSpec(entityId, name, type, id, cfg, own, call) {
  var modes;
  if (type === 'light') modes = ['brightness'];
  else if (type === 'cct') modes = ['color_temp'];
  else if (type === 'rgb') modes = ['rgb'];
  else if (type === 'rgbw') modes = ['rgbw'];
  else modes = ['color_temp', 'rgb'];
  var range = Array.isArray(cfg.ct_range) && cfg.ct_range.length === 2 ? cfg.ct_range : [KELVIN_MIN, KELVIN_MAX];
  var attributes = { supported_color_modes: modes, color_mode: modes[0], supported_features: 32 };
  if (modes.indexOf('color_temp') >= 0) {
    attributes.min_color_temp_kelvin = range[0];
    attributes.max_color_temp_kelvin = range[1];
  }
  var method = LIGHT_METHODS[type] + '.Set';
  return {
    entityId: entityId,
    domain: 'light',
    name: name,
    attributes: attributes,
    read: function (now) {
      var s = own(now);
      if (!s || s.output === undefined) return null;
      var a = {};
      if (isNumber(s.brightness)) a.brightness = common.toBrightness(s.brightness);
      var mode = modes[0];
      if (type === 'rgbcct') mode = s.mode === 'cct' ? 'color_temp' : 'rgb';
      a.color_mode = mode;
      if (isNumber(s.ct)) a.color_temp_kelvin = s.ct;
      if (Array.isArray(s.rgb)) {
        a.rgb_color = s.rgb.slice(0, 3);
        if (type === 'rgbw' && isNumber(s.white)) a.rgbw_color = s.rgb.slice(0, 3).concat([s.white]);
      }
      return { state: s.output ? 'on' : 'off', attributes: a };
    },
    act: function (service, data, entity) {
      var on = common.wantsOn(service, entity);
      var params = { id: id, on: on };
      if (data.transition !== undefined) params.transition_duration = Math.max(MIN_TRANSITION, data.transition);
      if (on && service !== 'turn_off') {
        var percent = common.percentOfCall(data);
        if (percent !== undefined) params.brightness = percent;
        if (data.color_temp_kelvin !== undefined && modes.indexOf('color_temp') >= 0) {
          params.ct = Math.round(Math.max(range[0], Math.min(range[1], data.color_temp_kelvin)));
          if (type === 'rgbcct') params.mode = 'cct';
        }
        var rgb = common.rgbOfCall(data);
        if (rgb && (type === 'rgb' || type === 'rgbw' || type === 'rgbcct')) {
          params.rgb = rgb;
          if (type === 'rgbcct') params.mode = 'rgb';
          if (type === 'rgbw' && Array.isArray(data.rgbw_color)) params.white = data.rgbw_color[3];
        }
        if (type === 'rgbw' && data.white !== undefined) params.white = data.white;
      }
      return call(method, params);
    },
  };
}

module.exports = {
  describe: describe,
  componentsOf: componentsOf,
  parseKey: parseKey,
  coverState: coverState,
};
