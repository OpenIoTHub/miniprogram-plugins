// A Midea dehumidifier (appliance type 0xA1): the status query (0x41), the
// set (0x48) and the status body. Home Assistant shows it as a humidifier
// entity; the entities library has no humidifier platform, so the same
// controls are a power switch, mode and fan selects, a target humidity
// number, child lock, anion and swing switches, humidity and temperature
// sensors and a tank-full binary sensor.

'use strict';

var protocol = require('./protocol.js');

var TYPE = 0xa1;
var MODES = { 1: 'manual', 2: 'continuous', 3: 'auto', 4: 'clothes_dry', 5: 'shoes_dry', 10: 'silent', 11: 'auto' };
var MODE_OPTIONS = ['manual', 'continuous', 'auto', 'clothes_dry', 'shoes_dry', 'silent'];
var SPEEDS = { 1: 'lowest', 40: 'low', 60: 'medium', 80: 'high', 102: 'auto' };
var SPEED_OPTIONS = ['lowest', 'low', 'medium', 'high', 'auto'];
var HUMIDITY_MIN = 35;
var HUMIDITY_MAX = 85;

var serial = 0;
function nextId() {
  serial = serial + 1 >= 100 ? 1 : serial + 1;
  return serial;
}

function codeOf(table, name) {
  for (var key in table) if (table[key] === name) return Number(key);
  return null;
}

function queryBody() {
  var fields = new Uint8Array(19);
  fields[0] = 0x81;
  fields[2] = 0xff;
  return protocol.applianceBody(0x41, fields, nextId());
}

function setBody(state) {
  var f = new Uint8Array(20);
  f[0] = (state.power ? 0x01 : 0) | (state.prompt_tone ? 0x40 : 0) | 0x02;
  f[1] = state.mode || 1;
  f[2] = state.fan_speed || 40;
  f[6] = state.target_humidity || 40;
  f[7] = state.child_lock ? 0x80 : 0;
  f[8] = (state.anion ? 0x40 : 0) | (state.pump ? 0x08 : 0) | (state.pump_enable ? 0x10 : 0);
  f[9] = state.swing ? 0x08 : 0;
  f[12] = state.water_level_set || 50;
  return protocol.applianceBody(0x48, f, nextId());
}

function parseBody(b) {
  if (b.length < 22) return null;
  var fan = b[3] & 0x7f;
  var tank = b[10] & 0x7f;
  var level = b[15];
  return {
    power: (b[1] & 0x01) !== 0,
    mode: b[2] & 0x0f,
    fan_speed: fan >= 5 ? fan : 1,
    target_humidity: Math.max(b[7], HUMIDITY_MIN),
    child_lock: (b[8] & 0x80) !== 0,
    anion: (b[9] & 0x40) !== 0,
    pump: (b[9] & 0x08) !== 0,
    pump_enable: (b[9] & 0x10) !== 0,
    filter_cleaning_reminder: (b[9] & 0x80) !== 0,
    tank: tank,
    water_level_set: level,
    current_humidity: b[16],
    current_temperature: (b[17] - 50) / 2,
    swing: (b[19] & 0x20) !== 0,
    error_code: b[21],
    tank_full: tank ? tank >= level : false
  };
}

/** The state an AA frame of a dehumidifier carries, or null. */
function parse(frame) {
  if (frame.type !== TYPE || frame.body.length === 0) return null;
  var M = protocol.MESSAGE;
  var kind = frame.body[0];
  if (kind === 0xb0 || kind === 0xb1 || kind === 0xb5) return null;
  if (frame.messageType === M.query || frame.messageType === M.set || frame.messageType === M.notify1) return parseBody(frame.body);
  if (frame.messageType === M.notify2 && kind === 0xa0) return parseBody(frame.body);
  return null;
}

function Dehumidifier(device) {
  var self = this;
  this.device = device;
  this.state = { prompt_tone: false };
  this.known = false;
  this.listeners = [];
  device.onFrame(function (frame) {
    var change = parse(frame);
    if (change) self.apply(change);
  });
}

Dehumidifier.prototype.apply = function (change) {
  for (var name in change) if (Object.prototype.hasOwnProperty.call(change, name)) this.state[name] = change[name];
  if (change.power !== undefined) this.known = true;
  this.listeners.slice().forEach(function (listener) {
    listener();
  });
};

Dehumidifier.prototype.onChange = function (listener) {
  this.listeners.push(listener);
};

function isStatus(frame) {
  return parse(frame) ? frame : undefined;
}

Dehumidifier.prototype.update = function () {
  var self = this;
  var frame = protocol.frame(TYPE, this.device.version, protocol.MESSAGE.query, queryBody());
  return this.device.request(frame, isStatus).then(function () {
    return self.state;
  });
};

Dehumidifier.prototype.set = function (change) {
  var next = {};
  var name;
  for (name in this.state) if (Object.prototype.hasOwnProperty.call(this.state, name)) next[name] = this.state[name];
  for (name in change) if (Object.prototype.hasOwnProperty.call(change, name)) next[name] = change[name];
  var self = this;
  var frame = protocol.frame(TYPE, this.device.version, protocol.MESSAGE.set, setBody(next));
  return this.device.request(frame, isStatus).then(
    function () {
      return self.state;
    },
    function (error) {
      if (error.code !== 'timeout') throw error;
      self.apply(next);
      return self.state;
    }
  );
};

function attach(store, unit, options) {
  var settings = options || {};
  var key = settings.key || 'midea_' + unit.device.deviceId;
  var deviceId = settings.deviceId || 'midea-' + unit.device.deviceId;
  var ids = {
    power: 'switch.' + key + '_power',
    mode: 'select.' + key + '_mode',
    fan: 'select.' + key + '_fan_speed',
    target: 'number.' + key + '_target_humidity',
    child_lock: 'switch.' + key + '_child_lock',
    anion: 'switch.' + key + '_anion',
    swing: 'switch.' + key + '_swing',
    prompt_tone: 'switch.' + key + '_prompt_tone',
    humidity: 'sensor.' + key + '_humidity',
    temperature: 'sensor.' + key + '_temperature',
    tank_full: 'binary_sensor.' + key + '_tank_full'
  };
  store.setDevice({ deviceId: deviceId, name: settings.name || 'Midea', manufacturer: 'Midea', model: settings.model || 'Dehumidifier' });
  function add(id, name, attributes) {
    store.add({ entityId: id, deviceId: deviceId, name: name, state: null, attributes: attributes || {}, available: false });
  }
  add(ids.power, { en: 'Power', zh: '电源' }, { device_class: 'switch' });
  add(ids.mode, { en: 'Mode', zh: '模式' }, { options: MODE_OPTIONS.slice() });
  add(ids.fan, { en: 'Fan speed', zh: '风速' }, { options: SPEED_OPTIONS.slice() });
  add(ids.target, { en: 'Target humidity', zh: '目标湿度' }, { min: HUMIDITY_MIN, max: HUMIDITY_MAX, step: 5, mode: 'slider', unit_of_measurement: '%', device_class: 'humidity' });
  add(ids.child_lock, { en: 'Child lock', zh: '童锁' });
  add(ids.anion, { en: 'Anion', zh: '负离子' });
  add(ids.swing, { en: 'Swing', zh: '摆风' });
  add(ids.prompt_tone, { en: 'Prompt tone', zh: '提示音' });
  add(ids.humidity, { en: 'Humidity', zh: '湿度' }, { device_class: 'humidity', unit_of_measurement: '%', state_class: 'measurement' });
  add(ids.temperature, { en: 'Temperature', zh: '温度' }, { device_class: 'temperature', unit_of_measurement: '°C', state_class: 'measurement' });
  add(ids.tank_full, { en: 'Tank full', zh: '水箱满' }, { device_class: 'problem' });

  function onOff(value) {
    return value === undefined ? null : value ? 'on' : 'off';
  }

  function show() {
    var s = unit.state;
    store.update({ entityId: ids.power, state: unit.known ? onOff(s.power) : null, available: true });
    store.update({ entityId: ids.mode, state: MODES[s.mode] || null, available: true });
    store.update({ entityId: ids.fan, state: SPEEDS[s.fan_speed] || null, available: true });
    store.update({ entityId: ids.target, state: s.target_humidity === undefined ? null : s.target_humidity, available: true });
    store.update({ entityId: ids.child_lock, state: onOff(s.child_lock), available: true });
    store.update({ entityId: ids.anion, state: onOff(s.anion), available: true });
    store.update({ entityId: ids.swing, state: onOff(s.swing), available: true });
    store.update({ entityId: ids.prompt_tone, state: onOff(s.prompt_tone), available: true });
    store.update({ entityId: ids.humidity, state: s.current_humidity === undefined ? null : s.current_humidity, available: true });
    store.update({ entityId: ids.temperature, state: s.current_temperature === undefined ? null : s.current_temperature, available: true });
    store.update({ entityId: ids.tank_full, state: onOff(s.tank_full), available: true });
  }
  unit.onChange(show);

  function handle(call) {
    var data = call.data || {};
    var s = unit.state;
    var switches = { power: 'power', child_lock: 'child_lock', anion: 'anion', swing: 'swing', prompt_tone: 'prompt_tone' };
    for (var name in switches) {
      if (ids[name] !== call.entityId) continue;
      var value = call.service === 'toggle' ? !s[switches[name]] : call.service === 'turn_on';
      var change = {};
      change[switches[name]] = value;
      if (name === 'prompt_tone') {
        unit.apply(change);
        return Promise.resolve();
      }
      return unit.set(change);
    }
    if (call.entityId === ids.mode || call.entityId === ids.fan) {
      var options = call.entityId === ids.mode ? MODE_OPTIONS : SPEED_OPTIONS;
      var table = call.entityId === ids.mode ? MODES : SPEEDS;
      var current = table[call.entityId === ids.mode ? s.mode : s.fan_speed];
      var index = options.indexOf(current);
      var option;
      if (call.service === 'select_option') option = data.option;
      else if (call.service === 'select_first') option = options[0];
      else if (call.service === 'select_last') option = options[options.length - 1];
      else if (call.service === 'select_next') option = options[index + 1 < options.length ? index + 1 : data.cycle === false ? options.length - 1 : 0];
      else if (call.service === 'select_previous') option = options[index > 0 ? index - 1 : data.cycle === false ? 0 : options.length - 1];
      var code = codeOf(table, option);
      if (code === null) return Promise.reject(protocol.MideaError('bad_request', 'unknown option ' + option));
      return unit.set(call.entityId === ids.mode ? { mode: code } : { fan_speed: code });
    }
    if (call.entityId === ids.target && call.service === 'set_value') {
      var target = Math.round(Number(data.value));
      if (!(target >= HUMIDITY_MIN && target <= HUMIDITY_MAX)) return Promise.reject(protocol.MideaError('bad_request', 'the target is out of range'));
      return unit.set({ target_humidity: target });
    }
    return Promise.reject(protocol.MideaError('unsupported', call.entityId + ' has no ' + call.service));
  }

  var entityIds = Object.keys(ids).map(function (name) {
    return ids[name];
  });
  return { entityIds: entityIds, show: show, handle: handle };
}

module.exports = {
  TYPE: TYPE,
  MODES: MODES,
  SPEEDS: SPEEDS,
  queryBody: queryBody,
  setBody: setBody,
  parseBody: parseBody,
  parse: parse,
  Dehumidifier: Dehumidifier,
  attach: attach
};
