// Device records of the mini program (sdk/link.js `devices`, STANDARD.md
// 4.4): find the record of a device the mini program has set up, save it
// without adding it twice, and keep values per record. A record belongs to
// one route (its gateway, or the cloud), so only records on the route of
// this launch are candidates: the same address behind another gateway is
// another device.

'use strict';

var MAX_NAME = 64;

function RecordsError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function isCloud(via) {
  return via === 'cloud';
}

/** Whether `record` was added on the route of this launch (same gateway, both cloud or both not). */
function sameRoute(link, record) {
  if (!record) return false;
  return (record.gateway || '') === (link.gateway || '') && isCloud(record.via) === isCloud(link.via);
}

function known(value) {
  return value !== undefined && value !== null && value !== '';
}

function keyText(value) {
  return known(value) ? String(value).trim().toLowerCase() : '';
}

/** `['mac']` or `[['id'], ['host', 'port']]` → lists of members, in the order to try them. */
function keyLists(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return [];
  if (!Array.isArray(keys[0])) return [keys];
  return keys.filter(function (list) {
    return Array.isArray(list) && list.length > 0;
  });
}

/** Whether every member of `key` is known in `hints` and the same in the record's hints (case and type aside). */
function sameDevice(record, hints, key) {
  var have = (record && record.hints) || {};
  for (var i = 0; i < key.length; i++) {
    var wanted = keyText(hints[key[i]]);
    if (!wanted || keyText(have[key[i]]) !== wanted) return false;
  }
  return true;
}

/** The members of `hints` that say something: undefined, null and '' are dropped. */
function clean(hints) {
  var result = {};
  var source = hints || {};
  var names = Object.keys(source);
  for (var i = 0; i < names.length; i++) {
    if (known(source[names[i]])) result[names[i]] = source[names[i]];
  }
  return result;
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .filter(function (name) {
          return value[name] !== undefined;
        })
        .map(function (name) {
          return JSON.stringify(name) + ':' + canonical(value[name]);
        })
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** 1 to 64 characters, spaces around dropped, a surrogate pair never cut in half. */
function nameOf(name) {
  var text = String(known(name) ? name : '').trim();
  if (text.length > MAX_NAME) {
    text = text.slice(0, MAX_NAME);
    var last = text.charCodeAt(MAX_NAME - 1);
    if (last >= 0xd800 && last <= 0xdbff) text = text.slice(0, MAX_NAME - 1);
    text = text.trim();
  }
  if (!text) throw RecordsError('bad_request', 'a device record needs a name');
  return text;
}

/** The record this launch was opened from (`link.device`), or null. */
function opened(link) {
  if (!link.device) return Promise.resolve(null);
  return link.devices.get(link.device).then(
    function (record) {
      return record || null;
    },
    function () {
      return null;
    }
  );
}

/**
 * The record of a device, or null: the record this launch was opened from,
 * else the first record on this route whose hints have the same values for
 * all members of a key. `keys` is one list of hint members (`['mac']`) or
 * several, tried in order (`[['id'], ['host', 'port']]`: a stable id first,
 * the address when the id is not known yet).
 */
function find(link, hints, keys) {
  var wanted = hints || {};
  var lists = keyLists(keys);
  return opened(link).then(function (record) {
    if (record || lists.length === 0) return record;
    return link.devices.list().then(function (records) {
      var mine = (records || []).filter(function (item) {
        return sameRoute(link, item);
      });
      for (var k = 0; k < lists.length; k++) {
        for (var i = 0; i < mine.length; i++) {
          if (sameDevice(mine[i], wanted, lists[k])) return mine[i];
        }
      }
      return null;
    });
  });
}

/**
 * Writes `hints` over the record's (members that are undefined, null or ''
 * leave the old value) when that changes something. The name and the room
 * stay as the user left them. Resolves with the record.
 */
function refresh(link, record, hints) {
  var merged = {};
  var old = record.hints || {};
  var names = Object.keys(old);
  for (var i = 0; i < names.length; i++) merged[names[i]] = old[names[i]];
  var next = clean(hints);
  names = Object.keys(next);
  for (var j = 0; j < names.length; j++) merged[names[j]] = next[names[j]];
  if (canonical(merged) === canonical(old)) return Promise.resolve(record);
  return link.devices.update(record.id, { hints: merged });
}

/**
 * Saves a device the mini program has set up: refreshes the hints of the
 * record find() returns, or adds a record with `name` (cut to 64 characters)
 * and `room`. `device`: `{ name, room?, hints, keys }`. Resolves with
 * `{ record, added }`.
 */
function remember(link, device) {
  var hints = clean(device && device.hints);
  var name;
  try {
    name = nameOf(device && device.name);
  } catch (error) {
    return Promise.reject(error);
  }
  return find(link, hints, device.keys).then(function (record) {
    if (record) {
      return refresh(link, record, hints).then(function (saved) {
        return { record: saved, added: false };
      });
    }
    var fields = { name: name, hints: hints };
    if (known(device.room)) fields.room = String(device.room);
    return link.devices.add(fields).then(function (saved) {
      return { record: saved, added: true };
    });
  });
}

/**
 * The value `name` kept for a record (`config.device(id)`), or null. When
 * the record has none and `legacy` is given (`{ key, matches(value) }`), the
 * value an older version kept for the whole account under `legacy.key` is
 * used if `matches` says it is this device's, and copied to the record. The
 * account value stays: an older version on another phone still reads it.
 */
function deviceValue(link, record, name, legacy) {
  var config = link.config.device(record.id);
  return config.get(name).then(function (value) {
    if (known(value) || !legacy) return known(value) ? value : null;
    return link.config.get(legacy.key).then(function (old) {
      if (!known(old) || !legacy.matches(old)) return null;
      return config.set(name, old).then(function () {
        return old;
      });
    });
  });
}

module.exports = {
  MAX_NAME: MAX_NAME,
  sameRoute: sameRoute,
  sameDevice: sameDevice,
  find: find,
  refresh: refresh,
  remember: remember,
  deviceValue: deviceValue,
  nameOf: nameOf,
};
