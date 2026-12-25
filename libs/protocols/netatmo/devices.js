// What Netatmo homes, weather stations and Home Coaches are as entities.
//
// A room with a thermostat or valves is one climate entity: the room's
// setpoint mode is its preset (schedule, away, frost guard, boost, or manual
// and off when set so), auto while it follows the home, heat during an
// override; presets schedule, away and frost guard set the whole home's
// mode, as in the Netatmo app. Valves have no off and no max mode: off is
// 7 °C and boost 30 °C by hand.
//
// A station and each of its modules give one sensor per measure they report,
// and modules their battery. A Home Coach gives the same sensors plus its
// health index.
//
// Everything else is one module of a home: cameras and doorbells (a
// monitoring switch, a NOC floodlight, a snapshot the page fetches), door
// tags (open or closed, battery), sirens (their status, read only), smoke
// and CO alarms (their latest event), and Legrand / BTicino lights, switches,
// shutters and fans.

'use strict';

var entities = require('../../entities/index.js');

var CLIMATE = entities.FEATURES.climate;

/** Module types that heat a room. */
var HEATING = ['NATherm1', 'NRV', 'OTM', 'BNS'];

/** What a module type is, for the kinds a home lists besides its rooms. */
var KIND_OF_TYPE = {
  NACamera: 'camera',
  NOC: 'camera',
  NPC: 'camera',
  NDB: 'camera',
  NACamDoorTag: 'door',
  NIS: 'siren',
  NSD: 'smoke',
  NCO: 'co',
  NLL: 'light',
  NLM: 'light',
  NLF: 'light',
  NLFE: 'light',
  NLFN: 'light',
  NLIS: 'switch',
  NLC: 'switch',
  NLP: 'switch',
  NLPM: 'switch',
  NLPBS: 'switch',
  NLUP: 'switch',
  NLPO: 'switch',
  NLUI: 'switch',
  NLDD: 'switch',
  NLPT: 'switch',
  NLPD: 'switch',
  BNIL: 'switch',
  BNCS: 'switch',
  NLV: 'cover',
  NLLV: 'cover',
  NLLM: 'cover',
  NBR: 'cover',
  NBO: 'cover',
  NXO: 'cover',
  Z3V: 'cover',
  TPSRS: 'cover',
  BNMS: 'cover',
  BNAS: 'cover',
  BNAB: 'cover',
  NLJ: 'cover',
  NLLF: 'fan',
};
/** Lights that take a brightness; the others are plain on and off. */
var DIMMERS = ['NLF', 'NLFE', 'NLFN'];
/** Cameras whose live picture and stream go over HLS; the others are WebRTC. */
var HLS = ['NACamera', 'NOC'];

var LIGHT = entities.FEATURES.light;
var COVER = entities.FEATURES.cover;
var FAN = entities.FEATURES.fan;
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

function moduleItem(home, module) {
  var kind = KIND_OF_TYPE[module.type];
  if (!kind) return null;
  return {
    kind: kind,
    id: 'module:' + home.id + ':' + module.id,
    home: home.id,
    module: module.id,
    bridge: module.bridge || null,
    name: module.name || module.type,
    place: home.name || '',
    types: [module.type],
    dimmer: DIMMERS.indexOf(module.type) >= 0,
    hls: HLS.indexOf(module.type) >= 0,
  };
}

/**
 * The things to show, from api.homes(), api.stations() and api.homeCoaches():
 * rooms that heat ({ kind: 'room', id, home, room, name, place, types,
 * modules, valves }), weather stations ({ kind: 'station', id, station, name,
 * place, types }), Home Coaches ({ kind: 'coach', id, coach, name, place,
 * types }) and one item per security or control module ({ kind, id, home,
 * module, bridge, name, place, types, dimmer, hls }).
 */
function itemsOf(homes, stations, coaches) {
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
    (home.modules || []).forEach(function (module) {
      var item = moduleItem(home, module);
      if (item) items.push(item);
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
  (Array.isArray(coaches) ? coaches : []).forEach(function (coach) {
    items.push({
      kind: 'coach',
      id: 'coach:' + coach._id,
      coach: coach._id,
      name: coach.name || coach.station_name || coach._id,
      place: coach.home_name || '',
      types: [coach.type || 'NHC'],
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

function entity(objectId, suffix, domain, name, role, attributes) {
  return { entityId: domain + '.' + objectId + suffix, domain: domain, name: name, role: role, attributes: attributes };
}

var NAMES = {
  monitoring: { en: 'Monitoring', zh: '监控' },
  floodlight: { en: 'Floodlight', zh: '补光灯' },
  opening: { en: 'Opening', zh: '开合' },
  siren: { en: 'Siren', zh: '警报器' },
  smoke: { en: 'Smoke', zh: '烟雾' },
  co: { en: 'Carbon monoxide', zh: '一氧化碳' },
  event: { en: 'Last event', zh: '最近事件' },
  health: { en: 'Health index', zh: '健康指数' },
  light: { en: 'Light', zh: '灯' },
  switch: { en: 'Switch', zh: '开关' },
  cover: { en: 'Shutter', zh: '卷帘' },
  fan: { en: 'Fan', zh: '风扇' },
};

/** The entities of a security or control module. */
function moduleEntities(item, objectId) {
  switch (item.kind) {
    case 'camera': {
      var list = [entity(objectId, '', 'switch', NAMES.monitoring, 'monitoring', {})];
      if (item.types[0] === 'NOC') list.push(entity(objectId, '_floodlight', 'select', NAMES.floodlight, 'floodlight', { options: ['on', 'off', 'auto'] }));
      return list;
    }
    case 'door':
      return [
        entity(objectId, '', 'binary_sensor', NAMES.opening, 'opening', { device_class: 'opening' }),
        entity(objectId, '_battery', 'sensor', BATTERY_NAME, 'battery', { unit_of_measurement: '%', state_class: 'measurement', device_class: 'battery' }),
      ];
    case 'siren':
      return [entity(objectId, '', 'sensor', NAMES.siren, 'status', {})];
    case 'smoke':
    case 'co':
      return [
        entity(objectId, '', 'binary_sensor', item.kind === 'smoke' ? NAMES.smoke : NAMES.co, 'alarm', { device_class: item.kind === 'smoke' ? 'smoke' : 'carbon_monoxide' }),
        entity(objectId, '_event', 'sensor', NAMES.event, 'event', {}),
      ];
    case 'light':
      return [entity(objectId, '', 'light', NAMES.light, 'onoff', item.dimmer ? { supported_color_modes: ['brightness'] } : { supported_color_modes: ['onoff'] })];
    case 'switch':
      return [entity(objectId, '', 'switch', NAMES.switch, 'onoff', {})];
    case 'cover':
      return [
        entity(objectId, '', 'cover', NAMES.cover, 'cover', {
          device_class: 'shutter',
          supported_features: COVER.OPEN | COVER.CLOSE | COVER.STOP | COVER.SET_POSITION,
        }),
      ];
    case 'fan':
      return [entity(objectId, '', 'fan', NAMES.fan, 'fan', { preset_modes: ['speed_1', 'speed_2'], supported_features: FAN.PRESET_MODE | FAN.TURN_ON | FAN.TURN_OFF })];
    default:
      return [];
  }
}

var COACH_TYPES = ['Temperature', 'Humidity', 'CO2', 'Noise', 'Pressure'];

/** The member a Home Coach reports a measure under: the same words as homestatus, lower case. */
var COACH_MEMBER = { Temperature: 'temperature', Humidity: 'humidity', CO2: 'co2', Noise: 'noise', Pressure: 'pressure' };

function coachEntities(objectId) {
  var part = { _id: objectId, data_type: COACH_TYPES };
  return sensorsOf(objectId, part, true)
    .map(function (sensor) {
      return Object.assign({}, sensor, { member: COACH_MEMBER[sensor.member] || sensor.member });
    })
    .concat([entity(objectId, '_health_idx', 'sensor', NAMES.health, 'health', { state_class: 'measurement' })]);
}

/**
 * The entities of an item: [{ entityId, domain, name, role, attributes,
 * part?, member? }]. A station needs its entry of api.stations().
 */
function entitiesOf(item, objectId, station) {
  if (item.kind === 'room') return [climateOf(objectId)];
  if (item.kind === 'coach') return coachEntities(objectId);
  if (item.kind === 'station') {
    if (!station) return [];
    var list = sensorsOf(objectId, station, true);
    (station.modules || []).forEach(function (module) {
      list = list.concat(sensorsOf(objectId, module, false));
    });
    return list;
  }
  return moduleEntities(item, objectId);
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

function moduleStatus(home, item) {
  return byId(home && home.modules, item.module);
}

function availableOf(module) {
  if (!module) return false;
  if (module.reachable === false) return false;
  return true;
}

/** A camera is online when it is powered (alim_status 2) or its monitoring is known. */
function cameraStateOf(item, entity, module) {
  var online = module && (module.alim_status === 2 || typeof module.monitoring === 'boolean');
  if (entity.role === 'floodlight') {
    var mode = module && typeof module.floodlight === 'string' ? module.floodlight : null;
    return { state: mode, available: !!online && mode !== null };
  }
  return { state: module && module.monitoring === true ? 'on' : 'off', available: !!online };
}

var OPEN = ['open'];

function doorStateOf(entity, module) {
  var online = availableOf(module) && module.status !== undefined;
  if (entity.role === 'battery') {
    return isNumber(module && module.battery_percent) ? { state: module.battery_percent, available: availableOf(module) } : { available: false };
  }
  return { state: module && OPEN.indexOf(module.status) >= 0 ? 'on' : 'off', available: online };
}

/** The latest event of one module, from api.events(): { type, sub, time, message, picture }. */
function latestEvent(events, moduleId) {
  var found = null;
  (Array.isArray(events) ? events : []).forEach(function (event) {
    if (!event || event.module_id !== moduleId) return;
    if (!found || (isNumber(event.time) && event.time > (found.time || 0))) found = event;
  });
  if (!found) return null;
  var sub = found.subevents && found.subevents.length > 0 ? found.subevents[found.subevents.length - 1] : null;
  var picture = (sub && sub.snapshot) || found.snapshot || null;
  return {
    type: String(found.type || ''),
    sub: sub && sub.type !== undefined ? sub.type : found.sub_type !== undefined ? found.sub_type : null,
    time: isNumber(found.time) ? found.time : null,
    message: (sub && sub.message) || found.message || '',
    picture: picture && (picture.url || picture.id) ? picture : null,
    event: found.id || null,
  };
}

/** Smoke is on at sub type 1; CO at 1 (pre-alarm) and 2 (alarm). */
function alarmOn(kind, event) {
  if (!event) return false;
  var sub = Number(event.sub);
  if (kind === 'smoke') return event.type === 'smoke' && sub === 1;
  return event.type === 'co_detected' && (sub === 1 || sub === 2);
}

function alarmStateOf(item, entity, events) {
  var event = latestEvent(events, item.module);
  if (entity.role === 'event') return { state: event ? event.message || event.type : null, available: true };
  return { state: alarmOn(item.kind, event) ? 'on' : 'off', available: true };
}

function lightStateOf(item, entity, module) {
  var on = module && (typeof module.on === 'boolean' ? module.on : item.dimmer && isNumber(module.brightness) && module.brightness > 0);
  var attributes = {};
  if (item.dimmer) attributes.brightness = module && isNumber(module.brightness) ? Math.round((Math.max(0, Math.min(100, module.brightness)) / 100) * 255) : null;
  return { state: on ? 'on' : 'off', available: availableOf(module), attributes: attributes };
}

function coverStateOf(module) {
  var position = module && isNumber(module.current_position) ? Math.max(0, Math.min(100, module.current_position)) : null;
  return {
    state: position === null ? null : position > 0 ? 'open' : 'closed',
    available: availableOf(module),
    attributes: { current_position: position },
  };
}

function fanStateOf(module) {
  var speed = module && (module.fan_speed === 1 || module.fan_speed === 2) ? module.fan_speed : null;
  return { state: speed ? 'on' : 'off', available: availableOf(module), attributes: { preset_mode: speed ? 'speed_' + speed : null } };
}

function coachStateOf(entity, coach) {
  if (!coach) return null;
  var data = coach.dashboard_data || {};
  var member = entity.role === 'health' ? 'health_idx' : entity.member;
  if (!isNumber(data[member]) || coach.reachable === false) return { available: false };
  return { state: data[member], available: true };
}

/**
 * The update of an entity from a status. For a room or a module, the home of
 * api.homeStatus(); for a station its entry of api.stations(); for a coach
 * its entry of api.homeCoaches(); for a smoke or CO alarm the events of
 * api.events(). Null when the status does not cover it.
 */
function stateOf(item, entity, status) {
  if (item.kind === 'room') return roomStateOf(item, status);
  if (item.kind === 'station') return measureStateOf(entity, status);
  if (item.kind === 'coach') return coachStateOf(entity, status);
  if (item.kind === 'smoke' || item.kind === 'co') return alarmStateOf(item, entity, status);
  var module = moduleStatus(status, item);
  if (!module) return null;
  switch (item.kind) {
    case 'camera':
      return cameraStateOf(item, entity, module);
    case 'door':
      return doorStateOf(entity, module);
    case 'siren':
      return { state: typeof module.status === 'string' ? module.status : null, available: availableOf(module) && typeof module.status === 'string' };
    case 'light':
      return lightStateOf(item, entity, module);
    case 'switch':
      return { state: module.on === true ? 'on' : 'off', available: availableOf(module) };
    case 'cover':
      return coverStateOf(module);
    case 'fan':
      return fanStateOf(module);
    default:
      return null;
  }
}

/**
 * Where a camera's live snapshot is fetched from: its local_url when the
 * home reports it, otherwise its vpn_url, plus /live/snapshot_720.jpg. Null
 * when the camera has neither (WebRTC cameras behind a restricted token).
 */
function snapshotOf(item, home) {
  var module = moduleStatus(home, item);
  if (!module) return null;
  var base = module.is_local && module.local_url ? module.local_url : module.vpn_url;
  if (typeof base !== 'string' || base === '') return null;
  return base.replace(/\/+$/, '') + '/live/snapshot_720.jpg';
}

function override(item, hot) {
  if (hot) return item.valves ? { room: 'manual', temp: MAX_TEMP } : { room: 'max' };
  return item.valves ? { room: 'manual', temp: MIN_TEMP } : { room: 'off' };
}

/** One module change for setstate: { id, bridge?, …fields }. */
function change(item, fields) {
  var out = { id: item.module };
  if (item.bridge) out.bridge = item.bridge;
  var names = Object.keys(fields);
  for (var i = 0; i < names.length; i++) out[names[i]] = fields[names[i]];
  return out;
}

function moduleCommand(item, call) {
  var data = call.data || {};
  var current = call.entity || null;
  var isOn = current ? current.state === 'on' : data.on === true;
  switch (item.kind) {
    case 'camera':
      if (call.entityId.indexOf('_floodlight') < 0) {
        if (call.service === 'turn_on') return change(item, { monitoring: 'on' });
        if (call.service === 'turn_off') return change(item, { monitoring: 'off' });
        if (call.service === 'toggle') return change(item, { monitoring: isOn ? 'off' : 'on' });
      }
      if (call.service === 'select_option' && ['on', 'off', 'auto'].indexOf(data.option) >= 0) return change(item, { floodlight: data.option });
      return null;
    case 'light':
      if (call.service === 'turn_off' || (call.service === 'toggle' && isOn)) return change(item, item.dimmer ? { brightness: 0 } : { on: false });
      if (call.service === 'turn_on' || call.service === 'toggle') {
        if (data.brightness === 0 || data.brightness_pct === 0) return change(item, item.dimmer ? { brightness: 0 } : { on: false });
        if (item.dimmer && isNumber(data.brightness_pct)) return change(item, { brightness: Math.round(Math.max(0, Math.min(100, data.brightness_pct))) });
        if (item.dimmer && isNumber(data.brightness)) return change(item, { brightness: Math.round((Math.max(0, Math.min(255, data.brightness)) / 255) * 100) });
        return change(item, item.dimmer ? { brightness: 100 } : { on: true });
      }
      return null;
    case 'switch':
      if (call.service === 'turn_on') return change(item, { on: true });
      if (call.service === 'turn_off') return change(item, { on: false });
      if (call.service === 'toggle') return change(item, { on: !isOn });
      return null;
    case 'cover':
      if (call.service === 'open_cover') return change(item, { target_position: 100 });
      if (call.service === 'close_cover') return change(item, { target_position: 0 });
      if (call.service === 'stop_cover') return change(item, { target_position: -1 });
      if (call.service === 'toggle') {
        var open = current && (current.state === 'open' || (current.attributes && current.attributes.current_position > 0));
        return change(item, { target_position: open ? 0 : 100 });
      }
      if (call.service === 'set_cover_position' && isNumber(data.position)) return change(item, { target_position: Math.max(0, Math.min(100, Math.round(data.position))) });
      return null;
    case 'fan':
      if (call.service === 'turn_off' || (call.service === 'toggle' && isOn)) return change(item, { fan_speed: 0 });
      if (call.service === 'turn_on' || call.service === 'toggle') return change(item, { fan_speed: data.preset_mode === 'speed_2' ? 2 : 1 });
      if (call.service === 'set_preset_mode') return change(item, { fan_speed: data.preset_mode === 'speed_2' ? 2 : 1 });
      return null;
    default:
      return null;
  }
}

/**
 * What a call asks of the API: { room: mode, temp? } for setroomthermpoint,
 * { home: mode } for setthermmode, or { module: change } for setstate; null
 * when the call has no Netatmo equivalent.
 */
function commandOf(item, call) {
  if (item.kind !== 'room') return moduleCommand(item, call) ? { module: moduleCommand(item, call) } : null;
  return climateCommand(item, call);
}

/** What a call on a room's climate entity asks of the API. */
function climateCommand(item, call) {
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
  KIND_OF_TYPE: KIND_OF_TYPE,
  PRESETS: PRESETS,
  MIN_TEMP: MIN_TEMP,
  MAX_TEMP: MAX_TEMP,
  itemsOf: itemsOf,
  entitiesOf: entitiesOf,
  stateOf: stateOf,
  commandOf: commandOf,
  snapshotOf: snapshotOf,
  latestEvent: latestEvent,
};
