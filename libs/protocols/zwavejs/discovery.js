// Which values of a node become which entities. A rewrite of the rules of
// Home Assistant's zwave_js integration (discovery.py and the schemas in
// climate.py, lock.py, binary_sensor.py, sensor.py at 64337aea) for the
// command classes this library maps: Binary, Multilevel and Color Switch,
// Window Covering, Thermostat Mode / Setpoint / Operating State / Fan Mode,
// Door Lock and Lock, Multilevel and Binary Sensor, Notification, Meter,
// Battery and Basic. Device specific schemas of Home Assistant (a fan or a
// shutter recognised by its product id) are left out.
//
// discover(node) returns descriptions ("infos") that platforms.js turns into
// entities: `{ kind, domain, entityId, nodeId, endpoint, name, primary,
// values: { role: valueId }, watch: [valueId…], attributes, … }`.

'use strict';

var constants = require('./const.js');
var model = require('./model.js');

var CC = constants.COMMAND_CLASS;

var MOTOR_CLASSES = ['Motor Control Class A', 'Motor Control Class B', 'Motor Control Class C', 'Multiposition Motor'];

var NAMES = {
  switch: { en: 'Switch', zh: '开关' },
  light: { en: 'Light', zh: '灯' },
  cover: { en: 'Cover', zh: '窗帘' },
  fan: { en: 'Fan', zh: '风扇' },
  lock: { en: 'Lock', zh: '门锁' },
  thermostat: { en: 'Thermostat', zh: '温控器' },
  valve: { en: 'Valve control', zh: '阀门控制' },
  door: { en: 'Door', zh: '门' },
  battery: { en: 'Battery level', zh: '电池电量' },
  batteryLow: { en: 'Low battery level', zh: '电量低' },
  resetMeter: { en: 'Reset meters', zh: '重置电表' },
};

function slugOf(text) {
  var value = String(text === undefined || text === null ? '' : text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return value || 'value';
}

/** `<domain>.zwave_<value id>`: stable for a value of a node. */
function entityIdOf(domain, valueId) {
  return domain + '.zwave_' + slugOf(valueId);
}

/** A name, with the endpoint when the node has several. */
function nameOf(base, node, endpoint) {
  if (!endpoint || node.endpointCount() < 2) return base;
  if (typeof base === 'string') return { en: base + ' (endpoint ' + endpoint + ')', zh: base + '（端点 ' + endpoint + '）' };
  return {
    en: base.en + ' (endpoint ' + endpoint + ')',
    zh: (base.zh || base.en) + '（端点 ' + endpoint + '）',
  };
}

function labelOf(value) {
  var meta = value.metadata || {};
  return meta.label || value.propertyKeyName || value.propertyName || String(value.property);
}

function idOf(node, value) {
  return value ? model.valueIdOf(node.id, value) : null;
}

function typeOf(value) {
  return value && value.metadata ? value.metadata.type : undefined;
}

function hasStates(value) {
  var states = value.metadata && value.metadata.states;
  return !!states && typeof states === 'object' && Object.keys(states).length > 0;
}

function deviceClassMatches(node, endpoint, generic, specific) {
  var classes = [node.deviceClass(endpoint), node.data.deviceClass];
  for (var i = 0; i < classes.length; i++) {
    var dc = classes[i];
    if (!dc) continue;
    var genericLabel = dc.generic && dc.generic.label;
    var specificLabel = dc.specific && dc.specific.label;
    if (generic && genericLabel !== generic) continue;
    if (specific && specific.indexOf(specificLabel) < 0) continue;
    return true;
  }
  return false;
}

/** Values of a command class at an endpoint, by property. */
function at(node, commandClass, property, endpoint, propertyKey) {
  return node.find(commandClass, property, endpoint, propertyKey);
}

/** Color Switch components of an endpoint (the per-component `currentColor` values): `{ red: true, … }`. */
function colorComponents(node, endpoint) {
  var found = {};
  node
    .filter(function (value) {
      return (
        value.commandClass === CC.SWITCH_COLOR &&
        (value.endpoint || 0) === endpoint &&
        value.property === 'currentColor' &&
        typeof value.propertyKey === 'number'
      );
    })
    .forEach(function (value) {
      var name = constants.COLOR_KEYS[value.propertyKey];
      if (name) found[name] = true;
    });
  var combined = at(node, CC.SWITCH_COLOR, 'currentColor', endpoint);
  if (combined && combined.value && typeof combined.value === 'object') {
    Object.keys(combined.value).forEach(function (name) {
      if (constants.COLOR_KEYS.indexOf(name) >= 0) found[name] = true;
    });
  }
  return found;
}

// ------------------------------------------------------------- device classes

var BINARY_SENSOR_CLASSES = {
  'Door/Window': 'door',
  Motion: 'motion',
  Water: 'moisture',
  Smoke: 'smoke',
  CO: 'carbon_monoxide',
  CO2: 'gas',
  Heat: 'heat',
  Freeze: 'cold',
  Tamper: 'tamper',
  'Glass Break': 'safety',
};

var NOTIFICATION_CLASSES = {};
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.SMOKE_ALARM] = 'smoke';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.CO_ALARM] = 'carbon_monoxide';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.CO2_ALARM] = 'gas';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.HEAT_ALARM] = 'heat';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.WATER_ALARM] = 'moisture';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.ACCESS_CONTROL] = 'lock';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.HOME_SECURITY] = 'safety';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.POWER_MANAGEMENT] = 'power';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.SYSTEM] = 'problem';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.EMERGENCY_ALARM] = 'safety';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.APPLIANCE] = 'problem';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.SIREN] = 'sound';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.WATER_VALVE] = 'opening';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.WEATHER_ALARM] = 'problem';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.GAS_ALARM] = 'gas';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.LIGHT_SENSOR] = 'light';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.WATER_QUALITY_MONITORING] = 'problem';
NOTIFICATION_CLASSES[constants.NOTIFICATION_TYPE.HOME_MONITORING] = 'occupancy';

function notificationClass(value) {
  var type = value.metadata && value.metadata.ccSpecific ? value.metadata.ccSpecific.notificationType : null;
  var key = String(value.propertyKey || '');
  if (/door state/i.test(key)) return 'door';
  if (type === constants.NOTIFICATION_TYPE.HOME_SECURITY) {
    if (/motion/i.test(key)) return 'motion';
    if (/cover|tamper/i.test(key)) return 'tamper';
  }
  return NOTIFICATION_CLASSES[type] || null;
}

/** Multilevel Sensor: device class from `ccSpecific.sensorType`, else from the unit. */
var SENSOR_TYPES = {
  1: 'temperature',
  4: 'power',
  5: 'humidity',
  6: 'wind_speed',
  8: 'pressure',
  9: 'atmospheric_pressure',
  11: 'temperature',
  15: 'voltage',
  16: 'current',
  17: 'carbon_dioxide',
  23: 'temperature',
  24: 'temperature',
  40: 'carbon_monoxide',
};

var UNIT_CLASSES = {
  '°C': 'temperature',
  '°F': 'temperature',
  W: 'power',
  kWh: 'energy',
  V: 'voltage',
  A: 'current',
  lx: 'illuminance',
  dBm: 'signal_strength',
  kPa: 'pressure',
};

function normalUnit(unit) {
  if (unit === undefined || unit === null || unit === '') return undefined;
  if (/^lux$/i.test(unit)) return 'lx';
  return unit;
}

function multilevelSensorAttributes(value) {
  var meta = value.metadata || {};
  var unit = normalUnit(meta.unit);
  var type = meta.ccSpecific ? meta.ccSpecific.sensorType : null;
  var deviceClass = SENSOR_TYPES[type] || (unit ? UNIT_CLASSES[unit] : null) || null;
  if (type === 3 && unit === 'lx') deviceClass = 'illuminance';
  if (deviceClass === 'humidity' && unit !== '%') deviceClass = null;
  var attributes = { state_class: 'measurement' };
  if (deviceClass) attributes.device_class = deviceClass;
  if (unit) attributes.unit_of_measurement = unit;
  return attributes;
}

/** Meter: `ccSpecific.meterType` and `scale` decide the device and state class. */
function meterAttributes(value) {
  var meta = value.metadata || {};
  var spec = meta.ccSpecific || {};
  var unit = normalUnit(meta.unit);
  var attributes = { state_class: 'total_increasing' };
  var type = spec.meterType;
  var scale = spec.scale;
  if (type === 1) {
    if (scale === 0) attributes.device_class = 'energy';
    else if (scale === 2) {
      attributes.device_class = 'power';
      attributes.state_class = 'measurement';
    } else if (scale === 4) {
      attributes.device_class = 'voltage';
      attributes.state_class = 'measurement';
    } else if (scale === 5) {
      attributes.device_class = 'current';
      attributes.state_class = 'measurement';
    } else if (scale === 6) {
      attributes.device_class = 'power_factor';
      attributes.state_class = 'measurement';
    } else if (scale === 7) {
      attributes.device_class = 'reactive_power';
      attributes.state_class = 'measurement';
    }
  } else if (type === 2 && scale !== 3) attributes.device_class = 'gas';
  else if (type === 3 && scale !== 3) attributes.device_class = 'water';
  else if ((type === 4 || type === 5) && scale === 0) attributes.device_class = 'energy';
  if (unit) attributes.unit_of_measurement = unit;
  return attributes;
}

// -------------------------------------------------------------- discovery

/**
 * The entities of a node. `options.controller: true` includes the
 * controller's own node (left out by default: its values describe the
 * stick, not a device).
 */
function discover(node, options) {
  var settings = options || {};
  if (node.isController() && !settings.controller) return [];
  var infos = [];
  var claimed = {};

  function add(info) {
    if (claimed[info.primary]) return;
    claimed[info.primary] = true;
    info.nodeId = node.id;
    info.entityId = entityIdOf(info.domain, info.primary);
    var watch = {};
    watch[info.primary] = true;
    Object.keys(info.values || {}).forEach(function (role) {
      var ids = info.values[role];
      (Array.isArray(ids) ? ids : [ids]).forEach(function (id) {
        if (id) watch[id] = true;
      });
    });
    info.watch = Object.keys(watch);
    if (!info.attributes) info.attributes = {};
    infos.push(info);
  }

  var values = node.filter(function () {
    return true;
  });
  var hasWindowCovering = values.some(function (value) {
    return value.commandClass === CC.WINDOW_COVERING && value.property === 'currentValue';
  });

  // Thermostats: one climate entity per endpoint with a mode, or with setpoints only.
  var modeValues = values.filter(function (value) {
    return value.commandClass === CC.THERMOSTAT_MODE && value.property === 'mode';
  });
  modeValues.forEach(function (mode) {
    add(climateInfo(node, mode, mode.endpoint || 0));
  });
  if (modeValues.length === 0) {
    var setpointEndpoints = {};
    values.forEach(function (value) {
      if (value.commandClass === CC.THERMOSTAT_SETPOINT && value.property === 'setpoint') {
        setpointEndpoints[value.endpoint || 0] = setpointEndpoints[value.endpoint || 0] || value;
      }
    });
    Object.keys(setpointEndpoints).forEach(function (endpoint) {
      add(climateInfo(node, null, Number(endpoint), setpointEndpoints[endpoint]));
    });
  }

  values.forEach(function (value) {
    var endpoint = value.endpoint || 0;
    var id = idOf(node, value);
    var cc = value.commandClass;
    var type = typeOf(value);

    // Locks
    if (cc === CC.DOOR_LOCK && value.property === 'currentMode') {
      add({
        kind: 'lock',
        domain: 'lock',
        endpoint: endpoint,
        name: nameOf(NAMES.lock, node, endpoint),
        primary: id,
        lockClass: cc,
        values: { target: idOf(node, at(node, cc, 'targetMode', endpoint)) },
      });
      return;
    }
    if (cc === CC.LOCK && value.property === 'locked' && !at(node, CC.DOOR_LOCK, 'currentMode', endpoint)) {
      add({
        kind: 'lock',
        domain: 'lock',
        endpoint: endpoint,
        name: nameOf(NAMES.lock, node, endpoint),
        primary: id,
        lockClass: cc,
        values: { target: id },
      });
      return;
    }
    if (cc === CC.DOOR_LOCK && value.property === 'doorStatus') {
      add({
        kind: 'binary_sensor',
        domain: 'binary_sensor',
        endpoint: endpoint,
        name: nameOf(NAMES.door, node, endpoint),
        primary: id,
        test: 'open_text',
        attributes: { device_class: 'door' },
      });
      return;
    }

    // Window Covering CC
    if (cc === CC.WINDOW_COVERING && value.property === 'currentValue' && typeof value.propertyKey === 'number') {
      var key = value.propertyKey;
      var isTilt =
        key === constants.WINDOW_COVERING.VERTICAL_SLATS_ANGLE ||
        key === constants.WINDOW_COVERING.VERTICAL_SLATS_ANGLE_NO_POSITION ||
        key === constants.WINDOW_COVERING.HORIZONTAL_SLATS_ANGLE ||
        key === constants.WINDOW_COVERING.HORIZONTAL_SLATS_ANGLE_NO_POSITION;
      if (isTilt) {
        var hasPosition = values.some(function (other) {
          return (
            other.commandClass === CC.WINDOW_COVERING &&
            other.property === 'currentValue' &&
            typeof other.propertyKey === 'number' &&
            [10, 11, 22, 23].indexOf(other.propertyKey) < 0
          );
        });
        if (hasPosition) return;
      }
      var tilt = null;
      if (!isTilt) {
        [11, 23, 10, 22].some(function (tiltKey) {
          tilt = at(node, cc, 'currentValue', endpoint, tiltKey);
          return !!tilt;
        });
      }
      var positionKey = isTilt ? null : key;
      var tiltKey = isTilt ? key : tilt ? tilt.propertyKey : null;
      var deviceClass = tiltKey !== null ? 'blind' : constants.WINDOW_COVERING.HORIZONTAL_POSITIONS.indexOf(key) >= 0 ? 'curtain' : 'shade';
      add({
        kind: 'window_covering',
        domain: 'cover',
        endpoint: endpoint,
        name: nameOf(value.propertyKeyName ? String(value.propertyKeyName).replace(/ \(no position\)$/, '') : NAMES.cover, node, endpoint),
        primary: id,
        positionKey: positionKey,
        tiltKey: tiltKey,
        values: {
          position: positionKey !== null ? id : null,
          target: positionKey !== null ? idOf(node, at(node, cc, 'targetValue', endpoint, positionKey)) : null,
          up: idOf(node, at(node, cc, 'levelChangeUp', endpoint, key)),
          down: idOf(node, at(node, cc, 'levelChangeDown', endpoint, key)),
          tilt: tiltKey !== null ? idOf(node, at(node, cc, 'currentValue', endpoint, tiltKey)) : null,
          tiltTarget: tiltKey !== null ? idOf(node, at(node, cc, 'targetValue', endpoint, tiltKey)) : null,
          tiltUp: tiltKey !== null ? idOf(node, at(node, cc, 'levelChangeUp', endpoint, tiltKey)) : null,
        },
        attributes: { device_class: deviceClass },
      });
      return;
    }

    // Multilevel Switch: cover, fan, valve or (colour) light
    if (cc === CC.SWITCH_MULTILEVEL && value.property === 'currentValue' && type === 'number') {
      var target = at(node, cc, 'targetValue', endpoint);
      if (!hasWindowCovering && deviceClassMatches(node, endpoint, 'Multilevel Switch', MOTOR_CLASSES)) {
        add({
          kind: 'cover',
          domain: 'cover',
          endpoint: endpoint,
          name: nameOf(NAMES.cover, node, endpoint),
          primary: id,
          values: {
            target: idOf(node, target),
            stop:
              idOf(node, at(node, cc, 'Open', endpoint)) ||
              idOf(node, at(node, cc, 'Up', endpoint)) ||
              idOf(node, at(node, cc, 'On', endpoint)),
          },
        });
        return;
      }
      if (target && deviceClassMatches(node, endpoint, 'Multilevel Switch', ['Fan Switch'])) {
        add({
          kind: 'fan',
          domain: 'fan',
          endpoint: endpoint,
          name: nameOf(NAMES.fan, node, endpoint),
          primary: id,
          values: { target: idOf(node, target) },
        });
        return;
      }
      if (deviceClassMatches(node, endpoint, 'Thermostat', null)) {
        add({
          kind: 'level_number',
          domain: 'number',
          endpoint: endpoint,
          name: nameOf(NAMES.valve, node, endpoint),
          primary: id,
          values: { target: idOf(node, target) },
          attributes: { min: 0, max: constants.MULTILEVEL_MAX, step: 1, mode: 'slider', unit_of_measurement: '%' },
        });
        return;
      }
      add(lightInfo(node, endpoint, 'dimmer', id, idOf(node, target)));
      return;
    }

    // Binary Switch: a switch, or the on/off of a colour light
    if (cc === CC.SWITCH_BINARY && value.property === 'currentValue') {
      var color = at(node, CC.SWITCH_COLOR, 'currentColor', endpoint);
      var level = at(node, CC.SWITCH_MULTILEVEL, 'currentValue', endpoint);
      var binaryTarget = idOf(node, at(node, cc, 'targetValue', endpoint));
      if (color && !level) {
        add(lightInfo(node, endpoint, 'binary', id, binaryTarget));
        return;
      }
      add({
        kind: 'switch',
        domain: 'switch',
        endpoint: endpoint,
        name: nameOf(NAMES.switch, node, endpoint),
        primary: id,
        values: { target: binaryTarget },
      });
      return;
    }

    // Color Switch alone
    if (cc === CC.SWITCH_COLOR && value.property === 'currentColor' && (value.propertyKey === undefined || value.propertyKey === null)) {
      if (at(node, CC.SWITCH_BINARY, 'currentValue', endpoint) || at(node, CC.SWITCH_MULTILEVEL, 'currentValue', endpoint)) return;
      add(lightInfo(node, endpoint, 'color', id, null));
      return;
    }

    // Basic CC: a light when it has a target, else a sensor
    if (cc === CC.BASIC && value.property === 'currentValue' && type === 'number') {
      var basicTarget = at(node, cc, 'targetValue', endpoint);
      if (basicTarget) {
        add(lightInfo(node, endpoint, 'dimmer', id, idOf(node, basicTarget)));
      } else {
        add(sensorInfo(node, value, id, { state_class: 'measurement' }));
      }
      return;
    }

    // Sensors
    if (cc === CC.SENSOR_MULTILEVEL && type === 'number') {
      add(sensorInfo(node, value, id, multilevelSensorAttributes(value)));
      return;
    }
    if (cc === CC.METER && value.property === 'value' && type === 'number') {
      add(sensorInfo(node, value, id, meterAttributes(value)));
      return;
    }
    if (cc === CC.METER && value.property === 'reset' && type === 'boolean' && value.metadata.writeable !== false) {
      add({
        kind: 'button',
        domain: 'button',
        endpoint: endpoint,
        name: nameOf(value.propertyKey !== undefined ? labelOf(value) : NAMES.resetMeter, node, endpoint),
        primary: id,
        pressValue: true,
      });
      return;
    }
    if (cc === CC.BATTERY && value.property === 'level') {
      add(
        sensorInfo(node, value, id, { device_class: 'battery', unit_of_measurement: '%', state_class: 'measurement' }, NAMES.battery)
      );
      return;
    }
    if (cc === CC.BATTERY && value.property === 'isLow') {
      add({
        kind: 'binary_sensor',
        domain: 'binary_sensor',
        endpoint: endpoint,
        name: nameOf(NAMES.batteryLow, node, endpoint),
        primary: id,
        test: 'boolean',
        attributes: { device_class: 'battery' },
      });
      return;
    }
    if (cc === CC.SENSOR_BINARY && type === 'boolean') {
      var binaryClass = BINARY_SENSOR_CLASSES[value.property];
      add({
        kind: 'binary_sensor',
        domain: 'binary_sensor',
        endpoint: endpoint,
        name: nameOf(labelOf(value), node, endpoint),
        primary: id,
        test: 'boolean',
        attributes: binaryClass ? { device_class: binaryClass } : {},
      });
      return;
    }
    if (cc === CC.NOTIFICATION && type === 'number' && value.property !== 'alarmType' && value.property !== 'alarmLevel') {
      var states = (value.metadata && value.metadata.states) || {};
      if (Object.prototype.hasOwnProperty.call(states, '0')) {
        var notifyClass = notificationClass(value);
        add({
          kind: 'binary_sensor',
          domain: 'binary_sensor',
          endpoint: endpoint,
          name: nameOf(labelOf(value), node, endpoint),
          primary: id,
          test: notifyClass === 'door' ? 'open_state' : 'not_idle',
          attributes: notifyClass ? { device_class: notifyClass } : {},
        });
      } else if (hasStates(value)) {
        add(sensorInfo(node, value, id, {}));
      }
      return;
    }
  });

  return infos;
}

function sensorInfo(node, value, id, attributes, name) {
  var endpoint = value.endpoint || 0;
  var info = {
    kind: 'sensor',
    domain: 'sensor',
    endpoint: endpoint,
    name: nameOf(name || labelOf(value), node, endpoint),
    primary: id,
    attributes: attributes || {},
  };
  if (hasStates(value)) {
    info.enumerated = true;
    info.attributes = { device_class: 'enum', options: objectValues(value.metadata.states) };
  }
  return info;
}

function objectValues(object) {
  return Object.keys(object).map(function (key) {
    return String(object[key]);
  });
}

/** `mode`: `dimmer` (Multilevel Switch or Basic level), `binary` (Binary Switch on/off) or `color` (Color Switch only). */
function lightInfo(node, endpoint, mode, primary, target) {
  var hasColor = !!at(node, CC.SWITCH_COLOR, 'currentColor', endpoint);
  return {
    kind: 'light',
    domain: 'light',
    endpoint: endpoint,
    name: nameOf(NAMES.light, node, endpoint),
    primary: primary,
    mode: mode,
    components: hasColor ? colorComponents(node, endpoint) : {},
    values: {
      target: target,
      color: hasColor ? idOf(node, at(node, CC.SWITCH_COLOR, 'currentColor', endpoint)) : null,
      colorTarget: hasColor ? idOf(node, at(node, CC.SWITCH_COLOR, 'targetColor', endpoint)) : null,
    },
  };
}

/** The values a thermostat uses; the sensors and the operating state may be on another endpoint. */
function climateInfo(node, mode, endpoint, firstSetpoint) {
  var setpoints = {};
  node
    .filter(function (value) {
      return value.commandClass === CC.THERMOSTAT_SETPOINT && value.property === 'setpoint' && (value.endpoint || 0) === endpoint;
    })
    .forEach(function (value) {
      setpoints[value.propertyKey] = model.valueIdOf(node.id, value);
    });

  function anywhere(commandClass, property) {
    var here = node.find(commandClass, property, endpoint);
    if (here) return model.valueIdOf(node.id, here);
    var other = node.filter(function (value) {
      return value.commandClass === commandClass && value.property === property;
    })[0];
    return other ? model.valueIdOf(node.id, other) : null;
  }

  var primary = mode ? model.valueIdOf(node.id, mode) : model.valueIdOf(node.id, firstSetpoint);
  var setpointIds = Object.keys(setpoints).map(function (key) {
    return setpoints[key];
  });
  return {
    kind: 'climate',
    domain: 'climate',
    endpoint: endpoint,
    name: nameOf(NAMES.thermostat, node, endpoint),
    primary: primary,
    setpoints: setpoints,
    values: {
      mode: mode ? primary : null,
      setpoints: setpointIds,
      operatingState: anywhere(CC.THERMOSTAT_OPERATING_STATE, 'state'),
      temperature: anywhere(CC.SENSOR_MULTILEVEL, 'Air temperature'),
      humidity: anywhere(CC.SENSOR_MULTILEVEL, 'Humidity'),
      fanMode: anywhere(CC.THERMOSTAT_FAN_MODE, 'mode'),
      fanState: anywhere(CC.THERMOSTAT_FAN_STATE, 'state'),
    },
  };
}

module.exports = {
  discover: discover,
  entityIdOf: entityIdOf,
  NAMES: NAMES,
};
