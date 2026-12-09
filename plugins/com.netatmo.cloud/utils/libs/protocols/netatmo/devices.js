// What Netatmo homes and weather stations are as entities. A room with a
// thermostat or valves is one climate entity: the room's setpoint mode is
// its preset (schedule, away, frost guard, boost, or manual and off when
// set so), auto while it follows the home, heat during an override; presets
// schedule, away and frost guard set the whole home's mode, as in the
// Netatmo app. Valves have no off and no max mode: off is 7 °C and boost
// 30 °C by hand. A station and each of its modules give one sensor per
// measure they report, and modules their battery.

'use strict';

var entities = require('../../entities/index.js');

var CLIMATE = entities.FEATURES.climate;

/** Module types that heat a room. */
var HEATING = ['NATherm1', 'NRV', 'OTM', 'BNS'];
var MIN_TEMP = 7;
var MAX_TEMP = 30;
var PRESETS = ['schedule', 'away', 'frost_guard', 'boost'];
var PRESET_OF_MODE = { schedule: 'schedule', home: 'schedule', away: 'away', hg: 'frost_guard', max: 'boost', manual: 'manual', off: 'off' };
var HOME_MODE_OF_PRESET = { schedule: 'schedule', away: 'away', frost_guard: 'hg' };

/** Measures by the data types a station or module declares: [member, key, unit, device class, state class, name]. */
var MEASURES = {
  Temperature: [['Temperature', 'temperature', '°C', 'temperature', 'measurement', { en: 'Temperature', zh: '温度' }]],
  Humidity: [['Humidity', 'humidity', '%', 'humidity', 'measurement', { en: 'Humidity', zh: '湿度' }]],
  CO2: [['CO2', 'co2', 'ppm', 'carbon_dioxide', 'measurement', { en: 'CO₂', zh: '二氧化碳' }]],
  Noise: [['Noise', 'noise', 'dB', 'sound_pressure', 'measurement', { en: 'Noise', zh: '噪音' }]],
  Pressure: [['Pressure', 'pressure', 'mbar', 'atmospheric_pressure', 'measurement', { en: 'Pressure', zh: '气压' }]],
  Rain: [
    ['Rain', 'rain', 'mm', 'precipitation', 'measurement', { en: 'Rain', zh: '降雨' }],
    ['sum_rain_1', 'rain_last_hour', 'mm', 'precipitation', 'measurement', { en: 'Rain last hour', zh: '近一小时降雨' }],
    ['sum_rain_24', 'rain_today', 'mm', 'precipitation', 'total_increasing', { en: 'Rain today', zh: '今日降雨' }],
  ],
  Wind: [
    ['WindStrength', 'wind_strength', 'km/h', 'wind_speed', 'measurement', { en: 'Wind', zh: '风速' }],
    ['WindAngle', 'wind_angle', '°', null, 'measurement', { en: 'Wind direction', zh: '风向' }],
    ['GustStrength', 'gust_strength', 'km/h', 'wind_speed', 'measurement', { en: 'Gusts', zh: '阵风' }],
    ['GustAngle', 'gust_angle', '°', null, 'measurement', { en: 'Gust direction', zh: '阵风方向' }],
  ],
};
var BATTERY_NAME = { en: 'Battery', zh: '电量' };

function isNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function byId(list, id, member) {
  var items = Array.isArray(list) ? list : [];
  for (var i = 0; i < items.length; i++) if (items[i] && items[i][member || 'id'] === id) return items[i];
  return null;
}

function unique(list) {
  return list.filter(function (value, index) {
    return list.indexOf(value) === index;
  });
}

/**
 * The things to show, from api.homes() and api.stations(): rooms that heat
 * ({ kind: 'room', id, home, room, name, place, types, modules, valves })
 * and weather stations ({ kind: 'station', id, station, name, place, types }).
 */
function itemsOf(homes, stations) {
  var items = [];
  (Array.isArray(homes) ? homes : []).forEach(function (home) {
    var modules = {};
    (home.modules || []).forEach(function (module) {
      modules[module.id] = module;
    });
    (home.rooms || []).forEach(function (room) {
      var heating = (room.module_ids || []).filter(function (id) {
        return modules[id] && HEATING.indexOf(modules[id].type) >= 0;
      });
      if (heating.length === 0) return;
      var types = unique(
        heating.map(function (id) {
          return modules[id].type;
        })
      );
      items.push({
        kind: 'room',
        id: 'room:' + home.id + ':' + room.id,
        home: home.id,
        room: room.id,
        name: room.name || room.id,
        place: home.name || '',
        types: types,
        modules: heating,
        valves: types.length === 1 && types[0] === 'NRV',
      });
    });
  });
  (Array.isArray(stations) ? stations : []).forEach(function (station) {
    var types = [station.type || 'NAMain'].concat(
      (station.modules || []).map(function (module) {
        return module.type;
      })
    );
    items.push({
      kind: 'station',
      id: 'station:' + station._id,
      station: station._id,
      name: station.station_name || station.module_name || station._id,
      place: station.home_name || '',
      types: unique(types),
    });
  });
  return items;
}

function climateOf(objectId) {
  return {
    entityId: 'climate.' + objectId,
    domain: 'climate',
    name: { en: 'Heating', zh: '供暖' },
    role: 'climate',
    attributes: {
      hvac_modes: ['auto', 'heat', 'off'],
      preset_modes: PRESETS.slice(),
      min_temp: MIN_TEMP,
      max_temp: MAX_TEMP,
      target_temp_step: 0.5,
      temperature_unit: '°C',
      supported_features: CLIMATE.TARGET_TEMPERATURE | CLIMATE.PRESET_MODE | CLIMATE.TURN_ON | CLIMATE.TURN_OFF,
    },
  };
}

function prefixed(prefix, name) {
  if (!prefix) return name;
  return { en: prefix + ' ' + name.en.charAt(0).toLowerCase() + name.en.slice(1), zh: prefix + ' ' + name.zh };
}

function sensorsOf(objectId, part, main) {
  var list = [];
  var suffix = main ? '' : '_' + entities.slug(part._id);
  var prefix = main ? '' : part.module_name || part.type || '';
  (part.data_type || []).forEach(function (type) {
    (MEASURES[type] || []).forEach(function (measure) {
      var attributes = { unit_of_measurement: measure[2], state_class: measure[4] };
      if (measure[3]) attributes.device_class = measure[3];
      list.push({
        entityId: 'sensor.' + objectId + suffix + '_' + measure[1],
        domain: 'sensor',
        name: prefixed(prefix, measure[5]),
        role: 'measure',
        attributes: attributes,
        part: part._id,
        member: measure[0],
      });
    });
  });
  if (!main && isNumber(part.battery_percent)) {
    list.push({
      entityId: 'sensor.' + objectId + suffix + '_battery',
      domain: 'sensor',
      name: prefixed(prefix, BATTERY_NAME),
      role: 'battery',
      attributes: { unit_of_measurement: '%', state_class: 'measurement', device_class: 'battery' },
      part: part._id,
    });
  }
  return list;
}

/**
 * The entities of an item: [{ entityId, domain, name, role, attributes,
 * part?, member? }]. A station needs its entry of api.stations().
 */
function entitiesOf(item, objectId, station) {
  if (item.kind === 'room') return [climateOf(objectId)];
  if (!station) return [];
  var list = sensorsOf(objectId, station, true);
  (station.modules || []).forEach(function (module) {
    list = list.concat(sensorsOf(objectId, module, false));
  });
  return list;
}

function roomStateOf(item, home) {
  var room = byId(home && home.rooms, item.room);
  if (!room) return null;
  var mode = typeof room.therm_setpoint_mode === 'string' ? room.therm_setpoint_mode : 'schedule';
  var hvac = mode === 'off' ? 'off' : mode === 'max' || mode === 'manual' ? 'heat' : 'auto';
  var target = isNumber(room.therm_setpoint_temperature) ? room.therm_setpoint_temperature : null;
  if (mode === 'max') target = MAX_TEMP;
  if (mode === 'off') target = null;
  var heating = isNumber(room.heating_power_request) && room.heating_power_request > 0;
  (item.modules || []).forEach(function (id) {
    var module = byId(home.modules, id);
    if (module && module.boiler_status === true) heating = true;
  });
  return {
    state: hvac,
    available: room.reachable !== false,
    attributes: {
      current_temperature: isNumber(room.therm_measured_temperature) ? room.therm_measured_temperature : null,
      temperature: target,
      preset_mode: PRESET_OF_MODE[mode] || 'schedule',
      hvac_action: hvac === 'off' ? 'off' : heating ? 'heating' : 'idle',
    },
  };
}

function partOf(station, id) {
  if (!station) return null;
  if (station._id === id) return station;
  return byId(station.modules, id, '_id');
}

function measureStateOf(entity, station) {
  var part = partOf(station, entity.part);
  if (!part) return null;
  if (entity.role === 'battery') {
    return isNumber(part.battery_percent) ? { state: part.battery_percent, available: part.reachable !== false } : { available: false };
  }
  var data = part.dashboard_data;
  var value = data && isNumber(data[entity.member]) ? data[entity.member] : null;
  if (part.reachable === false || value === null) return { available: false };
  return { state: value, available: true };
}

/**
 * The update of an entity from a status: for a room the home of
 * api.homeStatus(), for a station its entry of api.stations(). Null when
 * the status does not cover it.
 */
function stateOf(item, entity, status) {
  if (item.kind === 'room') return roomStateOf(item, status);
  return measureStateOf(entity, status);
}

function override(item, hot) {
  if (hot) return item.valves ? { room: 'manual', temp: MAX_TEMP } : { room: 'max' };
  return item.valves ? { room: 'manual', temp: MIN_TEMP } : { room: 'off' };
}

/**
 * What a call on a room's climate entity asks of the API: { room: mode,
 * temp? } for setroomthermpoint or { home: mode } for setthermmode; null
 * when the call has no Netatmo equivalent.
 */
function commandOf(item, call) {
  var data = call.data || {};
  switch (call.service) {
    case 'set_temperature':
      if (!isNumber(data.temperature)) return null;
      return { room: 'manual', temp: Math.min(MAX_TEMP, Math.max(MIN_TEMP, data.temperature)) };
    case 'set_preset_mode':
      if (data.preset_mode === 'boost') return override(item, true);
      if (HOME_MODE_OF_PRESET[data.preset_mode]) return { home: HOME_MODE_OF_PRESET[data.preset_mode] };
      return null;
    case 'set_hvac_mode':
      if (data.hvac_mode === 'off') return override(item, false);
      if (data.hvac_mode === 'heat') return override(item, true);
      if (data.hvac_mode === 'auto') return { room: 'home' };
      return null;
    case 'turn_on':
      return { room: 'home' };
    case 'turn_off':
      return override(item, false);
    default:
      return null;
  }
}

module.exports = {
  HEATING: HEATING,
  PRESETS: PRESETS,
  MIN_TEMP: MIN_TEMP,
  MAX_TEMP: MAX_TEMP,
  itemsOf: itemsOf,
  entitiesOf: entitiesOf,
  stateOf: stateOf,
  commandOf: commandOf,
};
