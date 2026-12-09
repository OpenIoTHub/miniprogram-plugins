// The entities of a first-generation device, from its HTTP API (/settings
// and /status): relays, rollers, lights, meters and emeters, and the sensors
// of the battery devices. The kinds and units follow the block entity
// descriptions of Home Assistant's shelly integration; the values are read
// from /status, which carries the same quantities as the CoIoT blocks.

'use strict';

var common = require('./common.js');

var label = common.label;
var isNumber = common.isNumber;
var round = common.round;

var MODEL_RGBW2 = 'SHRGBW2';
/** Colour bulbs: their white light starts at 3000 K. */
var COLOR_BULBS = ['SHBLB-1', 'SHCB-1'];
var KELVIN_MIN_WHITE = 2700;
var KELVIN_MIN_COLOR = 3000;
var KELVIN_MAX = 6500;
var MAX_TRANSITION_MS = 5000;

var POWER = { device_class: 'power', state_class: 'measurement', unit_of_measurement: 'W' };
var ENERGY = { device_class: 'energy', state_class: 'total_increasing', unit_of_measurement: 'kWh', suggested_display_precision: 2 };
var VOLTAGE = { device_class: 'voltage', state_class: 'measurement', unit_of_measurement: 'V', suggested_display_precision: 1 };
var CURRENT = { device_class: 'current', state_class: 'measurement', unit_of_measurement: 'A', suggested_display_precision: 2 };
var TEMPERATURE = { device_class: 'temperature', state_class: 'measurement', unit_of_measurement: '°C', suggested_display_precision: 1 };
var HUMIDITY = { device_class: 'humidity', state_class: 'measurement', unit_of_measurement: '%', suggested_display_precision: 1 };

/** kWh of a meter total in watt-minutes (relays, rollers, lights). */
function wattMinutes(value) {
  return isNumber(value) ? round(value / 60000, 3) : null;
}

/** kWh of an emeter total in watt-hours. */
function wattHours(value) {
  return isNumber(value) ? round(value / 1000, 3) : null;
}

/** HA's cover state of a roller status. */
function rollerState(roller) {
  if (!roller) return null;
  if (roller.state === 'open') return 'opening';
  if (roller.state === 'close') return 'closing';
  if (roller.positioning && isNumber(roller.current_pos) && roller.current_pos >= 0) {
    return roller.current_pos === 0 ? 'closed' : 'open';
  }
  if (roller.last_direction === 'close') return 'closed';
  if (roller.last_direction === 'open') return 'open';
  return null;
}

/** The button type of input `index`, lower case (`toggle`, `edge`, `momentary`, …). */
function inputType(settings, index) {
  var inputs = settings.inputs || [];
  if (inputs[index] && inputs[index].btn_type) return String(inputs[index].btn_type).toLowerCase();
  if (settings.mode === 'roller' && settings.rollers && settings.rollers[0]) {
    return String(settings.rollers[0].button_type || '').toLowerCase();
  }
  var relays = settings.relays || [];
  if (relays[index] && relays[index].btn_type) return String(relays[index].btn_type).toLowerCase();
  return '';
}

/**
 * The entity descriptions (common.Binding) of a device. `device`: `{ key }`
 * (lower-case MAC), `model` (`type` of /shelly), `settings`, `status`, and
 * `command(path, query, section)` → Promise, which sends a control request
 * and puts its answer into `status[section[0]][section[1]]`.
 */
function describe(device) {
  var settings = device.settings || {};
  var status = device.status || {};
  var model = device.model || (settings.device && settings.device.type) || '';
  var prefix = 'shelly_' + device.key;
  var specs = [];
  var rollerMode = settings.mode === 'roller';

  function id(domain, rest) {
    return domain + '.' + prefix + '_' + rest;
  }

  function sensor(entityId, name, attributes, read) {
    specs.push({ entityId: entityId, domain: 'sensor', name: name, attributes: attributes, read: read });
  }

  function binary(entityId, name, deviceClass, read) {
    specs.push({ entityId: entityId, domain: 'binary_sensor', name: name, attributes: deviceClass ? { device_class: deviceClass } : {}, read: read });
  }

  function named(en, zh, channel) {
    return channel ? label(en, zh, channel.en, channel.zh) : label(en, zh);
  }

  var relays = Array.isArray(status.relays) && !rollerMode ? status.relays : [];
  relays.forEach(function (relay, index) {
    var own = (settings.relays || [])[index] || {};
    var channel = common.channelName(index, relays.length, own.name);
    var asLight = String(own.appliance_type || '').toLowerCase().indexOf('light') === 0;
    specs.push({
      entityId: id(asLight ? 'light' : 'switch', 'relay_' + index),
      domain: asLight ? 'light' : 'switch',
      name: channel || label('Relay', '继电器'),
      attributes: asLight ? { supported_color_modes: ['onoff'], color_mode: 'onoff', supported_features: 0 } : {},
      read: function (now) {
        var r = (now.relays || [])[index];
        return r && r.ison !== undefined ? { state: r.ison ? 'on' : 'off' } : null;
      },
      act: function (service) {
        var turn = service === 'turn_on' ? 'on' : service === 'turn_off' ? 'off' : 'toggle';
        return device.command('/relay/' + index, { turn: turn }, ['relays', index]);
      },
    });
  });

  var rollers = Array.isArray(status.rollers) && (rollerMode || !Array.isArray(status.relays)) ? status.rollers : [];
  rollers.forEach(function (roller, index) {
    var channel = common.channelName(index, rollers.length, ((settings.rollers || [])[index] || {}).name);
    var features = 1 | 2 | 8;
    if (roller.positioning) features |= 4;
    specs.push({
      entityId: id('cover', 'roller_' + index),
      domain: 'cover',
      name: channel || label('Roller', '窗帘'),
      attributes: { supported_features: features, device_class: 'shutter' },
      read: function (now) {
        var r = (now.rollers || [])[index];
        if (!r) return null;
        var attributes = {};
        if (r.positioning && isNumber(r.current_pos) && r.current_pos >= 0) attributes.current_position = r.current_pos;
        return { state: rollerState(r), attributes: attributes };
      },
      act: function (service, data, entity) {
        var path = '/roller/' + index;
        var section = ['rollers', index];
        if (service === 'open_cover') return device.command(path, { go: 'open' }, section);
        if (service === 'close_cover') return device.command(path, { go: 'close' }, section);
        if (service === 'stop_cover') return device.command(path, { go: 'stop' }, section);
        if (service === 'set_cover_position') {
          return device.command(path, { go: 'to_pos', roller_pos: Math.round(data.position) }, section);
        }
        if (service === 'toggle') {
          var state = entity ? entity.state : null;
          if (state === 'opening' || state === 'closing') return device.command(path, { go: 'stop' }, section);
          return device.command(path, { go: state === 'closed' ? 'open' : 'close' }, section);
        }
        throw common.ShellyError('unsupported', 'cover.' + service + ' is not supported');
      },
    });
  });

  var lights = Array.isArray(status.lights) ? status.lights : [];
  lights.forEach(function (light, index) {
    specs.push(lightSpec(device, settings, model, light, index, lights.length, id('light', 'light_' + index)));
  });

  var meters = Array.isArray(status.meters) ? status.meters : [];
  meters.forEach(function (meter, index) {
    var channel = common.channelName(index, meters.length, null);
    if (meter.power !== undefined) {
      sensor(id('sensor', 'meter_' + index + '_power'), named('Power', '功率', channel), POWER, function (now) {
        var m = (now.meters || [])[index];
        return m && m.power !== undefined ? { state: m.power } : null;
      });
    }
    if (meter.total !== undefined) {
      sensor(id('sensor', 'meter_' + index + '_energy'), named('Energy', '电量', channel), ENERGY, function (now) {
        var m = (now.meters || [])[index];
        return m && m.total !== undefined ? { state: wattMinutes(m.total) } : null;
      });
    }
  });

  var emeters = Array.isArray(status.emeters) ? status.emeters : [];
  emeters.forEach(function (emeter, index) {
    var channel = emeters.length > 1 ? { en: 'Phase ' + String.fromCharCode(65 + index), zh: String.fromCharCode(65 + index) + ' 相' } : null;
    [
      ['power', 'Power', '功率', POWER, null],
      ['voltage', 'Voltage', '电压', VOLTAGE, null],
      ['current', 'Current', '电流', CURRENT, null],
      ['pf', 'Power factor', '功率因数', { device_class: 'power_factor', state_class: 'measurement' }, null],
      ['total', 'Energy', '电量', ENERGY, wattHours],
      ['total_returned', 'Returned energy', '回馈电量', ENERGY, wattHours],
    ].forEach(function (row) {
      if (emeter[row[0]] === undefined) return;
      sensor(id('sensor', 'emeter_' + index + '_' + row[0]), named(row[1], row[2], channel), row[3], function (now) {
        var e = (now.emeters || [])[index];
        if (!e || e[row[0]] === undefined) return null;
        return { state: row[4] ? row[4](e[row[0]]) : e[row[0]] };
      });
    });
  });

  var inputs = Array.isArray(status.inputs) ? status.inputs : [];
  inputs.forEach(function (input, index) {
    if (inputType(settings, index).indexOf('momentary') === 0) return;
    binary(id('binary_sensor', 'input_' + index), named('Input', '输入', common.channelName(index, inputs.length, null)), null, function (now) {
      var i = (now.inputs || [])[index];
      return i && i.input !== undefined ? { state: i.input ? 'on' : 'off' } : null;
    });
  });

  // A relay or dimmer reports its own temperature as a number and in tmp;
  // a sensor such as the H&T reports the room's in tmp only.
  if (isNumber(status.temperature)) {
    sensor(id('sensor', 'device_temperature'), label('Device temperature', '设备温度'), TEMPERATURE, function (now) {
      return isNumber(now.temperature) ? { state: now.temperature } : null;
    });
  } else if (status.tmp && status.tmp.tC !== undefined) {
    sensor(id('sensor', 'temperature'), label('Temperature', '温度'), TEMPERATURE, function (now) {
      if (!now.tmp || now.tmp.is_valid === false) return { state: null };
      return { state: now.tmp.tC };
    });
  }
  if (status.hum && status.hum.value !== undefined) {
    sensor(id('sensor', 'humidity'), label('Humidity', '湿度'), HUMIDITY, function (now) {
      if (!now.hum || now.hum.is_valid === false) return { state: null };
      return { state: now.hum.value };
    });
  }
  if (status.lux && status.lux.value !== undefined) {
    sensor(id('sensor', 'illuminance'), label('Illuminance', '照度'), { device_class: 'illuminance', state_class: 'measurement', unit_of_measurement: 'lx' }, function (now) {
      return now.lux && now.lux.is_valid !== false ? { state: now.lux.value } : { state: null };
    });
  }
  if (status.bat && status.bat.value !== undefined) {
    sensor(id('sensor', 'battery'), label('Battery', '电池'), { device_class: 'battery', state_class: 'measurement', unit_of_measurement: '%' }, function (now) {
      return now.bat ? { state: now.bat.value } : null;
    });
  }
  if (status.sensor && status.sensor.state !== undefined) {
    binary(id('binary_sensor', 'door'), label('Door', '门窗'), 'opening', function (now) {
      return now.sensor ? { state: now.sensor.state === 'open' ? 'on' : 'off' } : null;
    });
  }
  if (status.sensor && status.sensor.motion !== undefined) {
    binary(id('binary_sensor', 'motion'), label('Motion', '移动'), 'motion', function (now) {
      return now.sensor ? { state: now.sensor.motion ? 'on' : 'off' } : null;
    });
  }
  if (typeof status.flood === 'boolean') {
    binary(id('binary_sensor', 'flood'), label('Flood', '漏水'), 'moisture', function (now) {
      return { state: now.flood ? 'on' : 'off' };
    });
  }
  if (typeof status.smoke === 'boolean') {
    binary(id('binary_sensor', 'smoke'), label('Smoke', '烟雾'), 'smoke', function (now) {
      return { state: now.smoke ? 'on' : 'off' };
    });
  }
  [['ext_temperature', 'tC', 'External temperature', '外接温度', TEMPERATURE], ['ext_humidity', 'hum', 'External humidity', '外接湿度', HUMIDITY]].forEach(function (row) {
    var probes = common.isObject(status[row[0]]) ? Object.keys(status[row[0]]).sort() : [];
    probes.forEach(function (probe) {
      var channel = probes.length > 1 ? { en: row[2] + ' ' + (Number(probe) + 1), zh: row[3] + ' ' + (Number(probe) + 1) } : null;
      sensor(id('sensor', row[0] + '_' + probe), channel || label(row[2], row[3]), row[4], function (now) {
        var p = now[row[0]] && now[row[0]][probe];
        return p && p[row[1]] !== undefined ? { state: p[row[1]] } : null;
      });
    });
  });
  if (status.wifi_sta && status.wifi_sta.rssi !== undefined) {
    sensor(id('sensor', 'rssi'), label('Signal strength', '信号强度'), { device_class: 'signal_strength', state_class: 'measurement', unit_of_measurement: 'dBm' }, function (now) {
      return now.wifi_sta ? { state: now.wifi_sta.rssi } : null;
    });
  }
  if (status.cloud && status.cloud.connected !== undefined) {
    binary(id('binary_sensor', 'cloud'), label('Cloud', '云端连接'), 'connectivity', function (now) {
      return now.cloud ? { state: now.cloud.connected ? 'on' : 'off' } : null;
    });
  }
  return specs;
}

function lightSpec(device, settings, model, light, index, count, entityId) {
  var rgbw2 = model === MODEL_RGBW2;
  var colorBulb = COLOR_BULBS.indexOf(model) >= 0;
  var hasColor = light.red !== undefined && !(rgbw2 && settings.mode === 'white');
  var hasTemp = light.temp !== undefined && !rgbw2;
  var colorMode = rgbw2 ? 'rgbw' : 'rgb';
  var modes = [];
  if (hasColor) modes.push(colorMode);
  if (hasTemp) modes.push('color_temp');
  if (!modes.length) modes.push(light.brightness !== undefined || light.gain !== undefined ? 'brightness' : 'onoff');
  var min = colorBulb ? KELVIN_MIN_COLOR : KELVIN_MIN_WHITE;
  var attributes = { supported_color_modes: modes, color_mode: modes[0], supported_features: 32 };
  if (hasTemp) {
    attributes.min_color_temp_kelvin = min;
    attributes.max_color_temp_kelvin = KELVIN_MAX;
  }
  var path = rgbw2 ? (settings.mode === 'color' ? '/color/' : '/white/') + index : '/light/' + index;
  var own = (settings.lights || [])[index] || {};
  var channel = common.channelName(index, count, own.name);

  function colorActive(l) {
    return hasColor && (rgbw2 || l.mode === 'color');
  }

  return {
    entityId: entityId,
    domain: 'light',
    name: channel || label('Light', '灯'),
    attributes: attributes,
    read: function (now) {
      var l = (now.lights || [])[index];
      if (!l || l.ison === undefined) return null;
      var a = {};
      var color = colorActive(l);
      a.color_mode = color ? colorMode : hasTemp ? 'color_temp' : modes[0];
      var percent = color && l.gain !== undefined ? l.gain : l.brightness;
      if (isNumber(percent)) a.brightness = common.toBrightness(percent);
      if (hasColor && isNumber(l.red)) {
        a.rgb_color = [l.red, l.green, l.blue];
        if (rgbw2 && isNumber(l.white)) a.rgbw_color = [l.red, l.green, l.blue, l.white];
      }
      if (hasTemp && isNumber(l.temp)) a.color_temp_kelvin = l.temp;
      return { state: l.ison ? 'on' : 'off', attributes: a };
    },
    act: function (service, data, entity) {
      var current = (device.status.lights || [])[index] || {};
      var on = common.wantsOn(service, entity);
      var query = { turn: on ? 'on' : 'off' };
      if (data.transition !== undefined) query.transition = Math.min(Math.round(data.transition * 1000), MAX_TRANSITION_MS);
      if (on && service !== 'turn_off') {
        var color = colorActive(current);
        var rgb = hasColor ? common.rgbOfCall(data) : null;
        if (rgb) {
          color = true;
          query.red = rgb[0];
          query.green = rgb[1];
          query.blue = rgb[2];
          if (rgbw2 && Array.isArray(data.rgbw_color)) query.white = data.rgbw_color[3];
          if (!rgbw2) query.mode = 'color';
        }
        if (hasTemp && data.color_temp_kelvin !== undefined) {
          color = false;
          query.temp = Math.round(Math.max(min, Math.min(KELVIN_MAX, data.color_temp_kelvin)));
          if (hasColor) query.mode = 'white';
        }
        var percent = common.percentOfCall(data);
        if (percent !== undefined) {
          if (color && current.gain !== undefined) query.gain = percent;
          else query.brightness = percent;
        }
      }
      return device.command(path, query, ['lights', index]);
    },
  };
}

module.exports = {
  describe: describe,
  rollerState: rollerState,
  wattMinutes: wattMinutes,
};
