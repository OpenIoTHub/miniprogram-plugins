// UPnP eventing (GENA, UDA 2.0, 4). A subscriber gives the device a
// callback URL and the device sends NOTIFY requests to it. A mini program
// cannot listen on a port, so it cannot receive them: until a host offers a
// callback listener, state is read by polling (Poller below). The request
// helpers and the readers of property sets and LastChange are here for that
// day, and LastChange is also what some devices return from actions.

'use strict';

var xml = require('./xml.js');
var soap = require('./soap.js');

var UpnpError = soap.UpnpError;

function timeoutHeader(seconds) {
  return seconds === 'infinite' ? 'infinite' : 'Second-' + Math.max(1, Math.round(seconds || 1800));
}

function parseTimeout(value) {
  var match = /Second-(\d+)/i.exec(String(value || ''));
  return match ? parseInt(match[1], 10) : null;
}

function subscription(service, headers, what) {
  if (!service.eventSubURL) return Promise.reject(UpnpError('not_found', 'the service has no eventSubURL'));
  return service.device.http({ url: service.eventSubURL, method: what, headers: headers }).then(function (response) {
    if (!response.ok) {
      throw UpnpError('http_' + response.status, what + ' ' + service.serviceType + ': HTTP ' + response.status, { status: response.status });
    }
    return { sid: response.headers.sid || null, timeout: parseTimeout(response.headers.timeout) };
  });
}

/**
 * SUBSCRIBE: `callback` is the URL (or URLs) the device should notify.
 * Resolves with `{ sid, timeout }` (seconds, or null).
 */
function subscribe(service, callback, seconds) {
  var urls = Array.isArray(callback) ? callback : [callback];
  return subscription(
    service,
    {
      CALLBACK: urls
        .map(function (value) {
          return '<' + value + '>';
        })
        .join(''),
      NT: 'upnp:event',
      TIMEOUT: timeoutHeader(seconds),
    },
    'SUBSCRIBE'
  );
}

/** SUBSCRIBE with the SID: renews before the timeout runs out. */
function renew(service, sid, seconds) {
  return subscription(service, { SID: sid, TIMEOUT: timeoutHeader(seconds) }, 'SUBSCRIBE');
}

/** UNSUBSCRIBE. */
function unsubscribe(service, sid) {
  return subscription(service, { SID: sid }, 'UNSUBSCRIBE');
}

/** The body of a NOTIFY (`e:propertyset`) as `{ variable: text }`. */
function parsePropertySet(text) {
  var root = typeof text === 'string' ? xml.parse(text) : text;
  if (!root || root.local !== 'propertyset') throw UpnpError('protocol', 'not a GENA property set');
  var out = {};
  root.all('property').forEach(function (property) {
    property.children.forEach(function (variable) {
      out[variable.local] = variable.text;
    });
  });
  return out;
}

/**
 * The value of `LastChange` (AVTransport, RenderingControl) as
 * `{ "<InstanceID>": { variable: value } }`. A variable with a `channel`
 * attribute (Volume, Mute) becomes `{ "<channel>": value }`.
 */
function parseLastChange(text) {
  var root = typeof text === 'string' ? xml.parse(text) : text;
  var out = {};
  if (!root) return out;
  root.all('InstanceID').forEach(function (instance) {
    var id = instance.attr('val') || '0';
    var values = out[id] || (out[id] = {});
    instance.children.forEach(function (variable) {
      var value = variable.attr('val');
      if (value === null) value = variable.text;
      var channel = variable.attr('channel');
      if (channel !== null) {
        if (typeof values[variable.local] !== 'object' || values[variable.local] === null) values[variable.local] = {};
        values[variable.local][channel] = value;
      } else {
        values[variable.local] = value;
      }
    });
  });
  return out;
}

/**
 * Calls `task()` (returns a Promise) every `interval` ms, one at a time.
 * After a failure it waits `errorInterval` ms (default twice the interval,
 * at most 30 s) and calls `onError(error)`; the next success calls
 * `onRecover()`. `now()` runs the task at once (after the running one).
 */
function Poller(task, options) {
  var settings = options || {};
  this.task = task;
  this.interval = settings.interval || 3000;
  this.errorInterval = settings.errorInterval || Math.min(30000, this.interval * 2);
  this.onError = settings.onError || null;
  this.onRecover = settings.onRecover || null;
  this.running = false;
  this.busy = false;
  this.again = false;
  this.failing = false;
  this.timer = null;
}

Poller.prototype.schedule = function (delay) {
  var self = this;
  if (!this.running) return;
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = setTimeout(function () {
    self.timer = null;
    self.run();
  }, delay);
};

Poller.prototype.run = function () {
  var self = this;
  if (!this.running) return;
  if (this.busy) {
    this.again = true;
    return;
  }
  this.busy = true;
  var result;
  try {
    result = Promise.resolve(this.task());
  } catch (error) {
    result = Promise.reject(error);
  }
  result.then(
    function () {
      self.busy = false;
      if (self.failing) {
        self.failing = false;
        if (self.onRecover) self.onRecover();
      }
      self.next(self.interval);
    },
    function (error) {
      self.busy = false;
      self.failing = true;
      if (self.onError) self.onError(error);
      self.next(self.errorInterval);
    }
  );
};

Poller.prototype.next = function (delay) {
  if (this.again) {
    this.again = false;
    this.schedule(0);
  } else {
    this.schedule(delay);
  }
};

/** Starts polling; the first run is at once. */
Poller.prototype.start = function () {
  if (this.running) return this;
  this.running = true;
  this.schedule(0);
  return this;
};

/** Runs the task as soon as possible. */
Poller.prototype.now = function () {
  if (this.busy) this.again = true;
  else this.schedule(0);
};

Poller.prototype.stop = function () {
  this.running = false;
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
};

module.exports = {
  subscribe: subscribe,
  renew: renew,
  unsubscribe: unsubscribe,
  parsePropertySet: parsePropertySet,
  parseLastChange: parseLastChange,
  parseTimeout: parseTimeout,
  Poller: Poller,
};
