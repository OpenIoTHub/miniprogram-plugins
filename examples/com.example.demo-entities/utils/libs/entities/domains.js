// The entity platforms, after Home Assistant's (homeassistant/components/
// <platform>/const.py at 64337aea): the supported_features bits, the states
// and the services with their fields. Names and values are HA's, so a
// protocol written after an HA integration maps one to one.

'use strict';

function EntityError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

// ------------------------------------------------------------ field types

function number(min, max, integer) {
  return function (value, name) {
    if (typeof value !== 'number' || isNaN(value) || !isFinite(value)) return name + ' is a number';
    if (integer && value % 1 !== 0) return name + ' is an integer';
    if (min !== null && value < min) return name + ' is at least ' + min;
    if (max !== null && value > max) return name + ' is at most ' + max;
    return null;
  };
}

function list(length, min, max) {
  return function (value, name) {
    if (!Array.isArray(value) || value.length !== length) return name + ' is a list of ' + length + ' numbers';
    for (var i = 0; i < value.length; i++) {
      if (typeof value[i] !== 'number' || isNaN(value[i])) return name + ' is a list of ' + length + ' numbers';
      var low = Array.isArray(min) ? min[i] : min;
      var high = Array.isArray(max) ? max[i] : max;
      if (value[i] < low || value[i] > high) return name + '[' + i + '] is from ' + low + ' to ' + high;
    }
    return null;
  };
}

function oneOf(values) {
  return function (value, name) {
    return values.indexOf(value) >= 0 ? null : name + ' is one of ' + values.join(', ');
  };
}

/** A value of a list the entity names in an attribute (effect_list, options, …), when it names one. */
function optionOf(attribute) {
  return function (value, name, entity) {
    if (typeof value !== 'string') return name + ' is a text';
    var options = entity.attributes ? entity.attributes[attribute] : null;
    if (Array.isArray(options) && options.indexOf(value) < 0) return name + ' is one of ' + attribute;
    return null;
  };
}

function boolean(value, name) {
  return typeof value === 'boolean' ? null : name + ' is true or false';
}

function text(value, name) {
  return typeof value === 'string' ? null : name + ' is a text';
}

function any() {
  return null;
}

// ---------------------------------------------------------------- domains

var ON_OFF = ['on', 'off'];
var HVAC_MODES = ['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only'];

var LIGHT_ON = {
  brightness: number(0, 255, true),
  brightness_pct: number(0, 100, false),
  color_temp_kelvin: number(1, 100000, true),
  hs_color: list(2, [0, 0], [360, 100]),
  rgb_color: list(3, 0, 255),
  rgbw_color: list(4, 0, 255),
  rgbww_color: list(5, 0, 255),
  xy_color: list(2, 0, 1),
  white: number(0, 255, true),
  effect: optionOf('effect_list'),
  transition: number(0, 6553, false),
  flash: oneOf(['short', 'long']),
};

var CODE = { code: text };

/**
 * Every platform: `features` (bit values of supported_features), `states`
 * (the state values besides null), `services`: name → `{ requires, fields,
 * required }`. `requires` is a mask of features of which the entity must
 * support at least one; `fields` the allowed data members and their checks;
 * `required` the members that must be there.
 */
var DOMAINS = {
  switch: {
    features: {},
    states: ON_OFF,
    services: { turn_on: {}, turn_off: {}, toggle: {} },
  },
  light: {
    features: { EFFECT: 4, FLASH: 8, TRANSITION: 32 },
    colorModes: ['onoff', 'brightness', 'color_temp', 'hs', 'xy', 'rgb', 'rgbw', 'rgbww', 'white'],
    states: ON_OFF,
    services: {
      turn_on: { fields: LIGHT_ON },
      turn_off: { fields: { transition: LIGHT_ON.transition, flash: LIGHT_ON.flash } },
      toggle: { fields: LIGHT_ON },
    },
  },
  sensor: {
    features: {},
    stateClasses: ['measurement', 'measurement_angle', 'total', 'total_increasing'],
    states: null,
    services: {},
  },
  binary_sensor: {
    features: {},
    states: ON_OFF,
    services: {},
  },
  climate: {
    features: {
      TARGET_TEMPERATURE: 1,
      TARGET_TEMPERATURE_RANGE: 2,
      TARGET_HUMIDITY: 4,
      FAN_MODE: 8,
      PRESET_MODE: 16,
      SWING_MODE: 32,
      TURN_OFF: 128,
      TURN_ON: 256,
      SWING_HORIZONTAL_MODE: 512,
    },
    hvacModes: HVAC_MODES,
    hvacActions: ['cooling', 'defrosting', 'drying', 'fan', 'heating', 'idle', 'off', 'preheating'],
    states: HVAC_MODES,
    services: {
      set_temperature: {
        requires: 1 | 2,
        fields: {
          temperature: number(null, null, false),
          target_temp_low: number(null, null, false),
          target_temp_high: number(null, null, false),
          hvac_mode: oneOf(HVAC_MODES),
        },
      },
      set_humidity: { requires: 4, fields: { humidity: number(0, 100, false) }, required: ['humidity'] },
      set_fan_mode: { requires: 8, fields: { fan_mode: optionOf('fan_modes') }, required: ['fan_mode'] },
      set_preset_mode: { requires: 16, fields: { preset_mode: optionOf('preset_modes') }, required: ['preset_mode'] },
      set_swing_mode: { requires: 32, fields: { swing_mode: optionOf('swing_modes') }, required: ['swing_mode'] },
      set_swing_horizontal_mode: {
        requires: 512,
        fields: { swing_horizontal_mode: optionOf('swing_horizontal_modes') },
        required: ['swing_horizontal_mode'],
      },
      set_hvac_mode: { fields: { hvac_mode: optionOf('hvac_modes') }, required: ['hvac_mode'] },
      turn_on: { requires: 256 },
      turn_off: { requires: 128 },
      toggle: { requires: 128 | 256 },
    },
  },
  cover: {
    features: {
      OPEN: 1,
      CLOSE: 2,
      SET_POSITION: 4,
      STOP: 8,
      OPEN_TILT: 16,
      CLOSE_TILT: 32,
      STOP_TILT: 64,
      SET_TILT_POSITION: 128,
    },
    deviceClasses: ['awning', 'blind', 'curtain', 'damper', 'door', 'garage', 'gate', 'shade', 'shutter', 'window'],
    states: ['open', 'closed', 'opening', 'closing'],
    services: {
      open_cover: { requires: 1 },
      close_cover: { requires: 2 },
      stop_cover: { requires: 8 },
      toggle: { requires: 1 | 2 },
      set_cover_position: { requires: 4, fields: { position: number(0, 100, true) }, required: ['position'] },
      open_cover_tilt: { requires: 16 },
      close_cover_tilt: { requires: 32 },
      stop_cover_tilt: { requires: 64 },
      toggle_cover_tilt: { requires: 16 | 32 },
      set_cover_tilt_position: {
        requires: 128,
        fields: { tilt_position: number(0, 100, true) },
        required: ['tilt_position'],
      },
    },
  },
  lock: {
    features: { OPEN: 1 },
    states: ['locked', 'unlocked', 'locking', 'unlocking', 'jammed', 'open', 'opening'],
    services: {
      lock: { fields: CODE },
      unlock: { fields: CODE },
      open: { requires: 1, fields: CODE },
    },
  },
  fan: {
    features: { SET_SPEED: 1, OSCILLATE: 2, DIRECTION: 4, PRESET_MODE: 8, TURN_OFF: 16, TURN_ON: 32 },
    directions: ['forward', 'reverse'],
    states: ON_OFF,
    services: {
      turn_on: {
        requires: 32,
        fields: { percentage: number(0, 100, false), preset_mode: optionOf('preset_modes') },
      },
      turn_off: { requires: 16 },
      toggle: { requires: 16 | 32 },
      set_percentage: { requires: 1, fields: { percentage: number(0, 100, false) }, required: ['percentage'] },
      increase_speed: { requires: 1, fields: { percentage_step: number(0, 100, false) } },
      decrease_speed: { requires: 1, fields: { percentage_step: number(0, 100, false) } },
      oscillate: { requires: 2, fields: { oscillating: boolean }, required: ['oscillating'] },
      set_direction: {
        requires: 4,
        fields: { direction: oneOf(['forward', 'reverse']) },
        required: ['direction'],
      },
      set_preset_mode: { requires: 8, fields: { preset_mode: optionOf('preset_modes') }, required: ['preset_mode'] },
    },
  },
  vacuum: {
    features: {
      PAUSE: 4,
      STOP: 8,
      RETURN_HOME: 16,
      FAN_SPEED: 32,
      SEND_COMMAND: 256,
      LOCATE: 512,
      CLEAN_SPOT: 1024,
      MAP: 2048,
      STATE: 4096,
      START: 8192,
      CLEAN_AREA: 16384,
    },
    states: ['cleaning', 'docked', 'idle', 'paused', 'returning', 'error'],
    services: {
      start: { requires: 8192 },
      pause: { requires: 4 },
      stop: { requires: 8 },
      return_to_base: { requires: 16 },
      clean_spot: { requires: 1024 },
      locate: { requires: 512 },
      set_fan_speed: { requires: 32, fields: { fan_speed: optionOf('fan_speed_list') }, required: ['fan_speed'] },
      send_command: { requires: 256, fields: { command: text, params: any }, required: ['command'] },
    },
  },
  valve: {
    features: { OPEN: 1, CLOSE: 2, SET_POSITION: 4, STOP: 8 },
    deviceClasses: ['water', 'gas'],
    states: ['open', 'closed', 'opening', 'closing'],
    services: {
      open_valve: { requires: 1 },
      close_valve: { requires: 2 },
      stop_valve: { requires: 8 },
      toggle: { requires: 1 | 2 },
      set_valve_position: { requires: 4, fields: { position: number(0, 100, true) }, required: ['position'] },
    },
  },
  button: {
    features: {},
    states: null,
    services: { press: {} },
  },
  select: {
    features: {},
    states: null,
    services: {
      select_option: { fields: { option: optionOf('options') }, required: ['option'] },
      select_first: {},
      select_last: {},
      select_next: { fields: { cycle: boolean } },
      select_previous: { fields: { cycle: boolean } },
    },
  },
  number: {
    features: {},
    modes: ['auto', 'box', 'slider'],
    states: null,
    services: {
      set_value: { fields: { value: number(null, null, false) }, required: ['value'] },
    },
  },
  media_player: {
    features: {
      PAUSE: 1,
      SEEK: 2,
      VOLUME_SET: 4,
      VOLUME_MUTE: 8,
      PREVIOUS_TRACK: 16,
      NEXT_TRACK: 32,
      TURN_ON: 128,
      TURN_OFF: 256,
      PLAY_MEDIA: 512,
      VOLUME_STEP: 1024,
      SELECT_SOURCE: 2048,
      STOP: 4096,
      CLEAR_PLAYLIST: 8192,
      PLAY: 16384,
      SHUFFLE_SET: 32768,
      SELECT_SOUND_MODE: 65536,
      BROWSE_MEDIA: 131072,
      REPEAT_SET: 262144,
      GROUPING: 524288,
      MEDIA_ANNOUNCE: 1048576,
      MEDIA_ENQUEUE: 2097152,
      SEARCH_MEDIA: 4194304,
    },
    deviceClasses: ['tv', 'speaker', 'receiver', 'projector'],
    states: ['off', 'on', 'idle', 'playing', 'paused', 'buffering'],
    services: {
      turn_on: { requires: 128 },
      turn_off: { requires: 256 },
      toggle: { requires: 128 | 256 },
      volume_up: { requires: 4 | 1024 },
      volume_down: { requires: 4 | 1024 },
      volume_set: { requires: 4, fields: { volume_level: number(0, 1, false) }, required: ['volume_level'] },
      volume_mute: { requires: 8, fields: { is_volume_muted: boolean }, required: ['is_volume_muted'] },
      media_play: { requires: 16384 },
      media_pause: { requires: 1 },
      media_play_pause: { requires: 1 | 16384 },
      media_stop: { requires: 4096 },
      media_next_track: { requires: 32 },
      media_previous_track: { requires: 16 },
      media_seek: { requires: 2, fields: { seek_position: number(0, null, false) }, required: ['seek_position'] },
      select_source: { requires: 2048, fields: { source: optionOf('source_list') }, required: ['source'] },
      select_sound_mode: {
        requires: 65536,
        fields: { sound_mode: optionOf('sound_mode_list') },
        required: ['sound_mode'],
      },
      shuffle_set: { requires: 32768, fields: { shuffle: boolean }, required: ['shuffle'] },
      repeat_set: { requires: 262144, fields: { repeat: oneOf(['off', 'all', 'one']) }, required: ['repeat'] },
      play_media: {
        requires: 512,
        fields: { media_content_id: text, media_content_type: text, enqueue: text, announce: boolean },
        required: ['media_content_id', 'media_content_type'],
      },
      clear_playlist: { requires: 8192 },
    },
  },
};

var ON_OFF_DOMAINS = ['switch', 'light', 'binary_sensor', 'fan'];

/** The bits of supported_features of an entity. */
function features(entity) {
  var value = entity && entity.attributes ? entity.attributes.supported_features : 0;
  return typeof value === 'number' ? value : 0;
}

function supports(entity, mask) {
  return (features(entity) & mask) !== 0;
}

/** A state as the platform keeps it: booleans become on/off; numbers stay numbers. */
function normalizeState(domain, value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean' && ON_OFF_DOMAINS.indexOf(domain) >= 0) return value ? 'on' : 'off';
  if (domain === 'number' && typeof value === 'string' && value.trim() !== '' && !isNaN(Number(value))) {
    return Number(value);
  }
  return value;
}

/** The domain of an entity id `<domain>.<object>`, or null. */
function domainOf(entityId) {
  var dot = String(entityId).indexOf('.');
  var domain = dot > 0 ? String(entityId).slice(0, dot) : '';
  return Object.prototype.hasOwnProperty.call(DOMAINS, domain) ? domain : null;
}

/**
 * Checks a service call against the entity: the platform has the service,
 * the entity supports it, and the data has the right members. Returns the
 * data (a copy); throws OihError `unsupported` or `bad_request`.
 */
function checkCall(entity, service, data) {
  var domain = DOMAINS[entity.domain];
  var definition = domain && Object.prototype.hasOwnProperty.call(domain.services, service) ? domain.services[service] : null;
  if (!definition) throw EntityError('unsupported', entity.domain + ' has no service ' + service);
  if (definition.requires && !supports(entity, definition.requires)) {
    throw EntityError('unsupported', entity.entityId + ' does not support ' + service + ' (supported_features)');
  }
  var given = data || {};
  if (typeof given !== 'object' || Array.isArray(given)) throw EntityError('bad_request', 'the data of a call is an object');
  var fields = definition.fields || {};
  var out = {};
  var keys = Object.keys(given);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (given[key] === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(fields, key)) {
      throw EntityError('bad_request', entity.domain + '.' + service + ' has no field ' + key);
    }
    var problem = fields[key](given[key], key, entity);
    if (problem) throw EntityError('bad_request', problem);
    out[key] = given[key];
  }
  var required = definition.required || [];
  for (var r = 0; r < required.length; r++) {
    if (out[required[r]] === undefined) throw EntityError('bad_request', entity.domain + '.' + service + ' needs ' + required[r]);
  }
  if (entity.domain === 'climate' && service === 'set_temperature') {
    if (out.temperature === undefined && out.target_temp_low === undefined && out.target_temp_high === undefined) {
      throw EntityError('bad_request', 'climate.set_temperature needs temperature, or target_temp_low and target_temp_high');
    }
    if ((out.target_temp_low === undefined) !== (out.target_temp_high === undefined)) {
      throw EntityError('bad_request', 'target_temp_low and target_temp_high go together');
    }
  }
  return out;
}

function toggled(state) {
  return state === 'on' ? 'off' : 'on';
}

/**
 * What a call is expected to change, for an optimistic display: `{ state?,
 * attributes? }`, or null when the outcome is not obvious.
 */
function predict(entity, service, data) {
  var a = {};
  var domain = entity.domain;
  if (service === 'turn_on' || service === 'turn_off' || service === 'toggle') {
    if (domain === 'switch' || domain === 'light' || domain === 'fan') {
      var state = service === 'toggle' ? toggled(entity.state) : service === 'turn_on' ? 'on' : 'off';
      if (domain === 'light' && service !== 'turn_off') {
        if (data.brightness !== undefined) a.brightness = data.brightness;
        if (data.brightness_pct !== undefined) a.brightness = Math.round((data.brightness_pct * 255) / 100);
        if (data.color_temp_kelvin !== undefined) {
          a.color_temp_kelvin = data.color_temp_kelvin;
          a.color_mode = 'color_temp';
        }
        if (data.hs_color !== undefined) {
          a.hs_color = data.hs_color;
          a.color_mode = 'hs';
        }
        if (data.rgb_color !== undefined) a.rgb_color = data.rgb_color;
        if (data.effect !== undefined) a.effect = data.effect;
      }
      if (domain === 'fan' && data.percentage !== undefined) a.percentage = data.percentage;
      return { state: state, attributes: a };
    }
    if (domain === 'climate') return { state: service === 'turn_off' ? 'off' : entity.state };
    if (domain === 'media_player') return { state: service === 'turn_off' || (service === 'toggle' && entity.state !== 'off') ? 'off' : 'on' };
    return null;
  }
  switch (domain + '.' + service) {
    case 'fan.set_percentage':
      return { state: data.percentage > 0 ? 'on' : 'off', attributes: { percentage: data.percentage } };
    case 'fan.oscillate':
      return { attributes: { oscillating: data.oscillating } };
    case 'fan.set_direction':
      return { attributes: { direction: data.direction } };
    case 'fan.set_preset_mode':
      return { attributes: { preset_mode: data.preset_mode } };
    case 'climate.set_hvac_mode':
      return { state: data.hvac_mode };
    case 'climate.set_temperature':
      ['temperature', 'target_temp_low', 'target_temp_high'].forEach(function (key) {
        if (data[key] !== undefined) a[key] = data[key];
      });
      return data.hvac_mode ? { state: data.hvac_mode, attributes: a } : { attributes: a };
    case 'climate.set_humidity':
      return { attributes: { humidity: data.humidity } };
    case 'climate.set_fan_mode':
      return { attributes: { fan_mode: data.fan_mode } };
    case 'climate.set_preset_mode':
      return { attributes: { preset_mode: data.preset_mode } };
    case 'climate.set_swing_mode':
      return { attributes: { swing_mode: data.swing_mode } };
    case 'climate.set_swing_horizontal_mode':
      return { attributes: { swing_horizontal_mode: data.swing_horizontal_mode } };
    case 'cover.open_cover':
    case 'valve.open_valve':
      return { state: 'opening' };
    case 'cover.close_cover':
    case 'valve.close_valve':
      return { state: 'closing' };
    case 'cover.set_cover_position':
    case 'valve.set_valve_position':
      return { attributes: { current_position: data.position } };
    case 'cover.set_cover_tilt_position':
      return { attributes: { current_tilt_position: data.tilt_position } };
    case 'lock.lock':
      return { state: 'locking' };
    case 'lock.unlock':
      return { state: 'unlocking' };
    case 'lock.open':
      return { state: 'opening' };
    case 'number.set_value':
      return { state: data.value };
    case 'select.select_option':
      return { state: data.option };
    case 'media_player.volume_set':
      return { attributes: { volume_level: data.volume_level } };
    case 'media_player.volume_mute':
      return { attributes: { is_volume_muted: data.is_volume_muted } };
    case 'media_player.select_source':
      return { attributes: { source: data.source } };
    case 'media_player.select_sound_mode':
      return { attributes: { sound_mode: data.sound_mode } };
    case 'media_player.shuffle_set':
      return { attributes: { shuffle: data.shuffle } };
    case 'media_player.repeat_set':
      return { attributes: { repeat: data.repeat } };
    case 'media_player.media_play':
      return { state: 'playing' };
    case 'media_player.media_pause':
      return { state: 'paused' };
    case 'media_player.media_play_pause':
      return { state: entity.state === 'playing' ? 'paused' : 'playing' };
    case 'vacuum.start':
      return { state: 'cleaning' };
    case 'vacuum.pause':
      return { state: 'paused' };
    case 'vacuum.return_to_base':
      return { state: 'returning' };
    case 'vacuum.set_fan_speed':
      return { attributes: { fan_speed: data.fan_speed } };
    default:
      return null;
  }
}

module.exports = {
  DOMAINS: DOMAINS,
  EntityError: EntityError,
  features: features,
  supports: supports,
  normalizeState: normalizeState,
  domainOf: domainOf,
  checkCall: checkCall,
  predict: predict,
};
