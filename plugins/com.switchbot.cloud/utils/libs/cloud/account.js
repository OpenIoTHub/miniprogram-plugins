// Where a cloud mini program keeps an account: the plugin's configuration
// `account`, or `account.<label>` when the user has more than one. Synced to
// the user's other phones; device records find their account by the label
// in hints.account ('' for the first).

'use strict';

var CloudError = require('../net/errors.js').NetError;

var LABEL = /^[A-Za-z0-9_-]{1,32}$/;
var NAME = /^account(?:\.([A-Za-z0-9_-]{1,32}))?$/;

/** The config name of an account: 'account' for '' (or none), else 'account.<label>'. */
function nameOf(label) {
  if (label === undefined || label === null || label === '') return 'account';
  if (typeof label !== 'string' || !LABEL.test(label)) {
    throw CloudError('bad_request', 'an account label has 1 to 32 letters, digits, "_" or "-"');
  }
  return 'account.' + label;
}

/** The label of a config name, or null when it is not an account. */
function labelOf(name) {
  var match = NAME.exec(String(name));
  if (!match) return null;
  return match[1] || '';
}

function attempt(work) {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
}

// The reads and writes of each account in this mini program, one after the
// other, so that a refreshed token written back cannot undo a sign-out or a
// new sign-in that came in between.
var queues = {};

function serial(label, work) {
  var name;
  try {
    name = nameOf(label);
  } catch (error) {
    return Promise.reject(error);
  }
  var next = (queues[name] || Promise.resolve()).then(function () {
    return attempt(function () {
      return work(name);
    });
  });
  var settled = next.then(null, function () {});
  queues[name] = settled;
  settled.then(function () {
    if (queues[name] === settled) delete queues[name];
  });
  return next;
}

module.exports = {
  nameOf: nameOf,
  labelOf: labelOf,
  /** The stored account, or null. */
  read: function (link, label) {
    return serial(label, function (name) {
      return link.config.get(name);
    });
  },
  write: function (link, label, value) {
    return serial(label, function (name) {
      return link.config.set(name, value);
    });
  },
  /**
   * Merges `patch` into the stored account (one level) and resolves with the
   * result. With `expect(stored)` given and false, nothing is written and it
   * resolves with null: the account changed since the patch was made.
   */
  update: function (link, label, patch, expect) {
    return serial(label, function (name) {
      return link.config.get(name).then(function (stored) {
        if (typeof expect === 'function' && !expect(stored)) return null;
        var value = {};
        var sources = [stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}, patch || {}];
        for (var s = 0; s < sources.length; s++) {
          var keys = Object.keys(sources[s]);
          for (var i = 0; i < keys.length; i++) value[keys[i]] = sources[s][keys[i]];
        }
        return link.config.set(name, value).then(function () {
          return value;
        });
      });
    });
  },
  remove: function (link, label) {
    return serial(label, function (name) {
      return link.config.remove(name);
    });
  },
  /** Every stored account: [{ label, value }], the first account ('') first, then by label. */
  list: function (link) {
    return attempt(function () {
      return link.config.all().then(function (values) {
        var out = [];
        var names = Object.keys(values || {});
        for (var i = 0; i < names.length; i++) {
          var label = labelOf(names[i]);
          if (label !== null && values[names[i]] !== null) out.push({ label: label, value: values[names[i]] });
        }
        out.sort(function (a, b) {
          return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
        });
        return out;
      });
    });
  },
};
