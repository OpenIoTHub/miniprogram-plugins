// A Yeelight lamp in a libs/entities store: the main light, the background
// light of ceiling lamps that have one (bg_*), and the night light (moonlight
// mode) as a switch. Kept up to date by the lamp's property pushes, with a
// read after every (re)connection and a slow poll. Written after Home
// Assistant's yeelight light.py and const.py (UPDATE_REQUEST_PROPERTIES,
// DEFAULT_TRANSITION) at 64337aea and the Yeelight WiFi Light
// Inter-Operation Specification; music mode is not used.

'use strict';

var Client = require('./client.js').Client;
var YeelightError = require('./errors.js').YeelightError;

var PROPERTIES = [
  'power',
  'main_power',
  'bright',
  'ct',
  'rgb',
  'hue',
  'sat',
  'color_mode',
  'flowing',
  'bg_power',
  'bg_lmode',
  'bg_flowing',
  'bg_ct',
  'bg_bright',
  'bg_hue',
  'bg_sat',
  'bg_rgb',
  'nl_br',
  'active_mode',
];

var DEFAULT_TRANSITION = 350;
var POLL_MS = 60000;
var RECONNECT_MS = [2000, 5000, 15000, 30000];
var FEATURES = { EFFECT: 4, TRANSITION: 32 };
var STOP = 'Stop';

/** Colour temperature ranges (K) by model family; lamps without colour temperature are absent. */
var CT_RANGES = [
  { pattern: /^(color|strip|bslamp|lamp15)/, min: 1700, max: 6500 },
  { pattern: /^lamp1$/, min: 2700, max: 5000 },
  { pattern: /^(ceil|ct_bulb|ct2|lamp)/, min: 2700, max: 6500 },
];
var BACKGROUND_RANGE = { min: 1700, max: 6500 };

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function number(value) {
  if (value === null || value === undefined || value === '') return null;
  var parsed = Number(value);
  return isFinite(parsed) ? parsed : null;
}

function rgbOf(value) {
  var n = number(value);
  if (n === null) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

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
  return [Math.round(hue * 10) / 10, max === 0 ? 0 : Math.round((delta / max) * 1000) / 10];
}

/** What a lamp can do, from its `support` list when known, else from what get_prop answered. */
function capabilities(model, support, values) {
  var known = Array.isArray(support) && support.length > 0;
  function has(method, prop) {
    return known ? support.indexOf(method) >= 0 : values[prop] !== '' && values[prop] !== undefined;
  }
  var color = has('set_rgb', 'rgb') || (known && support.indexOf('set_hsv') >= 0);
  var mono = /^mono/.test(model || '');
  var ct = !mono && has('set_ct_abx', 'ct');
  var range = null;
  if (ct) {
    for (var i = 0; i < CT_RANGES.length; i++) {
      if (CT_RANGES[i].pattern.test(model || '')) range = { min: CT_RANGES[i].min, max: CT_RANGES[i].max };
    }
    if (!range) range = color ? { min: 1700, max: 6500 } : { min: 2700, max: 6500 };
  }
  return {
    color: color,
    ct: ct,
    range: range,
    background: has('bg_set_power', 'bg_power'),
    night: values.nl_br !== '' && values.nl_br !== undefined ? true : values.active_mode !== '' && values.active_mode !== undefined,
  };
}

/**
 * The effects offered for a lamp: colour flows of this library (start_cf),
 * `[duration ms, mode (1 colour, 2 temperature, 7 pause), value, brightness]`.
 */
function effectsOf(caps) {
  var warm = caps.range ? caps.range.min : 2700;
  var out = {};
  if (caps.color) {
    out['Color loop'] = { count: 0, action: 0, steps: [[2000, 1, 0xff0000, 100], [2000, 1, 0x00ff00, 100], [2000, 1, 0x0000ff, 100]] };
    out.Party = { count: 0, action: 0, steps: [[400, 1, 0xff00ff, 100], [400, 1, 0x00ffff, 100], [400, 1, 0xffff00, 100], [400, 1, 0xff3300, 100]] };
  }
  if (caps.ct || caps.color) {
    var mode = caps.ct ? 2 : 1;
    var candle = caps.ct ? clamp(2700, warm, 6500) : 0xff9329;
    out.Pulse = { count: 0, action: 0, steps: [[900, mode, candle, 100], [900, mode, candle, 15]] };
    out['Candle flicker'] = {
      count: 0,
      action: 0,
      steps: [[800, mode, candle, 50], [500, mode, candle, 30], [1200, mode, candle, 80], [700, mode, candle, 55], [1500, mode, candle, 90], [900, mode, candle, 40]],
    };
    out.Sunrise = {
      count: 1,
      action: 1,
      steps: caps.color
        ? [[50, 1, 0xff4d00, 1], [180000, 2, caps.ct ? warm : 1700, 20], [420000, 2, caps.ct ? clamp(4000, warm, caps.range.max) : 4000, 100]]
        : [[50, 2, warm, 1], [180000, 2, warm, 20], [420000, 2, clamp(4000, warm, caps.range.max), 100]],
    };
    out.Sunset = {
      count: 1,
      action: 2,
      steps: caps.color ? [[50, 2, caps.ct ? warm : 2700, 30], [180000, 1, 0xff4d00, 10], [420000, 1, 0xff1a00, 1]] : [[50, 2, clamp(3000, warm, 6500), 30], [180000, 2, warm, 10], [420000, 2, warm, 1]],
    };
  }
  return out;
}

function expression(steps) {
  return steps
    .map(function (step) {
      return step.join(',');
    })
    .join(',');
}

/**
 * `options`:
 *   net        net.create(link)
 *   store      entities.createStore()
 *   host, port the lamp (port 55443)
 *   id, model, support, name   from the search answer, when known (support: the method list)
 *   deviceId   the device's id in the store (default `yeelight_<id or host>`)
 *   room, transition (ms, 350), interval (ms between reads, 60000), handle (false: call handle(call) yourself)
 *   onError(error), onState(state) with state `connecting`, `online`, `offline`
 * Returns `{ client, refresh(), handle(call), capabilities(), close() }`.
 */
function attach(options) {
  var settings = options || {};
  var store = settings.store;
  if (!store) throw YeelightError('bad_request', 'attach needs a store');
  var client = new Client({ net: settings.net, host: settings.host, port: settings.port, route: settings.route });
  var model = settings.model || '';
  var storeId = settings.deviceId || 'yeelight_' + String(settings.id || settings.host).toLowerCase().replace(/[^a-z0-9]+/g, '_');
  var prefix = storeId.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  var ids = { main: 'light.' + prefix, background: 'light.' + prefix + '_background', night: 'switch.' + prefix + '_night_light' };
  var transition = settings.transition >= 0 ? settings.transition : DEFAULT_TRANSITION;
  var interval = settings.interval > 0 ? settings.interval : POLL_MS;
  var values = {};
  var caps = null;
  var effects = {};
  var activeEffect = null;
  var closed = false;
  var timer = null;
  var attempts = 0;

  store.setDevice({
    deviceId: storeId,
    name: settings.name || 'Yeelight ' + (model || settings.host),
    manufacturer: 'Yeelight',
    model: model || undefined,
    room: settings.room || undefined,
  });

  function state(name) {
    if (typeof settings.onState === 'function') settings.onState(name);
  }

  function isOn() {
    return (values.power || values.main_power) === 'on';
  }

  function nightActive() {
    return values.active_mode === '1';
  }

  function lightAttributes(background) {
    var p = background ? 'bg_' : '';
    var modes = [];
    var range = background ? BACKGROUND_RANGE : caps.range;
    var color = background ? true : caps.color;
    var ct = background ? true : caps.ct;
    if (ct) modes.push('color_temp');
    if (color) modes.push('hs');
    if (modes.length === 0) modes.push('brightness');
    var out = { supported_color_modes: modes, supported_features: FEATURES.TRANSITION };
    if (!background && Object.keys(effects).length > 0) {
      out.supported_features |= FEATURES.EFFECT;
      out.effect_list = [STOP].concat(Object.keys(effects));
      out.effect = values.flowing === '1' ? activeEffect : null;
    }
    if (range) {
      out.min_color_temp_kelvin = range.min;
      out.max_color_temp_kelvin = range.max;
    }
    var bright = !background && nightActive() ? number(values.nl_br) : number(values[p + 'bright']);
    out.brightness = bright === null ? null : Math.round((clamp(bright, 1, 100) * 255) / 100);
    var mode = number(values[p + (background ? 'lmode' : 'color_mode')]);
    if (color && (mode === 1 || mode === 3)) {
      out.color_mode = 'hs';
      if (mode === 1 && rgbOf(values[p + 'rgb'])) {
        out.rgb_color = rgbOf(values[p + 'rgb']);
        out.hs_color = rgbToHs(out.rgb_color);
      } else {
        out.hs_color = [number(values[p + 'hue']) || 0, number(values[p + 'sat']) || 0];
      }
    } else if (ct) {
      out.color_mode = 'color_temp';
      out.color_temp_kelvin = number(values[p + 'ct']);
    } else {
      out.color_mode = 'brightness';
    }
    return out;
  }

  function entities() {
    var list = [
      {
        entityId: ids.main,
        domain: 'light',
        name: { en: 'Light', zh: '灯' },
        state: values.power === '' && values.main_power === '' ? null : isOn() && !nightActive() ? 'on' : 'off',
        attributes: lightAttributes(false),
      },
    ];
    if (caps.background) {
      list.push({
        entityId: ids.background,
        domain: 'light',
        name: { en: 'Background light', zh: '背景灯' },
        state: values.bg_power === 'on' ? 'on' : 'off',
        attributes: lightAttributes(true),
      });
    }
    if (caps.night) {
      list.push({
        entityId: ids.night,
        domain: 'switch',
        name: { en: 'Night light', zh: '夜灯' },
        state: isOn() && nightActive() ? 'on' : 'off',
        attributes: {},
      });
    }
    return list;
  }

  function publish() {
    if (!caps) {
      caps = capabilities(model, settings.support, values);
      effects = effectsOf(caps);
      entities().forEach(function (entity) {
        entity.deviceId = storeId;
        store.add(entity);
      });
      return;
    }
    entities().forEach(function (entity) {
      store.update({ entityId: entity.entityId, state: entity.state, attributes: entity.attributes, available: true });
    });
  }

  /** Reads every property now. */
  function refresh() {
    return client.getProps(PROPERTIES).then(function (props) {
      values = props;
      publish();
      store.setAvailable(true, storeId);
      return props;
    });
  }

  function schedule(delay, run) {
    if (closed) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      run();
    }, delay);
  }

  function poll() {
    refresh().then(
      function () {
        schedule(interval, poll);
      },
      function () {
        // A failed read closes nothing; the close event reconnects.
        schedule(interval, poll);
      }
    );
  }

  function open() {
    if (closed) return;
    state('connecting');
    client
      .connect()
      .then(function () {
        attempts = 0;
        state('online');
        return refresh();
      })
      .then(
        function () {
          schedule(interval, poll);
        },
        function (error) {
          if (typeof settings.onError === 'function') settings.onError(error);
          if (!client.connected()) reconnect();
        }
      );
  }

  function reconnect() {
    if (closed) return;
    store.setAvailable(false, storeId);
    state('offline');
    var delay = RECONNECT_MS[Math.min(attempts, RECONNECT_MS.length - 1)];
    attempts++;
    schedule(delay, open);
  }

  client.on('props', function (changed) {
    Object.keys(changed).forEach(function (name) {
      values[name] = String(changed[name]);
    });
    if (caps) publish();
  });
  client.on('close', function () {
    if (!closed) reconnect();
  });

  function timing(data) {
    var ms = data && data.transition !== undefined ? Math.round(data.transition * 1000) : transition;
    return ms >= 30 ? ['smooth', ms] : ['sudden', 0];
  }

  function percent(data) {
    if (data.brightness !== undefined) return clamp(Math.round((data.brightness * 100) / 255), 1, 100);
    if (data.brightness_pct !== undefined) return clamp(Math.round(data.brightness_pct), 1, 100);
    return null;
  }

  function steps(list) {
    return list.reduce(function (previous, step) {
      return previous.then(function () {
        return client.send(step[0], step[1]);
      });
    }, Promise.resolve());
  }

  function turnOn(background, data) {
    var p = background ? 'bg_' : '';
    var t = timing(data);
    var list = [];
    var range = background ? BACKGROUND_RANGE : caps.range;
    if (!background && data.effect === STOP) list.push(['stop_cf', []]);
    if (background ? values.bg_power !== 'on' : !isOn() || nightActive()) {
      list.push([p + 'set_power', !background && nightActive() ? ['on', t[0], t[1], 1] : ['on', t[0], t[1]]]);
    }
    var bright = percent(data);
    if (bright !== null) list.push([p + 'set_bright', [bright, t[0], t[1]]]);
    if (data.color_temp_kelvin !== undefined && range) {
      list.push([p + 'set_ct_abx', [Math.round(clamp(data.color_temp_kelvin, range.min, range.max)), t[0], t[1]]]);
    }
    if (data.hs_color !== undefined) {
      list.push([p + 'set_hsv', [Math.round(clamp(data.hs_color[0], 0, 359)), Math.round(clamp(data.hs_color[1], 0, 100)), t[0], t[1]]]);
    } else if (data.rgb_color !== undefined) {
      var rgb = data.rgb_color;
      list.push([p + 'set_rgb', [Math.max(1, (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]), t[0], t[1]]]);
    }
    if (!background && data.effect !== undefined && data.effect !== STOP) {
      var flow = effects[data.effect];
      if (!flow) return Promise.reject(YeelightError('bad_request', 'no effect ' + data.effect));
      list.push(['start_cf', [flow.count * flow.steps.length, flow.action, expression(flow.steps)]]);
    }
    if (list.length === 0) list.push([p + 'set_power', ['on', t[0], t[1]]]);
    return steps(list).then(function () {
      if (!background && data.effect !== undefined) activeEffect = data.effect === STOP ? null : data.effect;
    });
  }

  /** Carries out a call for one of this lamp's entities; undefined for another entity. */
  function handle(call) {
    var data = call.data || {};
    var service = call.service;
    if (service === 'toggle') service = call.entity && call.entity.state === 'on' ? 'turn_off' : 'turn_on';
    var t = timing(data);
    if (call.entityId === ids.main || call.entityId === ids.background) {
      var background = call.entityId === ids.background;
      if (service === 'turn_on') return turnOn(background, data);
      if (service === 'turn_off') return client.send((background ? 'bg_' : '') + 'set_power', ['off', t[0], t[1]]);
    } else if (call.entityId === ids.night) {
      if (service === 'turn_on') return client.send('set_power', ['on', 'smooth', Math.max(30, transition), 5]);
      if (service === 'turn_off') return client.send('set_power', ['on', 'smooth', Math.max(30, transition), 1]);
    } else {
      return undefined;
    }
    return Promise.reject(YeelightError('unsupported', call.entityId + ' has no service ' + call.service));
  }

  if (settings.handle !== false) {
    store.handle(function (call) {
      var result = handle(call);
      if (result === undefined) throw YeelightError('not_found', 'no entity ' + call.entityId + ' on this lamp');
      return result;
    });
  }

  open();

  return {
    client: client,
    deviceId: storeId,
    refresh: refresh,
    handle: handle,
    capabilities: function () {
      return caps;
    },
    close: function () {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      client.close();
      if (settings.handle !== false) store.handle(null);
    },
  };
}

module.exports = {
  PROPERTIES: PROPERTIES,
  attach: attach,
  capabilities: capabilities,
  effectsOf: effectsOf,
  rgbToHs: rgbToHs,
};
