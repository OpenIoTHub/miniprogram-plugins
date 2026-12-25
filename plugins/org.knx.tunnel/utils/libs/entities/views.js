// What each component shows of an entity: a plain object `v` for its WXML,
// with the texts already in the language of the page. One function per
// platform; they never change the entity.

'use strict';

var texts = require('./texts.js');
var domains = require('./domains.js');

var DOMAINS = domains.DOMAINS;
var word = texts.word;

function attributesOf(entity) {
  return (entity && entity.attributes) || {};
}

function has(entity, name) {
  var bit = DOMAINS[entity.domain].features[name];
  return !!bit && domains.supports(entity, bit);
}

function isNumber(value) {
  return typeof value === 'number' && !isNaN(value) && isFinite(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function brightnessPercent(value) {
  return clamp(Math.round((value / 255) * 100), 1, 100);
}

/** A number for display: `precision` decimals when given, else at most two. */
function formatNumber(value, precision) {
  if (!isNumber(value)) return value === null || value === undefined ? '' : String(value);
  if (isNumber(precision) && precision >= 0 && precision <= 10) return value.toFixed(precision);
  if (value % 1 === 0) return String(value);
  return String(Math.round(value * 100) / 100);
}

/** The decimals of a step (0.5 → 1, 0.1 → 1, 1 → 0). */
function decimals(step) {
  var text = String(step);
  var dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.min(4, text.length - dot - 1);
}

function pad(number) {
  return number < 10 ? '0' + number : String(number);
}

/** A local date and time, YYYY-MM-DD HH:mm, of an ISO text or a number of milliseconds. */
function formatTime(value) {
  var date = new Date(value);
  if (isNaN(date.getTime())) return String(value);
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes())
  );
}

/** The display name: the entity's own (or per language), else its object id with spaces. */
function nameOf(entity, locale) {
  if (entity.name !== null && entity.name !== undefined) return texts.pick(entity.name, locale);
  var id = String(entity.entityId);
  var dot = id.indexOf('.');
  return (dot >= 0 ? id.slice(dot + 1) : id).replace(/_/g, ' ');
}

// ----------------------------------------------------------------- colours

/** [r, g, b] of a hue (0–360) and saturation (0–100) at full value. */
function hsToRgb(hue, saturation) {
  var h = (((hue % 360) + 360) % 360) / 60;
  var s = clamp(saturation, 0, 100) / 100;
  var c = s;
  var x = c * (1 - Math.abs((h % 2) - 1));
  var m = 1 - c;
  var rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return rgb.map(function (part) {
    return Math.round((part + m) * 255);
  });
}

/** [hue, saturation] of an [r, g, b]. */
function rgbToHs(rgb) {
  var r = rgb[0] / 255;
  var g = rgb[1] / 255;
  var b = rgb[2] / 255;
  var max = Math.max(r, g, b);
  var min = Math.min(r, g, b);
  var delta = max - min;
  var hue = 0;
  if (delta > 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
  }
  if (hue < 0) hue += 360;
  return [Math.round(hue), max === 0 ? 0 : Math.round((delta / max) * 100)];
}

/** An approximate [r, g, b] of white light at a colour temperature in kelvin. */
function kelvinToRgb(kelvin) {
  var t = clamp(kelvin, 1000, 40000) / 100;
  var r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  var g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  var b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map(function (part) {
    return Math.round(clamp(part, 0, 255));
  });
}

function css(rgb) {
  return 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')';
}

// ------------------------------------------------------------------- views

/** What every component shows: name, state text, availability. */
function base(entity, locale, stateText) {
  var available = entity.available !== false;
  return {
    entityId: entity.entityId,
    name: nameOf(entity, locale),
    available: available,
    stateText: !available ? word('unavailable', locale) : entity.state === null || entity.state === undefined ? word('unknown', locale) : stateText,
  };
}

/** Options of a picker: values, their labels and the index of the current one. */
function options(values, current, locale, label) {
  var list = Array.isArray(values) ? values : [];
  return {
    values: list,
    labels: list.map(function (value) {
      return label ? label(value, locale) : texts.mode(value, locale);
    }),
    index: Math.max(0, list.indexOf(current)),
    current: current === null || current === undefined ? '' : label ? label(current, locale) : texts.mode(current, locale),
  };
}

function onOff(entity, locale) {
  return entity.state === 'on' ? word('on', locale) : entity.state === 'off' ? word('off', locale) : String(entity.state);
}

function switchView(entity, locale) {
  var v = base(entity, locale, onOff(entity, locale));
  v.on = entity.state === 'on';
  return v;
}

function lightView(entity, locale) {
  var a = attributesOf(entity);
  var v = base(entity, locale, onOff(entity, locale));
  var modes = Array.isArray(a.supported_color_modes) && a.supported_color_modes.length > 0
    ? a.supported_color_modes
    : a.color_mode ? [a.color_mode] : ['onoff'];
  var colorModes = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'];
  v.on = entity.state === 'on';
  v.dimmable = modes.some(function (mode) {
    return mode !== 'onoff' && mode !== 'unknown';
  });
  v.hasTemp = modes.indexOf('color_temp') >= 0;
  v.hasColor = modes.some(function (mode) {
    return colorModes.indexOf(mode) >= 0;
  });
  // The slider works on the 1-255 value itself so that a value round-trips unchanged; the percent is only shown.
  v.brightness = isNumber(a.brightness) ? clamp(Math.round(a.brightness), 1, 255) : 255;
  v.minKelvin = isNumber(a.min_color_temp_kelvin) ? a.min_color_temp_kelvin : 2000;
  v.maxKelvin = isNumber(a.max_color_temp_kelvin) ? a.max_color_temp_kelvin : 6500;
  v.kelvin = isNumber(a.color_temp_kelvin)
    ? clamp(a.color_temp_kelvin, v.minKelvin, v.maxKelvin)
    : Math.round((v.minKelvin + v.maxKelvin) / 2);
  var hs = Array.isArray(a.hs_color)
    ? a.hs_color
    : Array.isArray(a.rgb_color)
      ? rgbToHs(a.rgb_color)
      : Array.isArray(a.rgbw_color)
        ? rgbToHs(a.rgbw_color)
        : Array.isArray(a.rgbww_color)
          ? rgbToHs(a.rgbww_color)
          : [0, 0];
  v.hue = Math.round(hs[0]);
  v.saturation = Math.round(hs[1]);
  v.swatch = css(a.color_mode === 'color_temp' || (!v.hasColor && v.hasTemp) ? kelvinToRgb(v.kelvin) : hsToRgb(v.hue, v.saturation));
  v.showColor = v.hasColor || v.hasTemp;
  var effects = options(a.effect_list, a.effect, locale, function (value) {
    return String(value);
  });
  v.effects = effects.labels;
  v.effectValues = effects.values;
  v.effectIndex = effects.index;
  v.effect = effects.current || word('none', locale);
  v.hasEffects = effects.values.length > 0;
  v.brightnessText = brightnessPercent(v.brightness) + '%';
  v.kelvinText = v.kelvin + ' K';
  v.hueText = v.hue + '°';
  v.saturationText = v.saturation + '%';
  v.t = {
    brightness: word('brightness', locale),
    colorTemp: word('colorTemp', locale),
    hue: word('hue', locale),
    saturation: word('saturation', locale),
    effect: word('effect', locale),
  };
  return v;
}

function sensorView(entity, locale) {
  var a = attributesOf(entity);
  var value;
  if (a.device_class === 'timestamp' && entity.state !== null && entity.state !== undefined) value = formatTime(entity.state);
  else if (a.device_class === 'enum') value = texts.mode(entity.state, locale);
  else value = formatNumber(entity.state, a.suggested_display_precision);
  var unit = typeof a.unit_of_measurement === 'string' ? a.unit_of_measurement : '';
  var v = base(entity, locale, unit ? value + ' ' + unit : value);
  v.value = v.available && entity.state !== null && entity.state !== undefined ? value : v.stateText;
  v.unit = v.available && entity.state !== null && entity.state !== undefined ? unit : '';
  return v;
}

function binarySensorView(entity, locale) {
  var a = attributesOf(entity);
  var on = entity.state === 'on';
  var v = base(entity, locale, texts.binary(a.device_class, on, locale));
  v.on = on;
  return v;
}

function climateView(entity, locale) {
  var a = attributesOf(entity);
  var unit = typeof a.temperature_unit === 'string' ? a.temperature_unit : '°C';
  var fahrenheit = /F$/.test(unit);
  var v = base(entity, locale, word(String(entity.state), locale));
  v.unit = unit;
  v.step = isNumber(a.target_temp_step) && a.target_temp_step > 0 ? a.target_temp_step : fahrenheit ? 1 : 0.5;
  v.min = isNumber(a.min_temp) ? a.min_temp : fahrenheit ? 45 : 7;
  v.max = isNumber(a.max_temp) ? a.max_temp : fahrenheit ? 95 : 35;
  var places = decimals(v.step);
  v.places = places;
  v.current = isNumber(a.current_temperature) ? formatNumber(a.current_temperature, 1) + ' ' + unit : '';
  v.currentHumidity = isNumber(a.current_humidity) ? formatNumber(a.current_humidity, 0) + '%' : '';
  v.single = has(entity, 'TARGET_TEMPERATURE');
  v.range = has(entity, 'TARGET_TEMPERATURE_RANGE') && (isNumber(a.target_temp_low) || isNumber(a.target_temp_high) || !v.single);
  if (v.range) v.single = false;
  v.target = isNumber(a.temperature) ? a.temperature : null;
  v.low = isNumber(a.target_temp_low) ? a.target_temp_low : null;
  v.high = isNumber(a.target_temp_high) ? a.target_temp_high : null;
  v.targetText = v.target === null ? '—' : v.target.toFixed(places);
  v.lowText = v.low === null ? '—' : v.low.toFixed(places);
  v.highText = v.high === null ? '—' : v.high.toFixed(places);
  v.modes = (Array.isArray(a.hvac_modes) ? a.hvac_modes : []).map(function (mode) {
    return { value: mode, label: word(mode, locale), active: mode === entity.state };
  });
  v.action = typeof a.hvac_action === 'string' && a.hvac_action !== 'off' ? word(a.hvac_action, locale) : '';
  var fan = options(has(entity, 'FAN_MODE') ? a.fan_modes : [], a.fan_mode, locale);
  var preset = options(has(entity, 'PRESET_MODE') ? a.preset_modes : [], a.preset_mode, locale);
  var swing = options(has(entity, 'SWING_MODE') ? a.swing_modes : [], a.swing_mode, locale);
  var swingH = options(has(entity, 'SWING_HORIZONTAL_MODE') ? a.swing_horizontal_modes : [], a.swing_horizontal_mode, locale);
  v.fan = fan;
  v.preset = preset;
  v.swing = swing;
  v.swingH = swingH;
  v.hasHumidity = has(entity, 'TARGET_HUMIDITY');
  v.humidityMin = isNumber(a.min_humidity) ? a.min_humidity : 30;
  v.humidityMax = isNumber(a.max_humidity) ? a.max_humidity : 99;
  v.humidityStep = isNumber(a.target_humidity_step) ? a.target_humidity_step : 1;
  v.humidity = isNumber(a.humidity) ? clamp(a.humidity, v.humidityMin, v.humidityMax) : v.humidityMin;
  v.humidityText = isNumber(a.humidity) ? formatNumber(a.humidity, 0) + '%' : '—';
  v.canPower = has(entity, 'TURN_ON') || has(entity, 'TURN_OFF');
  v.on = entity.state !== 'off' && entity.state !== null && entity.state !== undefined;
  v.t = {
    current: word('current', locale),
    target: word('target', locale),
    low: word('low', locale),
    high: word('high', locale),
    humidity: word('humidity', locale),
    fanMode: word('fanMode', locale),
    preset: word('preset', locale),
    swing: word('swing', locale),
    swingHorizontal: word('swingHorizontal', locale),
    mode: word('mode', locale),
  };
  return v;
}

function positionState(entity, locale) {
  var state = entity.state;
  if (state === 'open') return word('opened', locale);
  if (state === 'closed' || state === 'opening' || state === 'closing') return word(state, locale);
  return String(state);
}

function coverView(entity, locale) {
  var a = attributesOf(entity);
  var position = isNumber(a.current_position) ? a.current_position : null;
  var tilt = isNumber(a.current_tilt_position) ? a.current_tilt_position : null;
  var text = positionState(entity, locale);
  var v = base(entity, locale, position !== null && entity.state === 'open' && position < 100 ? text + ' · ' + position + '%' : text);
  v.canOpen = has(entity, 'OPEN');
  v.canClose = has(entity, 'CLOSE');
  v.canStop = has(entity, 'STOP');
  v.hasPosition = has(entity, 'SET_POSITION');
  v.position = position === null ? 0 : position;
  v.positionText = position === null ? '—' : position + '%';
  v.openDisabled = !v.available || entity.state === 'opening' || position === 100 || (position === null && entity.state === 'open');
  v.closeDisabled = !v.available || entity.state === 'closing' || entity.state === 'closed' || position === 0;
  v.canTiltOpen = has(entity, 'OPEN_TILT');
  v.canTiltClose = has(entity, 'CLOSE_TILT');
  v.canTiltStop = has(entity, 'STOP_TILT');
  v.hasTiltButtons = v.canTiltOpen || v.canTiltClose || v.canTiltStop;
  v.hasTilt = has(entity, 'SET_TILT_POSITION');
  v.tilt = tilt === null ? 0 : tilt;
  v.tiltText = tilt === null ? '—' : tilt + '%';
  v.t = {
    open: word('open', locale),
    close: word('close', locale),
    stop: word('stop', locale),
    position: word('position', locale),
    tilt: word('tilt', locale),
  };
  return v;
}

function valveView(entity, locale) {
  var v = coverView(entity, locale);
  v.hasTiltButtons = false;
  v.hasTilt = false;
  return v;
}

function lockView(entity, locale) {
  var a = attributesOf(entity);
  var state = entity.state;
  var label = state === 'open' ? word('opened', locale) : state === 'opening' ? word('opening', locale) : word(String(state), locale);
  var v = base(entity, locale, label);
  v.locked = state === 'locked' || state === 'locking';
  v.jammed = state === 'jammed';
  v.action = state === 'locked' || state === 'locking' || state === 'jammed' ? 'unlock' : 'lock';
  v.actionText = word(v.action, locale);
  v.canOpen = has(entity, 'OPEN');
  v.needsCode = typeof a.code_format === 'string' && a.code_format !== '';
  v.t = { open: word('open', locale), code: word('code', locale) };
  return v;
}

function fanView(entity, locale) {
  var a = attributesOf(entity);
  var v = base(entity, locale, onOff(entity, locale));
  v.on = entity.state === 'on';
  v.canPower = has(entity, 'TURN_ON') || has(entity, 'TURN_OFF');
  v.hasSpeed = has(entity, 'SET_SPEED');
  v.step = isNumber(a.percentage_step) && a.percentage_step > 0 ? a.percentage_step : 1;
  v.percentage = isNumber(a.percentage) ? clamp(a.percentage, 0, 100) : 0;
  v.percentageText = isNumber(a.percentage) ? Math.round(a.percentage) + '%' : '—';
  if (v.on && v.hasSpeed && isNumber(a.percentage)) v.stateText = v.percentageText;
  v.hasOscillate = has(entity, 'OSCILLATE');
  v.oscillating = a.oscillating === true;
  v.hasDirection = has(entity, 'DIRECTION');
  v.direction = a.direction === 'reverse' ? 'reverse' : 'forward';
  v.directionText = word(v.direction, locale);
  v.preset = options(has(entity, 'PRESET_MODE') ? a.preset_modes : [], a.preset_mode, locale);
  v.t = {
    speed: word('speed', locale),
    oscillate: word('oscillate', locale),
    direction: word('direction', locale),
    preset: word('preset', locale),
  };
  return v;
}

var VACUUM_ACTIONS = [
  ['start', 'START', 'start'],
  ['pause', 'PAUSE', 'pause'],
  ['stop', 'STOP', 'stop'],
  ['return_to_base', 'RETURN_HOME', 'returnHome'],
  ['clean_spot', 'CLEAN_SPOT', 'cleanSpot'],
  ['locate', 'LOCATE', 'locate'],
];

function vacuumView(entity, locale) {
  var a = attributesOf(entity);
  var v = base(entity, locale, word(String(entity.state), locale));
  v.actions = VACUUM_ACTIONS.filter(function (action) {
    return has(entity, action[1]);
  }).map(function (action) {
    return { service: action[0], label: word(action[2], locale) };
  });
  v.fanSpeed = options(has(entity, 'FAN_SPEED') ? a.fan_speed_list : [], a.fan_speed, locale);
  v.battery = isNumber(a.battery_level) ? Math.round(a.battery_level) + '%' : '';
  v.t = { fanSpeed: word('fanSpeed', locale), battery: word('battery', locale) };
  return v;
}

function buttonView(entity, locale) {
  var v = base(entity, locale, '');
  if (v.available) v.stateText = entity.state ? formatTime(entity.state) : '';
  v.t = { press: word('press', locale) };
  return v;
}

function selectView(entity, locale) {
  var a = attributesOf(entity);
  var choice = options(a.options, entity.state, locale);
  var v = base(entity, locale, choice.current);
  v.options = choice;
  return v;
}

function numberView(entity, locale) {
  var a = attributesOf(entity);
  var min = isNumber(a.min) ? a.min : 0;
  var max = isNumber(a.max) ? a.max : 100;
  var step = isNumber(a.step) && a.step > 0 ? a.step : 1;
  var unit = typeof a.unit_of_measurement === 'string' ? a.unit_of_measurement : '';
  var value = isNumber(entity.state) ? entity.state : null;
  var text = value === null ? '' : formatNumber(value, decimals(step));
  var v = base(entity, locale, unit && text ? text + ' ' + unit : text);
  v.min = min;
  v.max = max;
  v.step = step;
  v.unit = unit;
  v.value = value === null ? min : clamp(value, min, max);
  v.valueText = text;
  var mode = a.mode === 'box' || a.mode === 'slider' ? a.mode : 'auto';
  v.slider = mode === 'slider' || (mode === 'auto' && (max - min) / step <= 256);
  v.t = { set: word('set', locale) };
  return v;
}

function mediaPlayerView(entity, locale) {
  var a = attributesOf(entity);
  var state = entity.state;
  var label = state === 'on' || state === 'off' ? onOff(entity, locale) : word(String(state), locale);
  var v = base(entity, locale, label);
  v.on = state !== 'off' && state !== null && state !== undefined;
  v.playing = state === 'playing';
  v.title = typeof a.media_title === 'string' ? a.media_title : '';
  v.subtitle = [a.media_artist, a.media_album_name].filter(function (part) {
    return typeof part === 'string' && part !== '';
  }).join(' · ') || (typeof a.app_name === 'string' ? a.app_name : '');
  v.canPower = has(entity, 'TURN_ON') || has(entity, 'TURN_OFF');
  v.canPlayPause = has(entity, 'PAUSE') || has(entity, 'PLAY');
  v.canPrevious = has(entity, 'PREVIOUS_TRACK');
  v.canNext = has(entity, 'NEXT_TRACK');
  v.canStop = has(entity, 'STOP');
  v.hasTransport = v.canPlayPause || v.canPrevious || v.canNext || v.canStop;
  v.hasVolume = has(entity, 'VOLUME_SET');
  v.volume = isNumber(a.volume_level) ? Math.round(clamp(a.volume_level, 0, 1) * 100) : 0;
  v.volumeText = isNumber(a.volume_level) ? v.volume + '%' : '—';
  v.hasMute = has(entity, 'VOLUME_MUTE');
  v.muted = a.is_volume_muted === true;
  v.source = options(has(entity, 'SELECT_SOURCE') ? a.source_list : [], a.source, locale, function (value) {
    return String(value);
  });
  v.soundMode = options(has(entity, 'SELECT_SOUND_MODE') ? a.sound_mode_list : [], a.sound_mode, locale, function (value) {
    return String(value);
  });
  v.hasShuffle = has(entity, 'SHUFFLE_SET');
  v.shuffle = a.shuffle === true;
  v.hasRepeat = has(entity, 'REPEAT_SET');
  v.repeat = a.repeat === 'all' || a.repeat === 'one' ? a.repeat : 'off';
  v.repeatText = word(v.repeat === 'all' ? 'repeatAll' : v.repeat === 'one' ? 'repeatOne' : 'repeatOff', locale);
  v.t = {
    volume: word('volume', locale),
    mute: word('mute', locale),
    source: word('source', locale),
    soundMode: word('soundMode', locale),
    shuffle: word('shuffle', locale),
    repeat: word('repeat', locale),
  };
  return v;
}

var VIEWS = {
  switch: switchView,
  light: lightView,
  sensor: sensorView,
  binary_sensor: binarySensorView,
  climate: climateView,
  cover: coverView,
  lock: lockView,
  fan: fanView,
  vacuum: vacuumView,
  valve: valveView,
  button: buttonView,
  select: selectView,
  number: numberView,
  media_player: mediaPlayerView,
};

/** The view of an entity for its platform's component. */
function viewOf(entity, locale) {
  var build = entity && VIEWS[entity.domain];
  return build ? build(entity, locale || 'en') : null;
}

module.exports = {
  viewOf: viewOf,
  VIEWS: VIEWS,
  nameOf: nameOf,
  formatNumber: formatNumber,
  formatTime: formatTime,
  decimals: decimals,
  clamp: clamp,
  hsToRgb: hsToRgb,
  rgbToHs: rgbToHs,
  kelvinToRgb: kelvinToRgb,
};
