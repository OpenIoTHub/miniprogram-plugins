// The HAP type identifiers this library knows, as data: services,
// characteristics, accessory categories and status codes. Types are kept in
// their short form, the hex digits of the first UUID group without leading
// zeros ("43" for 00000043-0000-1000-8000-0026BB765291); vendor types keep
// their full upper-case UUID. The names follow aiohomekit 4.0.1
// (model/services/service_types.py, model/characteristics/characteristic_types.py),
// the values the HAP specification.

'use strict';

var APPLE_BASE = '-0000-1000-8000-0026BB765291';

/** "00000043-0000-1000-8000-0026BB765291", "43" or "0x43" → "43"; a vendor UUID in upper case. */
function shortType(type) {
  var value = String(type === undefined || type === null ? '' : type).trim().toUpperCase();
  if (value.slice(0, 2) === '0X') value = value.slice(2);
  if (value.length === 36 && value.slice(8) === APPLE_BASE) value = value.slice(0, 8);
  if (/^[0-9A-F]{1,8}$/.test(value)) return value.replace(/^0+(?=.)/, '');
  return value;
}

/** The full UUID of a short type. */
function longType(type) {
  var value = shortType(type);
  if (!/^[0-9A-F]{1,8}$/.test(value)) return value;
  return ('00000000' + value).slice(-8) + APPLE_BASE;
}

var SERVICE = {
  ACCESSORY_INFORMATION: '3E',
  AIR_PURIFIER: 'BB',
  AIR_QUALITY_SENSOR: '8D',
  BATTERY_SERVICE: '96',
  CAMERA_RTP_STREAM_MANAGEMENT: '110',
  CARBON_DIOXIDE_SENSOR: '97',
  CARBON_MONOXIDE_SENSOR: '7F',
  CONTACT_SENSOR: '80',
  DOOR: '81',
  DOORBELL: '121',
  FAN: '40',
  FAN_V2: 'B7',
  FAUCET: 'D7',
  FILTER_MAINTENANCE: 'BA',
  GARAGE_DOOR_OPENER: '41',
  HEATER_COOLER: 'BC',
  HUMIDIFIER_DEHUMIDIFIER: 'BD',
  HUMIDITY_SENSOR: '82',
  INPUT_SOURCE: 'D9',
  IRRIGATION_SYSTEM: 'CF',
  LEAK_SENSOR: '83',
  LIGHTBULB: '43',
  LIGHT_SENSOR: '84',
  LOCK_MANAGEMENT: '44',
  LOCK_MECHANISM: '45',
  MICROPHONE: '112',
  MOTION_SENSOR: '85',
  OCCUPANCY_SENSOR: '86',
  OUTLET: '47',
  PROTOCOL_INFORMATION: 'A2',
  SECURITY_SYSTEM: '7E',
  SERVICE_LABEL: 'CC',
  SLAT: 'B9',
  SMOKE_SENSOR: '87',
  SPEAKER: '113',
  STATELESS_PROGRAMMABLE_SWITCH: '89',
  SWITCH: '49',
  TELEVISION: 'D8',
  TEMPERATURE_SENSOR: '8A',
  THERMOSTAT: '4A',
  VALVE: 'D0',
  WINDOW: '8B',
  WINDOW_COVERING: '8C',
};

var CHARACTERISTIC = {
  ACTIVE: 'B0',
  ACTIVE_IDENTIFIER: 'E7',
  AIR_PURIFIER_STATE_CURRENT: 'A9',
  AIR_PURIFIER_STATE_TARGET: 'A8',
  AIR_QUALITY: '95',
  BATTERY_LEVEL: '68',
  BRIGHTNESS: '8',
  CARBON_DIOXIDE_LEVEL: '93',
  CARBON_MONOXIDE_DETECTED: '69',
  CHARGING_STATE: '8F',
  COLOR_TEMPERATURE: 'CE',
  CONFIGURED_NAME: 'E3',
  CONTACT_STATE: '6A',
  CURRENT_HEATER_COOLER_STATE: 'B1',
  DENSITY_NO2: 'C4',
  DENSITY_OZONE: 'C3',
  DENSITY_PM10: 'C7',
  DENSITY_PM25: 'C6',
  DENSITY_SO2: 'C5',
  DENSITY_VOC: 'C8',
  DOOR_STATE_CURRENT: 'E',
  DOOR_STATE_TARGET: '32',
  FAN_STATE_CURRENT: 'AF',
  FAN_STATE_TARGET: 'BF',
  FILTER_CHANGE_INDICATION: 'AC',
  FILTER_LIFE_LEVEL: 'AB',
  FIRMWARE_REVISION: '52',
  HARDWARE_REVISION: '53',
  HEATING_COOLING_CURRENT: 'F',
  HEATING_COOLING_TARGET: '33',
  HORIZONTAL_TILT_CURRENT: '6C',
  HORIZONTAL_TILT_TARGET: '7B',
  HUE: '13',
  IDENTIFY: '14',
  IN_USE: 'D2',
  IS_CONFIGURED: 'D6',
  LEAK_DETECTED: '70',
  LIGHT_LEVEL_CURRENT: '6B',
  LOCK_MECHANISM_CURRENT_STATE: '1D',
  LOCK_MECHANISM_TARGET_STATE: '1E',
  LOCK_PHYSICAL_CONTROLS: 'A7',
  MANUFACTURER: '20',
  MODEL: '21',
  MOTION_DETECTED: '22',
  MUTE: '11A',
  NAME: '23',
  OBSTRUCTION_DETECTED: '24',
  OCCUPANCY_DETECTED: '71',
  ON: '25',
  OUTLET_IN_USE: '26',
  POSITION_CURRENT: '6D',
  POSITION_HOLD: '6F',
  POSITION_STATE: '72',
  POSITION_TARGET: '7C',
  RELATIVE_HUMIDITY_CURRENT: '10',
  RELATIVE_HUMIDITY_TARGET: '34',
  REMAINING_DURATION: 'D4',
  ROTATION_DIRECTION: '28',
  ROTATION_SPEED: '29',
  SATURATION: '2F',
  SERIAL_NUMBER: '30',
  SERVICE_LABEL_INDEX: 'CB',
  SET_DURATION: 'D3',
  SMOKE_DETECTED: '76',
  STATUS_ACTIVE: '75',
  STATUS_FAULT: '77',
  STATUS_LO_BATT: '79',
  SWING_MODE: 'B6',
  TARGET_HEATER_COOLER_STATE: 'B2',
  TEMPERATURE_COOLING_THRESHOLD: 'D',
  TEMPERATURE_CURRENT: '11',
  TEMPERATURE_HEATING_THRESHOLD: '12',
  TEMPERATURE_TARGET: '35',
  TEMPERATURE_UNITS: '36',
  VALVE_TYPE: 'D5',
  VERTICAL_TILT_CURRENT: '6E',
  VERTICAL_TILT_TARGET: '7D',
  VOLUME: '119',
};

/** Accessory categories (`ci` in the TXT record), HAP table 12-3. */
var CATEGORY = {
  1: 'other',
  2: 'bridge',
  3: 'fan',
  4: 'garage',
  5: 'lightbulb',
  6: 'door_lock',
  7: 'outlet',
  8: 'switch',
  9: 'thermostat',
  10: 'sensor',
  11: 'security_system',
  12: 'door',
  13: 'window',
  14: 'window_covering',
  15: 'programmable_switch',
  16: 'range_extender',
  17: 'ip_camera',
  18: 'video_door_bell',
  19: 'air_purifier',
  20: 'heater',
  21: 'air_conditioner',
  22: 'humidifier',
  23: 'dehumidifier',
  24: 'apple_tv',
  25: 'homepod',
  26: 'speaker',
  27: 'airport',
  28: 'sprinkler',
  29: 'faucet',
  30: 'shower_head',
  31: 'television',
  32: 'remote',
  33: 'router',
};

/** Status codes of /characteristics (HAP table 6-11). */
var STATUS = {
  0: 'success',
  '-70401': 'insufficient privileges',
  '-70402': 'unable to communicate with the accessory',
  '-70403': 'resource busy',
  '-70404': 'cannot write a read-only characteristic',
  '-70405': 'cannot read a write-only characteristic',
  '-70406': 'notification not supported',
  '-70407': 'out of resources',
  '-70408': 'timed out',
  '-70409': 'resource does not exist',
  '-70410': 'invalid value',
  '-70411': 'insufficient authorization',
};

function statusText(code) {
  return STATUS[String(code)] || 'status ' + code;
}

module.exports = {
  shortType: shortType,
  longType: longType,
  SERVICE: SERVICE,
  CHARACTERISTIC: CHARACTERISTIC,
  CATEGORY: CATEGORY,
  STATUS: STATUS,
  statusText: statusText,
};
