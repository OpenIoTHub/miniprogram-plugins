// A Gree air conditioner as Home Assistant's gree integration shows it: one
// climate entity (modes, target temperature, fan, presets, both swings) and
// the switches Panel light, Quiet, Fresh air, XFan and Health mode. The
// properties and their encodings follow greeclimate's AirConditionerDevice.

'use strict';

var protocol = require('./protocol.js');

var COLUMNS = [
  'Pow', 'Mod', 'TemUn', 'SetTem', 'TemRec', 'TemSen', 'WdSpd', 'Air', 'Blo', 'Health',
  'SwhSlp', 'SlpMod', 'Lig', 'SwingLfRig', 'SwUpDn', 'Quiet', 'Tur', 'StHt', 'SvSt',
  'HeatCoolType', 'hid'
];

var TEMP_MIN = 8;
var TEMP_MAX = 30;
var TEMP_MIN_F = 46;
var TEMP_MAX_F = 86;
var TEMP_OFFSET = 40;

var HVAC_MODES = { 0: 'auto', 1: 'cool', 2: 'dry', 3: 'fan_only', 4: 'heat' };
var FAN_MODES = ['auto', 'low', 'medium low', 'medium', 'medium high', 'high'];
var PRESET_MODES = ['eco', 'away', 'boost', 'none', 'sleep'];
var SWING_MODES = [
  'default', 'full_swing', 'fixed_upper', 'fixed_upper_middle', 'fixed_middle', 'fixed_lower_middle',
  'fixed_lower', 'swing_upper', 'swing_upper_middle', 'swing_middle', 'swing_lower_middle', 'swing_lower'
];
var SWING_HORIZONTAL_MODES = ['default', 'full_swing', 'left', 'left_center', 'center', 'right_center', 'right'];

var SWITCHES = [
  { key: 'panel_light', property: 'Lig', name: { en: 'Panel light', zh: '面板灯' } },
  { key: 'quiet', property: 'Quiet', on: 2, name: { en: 'Quiet', zh: '静音' } },
  { key: 'fresh_air', property: 'Air', name: { en: 'Fresh air', zh: '换气' } },
  { key: 'xfan', property: 'Blo', name: { en: 'XFan', zh: '干燥' } },
  { key: 'health_mode', property: 'Health', name: { en: 'Health mode', zh: '健康' } }
];

/** The state of one air conditioner over a GreeDevice. */
function AirConditioner(device) {
  this.device = device;
  this.properties = {};
  this.dirty = {};
  this.hid = null;
  this.learnedOffset = null;
  this.guessedOffset = null;
}

AirConditioner.prototype.update = function () {
  var self = this;
  return this.device.status(COLUMNS).then(function (properties) {
    self.apply(properties);
    return self;
  });
};

AirConditioner.prototype.apply = function (properties) {
  if (!properties) return;
  if (typeof properties.hid === 'string') this.hid = properties.hid;
  for (var name in properties) {
    if (!Object.prototype.hasOwnProperty.call(properties, name) || name === 'hid') continue;
    if (Object.prototype.hasOwnProperty.call(this.dirty, name)) continue;
    this.properties[name] = properties[name];
  }
  if (Object.prototype.hasOwnProperty.call(properties, 'TemSen')) this._learnOffset(properties.TemSen);
};

// Some modules report the room temperature plus 40, some as it is; the
// heuristic of greeclimate for indoor temperatures of -20 to 50 °C.
AirConditioner.prototype._learnOffset = function (raw) {
  if (this.learnedOffset !== null || typeof raw !== 'number' || raw % 1 !== 0) return;
  if (raw === 0 || raw < -20 || raw > 50 + TEMP_OFFSET) return;
  if (raw < 20) this.learnedOffset = 0;
  else if (raw > 50) this.learnedOffset = TEMP_OFFSET;
  else if (this.guessedOffset === null) this.guessedOffset = raw < TEMP_OFFSET ? 0 : TEMP_OFFSET;
};

AirConditioner.prototype.get = function (name) {
  var value = this.properties[name];
  return value === undefined ? null : value;
};

AirConditioner.prototype.set = function (name, value) {
  if (this.properties[name] === value && !Object.prototype.hasOwnProperty.call(this.dirty, name)) return;
  this.properties[name] = value;
  this.dirty[name] = value;
};

/** Sends what was set since the last push; resolves when the device confirmed it. */
AirConditioner.prototype.push = function () {
  var names = Object.keys(this.dirty);
  if (names.length === 0) return Promise.resolve(this);
  var properties = {};
  var self = this;
  names.forEach(function (name) {
    properties[name] = self.dirty[name];
  });
  if (properties.SetTem !== undefined) {
    if (properties.TemRec === undefined && this.get('TemRec') !== null) properties.TemRec = this.get('TemRec');
    if (properties.TemUn === undefined && this.get('TemUn') !== null) properties.TemUn = this.get('TemUn');
  }
  this.dirty = {};
  return this.device.command(properties).then(
    function (result) {
      self.apply(result);
      return self;
    },
    function (error) {
      for (var name in properties) if (self.dirty[name] === undefined) self.dirty[name] = properties[name];
      throw error;
    }
  );
};

AirConditioner.prototype.units = function () {
  return this.get('TemUn') === 1 ? 1 : 0;
};

AirConditioner.prototype.power = function () {
  var value = this.get('Pow');
  return value === null ? null : !!value;
};

AirConditioner.prototype.hvacMode = function () {
  var power = this.power();
  if (power === null) return null;
  if (!power) return 'off';
  return HVAC_MODES[this.get('Mod')] || null;
};

AirConditioner.prototype.setHvacMode = function (mode) {
  if (mode === 'off') {
    this.set('Pow', 0);
    return;
  }
  var value = null;
  for (var key in HVAC_MODES) if (HVAC_MODES[key] === mode) value = Number(key);
  if (value === null) throw protocol.GreeError('bad_request', 'unknown HVAC mode ' + mode);
  this.set('Pow', 1);
  this.set('Mod', value);
};

AirConditioner.prototype.targetTemperature = function () {
  var set = this.get('SetTem');
  if (set === null) return null;
  return protocol.toUnits(set, this.get('TemRec') || 0, this.units());
};

AirConditioner.prototype.setTargetTemperature = function (value) {
  var celsius;
  var bit;
  if (this.units() === 1) {
    var record = protocol.fahrenheitRecord(Math.round(value));
    celsius = record.temSet;
    bit = record.temRec;
  } else {
    celsius = Math.round(value);
    bit = null;
  }
  if (celsius < TEMP_MIN || celsius > TEMP_MAX) throw protocol.GreeError('bad_request', 'the target is out of range');
  this.set('SetTem', celsius);
  if (bit !== null) this.set('TemRec', bit);
  this.dirty.TemUn = this.units();
};

AirConditioner.prototype.currentTemperature = function () {
  var raw = this.get('TemSen');
  var offset = this.learnedOffset !== null ? this.learnedOffset : this.guessedOffset;
  if (offset === null || typeof raw !== 'number' || (raw === 0 && offset !== 0)) return null;
  if (raw < -20 || raw > 50 + TEMP_OFFSET) return null;
  return protocol.toUnits(raw - offset, this.get('TemRec') || 0, this.units());
};

AirConditioner.prototype.fanMode = function () {
  var value = this.get('WdSpd');
  return value === null ? null : FAN_MODES[value] || null;
};

AirConditioner.prototype.setFanMode = function (mode) {
  var index = FAN_MODES.indexOf(mode);
  if (index < 0) throw protocol.GreeError('bad_request', 'unknown fan mode ' + mode);
  this.set('WdSpd', index);
};

AirConditioner.prototype.presetMode = function () {
  if (this.get('StHt')) return 'away';
  if (this.get('SvSt')) return 'eco';
  if (this.get('SwhSlp')) return 'sleep';
  if (this.get('Tur')) return 'boost';
  return 'none';
};

AirConditioner.prototype.setPresetMode = function (mode) {
  if (PRESET_MODES.indexOf(mode) < 0) throw protocol.GreeError('bad_request', 'unknown preset ' + mode);
  this.set('StHt', mode === 'away' ? 1 : 0);
  this.set('SvSt', mode === 'eco' ? 1 : 0);
  this.set('Tur', mode === 'boost' ? 1 : 0);
  this.set('SwhSlp', mode === 'sleep' ? 1 : 0);
  this.set('SlpMod', mode === 'sleep' ? 1 : 0);
};

AirConditioner.prototype.swingMode = function () {
  var value = this.get('SwUpDn');
  return value === null ? null : SWING_MODES[value] || null;
};

AirConditioner.prototype.setSwingMode = function (mode) {
  var index = SWING_MODES.indexOf(mode);
  if (index < 0) throw protocol.GreeError('bad_request', 'unknown swing mode ' + mode);
  this.set('SwUpDn', index);
};

AirConditioner.prototype.swingHorizontalMode = function () {
  var value = this.get('SwingLfRig');
  return value === null ? null : SWING_HORIZONTAL_MODES[value] || null;
};

AirConditioner.prototype.setSwingHorizontalMode = function (mode) {
  var index = SWING_HORIZONTAL_MODES.indexOf(mode);
  if (index < 0) throw protocol.GreeError('bad_request', 'unknown horizontal swing mode ' + mode);
  this.set('SwingLfRig', index);
};

/** The firmware version in `hid` (`…V3.31.bin` gives `3.31`), or null. */
AirConditioner.prototype.firmware = function () {
  var match = typeof this.hid === 'string' ? /V([\d.]+)\.bin$/.exec(this.hid) : null;
  return match ? match[1] : null;
};

/**
 * Puts the air conditioner into an entities store and carries out its calls.
 * `options`: `deviceId` (store device id), `name`, `info` (the scan answer),
 * `interval` (ms between status polls, 60000; 0 for none), `onError(error)`.
 * Returns `{ refresh(), handle(call), entityIds, close() }`; `handle` is
 * for the store's handler (return its promise), or set `options.handle: true`
 * to let this object be the store's only handler.
 */
function attach(store, ac, options) {
  var settings = options || {};
  var mac = ac.device.mac || 'gree';
  var deviceId = settings.deviceId || 'gree-' + mac;
  var info = settings.info || {};
  var climateId = 'climate.gree_' + mac;
  var entityIds = [climateId];
  var closed = false;
  var timer = null;

  store.setDevice({
    deviceId: deviceId,
    name: settings.name || info.name || 'Gree',
    manufacturer: info.brand ? info.brand.charAt(0).toUpperCase() + info.brand.slice(1) : 'Gree',
    model: info.model || 'Air conditioner'
  });
  store.add({
    entityId: climateId,
    deviceId: deviceId,
    name: { en: 'Air conditioner', zh: '空调' },
    state: null,
    attributes: {
      hvac_modes: ['auto', 'cool', 'dry', 'fan_only', 'heat', 'off'],
      fan_modes: FAN_MODES.slice(),
      preset_modes: PRESET_MODES.slice(),
      swing_modes: SWING_MODES.slice(),
      swing_horizontal_modes: SWING_HORIZONTAL_MODES.slice(),
      target_temp_step: 1,
      min_temp: TEMP_MIN,
      max_temp: TEMP_MAX,
      supported_features: 1 | 8 | 16 | 32 | 128 | 256 | 512
    },
    available: false
  });
  SWITCHES.forEach(function (entry) {
    var id = 'switch.gree_' + mac + '_' + entry.key;
    entityIds.push(id);
    store.add({ entityId: id, deviceId: deviceId, name: entry.name, state: null, attributes: { device_class: 'switch' }, available: false });
  });

  function show() {
    var fahrenheit = ac.units() === 1;
    store.update({
      entityId: climateId,
      state: ac.hvacMode(),
      available: true,
      attributes: {
        temperature: ac.targetTemperature(),
        current_temperature: ac.currentTemperature(),
        fan_mode: ac.fanMode(),
        preset_mode: ac.presetMode(),
        swing_mode: ac.swingMode(),
        swing_horizontal_mode: ac.swingHorizontalMode(),
        temperature_unit: fahrenheit ? '°F' : '°C',
        min_temp: fahrenheit ? TEMP_MIN_F : TEMP_MIN,
        max_temp: fahrenheit ? TEMP_MAX_F : TEMP_MAX
      }
    });
    SWITCHES.forEach(function (entry) {
      var value = ac.get(entry.property);
      store.update({
        entityId: 'switch.gree_' + mac + '_' + entry.key,
        state: value === null ? null : value ? 'on' : 'off',
        available: true
      });
    });
  }

  function failed(error) {
    store.setAvailable(false, deviceId);
    if (typeof settings.onError === 'function') settings.onError(error);
  }

  function refresh() {
    return ac.update().then(show, function (error) {
      failed(error);
      throw error;
    });
  }

  function schedule() {
    if (closed || !settings.interval) return;
    timer = setTimeout(function () {
      timer = null;
      refresh().catch(function () {}).then(schedule);
    }, settings.interval);
  }

  function handle(call) {
    if (entityIds.indexOf(call.entityId) < 0) return undefined;
    var data = call.data || {};
    if (call.entityId === climateId) {
      switch (call.service) {
        case 'set_hvac_mode':
          ac.setHvacMode(data.hvac_mode);
          break;
        case 'set_temperature':
          if (data.hvac_mode) ac.setHvacMode(data.hvac_mode);
          if (data.temperature === undefined) throw protocol.GreeError('bad_request', 'temperature is needed');
          ac.setTargetTemperature(data.temperature);
          break;
        case 'turn_on':
          ac.set('Pow', 1);
          break;
        case 'turn_off':
          ac.set('Pow', 0);
          break;
        case 'toggle':
          ac.set('Pow', ac.power() ? 0 : 1);
          break;
        case 'set_fan_mode':
          ac.setFanMode(data.fan_mode);
          break;
        case 'set_preset_mode':
          ac.setPresetMode(data.preset_mode);
          break;
        case 'set_swing_mode':
          ac.setSwingMode(data.swing_mode);
          break;
        case 'set_swing_horizontal_mode':
          ac.setSwingHorizontalMode(data.swing_horizontal_mode);
          break;
        default:
          throw protocol.GreeError('unsupported', 'the air conditioner has no ' + call.service);
      }
    } else {
      var entry = SWITCHES.filter(function (item) {
        return 'switch.gree_' + mac + '_' + item.key === call.entityId;
      })[0];
      var on = call.service === 'toggle' ? !ac.get(entry.property) : call.service === 'turn_on';
      ac.set(entry.property, on ? entry.on || 1 : 0);
    }
    return ac.push().then(show, function (error) {
      show();
      throw error;
    });
  }

  if (settings.handle === true) store.handle(handle);
  schedule();

  return {
    entityIds: entityIds,
    refresh: refresh,
    handle: handle,
    close: function () {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      if (settings.handle === true) store.handle(null);
    }
  };
}

module.exports = {
  COLUMNS: COLUMNS,
  TEMP_MIN: TEMP_MIN,
  TEMP_MAX: TEMP_MAX,
  TEMP_MIN_F: TEMP_MIN_F,
  TEMP_MAX_F: TEMP_MAX_F,
  FAN_MODES: FAN_MODES,
  PRESET_MODES: PRESET_MODES,
  SWING_MODES: SWING_MODES,
  SWING_HORIZONTAL_MODES: SWING_HORIZONTAL_MODES,
  SWITCHES: SWITCHES,
  AirConditioner: AirConditioner,
  attach: attach
};
