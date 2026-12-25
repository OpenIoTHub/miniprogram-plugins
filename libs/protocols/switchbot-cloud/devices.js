// What a SwitchBot device of the cloud is as entities: one kind per family
// of deviceType (remoteType for infrared remotes), the entities of the kind
// plus a sensor for every reading its status has, the state from a status,
// and the commands that carry out a call. Field names and commands are the
// API's device documents (v1.1).

'use strict';

var entities = require('../../entities/index.js');

var COVER = entities.FEATURES.cover;

/** Readings any status may carry, as sensors. */
var READINGS = [
  { key: 'temperature', name: { en: 'Temperature', zh: '温度' }, device_class: 'temperature', unit: '°C', precision: 1 },
  { key: 'humidity', name: { en: 'Humidity', zh: '湿度' }, device_class: 'humidity', unit: '%' },
  { key: 'CO2', name: { en: 'CO₂', zh: '二氧化碳' }, device_class: 'carbon_dioxide', unit: 'ppm' },
  { key: 'lightLevel', name: { en: 'Light level', zh: '光照等级' } },
  { key: 'battery', name: { en: 'Battery', zh: '电量' }, device_class: 'battery', unit: '%' },
  { key: 'voltage', name: { en: 'Voltage', zh: '电压' }, device_class: 'voltage', unit: 'V', precision: 1 },
  { key: 'electricCurrent', name: { en: 'Current', zh: '电流' }, device_class: 'current', unit: 'mA' },
  { key: 'power', name: { en: 'Power', zh: '功率' }, device_class: 'power', unit: 'W', precision: 1 },
  { key: 'weight', name: { en: 'Power', zh: '功率' }, device_class: 'power', unit: 'W', precision: 1 },
];

var POWER = { en: 'Power', zh: '电源' };

/** Buttons of infrared remotes by remoteType: [command, en, zh]. turnOn and turnOff come with every type but Others. */
var REMOTE_BUTTONS = {
  tv: [
    ['volumeAdd', 'Volume up', '音量加'],
    ['volumeSub', 'Volume down', '音量减'],
    ['channelAdd', 'Next channel', '下一频道'],
    ['channelSub', 'Previous channel', '上一频道'],
  ],
  speaker: [
    ['volumeAdd', 'Volume up', '音量加'],
    ['volumeSub', 'Volume down', '音量减'],
    ['setMute', 'Mute', '静音'],
    ['Play', 'Play', '播放'],
    ['Pause', 'Pause', '暂停'],
  ],
  dvd: [
    ['setMute', 'Mute', '静音'],
    ['Play', 'Play', '播放'],
    ['Pause', 'Pause', '暂停'],
    ['Stop', 'Stop', '停止'],
    ['Previous', 'Previous', '上一曲'],
    ['Next', 'Next', '下一曲'],
  ],
  fan: [
    ['lowSpeed', 'Low speed', '低速'],
    ['middleSpeed', 'Medium speed', '中速'],
    ['highSpeed', 'High speed', '高速'],
    ['swing', 'Swing', '摆头'],
  ],
  light: [
    ['brightnessUp', 'Brighter', '调亮'],
    ['brightnessDown', 'Dimmer', '调暗'],
  ],
};

function normalize(type) {
  return String(type || '')
    .toLowerCase()
    .replace(/[\s()_-]+/g, '');
}

/**
 * The kind of a device of the list: `bot`, `plug`, `relay`, `curtain`,
 * `roller`, `light`, `lock`, `humidifier`, `contact`, `motion`, `leak`,
 * `meter`, `remote`, `custom` (a remote of learned buttons only, which the
 * API cannot list), or `other` (readings only).
 */
function kindOf(device) {
  var type = normalize(device.type);
  if (device.remote) return type === 'others' || type.indexOf('diy') === 0 ? 'custom' : 'remote';
  if (type === 'bot') return 'bot';
  if (/^(plug|outdoorplug)/.test(type)) return 'plug';
  if (/^relayswitch1(pm)?$/.test(type)) return 'relay';
  if (/^curtain/.test(type)) return 'curtain';
  if (type === 'rollershade') return 'roller';
  if (/^(colorbulb|striplight|ceilinglight)/.test(type)) return 'light';
  if (/^smartlock/.test(type)) return 'lock';
  if (type === 'humidifier') return 'humidifier';
  if (type === 'contactsensor') return 'contact';
  if (type === 'motionsensor') return 'motion';
  if (type === 'waterdetector') return 'leak';
  if (/^(meter|woiosensor|outdoormeter|hub2|hub3)/.test(type)) return 'meter';
  return 'other';
}

/** Colour modes of a light by its type: Color Bulb and Strip Light 3 both, Strip Light colour, Ceiling Light colour temperature. */
function colorModesOf(device) {
  var type = normalize(device.type);
  if (/^(colorbulb|striplight3)/.test(type)) return ['color_temp', 'rgb'];
  if (/^striplight/.test(type)) return ['rgb'];
  return ['color_temp'];
}

function remoteGroup(type) {
  var value = normalize(type);
  if (/^(tv|iptv|streamer|iptvstreamer|settopbox)$/.test(value)) return 'tv';
  if (value === 'speaker') return 'speaker';
  if (value === 'dvd' || value === 'dvdplayer') return 'dvd';
  if (value === 'fan') return 'fan';
  if (value === 'light') return 'light';
  return null;
}

function isNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

/**
 * The entities of a device: [{ entityId, domain, name, attributes, role,
 * command? }]. `role` says where the state comes from (see stateOf);
 * buttons carry their command. `status` (may be null) adds a sensor per
 * reading present.
 */
function entitiesOf(device, objectId, status) {
  var kind = kindOf(device);
  var list = [];
  function add(domain, suffix, name, attributes, role, extra) {
    var entity = { entityId: domain + '.' + objectId + (suffix ? '_' + suffix : ''), domain: domain, name: name, attributes: attributes || {}, role: role };
    if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) entity[key] = extra[key];
    list.push(entity);
  }
  if (kind === 'bot' || kind === 'plug' || kind === 'relay') {
    add('switch', '', POWER, { device_class: kind === 'plug' ? 'outlet' : 'switch' }, kind === 'relay' ? 'switchStatus' : 'power');
  } else if (kind === 'curtain' || kind === 'roller') {
    add(
      'cover',
      '',
      { en: 'Position', zh: '位置' },
      {
        device_class: kind === 'curtain' ? 'curtain' : 'shade',
        supported_features: COVER.OPEN | COVER.CLOSE | COVER.SET_POSITION | (kind === 'curtain' ? COVER.STOP : 0),
      },
      'cover'
    );
  } else if (kind === 'light') {
    var modes = colorModesOf(device);
    add(
      'light',
      '',
      { en: 'Light', zh: '灯' },
      { supported_color_modes: modes, color_mode: modes[modes.length - 1], min_color_temp_kelvin: 2700, max_color_temp_kelvin: 6500 },
      'light'
    );
  } else if (kind === 'lock') {
    add('lock', '', { en: 'Lock', zh: '门锁' }, {}, 'lock');
    if (status && status.doorState !== undefined) add('binary_sensor', 'door', { en: 'Door', zh: '门' }, { device_class: 'door' }, 'doorState');
  } else if (kind === 'humidifier') {
    add('switch', '', POWER, { device_class: 'switch' }, 'power');
    add('number', 'mist', { en: 'Mist level', zh: '雾量' }, { min: 0, max: 100, step: 1, unit_of_measurement: '%', mode: 'slider' }, 'nebulizationEfficiency');
    add('binary_sensor', 'water', { en: 'Water tank empty', zh: '水箱缺水' }, { device_class: 'problem' }, 'lackWater');
  } else if (kind === 'contact') {
    add('binary_sensor', 'contact', { en: 'Contact', zh: '门窗' }, { device_class: 'door' }, 'openState');
    add('binary_sensor', 'motion', { en: 'Motion', zh: '有人移动' }, { device_class: 'motion' }, 'moveDetected');
  } else if (kind === 'motion') {
    add('binary_sensor', 'motion', { en: 'Motion', zh: '有人移动' }, { device_class: 'motion' }, 'moveDetected');
  } else if (kind === 'leak') {
    add('binary_sensor', 'leak', { en: 'Leak', zh: '漏水' }, { device_class: 'moisture' }, 'leak');
  } else if (kind === 'remote') {
    add('button', 'on', { en: 'Turn on', zh: '开' }, {}, 'button', { command: 'turnOn' });
    add('button', 'off', { en: 'Turn off', zh: '关' }, {}, 'button', { command: 'turnOff' });
    var buttons = REMOTE_BUTTONS[remoteGroup(device.type)] || [];
    for (var b = 0; b < buttons.length; b++) {
      add('button', entities.slug(buttons[b][0]), { en: buttons[b][1], zh: buttons[b][2] }, {}, 'button', { command: buttons[b][0] });
    }
  }
  if (status && !device.remote) {
    for (var r = 0; r < READINGS.length; r++) {
      var reading = READINGS[r];
      if (!isNumber(status[reading.key])) continue;
      var attributes = { state_class: 'measurement' };
      if (reading.device_class) attributes.device_class = reading.device_class;
      if (reading.unit) attributes.unit_of_measurement = reading.unit;
      if (reading.precision !== undefined) attributes.suggested_display_precision = reading.precision;
      add('sensor', entities.slug(reading.key), reading.name, attributes, 'reading', { key: reading.key });
    }
  }
  return list;
}

function onOff(value) {
  return String(value).toLowerCase() === 'on' ? 'on' : String(value).toLowerCase() === 'off' ? 'off' : null;
}

/** The store update of one entity from a status, or null when the status says nothing about it. */
function stateOf(entity, status, memory) {
  var value;
  switch (entity.role) {
    case 'power':
      value = onOff(status.power !== undefined ? status.power : status.powerState);
      return value === null ? null : { state: value };
    case 'switchStatus':
      return status.switchStatus === undefined ? null : { state: Number(status.switchStatus) === 1 ? 'on' : 'off' };
    case 'cover': {
      if (status.slidePosition === undefined || status.slidePosition === null || status.slidePosition === '') return null;
      var position = Math.max(0, Math.min(100, 100 - Number(status.slidePosition)));
      if (!isNumber(position)) return null;
      return { state: position > 0 ? 'open' : 'closed', attributes: { current_position: position } };
    }
    case 'light': {
      value = onOff(status.power !== undefined ? status.power : status.powerState);
      if (value === null) return null;
      var attributes = {};
      if (isNumber(status.brightness)) attributes.brightness = Math.round((Math.max(1, Math.min(100, status.brightness)) * 255) / 100);
      var rgb = typeof status.color === 'string' ? status.color.split(':').map(Number) : null;
      if (rgb && rgb.length === 3 && rgb.every(isNumber)) attributes.rgb_color = rgb;
      if (isNumber(status.colorTemperature) && status.colorTemperature > 0) attributes.color_temp_kelvin = status.colorTemperature;
      var modes = entity.attributes.supported_color_modes;
      if (memory && memory.colorMode && modes.indexOf(memory.colorMode) >= 0) attributes.color_mode = memory.colorMode;
      return { state: value, attributes: attributes };
    }
    case 'lock': {
      value = String(status.lockState || '').toLowerCase();
      if (value === 'locked' || value === 'unlocked' || value === 'jammed') return { state: value };
      return null;
    }
    case 'doorState':
      value = String(status.doorState || '').toLowerCase();
      return value === '' ? null : { state: value === 'opened' || value === 'open' ? 'on' : 'off' };
    case 'nebulizationEfficiency':
      return isNumber(status.nebulizationEfficiency) ? { state: status.nebulizationEfficiency } : null;
    case 'lackWater':
      return typeof status.lackWater === 'boolean' ? { state: status.lackWater ? 'on' : 'off' } : null;
    case 'openState':
      value = String(status.openState || '');
      return value === '' ? null : { state: value === 'close' ? 'off' : 'on' };
    case 'moveDetected':
      return typeof status.moveDetected === 'boolean' ? { state: status.moveDetected ? 'on' : 'off' } : null;
    case 'leak':
      return status.status === undefined ? null : { state: Number(status.status) === 1 ? 'on' : 'off' };
    case 'reading':
      return isNumber(status[entity.key]) ? { state: status[entity.key] } : null;
    default:
      return null;
  }
}

function clampKelvin(kelvin) {
  return Math.round(Math.max(2700, Math.min(6500, kelvin)));
}

/**
 * The commands that carry out `call` ({ service, data, entity }) on a
 * device of `kind`: [{ command, parameter?, commandType? }], and the colour
 * mode a light ends in (`colorMode`).
 */
function commandsOf(kind, entity, call, current) {
  var data = call.data || {};
  var service = call.service;
  var state = current ? current.state : null;
  if (entity.role === 'button') return { commands: [{ command: entity.command }] };
  if (entity.domain === 'switch') {
    var on = service === 'turn_on' || (service === 'toggle' && state !== 'on');
    return { commands: [{ command: on ? 'turnOn' : 'turnOff' }] };
  }
  if (entity.domain === 'number') {
    return { commands: [{ command: 'setMode', parameter: String(Math.round(Math.max(0, Math.min(100, Number(data.value))))) }] };
  }
  if (entity.domain === 'lock') return { commands: [{ command: service === 'unlock' ? 'unlock' : 'lock' }] };
  if (entity.domain === 'cover') {
    var position = service === 'open_cover' ? 100 : service === 'close_cover' ? 0 : service === 'set_cover_position' ? Number(data.position) : null;
    if (service === 'toggle') position = current && current.attributes && current.attributes.current_position > 0 ? 0 : 100;
    if (service === 'stop_cover') return { commands: [{ command: 'pause' }] };
    if (position === null || !isNumber(position)) return { commands: [] };
    var slide = 100 - Math.round(Math.max(0, Math.min(100, position)));
    if (kind === 'roller') return { commands: [{ command: 'setPosition', parameter: slide }] };
    if (slide === 0) return { commands: [{ command: 'turnOn' }] };
    if (slide === 100) return { commands: [{ command: 'turnOff' }] };
    return { commands: [{ command: 'setPosition', parameter: '0,ff,' + slide }] };
  }
  if (entity.domain === 'light') {
    if (service === 'turn_off' || (service === 'toggle' && state === 'on')) return { commands: [{ command: 'turnOff' }] };
    var commands = [];
    var colorMode = null;
    if (data.brightness === 0 || data.brightness_pct === 0) return { commands: [{ command: 'turnOff' }] };
    if (state !== 'on') commands.push({ command: 'turnOn' });
    var level = null;
    if (isNumber(data.brightness_pct)) level = data.brightness_pct;
    else if (isNumber(data.brightness)) level = (data.brightness * 100) / 255;
    if (level !== null) commands.push({ command: 'setBrightness', parameter: Math.max(1, Math.min(100, Math.round(level))) });
    var rgb = data.rgb_color || (data.hs_color ? entities.colors.hsToRgb(data.hs_color[0], data.hs_color[1]) : null);
    if (rgb) {
      commands.push({ command: 'setColor', parameter: rgb.map(function (part) { return Math.round(Math.max(0, Math.min(255, part))); }).join(':') });
      colorMode = 'rgb';
    } else if (isNumber(data.color_temp_kelvin)) {
      commands.push({ command: 'setColorTemperature', parameter: clampKelvin(data.color_temp_kelvin) });
      colorMode = 'color_temp';
    }
    if (commands.length === 0) commands.push({ command: 'turnOn' });
    return { commands: commands, colorMode: colorMode };
  }
  return { commands: [] };
}

module.exports = {
  kindOf: kindOf,
  entitiesOf: entitiesOf,
  stateOf: stateOf,
  commandsOf: commandsOf,
  colorModesOf: colorModesOf,
  READINGS: READINGS,
};
