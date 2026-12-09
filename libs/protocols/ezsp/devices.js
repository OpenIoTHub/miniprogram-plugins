// What a Zigbee device becomes in the entity store. Readings come from
// attribute reports and read responses. On/Off alone is a switch; a level
// or a hue makes it a light. Sensors appear only after a value arrives.

'use strict';

var zcl = require('./zcl.js');

var READS = [
  { cluster: zcl.ON_OFF, attributes: [0] },
  { cluster: zcl.LEVEL, attributes: [0] },
  { cluster: zcl.COLOR, attributes: [0, 1] },
  { cluster: zcl.TEMPERATURE, attributes: [0] },
  { cluster: zcl.HUMIDITY, attributes: [0] },
  { cluster: zcl.OCCUPANCY, attributes: [0] },
  { cluster: zcl.ZONE, attributes: [0x0002] },
  { cluster: zcl.POWER, attributes: [0x050b] },
];

function blank(eui, nwk) {
  return {
    eui: eui,
    nwk: nwk,
    endpoint: 1,
    on: null,
    level: null,
    hue: null,
    sat: null,
    temperature: null,
    humidity: null,
    occupancy: null,
    alarm: null,
    power: null,
  };
}

function apply(device, cluster, items) {
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (cluster === zcl.ON_OFF && item.id === 0) device.on = item.value === 1;
    else if (cluster === zcl.LEVEL && item.id === 0) device.level = item.value;
    else if (cluster === zcl.COLOR && item.id === 0) device.hue = item.value;
    else if (cluster === zcl.COLOR && item.id === 1) device.sat = item.value;
    else if (cluster === zcl.TEMPERATURE && item.id === 0) device.temperature = item.value / 100;
    else if (cluster === zcl.HUMIDITY && item.id === 0) device.humidity = item.value / 100;
    else if (cluster === zcl.OCCUPANCY && item.id === 0) device.occupancy = (item.value & 1) === 1;
    else if (cluster === zcl.ZONE && item.id === 0x0002) device.alarm = (item.value & 1) === 1;
    else if (cluster === zcl.POWER && item.id === 0x050b) device.power = item.value;
  }
  return device;
}

function lightEntity(device) {
  var modes = ['onoff'];
  var attributes = { supported_color_modes: modes, color_mode: 'onoff' };
  if (typeof device.level === 'number') {
    modes.push('brightness');
    attributes.color_mode = 'brightness';
    attributes.brightness = Math.round((device.level * 255) / 254);
  }
  if (typeof device.hue === 'number' && typeof device.sat === 'number') {
    modes.push('hs');
    attributes.color_mode = 'hs';
    attributes.hs_color = [Math.round((device.hue * 360) / 254), Math.round((device.sat * 100) / 254)];
  }
  attributes.supported_color_modes = modes;
  var on = device.on === true || (device.on === null && typeof device.level === 'number' && device.level > 0);
  return {
    entityId: 'light.zb_' + device.eui,
    deviceId: 'zb_' + device.eui,
    name: device.eui.slice(-4),
    state: on ? 'on' : device.on === false ? 'off' : null,
    attributes: attributes,
  };
}

function sensor(device, suffix, state, unit, deviceClass) {
  return {
    entityId: 'sensor.zb_' + device.eui + '_' + suffix,
    deviceId: 'zb_' + device.eui,
    name: device.eui.slice(-4) + ' ' + suffix,
    state: state,
    attributes: { unit_of_measurement: unit, device_class: deviceClass, state_class: 'measurement' },
  };
}

function binary(device, suffix, on, deviceClass) {
  return {
    entityId: 'binary_sensor.zb_' + device.eui + '_' + suffix,
    deviceId: 'zb_' + device.eui,
    name: device.eui.slice(-4) + ' ' + suffix,
    state: on ? 'on' : 'off',
    attributes: { device_class: deviceClass },
  };
}

/** Entities for one device. A level or a hue replaces the plain switch. */
function entitiesOf(device) {
  var out = [];
  var dim = typeof device.level === 'number' || typeof device.hue === 'number';
  if (dim) out.push(lightEntity(device));
  else if (device.eui) {
    out.push({
      entityId: 'switch.zb_' + device.eui,
      deviceId: 'zb_' + device.eui,
      name: device.eui.slice(-4),
      state: device.on === true ? 'on' : device.on === false ? 'off' : null,
      attributes: {},
    });
  }
  if (typeof device.temperature === 'number') out.push(sensor(device, 'temperature', device.temperature, '°C', 'temperature'));
  if (typeof device.humidity === 'number') out.push(sensor(device, 'humidity', device.humidity, '%', 'humidity'));
  if (typeof device.power === 'number') out.push(sensor(device, 'power', device.power, 'W', 'power'));
  if (device.occupancy !== null) out.push(binary(device, 'occupancy', device.occupancy, 'occupancy'));
  if (device.alarm !== null) out.push(binary(device, 'alarm', device.alarm, 'safety'));
  return out;
}

module.exports = {
  READS: READS,
  blank: blank,
  apply: apply,
  entitiesOf: entitiesOf,
};
