// What both generations share: errors, ids and names of entities, unit
// conversions, deep merge, and the binding of entity descriptions to a
// libs/entities store.

'use strict';

function ShellyError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

/** `dest` updated with `source` member by member, objects merged deeply (a notification carries only what changed). */
function merge(dest, source) {
  var keys = Object.keys(source);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var value = source[key];
    if (isObject(value) && isObject(dest[key])) merge(dest[key], value);
    else if (isObject(value)) dest[key] = merge({}, value);
    else dest[key] = value;
  }
  return dest;
}

/** The value at a path of members (`['aenergy', 'total']`), or undefined. */
function pick(object, path) {
  var value = object;
  for (var i = 0; i < path.length; i++) {
    if (value === null || value === undefined || typeof value !== 'object') return undefined;
    value = value[path[i]];
  }
  return value;
}

/** Lower-case letters and digits of a MAC address: `A4:CF:12:F3:D5:C7` → `a4cf12f3d5c7`. */
function macKey(mac) {
  return String(mac || '')
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
}

/** HA's brightness (0–255) of a Shelly percentage (0–100). */
function toBrightness(percent) {
  if (!isNumber(percent)) return undefined;
  return Math.max(0, Math.min(255, Math.round((percent * 255) / 100)));
}

/** A Shelly percentage (0–100) of HA's brightness (0–255). */
function toPercent(brightness) {
  return Math.max(0, Math.min(100, Math.round((brightness * 100) / 255)));
}

function round(value, digits) {
  if (!isNumber(value)) return null;
  var factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

/** A name in English and Chinese: `label('Power', '功率', 'Channel 2', '通道 2')` joins a channel in front. */
function label(en, zh, channelEn, channelZh) {
  if (!channelEn) return { en: en, zh: zh };
  if (!en) return { en: channelEn, zh: channelZh || channelEn };
  return { en: channelEn + ' ' + en.charAt(0).toLowerCase() + en.slice(1), zh: (channelZh || channelEn) + ' ' + zh };
}

/** The name of channel `index` (0-based) when the device has several, else null. */
function channelName(index, count, custom) {
  if (custom) return { en: String(custom), zh: String(custom) };
  if (count <= 1) return null;
  return { en: 'Channel ' + (index + 1), zh: '通道 ' + (index + 1) };
}

/**
 * Keeps a set of entity descriptions in a store:
 *
 *   { entityId, domain, name, attributes, read(status) → { state, attributes } | null,
 *     act(service, data, entity) → Promise }
 *
 * `read` gets the device's current status object and returns what the entity
 * shows; null leaves the entity as it is. `act` carries out a service call.
 */
function Binding(store, deviceId) {
  this.store = store;
  this.deviceId = deviceId;
  this.specs = {};
  this.order = [];
}

/** Adds the descriptions that are new and removes the ones that are gone. */
Binding.prototype.set = function (specs) {
  var next = {};
  var order = [];
  for (var i = 0; i < specs.length; i++) {
    next[specs[i].entityId] = specs[i];
    order.push(specs[i].entityId);
  }
  for (var j = 0; j < this.order.length; j++) {
    if (!next[this.order[j]]) this.store.remove(this.order[j]);
  }
  for (var k = 0; k < order.length; k++) {
    var spec = next[order[k]];
    var known = this.specs[spec.entityId];
    if (!known || known.domain !== spec.domain || JSON.stringify(known.attributes) !== JSON.stringify(spec.attributes)) {
      var existing = this.store.get(spec.entityId);
      this.store.add({
        entityId: spec.entityId,
        domain: spec.domain,
        deviceId: this.deviceId,
        name: spec.name,
        state: existing ? existing.state : null,
        attributes: merge(existing ? merge({}, existing.attributes || {}) : {}, spec.attributes || {}),
        available: existing ? existing.available : true,
      });
    }
  }
  this.specs = next;
  this.order = order;
};

/** Pushes what `status` says to every entity. */
Binding.prototype.apply = function (status) {
  for (var i = 0; i < this.order.length; i++) {
    var spec = this.specs[this.order[i]];
    if (typeof spec.read !== 'function') continue;
    var shown;
    try {
      shown = spec.read(status);
    } catch (error) {
      shown = null;
    }
    if (!shown) continue;
    var change = { entityId: spec.entityId, available: true };
    if (shown.state !== undefined) change.state = shown.state;
    if (shown.attributes) change.attributes = shown.attributes;
    this.store.update(change);
  }
};

/** Carries out a call for one of these entities, or returns undefined when it is not one of them. */
Binding.prototype.call = function (call) {
  var spec = this.specs[call.entityId];
  if (!spec) return undefined;
  if (typeof spec.act !== 'function') throw ShellyError('unsupported', call.entityId + ' cannot be controlled');
  var store = this.store;
  return Promise.resolve(spec.act(call.service, call.data || {}, call.entity)).then(function (result) {
    if (spec.domain === 'button') store.update({ entityId: spec.entityId, state: new Date().toISOString() });
    return result;
  });
};

Binding.prototype.has = function (entityId) {
  return !!this.specs[entityId];
};

Binding.prototype.setAvailable = function (available) {
  this.store.setAvailable(available, this.deviceId);
};

Binding.prototype.clear = function () {
  for (var i = 0; i < this.order.length; i++) this.store.remove(this.order[i]);
  this.specs = {};
  this.order = [];
};

/** [r, g, b] (0–255) of a hue (0–360) and saturation (0–100) at full value. */
function hsToRgb(hs) {
  var hue = ((((Number(hs[0]) || 0) % 360) + 360) % 360) / 60;
  var saturation = Math.max(0, Math.min(100, Number(hs[1]) || 0)) / 100;
  var sector = Math.floor(hue);
  var fraction = hue - sector;
  var low = 1 - saturation;
  var falling = 1 - saturation * fraction;
  var rising = 1 - saturation * (1 - fraction);
  var table = [
    [1, rising, low],
    [falling, 1, low],
    [low, 1, rising],
    [low, falling, 1],
    [rising, low, 1],
    [1, low, falling],
  ];
  var rgb = table[sector % 6];
  return [Math.round(rgb[0] * 255), Math.round(rgb[1] * 255), Math.round(rgb[2] * 255)];
}

/** The [r, g, b] a light call asks for (`rgb_color`, `rgbw_color`, `rgbww_color` or `hs_color`), or null. */
function rgbOfCall(data) {
  if (Array.isArray(data.rgb_color)) return data.rgb_color.slice(0, 3);
  if (Array.isArray(data.rgbw_color)) return data.rgbw_color.slice(0, 3);
  if (Array.isArray(data.rgbww_color)) return data.rgbww_color.slice(0, 3);
  if (Array.isArray(data.hs_color)) return hsToRgb(data.hs_color);
  return null;
}

/** Shelly's brightness percentage of a light call (`brightness` or `brightness_pct`), at least 1, or undefined. */
function percentOfCall(data) {
  var percent;
  if (data.brightness !== undefined) percent = toPercent(data.brightness);
  else if (data.brightness_pct !== undefined) percent = Math.round(data.brightness_pct);
  else return undefined;
  return Math.max(1, Math.min(100, percent));
}

/** The state after `toggle` of an on/off entity. */
function wantsOn(service, entity) {
  if (service === 'turn_on') return true;
  if (service === 'turn_off') return false;
  return !(entity && entity.state === 'on');
}

module.exports = {
  ShellyError: ShellyError,
  isObject: isObject,
  isNumber: isNumber,
  merge: merge,
  pick: pick,
  macKey: macKey,
  toBrightness: toBrightness,
  toPercent: toPercent,
  round: round,
  label: label,
  channelName: channelName,
  wantsOn: wantsOn,
  hsToRgb: hsToRgb,
  rgbOfCall: rgbOfCall,
  percentOfCall: percentOfCall,
  Binding: Binding,
};
