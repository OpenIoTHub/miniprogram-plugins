// WLED over its JSON API and WebSocket, after the Home Assistant integration
// (homeassistant/components/wled at 64337aea) and the library it pins
// (wled 1.1.1); see UPSTREAM.md. Written the way a protocol library is: it
// reaches the device with libs/net, keeps the device's entities in a
// libs/entities store and carries out their service calls. The page only
// binds the store to the entity list.
//
//   GET  /json, /json/si       state and info (/json also has the lists)
//   GET  /json/eff, /json/pal  the complete effect and palette lists
//   GET  /presets.json         presets and playlists, in one file
//   GET  /json/cfg             the configuration; only its LED setup (hw.led) is kept
//   POST /json/state           a change; with "v": true the answer is the new state
//   GET  /reset                restart
//   ws   /ws                   the device pushes { state, info } after every change
//
// The device is followed over the WebSocket; while there is none (a build
// without it, or the socket dropped) it is polled every 10 seconds, and every
// successful poll tries the WebSocket again.

'use strict';

var entities = require('./libs/entities/index.js');

var SCAN_INTERVAL = 10000;
var PROBE_TIMEOUT = 5000;
var RETRY_DELAYS = [500, 1000];
var MDNS_TYPE = '_wled._tcp';

var MIN_VERSION = [0, 14, 0];
// Since 0.15 receiving sync is on when there are receive groups ("rgrp"),
// and "np" skips to the next playlist entry.
var SYNC_RECEIVE_BY_GROUPS = [0, 15, 0];
var NEXT_PLAYLIST_ENTRY = [0, 15, 0];
// Since 16.0 every segment reports its light capabilities ("lc"), and custom
// palettes count down from 200 instead of 255.
var SEGMENT_CAPABILITIES = [16, 0, 0];
var CUSTOM_PALETTE_IDS = [16, 0, 0];

// WLED keeps the colour temperature as 0–255; Home Assistant maps it onto this range.
var KELVIN_MIN = 2000;
var KELVIN_MAX = 6535;
// Transitions are in units of 100 ms, kept by WLED in 16 bits of milliseconds.
var MAX_TRANSITION = 655;

// Light capabilities (info.leds.seglc, seg.lc) and the colour modes they give.
var RGB = 1;
var WHITE = 2;
var CCT = 4;
var COLOR_MODES = {
  0: ['onoff'],
  1: ['rgb'],
  2: ['brightness'],
  3: ['rgbw'],
  4: ['color_temp'],
  // WLED does not report warm and cold white apart: either RGB or the colour temperature is in use.
  5: ['rgb', 'color_temp'],
  6: ['color_temp'],
  7: ['color_temp', 'rgbw'],
};

// Which LED types have which channels, the way WLED's bus manager decides it
// (Bus::hasRGB, hasWhite and hasCCT), as the wled library lists them.
var TYPES_WITHOUT_RGB = [18, 19, 20, 21, 40, 41, 42];
var TYPES_WITH_WHITE = [18, 19, 20, 21, 28, 29, 30, 31, 32, 34, 41, 42, 44, 45, 88, 89];
var TYPES_WITH_CCT = [21, 28, 32, 34, 42, 45];
// WLED changes its LED setup without restarting, so it is read again after this long.
var LED_CONFIG_MAX_AGE = 300000;

var LIGHT = entities.FEATURES.light;
// The values of "lor"; Home Assistant's options are "0", "1", "2" with these meanings.
var LIVE_OVERRIDE = ['off', 'on', 'until_restart'];

// Units usermods report readings in, as Home Assistant accepts them.
var TEMPERATURE_UNITS = { '°C': '°C', C: '°C', '°F': '°F', F: '°F' };
var HUMIDITY_UNITS = { RH: '%', '%RH': '%', '%': '%' };

// ----------------------------------------------------------------- helpers

function WledError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value) {
  return typeof value === 'number' && !isNaN(value) && isFinite(value);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function has(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** [major, minor, patch] of "0.15.0", "0.99.0b1", "16.0.0-dev"; null when it is not a version. */
function parseVersion(text) {
  var match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(text === undefined || text === null ? '' : text));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `version` is `wanted` or later; a pre-release of a version counts as that version. */
function atLeast(version, wanted) {
  if (!version) return false;
  for (var i = 0; i < 3; i++) {
    if (version[i] !== wanted[i]) return version[i] > wanted[i];
  }
  return true;
}

/** Lower case without separators, as WLED and Home Assistant write it: aabbccddeeff. */
function normalizeMac(mac) {
  return String(mac === undefined || mac === null ? '' : mac)
    .toLowerCase()
    .replace(/[:.\-\s]/g, '');
}

/** A failure to reach the device, as opposed to an answer it should not have given. */
function isConnectionError(error) {
  var code = error && error.code;
  return code === 'unreachable' || code === 'timeout' || code === 'closed' || code === 'gateway';
}

function delay(milliseconds) {
  return new Promise(function (resolve) {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Runs `attempt` again after a connection error or a 503, which older WLED
 * versions answer while they are busy with another request. Three tries.
 */
function retry(attempt) {
  function run(index) {
    return attempt().catch(function (error) {
      var again = isConnectionError(error) || (error && error.code === 'http_503');
      if (!again || index >= RETRY_DELAYS.length) throw error;
      return delay(RETRY_DELAYS[index]).then(function () {
        return run(index + 1);
      });
    });
  }
  return run(0);
}

function sortedNames(byId) {
  return Object.keys(byId)
    .map(function (id) {
      return byId[id];
    })
    .sort();
}

/** The id of `name` in `{ id: name }` without regard to case, or a number given as text. */
function idByName(byId, name, kind) {
  if (/^\d+$/.test(name)) return Number(name);
  var ids = Object.keys(byId);
  for (var i = 0; i < ids.length; i++) {
    if (String(byId[ids[i]]).toLowerCase() === String(name).toLowerCase()) return Number(ids[i]);
  }
  // WLED reads a name in "ps" as a number, and one starting with "r" as a random preset.
  throw WledError('bad_request', 'unknown ' + kind + ': ' + name);
}

// ----------------------------------------------------------------- colours

/** A colour WLED reports or keeps in a preset: [r, g, b(, w)], "RRGGBB(WW)" or { r, g, b, w }; else null. */
function parseColor(color) {
  if (Array.isArray(color) && color.length >= 1 && color.length <= 4) {
    var out = color.slice(0, 4).map(function (part) {
      return isNumber(part) ? part : 0;
    });
    while (out.length < 3) out.push(0);
    return out;
  }
  if (isObject(color)) {
    if (!isNumber(color.r) || !isNumber(color.g) || !isNumber(color.b)) return null;
    return has(color, 'w') && isNumber(color.w) ? [color.r, color.g, color.b, color.w] : [color.r, color.g, color.b];
  }
  if (typeof color === 'string') {
    var hex = color.replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) return null;
    var parts = [];
    for (var i = 0; i < hex.length; i += 2) parts.push(parseInt(hex.slice(i, i + 2), 16));
    return parts;
  }
  return null;
}

/** RGBW of an RGB colour: the common part goes to white, scaled back to the brightest channel. */
function rgbToRgbw(rgb) {
  var white = Math.min(rgb[0], rgb[1], rgb[2]);
  var rgbw = [rgb[0] - white, rgb[1] - white, rgb[2] - white, white];
  var highestIn = Math.max(rgb[0], rgb[1], rgb[2]);
  var highestOut = Math.max(rgbw[0], rgbw[1], rgbw[2], rgbw[3]);
  var factor = highestOut === 0 ? 0 : highestIn / highestOut;
  return rgbw.map(function (part) {
    return Math.round(part * factor);
  });
}

/** RGBWW of an RGB colour as Home Assistant converts it: the white of the middle colour temperature goes to both whites. */
function rgbToRgbww(rgb) {
  var middle = Math.floor(1000000 / KELVIN_MAX) + (Math.floor(1000000 / KELVIN_MIN) - Math.floor(1000000 / KELVIN_MAX)) / 2;
  var white = entities.colors.kelvinToRgb(Math.floor(1000000 / middle));
  var level = Math.min(white[0] ? rgb[0] / white[0] : 0, white[1] ? rgb[1] / white[1] : 0, white[2] ? rgb[2] / white[2] : 0);
  var rgbww = [rgb[0] - white[0] * level, rgb[1] - white[1] * level, rgb[2] - white[2] * level, Math.round(level * 255), Math.round(level * 255)];
  var highestIn = Math.max(rgb[0], rgb[1], rgb[2]);
  var highestOut = Math.max.apply(null, rgbww);
  var factor = highestOut === 0 ? 0 : highestIn / highestOut;
  return rgbww.map(function (part) {
    return Math.round(part * factor);
  });
}

function truncate(value) {
  return value < 0 ? Math.ceil(value) : Math.floor(value);
}

/**
 * How WLED splits `white` over warm and cold white at the colour temperature
 * `cct` (0 warm … 255 cold) with the blend `blend` (percent, -100 to 100), as
 * Bus::calculateCCT of WLED 16.0 does: [warm, cold].
 */
function splitWhite(white, cct, blend) {
  blend = clamp(blend, -100, 100);
  var internal = truncate((blend * 127 + (blend >= 0 ? 50 : -50)) / 100);
  var warm;
  var cold;
  if (internal < 0) {
    warm = truncate(((255 + internal - cct) * 255) / (255 - 2 * -internal));
    cold = 255 - warm;
  } else if (internal) {
    warm = truncate(((255 - cct) * 255) / (255 - internal));
    cold = truncate((cct * 255) / (255 - internal));
  } else {
    warm = 255 - cct;
    cold = cct;
  }
  warm = clamp(warm, 0, 255);
  cold = clamp(cold, 0, 255);
  return [Math.floor((white * warm) / 255), Math.floor((white * cold) / 255)];
}

/** The white and colour temperature that come closest to `warm` and `cold`: [white, cct]. */
function combineWhite(warm, cold, blend) {
  if (!warm && !cold) return [0, 127];
  var best = null;
  for (var cct = 0; cct < 256; cct++) {
    var full = splitWhite(255, cct, blend);
    var candidates = [];
    [[warm, full[0]], [cold, full[1]]].forEach(function (pair) {
      if (!pair[1]) return;
      for (var offset = -1; offset <= 2; offset++) {
        var white = clamp(truncate((pair[0] * 255) / pair[1]) + offset, 0, 255);
        if (candidates.indexOf(white) < 0) candidates.push(white);
      }
    });
    candidates.sort(function (a, b) {
      return a - b;
    });
    for (var i = 0; i < candidates.length; i++) {
      var got = splitWhite(candidates[i], cct, blend);
      var error = Math.abs(got[0] - warm) + Math.abs(got[1] - cold);
      if (best === null || error < best[0]) best = [error, candidates[i], cct];
    }
  }
  return [best[1], best[2]];
}

/** The LED setup of /json/cfg: `{ cctFromRgb, cctBlend, outputs: [{ start, length, type }] }`, or null. */
function ledConfigOf(cfg) {
  var led = isObject(cfg) && isObject(cfg.hw) && isObject(cfg.hw.led) ? cfg.hw.led : null;
  if (!led) return null;
  var outputs = (Array.isArray(led.ins) ? led.ins : []).filter(isObject).map(function (output) {
    return {
      start: isNumber(output.start) ? output.start : 0,
      length: isNumber(output.len) ? output.len : 0,
      type: isNumber(output.type) ? output.type : 0,
    };
  });
  return { cctFromRgb: led.cr === true, cctBlend: isNumber(led.cb) ? led.cb : 0, outputs: outputs };
}

function kelvinTo255(kelvin) {
  return clamp(Math.floor(((kelvin - KELVIN_MIN) / (KELVIN_MAX - KELVIN_MIN)) * 255), 0, 255);
}

function kelvinFrom255(value) {
  return Math.floor((value / 255) * (KELVIN_MAX - KELVIN_MIN) + KELVIN_MIN);
}

/** "tt" of a transition in seconds. */
function transitionOf(seconds) {
  return clamp(Math.round(seconds * 10), 0, MAX_TRANSITION);
}

// ------------------------------------------------------------ device model

/** Effects by id, without the placeholders named RSVD. */
function effectsOf(names) {
  var out = {};
  if (!Array.isArray(names)) return out;
  for (var i = 0; i < names.length; i++) {
    if (typeof names[i] === 'string' && names[i].indexOf('RSVD') < 0) out[i] = names[i];
  }
  return out;
}

/** Palettes by id: the built-in ones of the list, then the custom and usermod palettes the info counts. */
function palettesOf(names, info, version) {
  var out = {};
  var i;
  if (Array.isArray(names)) {
    for (i = 0; i < names.length; i++) if (typeof names[i] === 'string') out[i] = names[i];
  }
  var v16 = atLeast(version, CUSTOM_PALETTE_IDS);
  var custom = isNumber(info.cpalcount) ? info.cpalcount : 0;
  for (i = 0; i < custom; i++) out[(v16 ? 200 : 255) - i] = 'Custom ' + (i + 1);
  if (v16) {
    var usermod = Math.min(isNumber(info.umpalcount) ? info.umpalcount : 0, 55);
    var usermodNames = Array.isArray(info.umpalnames) ? info.umpalnames : [];
    for (i = 0; i < usermod; i++) {
      out[255 - i] = typeof usermodNames[i] === 'string' ? usermodNames[i] : 'Usermod ' + (i + 1);
    }
  }
  return out;
}

/**
 * Presets and playlists by id from /presets.json. A playlist is a preset
 * whose "playlist" lists presets; id 0 is a placeholder. A name left empty is
 * the id.
 */
function presetsOf(raw) {
  var presets = {};
  var playlists = {};
  var ids = Object.keys(raw);
  for (var i = 0; i < ids.length; i++) {
    if (!/^\d+$/.test(ids[i])) continue;
    var id = Number(ids[i]);
    var entry = raw[ids[i]];
    if (!id || !isObject(entry)) continue;
    var name = typeof entry.n === 'string' && entry.n !== '' ? entry.n : String(id);
    var list = entry.playlist;
    var playlist = isObject(list) && (Array.isArray(list.ps) ? list.ps.length > 0 : !!list.ps);
    // A playlist whose "ps" is not a list cannot be read and is left out.
    if (!playlist) presets[id] = name;
    else if (Array.isArray(list.ps)) playlists[id] = name;
  }
  return { presets: presets, playlists: playlists };
}

/**
 * The segments by id, with their light capabilities. WLED leaves inactive
 * segments out, so the position in the list is only a fallback for the id.
 * Before 16.0 the capabilities are in info.leds.seglc, one per listed segment.
 */
function segmentsOf(state, info, version) {
  var out = {};
  var list = Array.isArray(state.seg) ? state.seg : [];
  var listed = info.leds && Array.isArray(info.leds.seglc) ? info.leds.seglc : [];
  var own = atLeast(version, SEGMENT_CAPABILITIES);
  for (var position = 0; position < list.length; position++) {
    var segment = list[position];
    if (!isObject(segment)) continue;
    var id = isNumber(segment.id) ? segment.id : position;
    var capabilities = own ? segment.lc : listed[position];
    out[id] = {
      raw: segment,
      capabilities: isNumber(capabilities) ? capabilities : null,
      primary: Array.isArray(segment.col) && segment.col.length > 0 ? parseColor(segment.col[0]) : null,
    };
  }
  return out;
}

/** The presets version: a change of "pmt", or a restart (pmt is kept in memory only). */
function presetsVersionOf(info) {
  var fs = isObject(info) ? info.fs : null;
  if (!isObject(fs) || !isNumber(fs.pmt) || !isNumber(info.uptime)) return null;
  return { pmt: fs.pmt, boot: Math.floor(Date.now() / 1000) - info.uptime };
}

/** The lists version: the counts, a restart (maybe a new firmware), the light capabilities. */
function catalogVersionOf(info) {
  if (!isObject(info) || !isNumber(info.fxcount) || !isNumber(info.palcount) || !isNumber(info.uptime)) return null;
  var leds = isObject(info.leds) ? info.leds : {};
  return {
    fx: info.fxcount,
    pal: info.palcount,
    boot: Math.floor(Date.now() / 1000) - info.uptime,
    lc: JSON.stringify([leds.lc, leds.seglc]),
  };
}

function versionChanged(previous, next) {
  if (!previous || !next) return true;
  var keys = Object.keys(next);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (key === 'boot' ? Math.abs(previous.boot - next.boot) > 2 : previous[key] !== next[key]) return true;
  }
  return false;
}

/** A usermod reading in a unit Home Assistant knows: { value, unit }, or null. */
function usermodReading(info, reading, units) {
  var sensors = isObject(info.sensor) ? info.sensor : null;
  var entry = sensors ? sensors[reading] : null;
  if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[1] !== 'string') return null;
  var unit = units[entry[1].replace(/\s/g, '')];
  if (!unit || typeof entry[0] !== 'number' || !isNumber(entry[0])) return null;
  return { value: entry[0], unit: unit };
}

// --------------------------------------------------------------- the device

/**
 * Follows the WLED device at `host:port` and keeps its entities in `store`.
 *
 * options: `client` (net.create(link)), `store` (entities.createStore()),
 * `host`, `port` (80), `mac` (when given, a device with another MAC is
 * refused with `mac_mismatch`), `onStatus({ reachable, live, error })`.
 *
 * Returns `{ ready, refresh(), info(), close() }`; `ready` resolves with the
 * device's info after the first update, or rejects when it failed (the device
 * keeps being polled).
 */
function connect(options) {
  var client = options.client;
  var store = options.store;
  var host = options.host;
  var port = options.port || 80;
  var expectedMac = options.mac ? normalizeMac(options.mac) : '';

  var closed = false;
  var model = null; // { info, version, state, segments, effects, paletteNames, palettes, presets, playlists }
  var deviceId = null;
  var prefix = null; // object ids are "wled_" + Home Assistant's unique id: wled_<mac>_<key>
  var described = {}; // entityId → description
  var segmentsAdded = {};
  var listsFetched = {}; // effects, palettes: the complete list came at least once
  var listsMissing = {};
  var catalogVersion = null;
  var presetsVersion = null;
  var ledConfigFetched = null; // ms, when /json/cfg was last asked for
  var ledConfigMissing = false; // the last try failed, not with 404
  var reachable = false;
  var lastError = null;

  var socket = null;
  var socketOpen = false;
  var messages = Promise.resolve();
  var pollTimer = null;
  var refreshing = null;

  function status() {
    if (typeof options.onStatus === 'function') {
      options.onStatus({ reachable: reachable, live: socketOpen, error: lastError });
    }
  }

  // ------------------------------------------------------------- requests

  function get(path) {
    return client.json({ host: host, port: port, path: path });
  }

  /** Sends a change; the device answers with its whole state ("v": true), which is applied. */
  function post(change) {
    change.v = true;
    return retry(function () {
      return client.json({ host: host, port: port, method: 'POST', path: '/json/state', json: change });
    }).then(function (state) {
      if (isObject(state) && Array.isArray(state.seg)) apply({ state: state });
    });
  }

  /** A list or file that may be missing on some builds: null when the device refuses it. */
  function optional(path) {
    return retry(function () {
      return get(path);
    }).then(null, function (error) {
      if (isConnectionError(error)) throw error;
      return null;
    });
  }

  function checkInfo(info) {
    var version = parseVersion(info.ver);
    if (version && !atLeast(version, MIN_VERSION)) {
      throw WledError(
        'unsupported_version',
        'WLED ' + info.ver + ' is too old: version ' + MIN_VERSION.join('.') + ' or later is needed'
      );
    }
    var mac = normalizeMac(info.mac);
    if (expectedMac && mac !== expectedMac) {
      throw WledError('mac_mismatch', 'this is the WLED device ' + mac + ', not ' + expectedMac);
    }
    if (deviceId && mac !== deviceId) throw WledError('mac_mismatch', 'another WLED device answers at ' + host);
  }

  /**
   * Fetches what changed besides state and info: the presets when their file
   * changed, the complete lists when the device restarted or its counts or
   * LEDs changed (on an ESP8266, /json can be cut off before its lists end).
   * `catalog` is false for WebSocket messages, as in the library.
   */
  function fetchChanged(data, catalog) {
    var steps = [];
    var nextPresets = presetsVersionOf(data.info);
    if (data.info && versionChanged(presetsVersion, nextPresets)) {
      steps.push(
        optional('/presets.json').then(function (presets) {
          if (isObject(presets)) {
            data.presets = presets;
            presetsVersion = nextPresets;
          } else {
            presetsVersion = null;
          }
        })
      );
    }
    if (catalog) {
      var nextCatalog = catalogVersionOf(data.info);
      var changed = versionChanged(catalogVersion, nextCatalog);
      var lists = changed ? ['effects', 'palettes'] : Object.keys(listsMissing);
      catalogVersion = nextCatalog;
      if (changed || ledConfigMissing || (ledConfigFetched !== null && Date.now() - ledConfigFetched > LED_CONFIG_MAX_AGE)) {
        steps.push(fetchLedConfig(data));
      }
      lists.forEach(function (list) {
        steps.push(
          optional(list === 'effects' ? '/json/eff' : '/json/pal').then(function (value) {
            // Devices without palettes answer null.
            if (Array.isArray(value) || (list === 'palettes' && value === null)) {
              data[list] = value === null ? [] : value;
              listsFetched[list] = true;
              delete listsMissing[list];
            } else {
              listsMissing[list] = true;
            }
          })
        );
      });
    }
    return Promise.all(steps).then(function () {
      return data;
    });
  }

  /**
   * The LED setup, extra like in the library: it never fails the update, and
   * while it cannot be read it is not known. A device without it (404) is not
   * asked again until the next restart or the next while.
   */
  function fetchLedConfig(data) {
    ledConfigFetched = Date.now();
    return retry(function () {
      return get('/json/cfg');
    }).then(
      function (cfg) {
        ledConfigMissing = false;
        data.ledConfig = ledConfigOf(cfg);
      },
      function (error) {
        ledConfigMissing = !(error && error.status === 404);
        data.ledConfig = null;
      }
    );
  }

  /** One full update: state and info, and the lists and presets when they changed. */
  function update() {
    // Once the complete lists are known, /json would only send them again.
    var path = listsFetched.effects && listsFetched.palettes ? '/json/si' : '/json';
    return retry(function () {
      return get(path);
    })
      .then(function (data) {
        if (!isObject(data) || !isObject(data.info) || !isObject(data.state)) {
          throw WledError('protocol', host + ' did not answer with the state of a WLED device');
        }
        checkInfo(data.info);
        return fetchChanged(data, true);
      })
      .then(apply);
  }

  /** Merges what the device sent into the model and the entities. */
  function apply(data) {
    if (!model) {
      if (!isObject(data.info) || !isObject(data.state)) return;
      model = {
        info: {},
        version: null,
        state: {},
        segments: {},
        effects: {},
        paletteNames: [],
        palettes: {},
        presets: {},
        playlists: {},
        ledConfig: null,
      };
    }
    if (data.ledConfig !== undefined) model.ledConfig = data.ledConfig;
    if (isObject(data.info)) {
      model.info = data.info;
      model.version = parseVersion(data.info.ver);
    }
    if (Array.isArray(data.effects)) model.effects = effectsOf(data.effects);
    if (Array.isArray(data.palettes)) model.paletteNames = data.palettes;
    model.palettes = palettesOf(model.paletteNames, model.info, model.version);
    if (isObject(data.presets)) {
      var split = presetsOf(data.presets);
      model.presets = split.presets;
      model.playlists = split.playlists;
    }
    if (isObject(data.state)) model.state = data.state;
    model.segments = segmentsOf(model.state, model.info, model.version);
    sync();
  }

  // ------------------------------------------------------------- entities

  function hasMainLight() {
    return Object.keys(model.segments).length > 1;
  }

  /** Adds an entity once; `description` is { key, domain, name, attributes?, read(), call() }. */
  function describe(description) {
    var entityId = description.domain + '.' + prefix + (description.key ? '_' + description.key : '');
    if (described[entityId]) return;
    description.entityId = entityId;
    described[entityId] = description;
    store.add({
      entityId: entityId,
      domain: description.domain,
      deviceId: deviceId,
      name: description.name,
      state: null,
      attributes: description.attributes || {},
    });
  }

  /** Adds what the device has now; entities stay when it stops having it, unavailable. */
  function ensureEntities() {
    var info = model.info;
    if (!deviceId) {
      deviceId = normalizeMac(info.mac);
      prefix = 'wled_' + entities.slug(deviceId);
    }
    store.setDevice({
      deviceId: deviceId,
      name: info.name || 'WLED',
      manufacturer: info.brand || 'WLED',
      model: info.product || undefined,
      swVersion: info.ver === undefined ? undefined : String(info.ver),
    });

    if (hasMainLight()) describe(mainLight());
    Object.keys(model.segments).forEach(function (id) {
      if (segmentsAdded[id]) return;
      segmentsAdded[id] = true;
      describe(segmentLight(Number(id)));
    });
    describe(presetSelect('preset', 'presets', 'ps', { en: 'Preset', zh: '预设' }));
    describe(presetSelect('playlist', 'playlists', 'pl', { en: 'Playlist', zh: '播放列表' }));
    Object.keys(model.segments).forEach(function (id) {
      describe(paletteSelect(Number(id)));
      describe(segmentNumber(Number(id), 'speed', 'sx', { en: 'Speed', zh: '速度' }));
      describe(segmentNumber(Number(id), 'intensity', 'ix', { en: 'Intensity', zh: '强度' }));
    });
    describe(liveOverrideSelect());
    describe(nightlightSwitch());
    describe(syncSwitch('sync_send', { en: 'Sync send', zh: '同步发送' }, 'send'));
    describe(syncSwitch('sync_receive', { en: 'Sync receive', zh: '同步接收' }, 'recv'));
    if (isObject(model.state.AudioReactive)) describe(audioReactiveSwitch());
    Object.keys(model.segments).forEach(function (id) {
      describe(segmentSwitch(Number(id), 'reverse', 'rev', { en: 'Reverse', zh: '反向' }));
      describe(segmentSwitch(Number(id), 'freeze', 'frz', { en: 'Freeze', zh: '冻结' }));
    });
    describe(restartButton());
    if (atLeast(model.version, NEXT_PLAYLIST_ENTRY)) describe(nextPlaylistEntryButton());
    SENSORS.forEach(function (sensor) {
      if (sensor.exists(info)) describe(sensor.describe());
    });
  }

  /** Pushes the model to every entity. */
  function sync() {
    ensureEntities();
    Object.keys(described).forEach(function (entityId) {
      var description = described[entityId];
      var change = description.read();
      change.entityId = entityId;
      change.available = reachable && change.available !== false;
      store.update(change);
    });
  }

  function segmentName(id, words) {
    if (id === 0) return words;
    return { en: 'Segment ' + id + ' ' + words.en.toLowerCase(), zh: '分段 ' + id + ' ' + words.zh };
  }

  /** The light of all segments together, when there is more than one. */
  function mainLight() {
    return {
      key: '',
      domain: 'light',
      name: { en: 'Main', zh: '主灯' },
      attributes: { supported_color_modes: ['brightness'], color_mode: 'brightness', supported_features: LIGHT.TRANSITION },
      read: function () {
        return {
          state: !!model.state.on,
          attributes: { brightness: model.state.bri },
          available: hasMainLight(),
        };
      },
      call: function (call) {
        var on = call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on');
        if (on && (call.data.brightness === 0 || call.data.brightness_pct === 0)) on = false;
        var change = { on: on };
        if (on && call.data.brightness !== undefined) change.bri = call.data.brightness;
        if (on && call.data.brightness_pct !== undefined) change.bri = Math.round((call.data.brightness_pct * 255) / 100);
        if (call.data.transition !== undefined) change.tt = transitionOf(call.data.transition);
        return post(change);
      },
    };
  }

  /**
   * A segment as a light. With one segment there is no main light, so this
   * light also switches and dims the whole device (its brightness is the
   * product of both).
   */
  /**
   * Whether the white of a segment is split over warm and cold white: LEDs
   * with both on every output the segment is on, and WLED using the colour
   * temperature for them rather than calculating it from the RGB colour.
   */
  function warmAndCold(segment) {
    var config = model.ledConfig;
    if (segment.capabilities === null || (segment.capabilities & (RGB | WHITE | CCT)) !== (RGB | WHITE | CCT)) return false;
    if (!config || config.cctFromRgb) return false;
    var raw = segment.raw;
    var outputs = config.outputs;
    if (!(isObject(model.info.leds) && model.info.leds.matrix)) {
      if (!isNumber(raw.start) || !isNumber(raw.stop)) return false;
      outputs = outputs.filter(function (output) {
        return output.start < raw.stop && raw.start < output.start + output.length;
      });
    }
    return (
      outputs.length > 0 &&
      outputs.every(function (output) {
        return TYPES_WITHOUT_RGB.indexOf(output.type) < 0 && TYPES_WITH_WHITE.indexOf(output.type) >= 0 && TYPES_WITH_CCT.indexOf(output.type) >= 0;
      })
    );
  }

  function segmentLight(id) {
    function modesOf(segment) {
      if (segment.capabilities === null) return [];
      // With separate warm and cold white, the white channel holds both.
      if (warmAndCold(segment)) return ['color_temp', 'rgbww'];
      return COLOR_MODES[segment.capabilities & (RGB | WHITE | CCT)];
    }
    function cctBlend() {
      return model.ledConfig ? model.ledConfig.cctBlend : 0;
    }
    return {
      key: String(id),
      domain: 'light',
      name: id === 0 ? model.info.name || 'WLED' : { en: 'Segment ' + id, zh: '分段 ' + id },
      attributes: {
        supported_features: LIGHT.EFFECT | LIGHT.TRANSITION,
        min_color_temp_kelvin: KELVIN_MIN,
        max_color_temp_kelvin: KELVIN_MAX,
      },
      read: function () {
        var segment = model.segments[id];
        var change = { attributes: { effect_list: Object.keys(model.effects).map(function (fx) {
          return model.effects[fx];
        }) } };
        if (id === 0) change.name = model.info.name || 'WLED';
        if (!segment) {
          change.available = false;
          return change;
        }
        var raw = segment.raw;
        var main = hasMainLight();
        var modes = modesOf(segment);
        var hasWhite = segment.capabilities !== null && (segment.capabilities & WHITE) !== 0;
        var primary = segment.primary;
        var a = change.attributes;
        a.supported_color_modes = modes.length > 0 ? modes : ['onoff'];
        // WLED does not say which mode is in use: a colour temperature shows as exactly full white.
        a.color_mode = modes.length === 0 ? 'onoff' : modes[0];
        if (modes.length > 1) {
          var white =
            primary !== null &&
            (hasWhite
              ? primary[0] === 0 && primary[1] === 0 && primary[2] === 0 && primary[3] === 255
              : primary[0] === 255 && primary[1] === 255 && primary[2] === 255);
          a.color_mode = white
            ? 'color_temp'
            : modes.filter(function (mode) {
                return mode !== 'color_temp';
              })[0];
        }
        var segmentBrightness = isNumber(raw.bri) ? raw.bri : 0;
        a.brightness = main ? segmentBrightness : Math.floor((segmentBrightness * (model.state.bri || 0)) / 255);
        a.rgb_color = primary ? primary.slice(0, 3) : undefined;
        a.rgbw_color = primary && modes.indexOf('rgbw') >= 0 ? [primary[0], primary[1], primary[2], primary[3] || 0] : undefined;
        if (primary && modes.indexOf('rgbww') >= 0) {
          var whites = splitWhite(primary[3] || 0, isNumber(raw.cct) ? raw.cct : 0, cctBlend());
          a.rgbww_color = [primary[0], primary[1], primary[2], whites[1], whites[0]];
        } else {
          a.rgbww_color = undefined;
        }
        a.hs_color = primary ? entities.colors.rgbToHs(primary.slice(0, 3)) : undefined;
        a.color_temp_kelvin = modes.indexOf('color_temp') >= 0 && isNumber(raw.cct) ? kelvinFrom255(raw.cct) : undefined;
        a.effect = has(model.effects, raw.fx) ? model.effects[raw.fx] : null;
        change.state = !main && !model.state.on ? false : !!raw.on;
        return change;
      },
      call: function (call) {
        var service = call.service;
        if (service === 'toggle') service = call.entity.state === 'on' ? 'turn_off' : 'turn_on';
        var data = call.data;
        if (service === 'turn_on' && (data.brightness === 0 || data.brightness_pct === 0)) service = 'turn_off';
        var main = hasMainLight();
        var change = {};
        if (data.transition !== undefined) change.tt = transitionOf(data.transition);
        if (service === 'turn_off') {
          if (main) change.seg = [{ id: id, on: false }];
          else change.on = false;
          return post(change);
        }
        var segment = model.segments[id];
        var modes = segment ? modesOf(segment) : [];
        var hasWhite = segment && segment.capabilities !== null && (segment.capabilities & WHITE) !== 0;
        var update = { id: id, on: true };
        var rgb = data.rgb_color;
        if (data.hs_color !== undefined) rgb = entities.colors.hsToRgb(data.hs_color[0], data.hs_color[1]);
        if (data.xy_color !== undefined) throw WledError('bad_request', 'give the colour as hs_color or rgb_color');
        var rgbww = data.rgbww_color;
        if (rgb !== undefined) {
          if (modes.indexOf('rgbww') >= 0) rgbww = rgbToRgbww(rgb);
          else update.col = [modes.indexOf('rgbw') >= 0 ? rgbToRgbw(rgb) : rgb.slice(0, 3)];
        }
        if (data.rgbw_color !== undefined) update.col = [data.rgbw_color.slice(0, 4)];
        if (rgbww !== undefined) {
          var combined = combineWhite(rgbww[4], rgbww[3], cctBlend());
          update.col = [[rgbww[0], rgbww[1], rgbww[2], combined[0]]];
          update.cct = combined[1];
        }
        if (data.color_temp_kelvin !== undefined) {
          update.cct = kelvinTo255(data.color_temp_kelvin);
          // A colour temperature only shows on white: the white channel, or full RGB white.
          if (modes.length > 0) update.col = [hasWhite ? [0, 0, 0, 255] : [255, 255, 255]];
        }
        var brightness = data.brightness;
        if (data.brightness_pct !== undefined) brightness = Math.round((data.brightness_pct * 255) / 100);
        if (data.effect !== undefined) update.fx = idByName(model.effects, data.effect, 'effect');
        if (main) {
          if (brightness !== undefined) update.bri = brightness;
        } else {
          // One segment: the device's switch and brightness, the segment at full brightness.
          change.on = true;
          if (brightness !== undefined) {
            change.bri = brightness;
            update.bri = 255;
          }
        }
        change.seg = [update];
        return post(change);
      },
    };
  }

  /** Runs a select service by turning it into an option. */
  function chooseOption(call, choose) {
    var list = call.entity.attributes.options || [];
    var index = list.indexOf(call.entity.state);
    var cycle = call.data.cycle !== false;
    var option;
    switch (call.service) {
      case 'select_option':
        option = call.data.option;
        break;
      case 'select_first':
        option = list[0];
        break;
      case 'select_last':
        option = list[list.length - 1];
        break;
      case 'select_next':
        option = index < 0 ? list[0] : index + 1 < list.length ? list[index + 1] : cycle ? list[0] : list[index];
        break;
      case 'select_previous':
        option = index < 0 ? list[list.length - 1] : index > 0 ? list[index - 1] : cycle ? list[list.length - 1] : list[index];
        break;
      default:
        throw WledError('unsupported', 'select has no service ' + call.service);
    }
    if (option === undefined) throw WledError('unsupported', 'there is nothing to choose');
    return choose(option);
  }

  /** Presets or playlists ("ps" applies both); unavailable while there are none. */
  function presetSelect(key, field, stateKey, name) {
    return {
      key: key,
      domain: 'select',
      name: name,
      read: function () {
        var byId = model[field];
        var current = model.state[stateKey];
        return {
          state: isNumber(current) && current > 0 && has(byId, current) ? byId[current] : null,
          attributes: { options: sortedNames(byId) },
          available: Object.keys(byId).length > 0,
        };
      },
      call: function (call) {
        return chooseOption(call, function (option) {
          return post({ ps: idByName(model[field], option, key) });
        });
      },
    };
  }

  function paletteSelect(id) {
    return {
      key: 'palette_' + id,
      domain: 'select',
      name: segmentName(id, { en: 'Color palette', zh: '调色板' }),
      read: function () {
        var segment = model.segments[id];
        var options = sortedNames(model.palettes);
        if (!segment) return { attributes: { options: options }, available: false };
        var palette = segment.raw.pal;
        return {
          state: has(model.palettes, palette) ? model.palettes[palette] : null,
          attributes: { options: options },
        };
      },
      call: function (call) {
        return chooseOption(call, function (option) {
          return post({ seg: [{ id: id, pal: idByName(model.palettes, option, 'palette') }] });
        });
      },
    };
  }

  function liveOverrideSelect() {
    return {
      key: 'live_override',
      domain: 'select',
      name: { en: 'Live override', zh: '实时覆盖' },
      attributes: { options: LIVE_OVERRIDE.slice() },
      read: function () {
        var value = model.state.lor;
        return { state: isNumber(value) && LIVE_OVERRIDE[value] ? LIVE_OVERRIDE[value] : null };
      },
      call: function (call) {
        return chooseOption(call, function (option) {
          return post({ lor: LIVE_OVERRIDE.indexOf(option) });
        });
      },
    };
  }

  /** The effect speed or intensity of a segment, 0–255. */
  function segmentNumber(id, key, field, words) {
    return {
      key: key + '_' + id,
      domain: 'number',
      name: segmentName(id, words),
      attributes: { min: 0, max: 255, step: 1, mode: 'slider' },
      read: function () {
        var segment = model.segments[id];
        if (!segment) return { available: false };
        return { state: isNumber(segment.raw[field]) ? segment.raw[field] : null };
      },
      call: function (call) {
        var update = { id: id };
        update[field] = clamp(Math.round(call.data.value), 0, 255);
        return post({ seg: [update] });
      },
    };
  }

  function switchTo(call) {
    if (call.service === 'toggle') return call.entity.state !== 'on';
    return call.service === 'turn_on';
  }

  function nightlightSwitch() {
    return {
      key: 'nightlight',
      domain: 'switch',
      name: { en: 'Nightlight', zh: '夜灯' },
      read: function () {
        var nightlight = isObject(model.state.nl) ? model.state.nl : {};
        return {
          state: !!nightlight.on,
          attributes: { duration: nightlight.dur, target_brightness: nightlight.tbri },
        };
      },
      call: function (call) {
        return post({ nl: { on: switchTo(call) } });
      },
    };
  }

  /** UDP sync. Since 0.15 receiving is on when there are receive groups. */
  function syncSwitch(key, name, field) {
    return {
      key: key,
      domain: 'switch',
      name: name,
      read: function () {
        var sync = isObject(model.state.udpn) ? model.state.udpn : {};
        return { state: !!sync[field], attributes: { udp_port: model.info.udpport } };
      },
      call: function (call) {
        var on = switchTo(call);
        var sync = isObject(model.state.udpn) ? model.state.udpn : {};
        var change = {};
        if (field === 'send') change.send = on;
        else if (!atLeast(model.version, SYNC_RECEIVE_BY_GROUPS)) change.recv = on;
        else change.rgrp = on ? sync.rgrp || sync.sgrp || 1 : 0;
        return post({ udpn: change });
      },
    };
  }

  /** The AudioReactive usermod reports "on" and takes "enabled". */
  function audioReactiveSwitch() {
    return {
      key: 'audio_reactive',
      domain: 'switch',
      name: { en: 'Audio reactive', zh: '音频响应' },
      read: function () {
        var usermod = model.state.AudioReactive;
        return { state: isObject(usermod) && !!usermod.on, available: isObject(usermod) };
      },
      call: function (call) {
        return post({ AudioReactive: { enabled: switchTo(call) } });
      },
    };
  }

  function segmentSwitch(id, key, field, words) {
    return {
      key: key + '_' + id,
      domain: 'switch',
      name: segmentName(id, words),
      read: function () {
        var segment = model.segments[id];
        if (!segment) return { available: false };
        return { state: !!segment.raw[field] };
      },
      call: function (call) {
        var update = { id: id };
        update[field] = switchTo(call);
        return post({ seg: [update] });
      },
    };
  }

  function pressed(entityId) {
    store.update({ entityId: entityId, state: new Date().toISOString() });
  }

  function restartButton() {
    return {
      key: 'restart',
      domain: 'button',
      name: { en: 'Restart', zh: '重启' },
      attributes: { device_class: 'restart' },
      read: function () {
        return {};
      },
      call: function (call) {
        return client.request({ host: host, port: port, path: '/reset' }).then(function (response) {
          if (!response.ok) throw WledError('http_' + response.status, 'the device refused to restart');
          pressed(call.entityId);
        });
      },
    };
  }

  function nextPlaylistEntryButton() {
    return {
      key: 'next_playlist_entry',
      domain: 'button',
      name: { en: 'Next playlist entry', zh: '播放列表下一项' },
      read: function () {
        return { available: atLeast(model.version, NEXT_PLAYLIST_ENTRY) };
      },
      call: function (call) {
        // The device ignores the request without a playlist; say why instead.
        if (!(isNumber(model.state.pl) && model.state.pl > 0)) {
          throw WledError('bad_request', 'no playlist is running on the WLED device');
        }
        return post({ np: true }).then(function () {
          pressed(call.entityId);
        });
      },
    };
  }

  /** Sensors of the info. `exists(info)` says when to add one; added ones stay. */
  function infoSensor(key, name, attributes, exists, value) {
    return {
      exists: exists,
      describe: function () {
        return {
          key: key,
          domain: 'sensor',
          name: name,
          attributes: attributes,
          read: function () {
            var reading = value(model.info);
            return { state: reading === undefined ? null : reading };
          },
        };
      },
    };
  }

  function usermodSensor(key, reading, units, name, deviceClass) {
    return {
      exists: function (info) {
        return usermodReading(info, reading, units) !== null;
      },
      describe: function () {
        return {
          key: key,
          domain: 'sensor',
          name: name,
          attributes: { device_class: deviceClass, state_class: 'measurement' },
          read: function () {
            var measured = usermodReading(model.info, reading, units);
            // While the usermod reports nothing usable, the value is unknown and the unit stays.
            if (!measured) return { state: null };
            return { state: measured.value, attributes: { unit_of_measurement: measured.unit } };
          },
        };
      },
    };
  }

  function leds(info) {
    return isObject(info.leds) ? info.leds : {};
  }

  var SENSORS = [
    infoSensor(
      'estimated_current',
      { en: 'Estimated current', zh: '估计电流' },
      { device_class: 'current', state_class: 'measurement', unit_of_measurement: 'mA' },
      function (info) {
        // Reported only with a total current limit; WLED reports no current while the light is off.
        return !!leds(info).pwr;
      },
      function (info) {
        return leds(info).pwr;
      }
    ),
    infoSensor(
      'info_leds_count',
      { en: 'LED count', zh: 'LED 数量' },
      { unit_of_measurement: 'LEDs' },
      function () {
        return true;
      },
      function (info) {
        return leds(info).count;
      }
    ),
    infoSensor(
      'info_leds_max_power',
      { en: 'Max current', zh: '最大电流' },
      { device_class: 'current', unit_of_measurement: 'mA' },
      function (info) {
        return !!leds(info).maxpwr;
      },
      function (info) {
        return leds(info).maxpwr;
      }
    ),
    infoSensor(
      'ip',
      { en: 'IP', zh: 'IP 地址' },
      {},
      function () {
        return true;
      },
      function (info) {
        return info.ip;
      }
    ),
    // Usermods name their readings themselves: "temperature" is the Temperature
    // usermod (a DS18B20), "temp" and "humidity" the SHT one.
    usermodSensor('usermod_temperature', 'temperature', TEMPERATURE_UNITS, { en: 'Temperature', zh: '温度' }, 'temperature'),
    usermodSensor('usermod_sht_temperature', 'temp', TEMPERATURE_UNITS, { en: 'Temperature', zh: '温度' }, 'temperature'),
    usermodSensor('usermod_sht_humidity', 'humidity', HUMIDITY_UNITS, { en: 'Humidity', zh: '湿度' }, 'humidity'),
  ];

  store.handle(function (call) {
    var description = described[call.entityId];
    if (!description || typeof description.call !== 'function' || !model) {
      throw WledError('unsupported', call.entityId + ' cannot be changed');
    }
    return Promise.resolve()
      .then(function () {
        return description.call(call);
      })
      .then(null, function (error) {
        if (isConnectionError(error)) unreachable(error);
        throw error;
      });
  });

  // ------------------------------------------------- WebSocket and polling

  function unreachable(error) {
    lastError = error;
    if (reachable) {
      reachable = false;
      if (deviceId) store.setAvailable(false, deviceId);
    }
    status();
    schedule();
  }

  function schedule() {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    if (closed || socketOpen) return;
    pollTimer = setTimeout(function () {
      pollTimer = null;
      refresh().then(null, function () {});
    }, SCAN_INTERVAL);
  }

  /** Updates now; at most one update at a time. */
  function refresh() {
    if (refreshing) return refreshing;
    refreshing = update().then(
      function () {
        refreshing = null;
        lastError = null;
        if (!reachable) {
          reachable = true;
          sync();
        }
        status();
        listen();
        schedule();
        return model.info;
      },
      function (error) {
        refreshing = null;
        unreachable(error);
        throw error;
      }
    );
    return refreshing;
  }

  function handleMessage(current, message) {
    if (!isObject(message)) return null;
    // A busy device sends an error instead of its state; ask once more.
    if (!isObject(message.state)) {
      if (!current.askedAgain) {
        current.askedAgain = true;
        current.send(JSON.stringify({ v: true }));
      }
      return null;
    }
    current.askedAgain = false;
    if (isObject(message.info)) checkInfo(message.info);
    return fetchChanged(message, false).then(apply);
  }

  /** Follows the device's WebSocket, when its build has one ("ws" is -1 without). */
  function listen() {
    if (closed || socket || !model || !isNumber(model.info.ws) || model.info.ws < 0) return;
    var current;
    try {
      current = client.webSocket({ host: host, port: port, path: '/ws' });
    } catch (error) {
      return;
    }
    current.askedAgain = false;
    current.opened = false;
    socket = current;
    current.onOpen(function () {
      if (socket !== current) return;
      current.opened = true;
      socketOpen = true;
      schedule();
      status();
    });
    current.onMessage(function (event) {
      if (socket !== current || typeof event.data !== 'string') return;
      var message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        return;
      }
      // In order: a message may wait for the presets it changed.
      messages = messages
        .then(function () {
          return handleMessage(current, message);
        })
        .then(null, function (error) {
          if (error && error.code === 'mac_mismatch') current.close({});
          else if (isConnectionError(error)) unreachable(error);
        });
    });
    current.onClose(function () {
      if (socket !== current) return;
      socket = null;
      socketOpen = false;
      status();
      if (closed) return;
      // A socket that was open dropped: update now and poll until it is back.
      // One that never opened is tried again after the next poll.
      if (current.opened) refresh().then(null, function () {});
      else schedule();
    });
  }

  var ready = refresh();
  ready.then(null, function () {});

  return {
    ready: ready,
    refresh: refresh,
    /** The info the device reported last, or null. */
    info: function () {
      return model ? model.info : null;
    },
    close: function () {
      closed = true;
      if (pollTimer !== null) clearTimeout(pollTimer);
      pollTimer = null;
      if (socket) socket.close({});
      socket = null;
      socketOpen = false;
      store.handle(null);
    },
  };
}

// --------------------------------------------------------------- discovery

/** Asks `address` for its info: resolves with `{ host, port, info }` of a WLED device. */
function probe(client, address, mac) {
  return client
    .json({ host: address.host, port: address.port || 80, path: '/json/info', timeout: PROBE_TIMEOUT })
    .then(function (info) {
      if (!isObject(info) || typeof info.mac !== 'string' || info.mac === '') {
        throw WledError('protocol', address.host + ' is not a WLED device');
      }
      if (mac && normalizeMac(info.mac) !== normalizeMac(mac)) {
        throw WledError('mac_mismatch', address.host + ' is another WLED device');
      }
      return { host: address.host, port: address.port || 80, info: info };
    });
}

/** The value of `key` in an mDNS TXT record given as ["key=value", …]. */
function txtValue(text, key) {
  var list = Array.isArray(text) ? text : [];
  for (var i = 0; i < list.length; i++) {
    var entry = String(list[i]);
    var equals = entry.indexOf('=');
    if (equals > 0 && entry.slice(0, equals).toLowerCase() === key) return entry.slice(equals + 1);
  }
  return null;
}

/**
 * Finds a WLED device: tries the `addresses` in order, then, when `link` can
 * browse mDNS, the `_wled._tcp` services named `instance` or announcing
 * `mac`. Resolves with `{ host, port, info }` of the first that answers (with
 * that MAC, when `mac` is given); rejects with the last error.
 */
function locate(options) {
  var client = options.client;
  var link = options.link;
  var mac = options.mac ? normalizeMac(options.mac) : '';
  var tried = {};
  var lastError = WledError('unreachable', 'no WLED device found');

  function attempt(list, index) {
    if (index >= list.length) return Promise.reject(lastError);
    var address = list[index];
    var key = address.host + ':' + (address.port || 80);
    if (tried[key]) return attempt(list, index + 1);
    tried[key] = true;
    return probe(client, address, mac).then(null, function (error) {
      lastError = error;
      return attempt(list, index + 1);
    });
  }

  function browse() {
    if (!link || !link.available || !link.has('mdns') || (!mac && !options.instance)) return Promise.reject(lastError);
    return link.mdns(MDNS_TYPE, { timeout: 3000 }).then(function (services) {
      var found = [];
      services.forEach(function (service) {
        var named = options.instance && String(service.name).toLowerCase() === String(options.instance).toLowerCase();
        var announced = mac && normalizeMac(txtValue(service.text, 'mac')) === mac;
        if (!named && !announced) return;
        (service.addripv4 || []).concat(service.addripv6 || []).forEach(function (host) {
          found.push({ host: host, port: service.port || 80 });
        });
      });
      return attempt(found, 0);
    });
  }

  var addresses = (options.addresses || []).filter(function (address) {
    return address && typeof address.host === 'string' && address.host !== '' && address.port !== 0;
  });
  return attempt(addresses, 0).then(null, browse);
}

module.exports = {
  connect: connect,
  locate: locate,
  probe: probe,
  normalizeMac: normalizeMac,
  parseVersion: parseVersion,
  MDNS_TYPE: MDNS_TYPE,
  // For tests: the pure parts of the model.
  effectsOf: effectsOf,
  palettesOf: palettesOf,
  presetsOf: presetsOf,
  segmentsOf: segmentsOf,
  parseColor: parseColor,
  rgbToRgbw: rgbToRgbw,
  rgbToRgbww: rgbToRgbww,
  splitWhite: splitWhite,
  combineWhite: combineWhite,
  ledConfigOf: ledConfigOf,
  kelvinTo255: kelvinTo255,
  kelvinFrom255: kelvinFrom255,
};
