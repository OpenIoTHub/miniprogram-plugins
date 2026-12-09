// A UPnP device and its services over libs/net: fetching the description and
// the SCPDs, and calling actions. Every request goes to the address that
// `reach` gives for the URL's host and port (a tunnel of the app, or the
// address itself), with the device's own address in the Host header.

'use strict';

var bytes = require('../../bytes/bytes.js');
var url = require('./url.js');
var description = require('./description.js');
var soap = require('./soap.js');

var DEFAULT_TIMEOUT = 8000;
var MAX_DOCUMENT = 4 * 1024 * 1024;

var UpnpError = soap.UpnpError;

function identity(host, port) {
  return { host: host, port: port, mapped: false };
}

/**
 * `options`: `client` (net.create(link)), `location` (the URL of the device
 * description; may be left out when only `serviceAt` is used, then `base`
 * is the device's `http://host:port/`), `reach(host, port)` (url.reachMap,
 * contextAddress), `timeout` (ms, 8000).
 */
function Device(options) {
  var settings = options || {};
  if (!settings.client || typeof settings.client.request !== 'function') {
    throw UpnpError('bad_request', 'a UPnP device needs a client of libs/net');
  }
  var base = settings.location || settings.base;
  if (!url.parse(base)) throw UpnpError('bad_request', 'a UPnP device needs the absolute URL of its description');
  this.client = settings.client;
  this.location = url.format(url.parse(base));
  this.reach = typeof settings.reach === 'function' ? settings.reach : identity;
  this.timeout = settings.timeout || DEFAULT_TIMEOUT;
  this.urlBase = this.location;
  this.description = null;
  this.root = null;
  this.services = {};
}

/** Where to send a request for `address` (absolute, or relative to the base). */
Device.prototype.target = function (address) {
  var parts = url.parse(url.resolve(this.urlBase, address));
  if (!parts) throw UpnpError('bad_request', 'not an http URL: ' + address);
  if (parts.scheme !== 'http') throw UpnpError('unsupported', 'https is not supported: ' + address);
  var to = this.reach(parts.host, parts.port) || identity(parts.host, parts.port);
  return {
    host: to.host,
    port: to.port,
    path: parts.path,
    hostHeader: url.hostText(parts.host) + ':' + parts.port,
    url: url.format(parts),
  };
};

/**
 * One HTTP request: `{ url, method, headers, body, timeout }`. Resolves with
 * the response of libs/net for every status.
 */
Device.prototype.http = function (options) {
  var target = this.target(options.url);
  var headers = { Host: target.hostHeader };
  var extra = options.headers || {};
  var names = Object.keys(extra);
  for (var i = 0; i < names.length; i++) headers[names[i]] = extra[names[i]];
  return this.client.request({
    host: target.host,
    port: target.port,
    method: options.method || 'GET',
    path: target.path,
    headers: headers,
    body: options.body,
    timeout: options.timeout || this.timeout,
    maxBytes: options.maxBytes || MAX_DOCUMENT,
  });
};

/** The body of `GET address` as text; rejects with `http_<status>` outside 2xx. */
Device.prototype.fetch = function (address) {
  return this.http({ url: address }).then(function (response) {
    if (!response.ok) throw UpnpError('http_' + response.status, 'GET ' + address + ': HTTP ' + response.status, { status: response.status });
    return bytes.decodeText(response.body);
  });
};

/** Fetches and reads the device description; resolves with the device. */
Device.prototype.load = function () {
  var self = this;
  return this.fetch(this.location).then(function (text) {
    var parsed = description.parseDescription(text, self.location);
    self.description = parsed;
    self.root = parsed.device;
    self.urlBase = parsed.urlBase;
    return self;
  });
};

/** The root device's fields (deviceType, friendlyName, UDN, …); null before load(). */
Device.prototype.info = function () {
  return this.root;
};

/** The device (itself or embedded) of this type; null when none or before load(). */
Device.prototype.findDevice = function (type) {
  return this.root ? description.findDevice(this.root, type) : null;
};

/**
 * The service of this type (`urn:schemas-upnp-org:service:AVTransport:1`;
 * a higher version also counts) from the description, or null.
 */
Device.prototype.service = function (type) {
  if (!this.root) return null;
  var found = description.findService(this.root, type);
  if (!found) return null;
  var key = found.service.controlURL + '#' + found.service.serviceType;
  if (!this.services[key]) this.services[key] = new Service(this, found.service);
  return this.services[key];
};

/**
 * A service the caller knows without a description (Sonos has fixed URLs):
 * `serviceAt(serviceType, controlURL, { SCPDURL, eventSubURL })`, URLs
 * absolute or relative to the base.
 */
Device.prototype.serviceAt = function (serviceType, controlURL, more) {
  var extra = more || {};
  var self = this;
  function absolute(value) {
    return value ? url.resolve(self.urlBase, value) : '';
  }
  var entry = {
    serviceType: serviceType,
    serviceId: extra.serviceId || '',
    controlURL: absolute(controlURL),
    SCPDURL: absolute(extra.SCPDURL),
    eventSubURL: absolute(extra.eventSubURL),
  };
  var key = entry.controlURL + '#' + serviceType;
  if (!this.services[key]) this.services[key] = new Service(this, entry);
  return this.services[key];
};

/** Closes nothing of its own; the client belongs to the caller. Kept for symmetry. */
Device.prototype.close = function () {
  this.services = {};
};

/** A service of a device: `call` an action, read its SCPD. */
function Service(device, entry) {
  this.device = device;
  this.serviceType = entry.serviceType;
  this.serviceId = entry.serviceId;
  this.controlURL = entry.controlURL;
  this.SCPDURL = entry.SCPDURL;
  this.eventSubURL = entry.eventSubURL;
  this.description = null;
  this.pending = null;
}

/** The SCPD (`{ actions, variables }`), fetched once. Rejects when it cannot be read; a later call tries again. */
Service.prototype.scpd = function () {
  var self = this;
  if (this.description) return Promise.resolve(this.description);
  if (!this.SCPDURL) return Promise.reject(UpnpError('not_found', 'the service has no SCPDURL'));
  if (!this.pending) {
    this.pending = this.device
      .fetch(this.SCPDURL)
      .then(function (text) {
        self.description = description.parseScpd(text);
        self.pending = null;
        return self.description;
      })
      .catch(function (error) {
        self.pending = null;
        throw error;
      });
  }
  return this.pending;
};

/** The SCPD, or null when it cannot be read (many devices serve a broken one). */
Service.prototype.loadScpd = function () {
  return this.scpd().catch(function () {
    return null;
  });
};

/** Whether the SCPD lists the action: true, false, or null when the SCPD is not loaded. */
Service.prototype.hasAction = function (name) {
  return this.description ? Object.prototype.hasOwnProperty.call(this.description.actions, name) : null;
};

/** A state variable of the SCPD (`{ dataType, allowed, range, … }`), or null. */
Service.prototype.variable = function (name) {
  return this.description && this.description.variables[name] ? this.description.variables[name] : null;
};

/** The in-arguments of an action in SCPD order, the given ones not in it after them. */
Service.prototype.argumentOrder = function (action, args) {
  var known = this.description && this.description.actions[action];
  if (!known) return null;
  var order = known.inputs.map(function (arg) {
    return arg.name;
  });
  var given = Object.keys(args || {});
  for (var i = 0; i < given.length; i++) if (order.indexOf(given[i]) < 0) order.push(given[i]);
  return order;
};

/**
 * Calls an action: resolves with its out-arguments as strings. Rejects with
 * `upnp_<code>` (the device's UPnP error), `http_<status>`, `protocol`, or
 * the codes of libs/net (`unreachable`, `timeout`, …).
 */
Service.prototype.call = function (action, args, options) {
  var serviceType = this.serviceType;
  var body = soap.request(serviceType, action, args, this.argumentOrder(action, args));
  return this.device
    .http({
      url: this.controlURL,
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: soap.soapAction(serviceType, action) },
      body: body,
      timeout: options && options.timeout,
    })
    .then(function (response) {
      var text = bytes.decodeText(response.body);
      if (response.ok) return soap.response(text, action);
      if (soap.parseFault(text)) return soap.response(text, action);
      throw UpnpError('http_' + response.status, action + ': HTTP ' + response.status, { status: response.status });
    });
};

module.exports = {
  Device: Device,
  Service: Service,
};
