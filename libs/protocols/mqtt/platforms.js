// The platforms of HA MQTT discovery other than light (light.js): switch,
// binary_sensor, sensor, button, select, number, lock, cover, valve, fan and
// climate. Each turns its configuration into an entity of libs/entities
// (`setup`), follows its state topics (`subscribe`) and publishes the
// services (`call`). Defaults and state rules after HA's components/mqtt/
// <platform>.py at 64337aea. `e` is a discovery.js Entity.

'use strict';

var util = require('./util.js');
var MqttError = require('./errors.js').MqttError;

var str = util.str;
var num = util.num;
var PAYLOAD_NONE = util.PAYLOAD_NONE;

/** Watches `topicKey`, passes the payload through `templateKey` and hands non-empty results to `fn`. */
function listen(e, topicKey, templateKey, fn) {
  return e.watch(topicKey, function (payload, message) {
    var value = templateKey ? e.render(templateKey, payload) : payload;
    if (value === undefined || value === '') return;
    fn(value, message);
  });
}

function has(e, key) {
  return typeof e.config[key] === 'string' && e.config[key] !== '';
}

function toggled(state) {
  return state === 'on' ? 'off' : 'on';
}

function listOf(value, fallback) {
  if (Array.isArray(value)) return value.map(function (item) { return str(item, ''); });
  return fallback ? fallback.slice() : [];
}

// ------------------------------------------------------------------- switch

var switchPlatform = {
  setup: function (e) {
    var c = e.config;
    e.payloadOn = str(c.payload_on, 'ON');
    e.payloadOff = str(c.payload_off, 'OFF');
    e.stateOn = str(c.state_on, e.payloadOn);
    e.stateOff = str(c.state_off, e.payloadOff);
    return { attributes: {} };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'value_template', function (value) {
      if (value === e.stateOn) e.set({ state: 'on' });
      else if (value === e.stateOff) e.set({ state: 'off' });
      else if (value === PAYLOAD_NONE) e.set({ state: null });
    });
  },
  call: function (e, service, data, before) {
    var target = service === 'toggle' ? toggled(before && before.state) : service === 'turn_on' ? 'on' : 'off';
    var payload = e.command('command_template', target === 'on' ? e.payloadOn : e.payloadOff);
    return e.publish('command_topic', payload).then(function () {
      if (e.optimistic()) e.set({ state: target });
    });
  },
};

// ------------------------------------------------------------ binary_sensor

var binarySensor = {
  setup: function (e) {
    e.payloadOn = str(e.config.payload_on, 'ON');
    e.payloadOff = str(e.config.payload_off, 'OFF');
    return { attributes: {} };
  },
  subscribe: function (e) {
    var offDelay = num(e.config.off_delay, 0);
    listen(e, 'state_topic', 'value_template', function (value) {
      e.expire(num(e.config.expire_after, 0));
      if (value === e.payloadOn) {
        e.set({ state: 'on' });
        if (offDelay > 0) {
          e.later('off_delay', offDelay * 1000, function () {
            e.set({ state: 'off' });
          });
        }
      } else if (value === e.payloadOff) {
        e.cancel('off_delay');
        e.set({ state: 'off' });
      } else if (value === PAYLOAD_NONE) {
        e.set({ state: null });
      }
    });
  },
  call: function () {
    throw MqttError('unsupported', 'a binary sensor has no services');
  },
};

// ------------------------------------------------------------------- sensor

var NON_NUMERIC_CLASSES = ['date', 'enum', 'timestamp'];

var sensor = {
  setup: function (e) {
    var c = e.config;
    var attributes = {};
    if (c.unit_of_measurement !== undefined && c.unit_of_measurement !== null) attributes.unit_of_measurement = String(c.unit_of_measurement);
    if (c.state_class) attributes.state_class = c.state_class;
    if (c.suggested_display_precision !== undefined) attributes.suggested_display_precision = num(c.suggested_display_precision, 0);
    if (Array.isArray(c.options)) attributes.options = listOf(c.options);
    var deviceClass = c.device_class || null;
    e.numeric =
      NON_NUMERIC_CLASSES.indexOf(deviceClass) < 0 &&
      (attributes.unit_of_measurement !== undefined || !!attributes.state_class || (!!deviceClass && deviceClass !== 'enum'));
    return { attributes: attributes };
  },
  subscribe: function (e) {
    e.watch('state_topic', function (payload) {
      var value = e.render('value_template', payload);
      if (value === undefined) return;
      e.expire(num(e.config.expire_after, 0));
      if (value === PAYLOAD_NONE || (value === '' && e.numeric)) {
        e.set({ state: null });
        return;
      }
      if (e.numeric) {
        var number = util.parseNumber(value);
        if (number !== null) e.set({ state: number });
        return;
      }
      e.set({ state: value.length > 255 ? value.slice(0, 255) : value });
    });
  },
  call: function () {
    throw MqttError('unsupported', 'a sensor has no services');
  },
};

// ------------------------------------------------------------------- button

var button = {
  setup: function () {
    return { attributes: {} };
  },
  call: function (e) {
    var payload = e.command('command_template', str(e.config.payload_press, 'PRESS'));
    return e.publish('command_topic', payload).then(function () {
      e.set({ state: new Date().toISOString() });
    });
  },
};

// ------------------------------------------------------------------- select

var select = {
  setup: function (e) {
    e.options = listOf(e.config.options);
    return { attributes: { options: e.options } };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'value_template', function (value) {
      if (value === PAYLOAD_NONE) e.set({ state: null });
      else if (e.options.indexOf(value) >= 0) e.set({ state: value });
    });
  },
  call: function (e, service, data, before) {
    var options = e.options;
    var current = before ? options.indexOf(before.state) : -1;
    var option;
    if (service === 'select_option') option = data.option;
    else if (service === 'select_first') option = options[0];
    else if (service === 'select_last') option = options[options.length - 1];
    else if (service === 'select_next' || service === 'select_previous') {
      var step = service === 'select_next' ? 1 : -1;
      var cycle = data.cycle !== false;
      var index = current < 0 ? (step > 0 ? 0 : options.length - 1) : current + step;
      if (index >= options.length) index = cycle ? 0 : options.length - 1;
      if (index < 0) index = cycle ? options.length - 1 : 0;
      option = options[index];
    }
    if (option === undefined) throw MqttError('bad_request', 'no option to select');
    return e.publish('command_topic', e.command('command_template', option)).then(function () {
      if (e.optimistic()) e.set({ state: option });
    });
  },
};

// ------------------------------------------------------------------- number

var number = {
  setup: function (e) {
    var c = e.config;
    var attributes = {
      min: num(c.min, 0),
      max: num(c.max, 100),
      step: num(c.step, 1),
      mode: c.mode === 'box' || c.mode === 'slider' ? c.mode : 'auto',
    };
    if (c.unit_of_measurement) attributes.unit_of_measurement = String(c.unit_of_measurement);
    e.payloadReset = str(c.payload_reset, PAYLOAD_NONE);
    return { attributes: attributes };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'value_template', function (value) {
      if (value === e.payloadReset) {
        e.set({ state: null });
        return;
      }
      var n = util.parseNumber(value);
      if (n !== null) e.set({ state: n });
    });
  },
  call: function (e, service, data) {
    var value = data.value;
    var step = num(e.config.step, 1);
    if (step % 1 === 0 && value % 1 !== 0) value = Math.round(value);
    return e.publish('command_topic', e.command('command_template', value)).then(function () {
      if (e.optimistic()) e.set({ state: value });
    });
  },
};

// --------------------------------------------------------------------- lock

var lock = {
  setup: function (e) {
    var c = e.config;
    e.states = {
      locked: str(c.state_locked, 'LOCKED'),
      unlocked: str(c.state_unlocked, 'UNLOCKED'),
      locking: str(c.state_locking, 'LOCKING'),
      unlocking: str(c.state_unlocking, 'UNLOCKING'),
      jammed: str(c.state_jammed, 'JAMMED'),
      open: str(c.state_open, 'OPEN'),
      opening: str(c.state_opening, 'OPENING'),
    };
    e.payloadReset = str(c.payload_reset, PAYLOAD_NONE);
    var attributes = { supported_features: c.payload_open !== undefined && c.payload_open !== null ? 1 : 0 };
    if (c.code_format) attributes.code_format = String(c.code_format);
    return { attributes: attributes };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'value_template', function (value) {
      if (value === e.payloadReset) {
        e.set({ state: null });
        return;
      }
      var names = Object.keys(e.states);
      for (var i = 0; i < names.length; i++) {
        if (e.states[names[i]] === value) {
          e.set({ state: names[i] });
          return;
        }
      }
    });
  },
  call: function (e, service, data) {
    var c = e.config;
    var code = data.code === undefined ? null : data.code;
    if (c.code_format && code !== null && !new RegExp('^(?:' + c.code_format + ')$').test(String(code))) {
      throw MqttError('bad_request', 'the code does not have the format the lock asks for');
    }
    var payload = service === 'lock' ? str(c.payload_lock, 'LOCK') : service === 'unlock' ? str(c.payload_unlock, 'UNLOCK') : str(c.payload_open, null);
    if (payload === null) throw MqttError('unsupported', 'this lock cannot open');
    var target = service === 'lock' ? 'locked' : service === 'unlock' ? 'unlocked' : 'open';
    return e.publish('command_topic', e.command('command_template', payload, { code: code })).then(function () {
      if (e.optimistic()) e.set({ state: target });
    });
  },
};

// -------------------------------------------------------------------- cover

var COVER = { OPEN: 1, CLOSE: 2, SET_POSITION: 4, STOP: 8, TILT: 16 | 32 | 64 | 128 };

var cover = {
  setup: function (e) {
    var c = e.config;
    e.payloads = {
      open: str(c.payload_open, 'OPEN'),
      close: str(c.payload_close, 'CLOSE'),
      stop: str(c.payload_stop, 'STOP'),
      stopTilt: str(c.payload_stop_tilt, 'STOP'),
    };
    e.states = {
      open: str(c.state_open, 'open'),
      closed: str(c.state_closed, 'closed'),
      opening: str(c.state_opening, 'opening'),
      closing: str(c.state_closing, 'closing'),
      stopped: str(c.state_stopped, 'stopped'),
    };
    e.position = { closed: num(c.position_closed, 0), open: num(c.position_open, 100) };
    e.tilt = {
      min: num(c.tilt_min, 0),
      max: num(c.tilt_max, 100),
      opened: num(c.tilt_opened_value, 100),
      closed: num(c.tilt_closed_value, 0),
    };
    var features = 0;
    if (has(e, 'command_topic')) {
      if (e.payloads.open !== null) features |= COVER.OPEN;
      if (e.payloads.close !== null) features |= COVER.CLOSE;
      if (e.payloads.stop !== null) features |= COVER.STOP;
    }
    if (has(e, 'set_position_topic')) features |= COVER.SET_POSITION;
    if (has(e, 'tilt_command_topic')) features |= COVER.TILT;
    return { attributes: { supported_features: features } };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'value_template', function (value) {
      var s = e.states;
      var state;
      if (value === s.stopped) {
        var current = e.current();
        if (has(e, 'position_topic')) {
          state = current && current.attributes.current_position === 0 ? 'closed' : 'open';
        } else {
          state = current && (current.state === 'closed' || current.state === 'closing') ? 'closed' : 'open';
        }
      } else if (value === s.opening) state = 'opening';
      else if (value === s.closing) state = 'closing';
      else if (value === s.open) state = 'open';
      else if (value === s.closed) state = 'closed';
      else if (value === PAYLOAD_NONE) state = null;
      else return;
      e.set({ state: state });
    });
    listen(e, 'position_topic', 'position_template', function (value) {
      var raw = value;
      var parsed = null;
      try {
        parsed = JSON.parse(value);
      } catch (error) {
        parsed = null;
      }
      if (util.isObject(parsed)) {
        if (!util.own(parsed, 'position')) return;
        if (util.own(parsed, 'tilt_position')) cover.tiltReceived(e, String(parsed.tilt_position));
        raw = parsed.position;
      }
      var n = util.parseNumber(typeof raw === 'number' ? raw : String(raw));
      if (n === null) return;
      var percent = Math.round(util.clamp(util.toPercent(n, e.position.closed, e.position.open), 0, 100));
      var change = { attributes: { current_position: percent } };
      if (!has(e, 'state_topic')) change.state = percent === 0 ? 'closed' : 'open';
      e.set(change);
    });
    listen(e, 'tilt_status_topic', 'tilt_status_template', function (value) {
      cover.tiltReceived(e, value);
    });
  },
  tiltReceived: function (e, value) {
    var n = util.parseNumber(value);
    if (n === null) return;
    e.set({ attributes: { current_tilt_position: Math.round(util.clamp(util.toPercent(n, e.tilt.min, e.tilt.max), 0, 100)) } });
  },
  optimistic: function (e) {
    return e.config.optimistic === true || (!has(e, 'state_topic') && !has(e, 'position_topic'));
  },
  move: function (e, which) {
    var payload = e.payloads[which === 'open' ? 'open' : which === 'close' ? 'close' : 'stop'];
    return e.publish('command_topic', e.command('command_template', payload)).then(function () {
      if (!cover.optimistic(e) || which === 'stop') return;
      var change = { state: which === 'open' ? 'open' : 'closed' };
      if (has(e, 'set_position_topic') || has(e, 'position_topic')) {
        change.attributes = { current_position: which === 'open' ? 100 : 0 };
      }
      e.set(change);
    });
  },
  setPosition: function (e, percent) {
    if (!has(e, 'set_position_topic')) {
      if (percent >= 100) return cover.move(e, 'open');
      if (percent <= 0) return cover.move(e, 'close');
      throw MqttError('unsupported', 'this cover cannot go to a position');
    }
    var position = Math.round(util.fromPercent(percent, e.position.closed, e.position.open));
    var payload = e.command('set_position_template', position, { position: position });
    return e.publish('set_position_topic', payload).then(function () {
      if (cover.optimistic(e)) e.set({ state: percent === 0 ? 'closed' : 'open', attributes: { current_position: percent } });
    });
  },
  setTilt: function (e, percent) {
    var tilt = Math.round(util.fromPercent(percent, e.tilt.min, e.tilt.max));
    var payload = e.command('tilt_command_template', tilt, { tilt_position: tilt });
    return e.publish('tilt_command_topic', payload).then(function () {
      if (e.config.tilt_optimistic === true || !has(e, 'tilt_status_topic')) e.set({ attributes: { current_tilt_position: percent } });
    });
  },
  call: function (e, service, data, before) {
    var state = before ? before.state : null;
    var tilt = before ? before.attributes.current_tilt_position : null;
    switch (service) {
      case 'open_cover':
        return cover.move(e, 'open');
      case 'close_cover':
        return cover.move(e, 'close');
      case 'stop_cover':
        return cover.move(e, 'stop');
      case 'toggle':
        if (state === 'closed') return cover.move(e, 'open');
        if ((state === 'opening' || state === 'closing') && e.payloads.stop !== null) return cover.move(e, 'stop');
        return cover.move(e, 'close');
      case 'set_cover_position':
        return cover.setPosition(e, data.position);
      case 'open_cover_tilt':
        return cover.setTilt(e, util.toPercent(e.tilt.opened, e.tilt.min, e.tilt.max));
      case 'close_cover_tilt':
        return cover.setTilt(e, util.toPercent(e.tilt.closed, e.tilt.min, e.tilt.max));
      case 'stop_cover_tilt':
        return e.publish('command_topic', e.payloads.stopTilt);
      case 'set_cover_tilt_position':
        return cover.setTilt(e, data.tilt_position);
      case 'toggle_cover_tilt':
        var closedPercent = util.toPercent(e.tilt.closed, e.tilt.min, e.tilt.max);
        return cover.setTilt(e, tilt === closedPercent ? util.toPercent(e.tilt.opened, e.tilt.min, e.tilt.max) : closedPercent);
      default:
        throw MqttError('unsupported', 'a cover has no service ' + service);
    }
  },
};

// -------------------------------------------------------------------- valve

var valve = {
  setup: function (e) {
    var c = e.config;
    e.reportsPosition = c.reports_position === true;
    e.payloads = {
      open: str(c.payload_open, e.reportsPosition ? null : 'OPEN'),
      close: str(c.payload_close, e.reportsPosition ? null : 'CLOSE'),
      stop: str(c.payload_stop, null),
    };
    e.states = {
      open: str(c.state_open, 'open'),
      closed: str(c.state_closed, 'closed'),
      opening: str(c.state_opening, 'opening'),
      closing: str(c.state_closing, 'closing'),
    };
    e.position = { closed: num(c.position_closed, 0), open: num(c.position_open, 100) };
    var features = 0;
    if (has(e, 'command_topic')) {
      if (e.payloads.open !== null || e.reportsPosition) features |= 1;
      if (e.payloads.close !== null || e.reportsPosition) features |= 2;
      if (e.payloads.stop !== null) features |= 8;
      if (e.reportsPosition) features |= 4;
    }
    return { attributes: { supported_features: features } };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'value_template', function (value) {
      var s = e.states;
      var statePayload = value;
      var positionPayload = value;
      var parsed = null;
      try {
        parsed = JSON.parse(value);
      } catch (error) {
        parsed = null;
      }
      if (util.isObject(parsed)) {
        if (e.reportsPosition && !util.own(parsed, 'position')) return;
        statePayload = parsed.state === undefined ? '' : str(parsed.state, '');
        positionPayload = parsed.position;
      }
      if (!e.reportsPosition) {
        var state;
        if (statePayload === s.opening) state = 'opening';
        else if (statePayload === s.closing) state = 'closing';
        else if (statePayload === s.open) state = 'open';
        else if (statePayload === s.closed) state = 'closed';
        else if (statePayload === PAYLOAD_NONE) state = null;
        else return;
        e.set({ state: state });
        return;
      }
      if (statePayload === PAYLOAD_NONE) {
        e.set({ attributes: { current_position: undefined } });
        return;
      }
      var moving = statePayload === s.opening ? 'opening' : statePayload === s.closing ? 'closing' : null;
      var n = util.parseNumber(typeof positionPayload === 'number' ? positionPayload : String(positionPayload));
      var change = {};
      if (n !== null && (moving === null || positionPayload !== statePayload)) {
        var percent = Math.round(util.clamp(util.toPercent(n, e.position.closed, e.position.open), 0, 100));
        change.attributes = { current_position: percent };
        change.state = moving || (percent === 0 ? 'closed' : 'open');
      } else if (moving) {
        change.state = moving;
      } else {
        return;
      }
      e.set(change);
    });
  },
  setPosition: function (e, percent) {
    var position = Math.round(util.fromPercent(percent, e.position.closed, e.position.open));
    return e.publish('command_topic', e.command('command_template', position)).then(function () {
      if (e.optimistic()) e.set({ state: percent === 0 ? 'closed' : 'open', attributes: { current_position: percent } });
    });
  },
  move: function (e, which) {
    var payload = e.payloads[which];
    if (payload === null && e.reportsPosition && which !== 'stop') return valve.setPosition(e, which === 'open' ? 100 : 0);
    if (payload === null) throw MqttError('unsupported', 'this valve cannot ' + which);
    return e.publish('command_topic', e.command('command_template', payload)).then(function () {
      if (e.optimistic() && which !== 'stop') e.set({ state: which === 'open' ? 'open' : 'closed' });
    });
  },
  call: function (e, service, data, before) {
    var state = before ? before.state : null;
    if (service === 'open_valve') return valve.move(e, 'open');
    if (service === 'close_valve') return valve.move(e, 'close');
    if (service === 'stop_valve') return valve.move(e, 'stop');
    if (service === 'set_valve_position') return valve.setPosition(e, data.position);
    if (service === 'toggle') return valve.move(e, state === 'closed' || state === 'closing' ? 'open' : 'close');
    throw MqttError('unsupported', 'a valve has no service ' + service);
  },
};

// ---------------------------------------------------------------------- fan

var fan = {
  setup: function (e) {
    var c = e.config;
    e.payloadOn = str(c.payload_on, 'ON');
    e.payloadOff = str(c.payload_off, 'OFF');
    e.oscillationOn = str(c.payload_oscillation_on, 'oscillate_on');
    e.oscillationOff = str(c.payload_oscillation_off, 'oscillate_off');
    e.resetPercentage = str(c.payload_reset_percentage, PAYLOAD_NONE);
    e.resetPreset = str(c.payload_reset_preset_mode, PAYLOAD_NONE);
    e.range = { min: num(c.speed_range_min, 1), max: num(c.speed_range_max, 100) };
    e.presets = listOf(c.preset_modes);
    var features = 16 | 32;
    var attributes = {};
    if (has(e, 'percentage_command_topic')) {
      features |= 1;
      attributes.percentage_step = 100 / (e.range.max - e.range.min + 1);
    }
    if (has(e, 'oscillation_command_topic')) features |= 2;
    if (has(e, 'direction_command_topic')) features |= 4;
    if (has(e, 'preset_mode_command_topic') && e.presets.length > 0) {
      features |= 8;
      attributes.preset_modes = e.presets;
    }
    attributes.supported_features = features;
    return { attributes: attributes };
  },
  subscribe: function (e) {
    listen(e, 'state_topic', 'state_value_template', function (value) {
      if (value === e.payloadOn) e.set({ state: 'on' });
      else if (value === e.payloadOff) e.set({ state: 'off' });
      else if (value === PAYLOAD_NONE) e.set({ state: null });
    });
    listen(e, 'percentage_state_topic', 'percentage_value_template', function (value) {
      if (value === e.resetPercentage) {
        e.set({ attributes: { percentage: null } });
        return;
      }
      var n = util.parseNumber(value);
      if (n === null) return;
      e.set({ attributes: { percentage: Math.min(100, Math.max(0, fan.toPercentage(e, n))) } });
    });
    listen(e, 'preset_mode_state_topic', 'preset_mode_value_template', function (value) {
      if (value === e.resetPreset) e.set({ attributes: { preset_mode: null } });
      else if (e.presets.indexOf(value) >= 0) e.set({ attributes: { preset_mode: value } });
    });
    listen(e, 'oscillation_state_topic', 'oscillation_value_template', function (value) {
      if (value === e.oscillationOn) e.set({ attributes: { oscillating: true } });
      else if (value === e.oscillationOff) e.set({ attributes: { oscillating: false } });
    });
    listen(e, 'direction_state_topic', 'direction_value_template', function (value) {
      if (value === 'forward' || value === 'reverse') e.set({ attributes: { direction: value } });
    });
  },
  /** HA's ranged_value_to_percentage over speed_range_min..max. */
  toPercentage: function (e, value) {
    var states = e.range.max - e.range.min + 1;
    var offset = e.range.min - 1;
    return Math.floor(((value - offset) * 100) / states);
  },
  /** HA's percentage_to_ranged_value, rounded up. */
  fromPercentage: function (e, percentage) {
    var states = e.range.max - e.range.min + 1;
    var offset = e.range.min - 1;
    return Math.ceil((states * percentage) / 100 + offset);
  },
  power: function (e, on) {
    var payload = e.command('command_template', on ? e.payloadOn : e.payloadOff);
    return e.publish('command_topic', payload).then(function () {
      if (e.optimistic()) e.set({ state: on ? 'on' : 'off' });
    });
  },
  setPercentage: function (e, percentage) {
    if (percentage === 0) return fan.power(e, false);
    var value = fan.fromPercentage(e, percentage);
    return e.publish('percentage_command_topic', e.command('percentage_command_template', value)).then(function () {
      if (e.optimistic('percentage_state_topic')) e.set({ attributes: { percentage: percentage } });
      if (e.optimistic()) e.set({ state: 'on' });
    });
  },
  setPreset: function (e, preset) {
    return e.publish('preset_mode_command_topic', e.command('preset_mode_command_template', preset)).then(function () {
      if (e.optimistic('preset_mode_state_topic')) e.set({ attributes: { preset_mode: preset } });
    });
  },
  call: function (e, service, data, before) {
    var current = before && typeof before.attributes.percentage === 'number' ? before.attributes.percentage : 0;
    var step = data.percentage_step || (before && before.attributes.percentage_step) || 1;
    switch (service) {
      case 'turn_on':
        return fan.power(e, true).then(function () {
          if (data.percentage !== undefined) return fan.setPercentage(e, data.percentage);
          if (data.preset_mode !== undefined) return fan.setPreset(e, data.preset_mode);
          return null;
        });
      case 'turn_off':
        return fan.power(e, false);
      case 'toggle':
        return fan.power(e, !(before && before.state === 'on'));
      case 'set_percentage':
        return fan.setPercentage(e, data.percentage);
      case 'increase_speed':
        return fan.setPercentage(e, Math.min(100, Math.round(current + step)));
      case 'decrease_speed':
        return fan.setPercentage(e, Math.max(0, Math.round(current - step)));
      case 'set_preset_mode':
        return fan.setPreset(e, data.preset_mode);
      case 'oscillate':
        var payload = e.command('oscillation_command_template', data.oscillating ? e.oscillationOn : e.oscillationOff);
        return e.publish('oscillation_command_topic', payload).then(function () {
          if (e.optimistic('oscillation_state_topic')) e.set({ attributes: { oscillating: data.oscillating } });
        });
      case 'set_direction':
        return e.publish('direction_command_topic', e.command('direction_command_template', data.direction)).then(function () {
          if (e.optimistic('direction_state_topic')) e.set({ attributes: { direction: data.direction } });
        });
      default:
        throw MqttError('unsupported', 'a fan has no service ' + service);
    }
  },
};

// ------------------------------------------------------------------ climate

var HVAC_ACTIONS = ['off', 'heating', 'cooling', 'drying', 'idle', 'fan', 'preheating', 'defrosting'];

var climate = {
  setup: function (e) {
    var c = e.config;
    var fahrenheit = String(c.temperature_unit || '').toUpperCase() === 'F';
    e.payloadOn = str(c.payload_on, 'ON');
    e.payloadOff = str(c.payload_off, 'OFF');
    e.modes = listOf(c.modes, ['auto', 'off', 'cool', 'heat', 'dry', 'fan_only']);
    e.presets = listOf(c.preset_modes).filter(function (mode) { return mode !== 'none'; });
    var features = 128 | 256;
    var attributes = {
      hvac_modes: e.modes,
      temperature_unit: fahrenheit ? '°F' : '°C',
      min_temp: num(c.min_temp, fahrenheit ? 45 : 7),
      max_temp: num(c.max_temp, fahrenheit ? 95 : 35),
      target_temp_step: num(c.temp_step, num(c.precision, fahrenheit ? 1 : 0.5)),
    };
    if (has(e, 'temperature_state_topic') || has(e, 'temperature_command_topic')) features |= 1;
    if (has(e, 'temperature_low_state_topic') || has(e, 'temperature_low_command_topic')) features |= 2;
    if (has(e, 'temperature_high_state_topic') || has(e, 'temperature_high_command_topic')) features |= 2;
    if (has(e, 'target_humidity_command_topic')) {
      features |= 4;
      attributes.min_humidity = num(c.min_humidity, 30);
      attributes.max_humidity = num(c.max_humidity, 99);
    }
    if (has(e, 'fan_mode_state_topic') || has(e, 'fan_mode_command_topic')) {
      features |= 8;
      attributes.fan_modes = listOf(c.fan_modes, ['auto', 'low', 'medium', 'high']);
    }
    if (has(e, 'swing_mode_state_topic') || has(e, 'swing_mode_command_topic')) {
      features |= 32;
      attributes.swing_modes = listOf(c.swing_modes, ['on', 'off']);
    }
    if (has(e, 'swing_horizontal_mode_state_topic') || has(e, 'swing_horizontal_mode_command_topic')) {
      features |= 512;
      attributes.swing_horizontal_modes = listOf(c.swing_horizontal_modes, ['on', 'off']);
    }
    if (has(e, 'preset_mode_command_topic') && e.presets.length > 0) {
      features |= 16;
      attributes.preset_modes = e.presets;
    }
    attributes.supported_features = features;
    return { attributes: attributes };
  },
  subscribe: function (e) {
    function numberInto(topicKey, templateKey, attribute) {
      listen(e, topicKey, templateKey, function (value) {
        if (value === PAYLOAD_NONE) {
          var reset = {};
          reset[attribute] = null;
          e.set({ attributes: reset });
          return;
        }
        var n = util.parseNumber(value);
        if (n === null) return;
        var change = {};
        change[attribute] = n;
        e.set({ attributes: change });
      });
    }
    function optionInto(topicKey, templateKey, attribute, listAttribute) {
      listen(e, topicKey, templateKey, function (value) {
        var current = e.current();
        var options = current && current.attributes[listAttribute];
        if (Array.isArray(options) && options.indexOf(value) < 0) return;
        var change = {};
        change[attribute] = value;
        e.set({ attributes: change });
      });
    }
    numberInto('current_temperature_topic', 'current_temperature_template', 'current_temperature');
    numberInto('current_humidity_topic', 'current_humidity_template', 'current_humidity');
    numberInto('temperature_state_topic', 'temperature_state_template', 'temperature');
    numberInto('temperature_low_state_topic', 'temperature_low_state_template', 'target_temp_low');
    numberInto('temperature_high_state_topic', 'temperature_high_state_template', 'target_temp_high');
    numberInto('target_humidity_state_topic', 'target_humidity_state_template', 'humidity');
    listen(e, 'mode_state_topic', 'mode_state_template', function (value) {
      if (value === PAYLOAD_NONE) e.set({ state: null });
      else if (e.modes.indexOf(value) >= 0) e.set({ state: value });
    });
    listen(e, 'action_topic', 'action_template', function (value) {
      if (value === PAYLOAD_NONE) e.set({ attributes: { hvac_action: null } });
      else if (HVAC_ACTIONS.indexOf(value) >= 0) e.set({ attributes: { hvac_action: value } });
    });
    optionInto('fan_mode_state_topic', 'fan_mode_state_template', 'fan_mode', 'fan_modes');
    optionInto('swing_mode_state_topic', 'swing_mode_state_template', 'swing_mode', 'swing_modes');
    optionInto('swing_horizontal_mode_state_topic', 'swing_horizontal_mode_state_template', 'swing_horizontal_mode', 'swing_horizontal_modes');
    listen(e, 'preset_mode_state_topic', 'preset_mode_value_template', function (value) {
      if (value === 'none' || value === PAYLOAD_NONE) e.set({ attributes: { preset_mode: null } });
      else if (e.presets.indexOf(value) >= 0) e.set({ attributes: { preset_mode: value } });
    });
  },
  /** Publishes one setting; sets it locally when its state topic is missing. */
  send: function (e, part, value, apply) {
    var payload = e.command(part + '_command_template', value);
    return e.publish(part + '_command_topic', payload).then(function () {
      var stateKey = part === 'mode' ? 'mode_state_topic' : part === 'target_humidity' ? 'target_humidity_state_topic' : part + '_state_topic';
      if (e.optimistic(stateKey)) apply();
    });
  },
  setMode: function (e, mode) {
    return climate.send(e, 'mode', mode, function () {
      e.set({ state: mode });
    });
  },
  setAttribute: function (e, part, attribute, value) {
    return climate.send(e, part, value, function () {
      var change = {};
      change[attribute] = value;
      e.set({ attributes: change });
    });
  },
  call: function (e, service, data, before) {
    var steps = Promise.resolve();
    switch (service) {
      case 'set_hvac_mode':
        return climate.setMode(e, data.hvac_mode);
      case 'set_temperature':
        if (data.hvac_mode !== undefined) steps = climate.setMode(e, data.hvac_mode);
        return steps.then(function () {
          var parts = [];
          if (data.temperature !== undefined) parts.push(climate.setAttribute(e, 'temperature', 'temperature', data.temperature));
          if (data.target_temp_low !== undefined) parts.push(climate.setAttribute(e, 'temperature_low', 'target_temp_low', data.target_temp_low));
          if (data.target_temp_high !== undefined) parts.push(climate.setAttribute(e, 'temperature_high', 'target_temp_high', data.target_temp_high));
          return Promise.all(parts);
        });
      case 'set_humidity':
        return climate.setAttribute(e, 'target_humidity', 'humidity', data.humidity);
      case 'set_fan_mode':
        return climate.setAttribute(e, 'fan_mode', 'fan_mode', data.fan_mode);
      case 'set_swing_mode':
        return climate.setAttribute(e, 'swing_mode', 'swing_mode', data.swing_mode);
      case 'set_swing_horizontal_mode':
        return climate.setAttribute(e, 'swing_horizontal_mode', 'swing_horizontal_mode', data.swing_horizontal_mode);
      case 'set_preset_mode':
        return climate.setAttribute(e, 'preset_mode', 'preset_mode', data.preset_mode);
      case 'turn_on':
      case 'turn_off':
      case 'toggle':
        var on = service === 'turn_on' || (service === 'toggle' && (!before || before.state === 'off'));
        if (has(e, 'power_command_topic')) {
          return e.publish('power_command_topic', e.command('power_command_template', on ? e.payloadOn : e.payloadOff));
        }
        if (!on) return climate.setMode(e, 'off');
        var preferred = ['heat_cool', 'heat', 'cool', 'auto', 'dry', 'fan_only'];
        for (var i = 0; i < preferred.length; i++) {
          if (e.modes.indexOf(preferred[i]) >= 0) return climate.setMode(e, preferred[i]);
        }
        throw MqttError('unsupported', 'this climate device has no mode to turn on to');
      default:
        throw MqttError('unsupported', 'a climate device has no service ' + service);
    }
  },
};

module.exports = {
  listen: listen,
  has: has,
  'switch': switchPlatform,
  binary_sensor: binarySensor,
  sensor: sensor,
  button: button,
  select: select,
  number: number,
  lock: lock,
  cover: cover,
  valve: valve,
  fan: fan,
  climate: climate,
};
