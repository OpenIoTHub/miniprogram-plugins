// Topic names and topic filters (MQTT 3.1.1, 4.7): checks and matching.

'use strict';

var bytes = require('../../bytes/bytes.js');

function sized(text) {
  return typeof text === 'string' && text !== '' && text.indexOf('\u0000') < 0 && bytes.fromText(text).length <= 65535;
}

/** A topic a message can be published to: no wildcards. */
function isTopic(name) {
  return sized(name) && name.indexOf('+') < 0 && name.indexOf('#') < 0;
}

/** A filter to subscribe to: `+` fills one level, `#` the rest (only as the last level). */
function isFilter(filter) {
  if (!sized(filter)) return false;
  var levels = filter.split('/');
  for (var i = 0; i < levels.length; i++) {
    var level = levels[i];
    if (level.indexOf('#') >= 0 && (level !== '#' || i !== levels.length - 1)) return false;
    if (level.indexOf('+') >= 0 && level !== '+') return false;
  }
  return true;
}

/**
 * Whether `topic` matches `filter`. Topics that start with `$` (`$SYS/…`)
 * are not matched by a filter that starts with a wildcard (4.7.2).
 */
function matches(filter, topic) {
  if (typeof filter !== 'string' || typeof topic !== 'string') return false;
  if (filter === topic) return true;
  if (topic.charAt(0) === '$' && (filter.charAt(0) === '+' || filter.charAt(0) === '#')) return false;
  var f = filter.split('/');
  var t = topic.split('/');
  for (var i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

/** The levels of a topic, or of a filter. */
function levels(topic) {
  return String(topic).split('/');
}

module.exports = {
  isTopic: isTopic,
  isFilter: isFilter,
  matches: matches,
  levels: levels,
};
