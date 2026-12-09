// Small helpers shared by discovery.js, the platforms and tasmota.js.

'use strict';

/** HA's "None" payload: the state is unknown. */
var PAYLOAD_NONE = 'None';

function own(object, key) {
  return object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asList(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** A value of a configuration as HA's cv.string reads it: True/False for booleans. */
function str(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (value === true) return 'True';
  if (value === false) return 'False';
  return String(value);
}

/** A number of a configuration, or `fallback`. */
function num(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  var n = Number(value);
  return isNaN(n) ? fallback : n;
}

/** A number in a received text, or null. */
function parseNumber(text) {
  if (typeof text === 'number') return isFinite(text) ? text : null;
  if (typeof text !== 'string' || !/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(text)) return null;
  return Number(text);
}

function slug(text) {
  var out = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return out || 'unnamed';
}

function humanize(text) {
  var out = String(text).replace(/[_-]+/g, ' ').replace(/^\s+|\s+$/g, '');
  return out.charAt(0).toUpperCase() + out.slice(1);
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

/** A device value in [low, high] as 0–100 (HA's ranged_value_to_percentage). */
function toPercent(value, low, high) {
  if (high === low) return 0;
  return ((value - low) * 100) / (high - low);
}

/** 0–100 as a device value in [low, high] (HA's percentage_to_ranged_value). */
function fromPercent(percent, low, high) {
  return low + ((high - low) * percent) / 100;
}

function kelvinToMired(kelvin) {
  return Math.round(1000000 / kelvin);
}

function miredToKelvin(mired) {
  return Math.round(1000000 / mired);
}

module.exports = {
  PAYLOAD_NONE: PAYLOAD_NONE,
  own: own,
  isObject: isObject,
  asList: asList,
  str: str,
  num: num,
  parseNumber: parseNumber,
  slug: slug,
  humanize: humanize,
  clamp: clamp,
  toPercent: toPercent,
  fromPercent: fromPercent,
  kelvinToMired: kelvinToMired,
  miredToKelvin: miredToKelvin,
};
