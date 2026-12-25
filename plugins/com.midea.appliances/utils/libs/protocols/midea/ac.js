// A Midea air conditioner (appliance type 0xAC): the status query (0x41),
// the general set (0x40), the C0 status and A1 notification bodies, and the
// entities of Home Assistant's midea integration for it (climate, outdoor
// temperature, prompt tone and anion switches).

'use strict';

var protocol = require('./protocol.js');

var TYPE = 0xac;
var TEMP_MIN = 16;
var TEMP_MAX = 30;
var HVAC = { 1: 'auto', 2: 'cool', 3: 'dry', 4: 'heat', 5: 'fan_only' };
var DRY_MODE = 3;
var FAN_SPEEDS = { silent: 20, low: 40, medium: 60, high: 80, full: 100, auto: 102 };
var FAN_MODES = ['silent', 'low', 'medium', 'high', 'full', 'auto'];
var SWING_MODES = ['off', 'vertical', 'horizontal', 'both'];
var PRESETS = { away: 'frost_protect', comfort: 'comfort_mode', sleep: 'sleep_mode', eco: 'eco_mode', boost: 'boost_mode' };
var PRESET_MODES = ['none', 'comfort', 'eco', 'boost', 'sleep', 'away'];
var EXCLUSIVE = ['boost_mode', 'power_saving', 'sleep_mode', 'eco_mode', 'comfort_mode', 'frost_protect'];

var serial = 0;
function nextId() {
  serial = serial + 1 >= 254 ? 1 : serial + 1;
  return serial;
}

function temperature(integer, decimal) {
  if (integer === 0xff) return null;
  var value = (integer - 50) / 2;
  if (!decimal) return value;
  var whole = value < 0 ? Math.ceil(value) : Math.floor(value);
  return value < 0 ? whole - decimal * 0.1 : whole + decimal * 0.1;
}

function queryBody() {
  var fields = new Uint8Array(19);
  fields[0] = 0x81;
  fields[2] = 0xff;
  return protocol.applianceBody(0x41, fields, nextId());
}

/** The general set (0x40) for a full state. */
function setBody(state) {
  var f = new Uint8Array(22);
  var target = state.target_temperature === null || state.target_temperature === undefined ? 20 : state.target_temperature;
  f[0] = (state.power ? 0x01 : 0) | (state.prompt_tone !== false ? 0x40 : 0);
  f[1] = ((state.mode << 5) & 0xe0) | (Math.floor(target) & 0x0f) | (Math.round(target * 2) % 2 !== 0 ? 0x10 : 0);
  f[2] = (state.fan_speed === undefined || state.fan_speed === null ? 102 : state.fan_speed) & 0x7f;
  f[6] = 0x30 | (state.swing_vertical ? 0x0c : 0) | (state.swing_horizontal ? 0x03 : 0);
  f[7] = (state.boost_mode ? 0x20 : 0) | (state.power_saving ? 0x08 : 0) | (state.follow_me ? 0x80 : 0);
  f[8] = (state.smart_eye ? 0x01 : 0) | (state.dry ? 0x04 : 0) | (state.aux_heating ? 0x08 : 0) | (state.eco_mode ? 0x80 : 0) | (state.anion ? 0x20 : 0);
  f[9] = (state.temp_fahrenheit ? 0x04 : 0) | (state.sleep_mode ? 0x01 : 0) | (state.boost_mode ? 0x02 : 0);
  f[16] = state.natural_wind ? 0x40 : 0;
  f[20] = state.frost_protect ? 0x80 : 0;
  f[21] = state.comfort_mode ? 0x01 : 0;
  return protocol.applianceBody(0x40, f, nextId());
}

/** The fields of a C0 (status) body. */
function parseC0(b) {
  if (b.length < 23) return null;
  var state = {
    power: (b[1] & 0x01) !== 0,
    mode: (b[2] & 0xe0) >> 5,
    target_temperature: (b[2] & 0x0f) + 16 + (b[2] & 0x10 ? 0.5 : 0),
    fan_speed: b[3] & 0x7f,
    swing_vertical: (b[7] & 0x0c) !== 0,
    swing_horizontal: (b[7] & 0x03) !== 0,
    boost_mode: (b[8] & 0x20) !== 0 || (b[10] & 0x02) !== 0,
    power_saving: (b[8] & 0x08) !== 0,
    follow_me: (b[8] & 0x80) !== 0,
    smart_eye: (b[8] & 0x40) !== 0,
    natural_wind: (b[9] & 0x02) !== 0,
    dry: (b[9] & 0x04) !== 0,
    aux_heating: (b[9] & 0x08) !== 0,
    eco_mode: (b[9] & 0x10) !== 0,
    anion: (b[9] & 0x20) !== 0,
    temp_fahrenheit: (b[10] & 0x04) !== 0,
    sleep_mode: (b[10] & 0x01) !== 0,
    indoor_temperature: temperature(b[11], b[15] & 0x0f),
    outdoor_temperature: temperature(b[12], b[15] >> 4),
    full_dust: (b[13] & 0x20) !== 0,
    screen_display: (b[14] & 0x70) !== 0x70,
    frost_protect: (b[21] & 0x80) !== 0,
    comfort_mode: (b[22] & 0x01) !== 0
  };
  return state;
}

/** The temperatures and humidity of an A1 (notification) body. */
function parseA1(b) {
  if (b.length < 19) return null;
  var state = { indoor_temperature: temperature(b[13], b[18] & 0x0f), outdoor_temperature: temperature(b[14], b[18] >> 4) };
  if (b[17] !== 0 && b[17] !== 0xff) state.indoor_humidity = b[17];
  return state;
}

/** The state an AA frame of an air conditioner carries, or null. */
function parse(frame) {
  if (frame.type !== TYPE || frame.body.length === 0) return null;
  var kind = frame.body[0];
  var M = protocol.MESSAGE;
  if (kind === 0xc0 && (frame.messageType === M.query || frame.messageType === M.set || frame.messageType === M.notify1 || frame.messageType === M.notify2)) {
    return parseC0(frame.body);
  }
  if (kind === 0xa1 && frame.messageType === M.notify2) return parseA1(frame.body);
  return null;
}

/** An air conditioner over a MideaDevice. */
function AirConditioner(device) {
  var self = this;
  this.device = device;
  this.state = { prompt_tone: true };
  this.known = false;
  this.listeners = [];
  device.onFrame(function (frame) {
    var change = parse(frame);
    if (change) self.apply(change);
  });
}

AirConditioner.prototype.apply = function (change) {
  for (var name in change) if (Object.prototype.hasOwnProperty.call(change, name)) this.state[name] = change[name];
  if (change.power !== undefined) this.known = true;
  this.listeners.slice().forEach(function (listener) {
    listener();
  });
};

AirConditioner.prototype.onChange = function (listener) {
  this.listeners.push(listener);
};

function isStatus(frame) {
  return frame.type === TYPE && frame.body[0] === 0xc0 ? frame : undefined;
}

AirConditioner.prototype.frame = function (messageType, body) {
  return protocol.frame(TYPE, this.device.version, messageType, body);
};

/** Reads the status (C0). */
AirConditioner.prototype.update = function () {
  var self = this;
  return this.device.request(this.frame(protocol.MESSAGE.query, queryBody()), isStatus).then(function () {
    return self.state;
  });
};

/** Sends the state with `change` applied (the same rules as midea-local); resolves with the reported status. */
AirConditioner.prototype.set = function (change) {
  var next = {};
  var name;
  for (name in this.state) if (Object.prototype.hasOwnProperty.call(this.state, name)) next[name] = this.state[name];
  var exclusive = Object.keys(change).some(function (key) {
    return EXCLUSIVE.indexOf(key) >= 0;
  });
  if (exclusive) EXCLUSIVE.forEach(function (key) {
    next[key] = false;
  });
  for (name in change) if (Object.prototype.hasOwnProperty.call(change, name)) next[name] = change[name];
  if (change.mode !== undefined) {
    next.power = true;
    next.dry = false;
    if (this.state.mode === DRY_MODE) next.fan_speed = 102;
  }
  var self = this;
  return this.device.request(this.frame(protocol.MESSAGE.set, setBody(next)), isStatus).then(
    function () {
      return self.state;
    },
    function (error) {
      // Some units do not answer a set; the next query shows the result.
      if (error.code !== 'timeout') throw error;
      self.apply(next);
      return self.state;
    }
  );
};

AirConditioner.prototype.hvacMode = function () {
  if (!this.known) return null;
  return this.state.power ? HVAC[this.state.mode] || null : 'off';
};

AirConditioner.prototype.fanMode = function () {
  var speed = this.state.fan_speed;
  if (speed === undefined) return null;
  if (speed >= 102) return 'auto';
  if (speed >= 100) return 'full';
  if (speed >= 80) return 'high';
  if (speed >= 60) return 'medium';
  if (speed >= 40) return 'low';
  return 'silent';
};

AirConditioner.prototype.swingMode = function () {
  var v = this.state.swing_vertical;
  var h = this.state.swing_horizontal;
  if (v === undefined) return null;
  return v && h ? 'both' : v ? 'vertical' : h ? 'horizontal' : 'off';
};

AirConditioner.prototype.presetMode = function () {
  for (var preset in PRESETS) if (this.state[PRESETS[preset]]) return preset;
  return 'none';
};

/**
 * Puts the air conditioner into an entities store. `options`: `deviceId`,
 * `name`, `model`, `key` (entity id part). Returns `{ entityIds, show(),
 * handle(call) }`.
 */
function attach(store, ac, options) {
  var settings = options || {};
  var key = settings.key || 'midea_' + ac.device.deviceId;
  var deviceId = settings.deviceId || 'midea-' + ac.device.deviceId;
  var climateId = 'climate.' + key;
  var outdoorId = 'sensor.' + key + '_outdoor_temperature';
  var toneId = 'switch.' + key + '_prompt_tone';
  var anionId = 'switch.' + key + '_anion';
  store.setDevice({ deviceId: deviceId, name: settings.name || 'Midea', manufacturer: 'Midea', model: settings.model || 'Air conditioner' });
  store.add({
    entityId: climateId,
    deviceId: deviceId,
    name: { en: 'Air conditioner', zh: '空调' },
    state: null,
    attributes: {
      hvac_modes: ['off', 'auto', 'cool', 'dry', 'heat', 'fan_only'],
      fan_modes: FAN_MODES.slice(),
      swing_modes: SWING_MODES.slice(),
      preset_modes: PRESET_MODES.slice(),
      min_temp: TEMP_MIN,
      max_temp: TEMP_MAX,
      target_temp_step: 0.5,
      temperature_unit: '°C',
      supported_features: 1 | 8 | 16 | 32 | 128 | 256
    },
    available: false
  });
  store.add({
    entityId: outdoorId,
    deviceId: deviceId,
    name: { en: 'Outdoor temperature', zh: '室外温度' },
    state: null,
    attributes: { device_class: 'temperature', unit_of_measurement: '°C', state_class: 'measurement' },
    available: false
  });
  store.add({ entityId: toneId, deviceId: deviceId, name: { en: 'Prompt tone', zh: '提示音' }, state: null, attributes: {}, available: false });
  store.add({ entityId: anionId, deviceId: deviceId, name: { en: 'Anion', zh: '负离子' }, state: null, attributes: {}, available: false });

  function show() {
    var s = ac.state;
    var attributes = {
      temperature: s.target_temperature === undefined ? null : s.target_temperature,
      current_temperature: s.indoor_temperature === undefined ? null : s.indoor_temperature,
      fan_mode: ac.fanMode(),
      swing_mode: ac.swingMode(),
      preset_mode: ac.presetMode()
    };
    if (s.indoor_humidity !== undefined) attributes.current_humidity = s.indoor_humidity;
    store.update({ entityId: climateId, state: ac.hvacMode(), attributes: attributes, available: true });
    store.update({ entityId: outdoorId, state: s.outdoor_temperature === undefined ? null : s.outdoor_temperature, available: true });
    store.update({ entityId: toneId, state: s.prompt_tone ? 'on' : 'off', available: true });
    store.update({ entityId: anionId, state: s.anion === undefined ? null : s.anion ? 'on' : 'off', available: true });
  }
  ac.onChange(show);

  function handle(call) {
    var data = call.data || {};
    var on = call.service === 'toggle' ? null : call.service === 'turn_on';
    if (call.entityId === toneId) {
      ac.apply({ prompt_tone: on === null ? !ac.state.prompt_tone : on });
      return Promise.resolve();
    }
    if (call.entityId === anionId) return ac.set({ anion: on === null ? !ac.state.anion : on });
    switch (call.service) {
      case 'turn_on':
        return ac.set({ power: true });
      case 'turn_off':
        return ac.set({ power: false });
      case 'toggle':
        return ac.set({ power: !ac.state.power });
      case 'set_hvac_mode':
        if (data.hvac_mode === 'off') return ac.set({ power: false });
        return ac.set({ mode: modeOf(data.hvac_mode) });
      case 'set_temperature': {
        if (data.hvac_mode === 'off') return ac.set({ power: false });
        var target = Math.round(Number(data.temperature) * 2) / 2;
        if (!(target >= TEMP_MIN && target <= TEMP_MAX)) return Promise.reject(protocol.MideaError('bad_request', 'the target is out of range'));
        var change = { target_temperature: target };
        if (data.hvac_mode) {
          change.power = true;
          change.mode = modeOf(data.hvac_mode);
        }
        return ac.set(change);
      }
      case 'set_fan_mode':
        if (FAN_SPEEDS[data.fan_mode] === undefined) return Promise.reject(protocol.MideaError('bad_request', 'unknown fan mode ' + data.fan_mode));
        return ac.set({ fan_speed: FAN_SPEEDS[data.fan_mode] });
      case 'set_swing_mode':
        return ac.set({
          swing_vertical: data.swing_mode === 'vertical' || data.swing_mode === 'both',
          swing_horizontal: data.swing_mode === 'horizontal' || data.swing_mode === 'both'
        });
      case 'set_preset_mode': {
        if (data.preset_mode === 'none') {
          var current = PRESETS[ac.presetMode()];
          var clear = {};
          if (current) clear[current] = false;
          return current ? ac.set(clear) : Promise.resolve();
        }
        if (!PRESETS[data.preset_mode]) return Promise.reject(protocol.MideaError('bad_request', 'unknown preset ' + data.preset_mode));
        var preset = {};
        preset[PRESETS[data.preset_mode]] = true;
        return ac.set(preset);
      }
      default:
        return Promise.reject(protocol.MideaError('unsupported', 'the air conditioner has no ' + call.service));
    }
  }

  return { entityIds: [climateId, outdoorId, toneId, anionId], show: show, handle: handle };
}

function modeOf(hvacMode) {
  for (var key in HVAC) if (HVAC[key] === hvacMode) return Number(key);
  throw protocol.MideaError('bad_request', 'unknown HVAC mode ' + hvacMode);
}

module.exports = {
  TYPE: TYPE,
  FAN_SPEEDS: FAN_SPEEDS,
  FAN_MODES: FAN_MODES,
  SWING_MODES: SWING_MODES,
  PRESET_MODES: PRESET_MODES,
  queryBody: queryBody,
  setBody: setBody,
  parseC0: parseC0,
  parseA1: parseA1,
  parse: parse,
  AirConditioner: AirConditioner,
  attach: attach
};
