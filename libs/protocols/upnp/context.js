// The device a mini program was opened for, from its launch context
// (STANDARD.md 4.1): what the app's SSDP search found (`ha.*` in
// endpoint.txt), and a `reach` that sends requests for the device's own
// address to the address the app made reachable.

'use strict';

var url = require('./url.js');

function txtOf(context) {
  var endpoint = (context && context.endpoint) || {};
  return endpoint.txt && typeof endpoint.txt === 'object' ? endpoint.txt : {};
}

function portOf(value) {
  var port = typeof value === 'number' ? value : parseInt(value, 10);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * `{ host, port, location, st, usn, server, udn, deviceType, friendlyName,
 * manufacturer, modelName, modelNumber, serialNumber, discovered, reach }`.
 *
 * `host` and `port` are the device's address in its own network (`ha.host`,
 * the tunnel's remote address, or the endpoint). `location` is `ha.location`
 * as the device sent it, or null. `reach(host, port)` maps the device's
 * address (and the host of `location`, which the app read the description
 * from) to `endpoint.host:port`, and every port of `context.ports` to its
 * mapping; other addresses are returned unchanged and go through the link.
 * `extra` adds pairs `[fromHost, fromPort, toHost, toPort]`.
 */
function fromContext(context, extra) {
  var endpoint = (context && context.endpoint) || {};
  var txt = txtOf(context);
  var host = txt['ha.host'] || endpoint.remoteHost || endpoint.host || '';
  var port = portOf(txt['ha.port']) || portOf(endpoint.remotePort) || portOf(endpoint.port);
  var location = txt['ha.location'] || null;
  var pairs = [];
  if (endpoint.host && endpoint.port) {
    if (host && port) pairs.push([host, port, endpoint.host, endpoint.port]);
    if (endpoint.remoteHost && endpoint.remotePort) pairs.push([endpoint.remoteHost, endpoint.remotePort, endpoint.host, endpoint.port]);
    var parsed = url.parse(location);
    if (parsed && parsed.port === port) pairs.push([parsed.host, parsed.port, endpoint.host, endpoint.port]);
  }
  var ports = (context && context.ports) || {};
  Object.keys(ports).forEach(function (name) {
    var to = ports[name];
    var from = portOf(name);
    if (from && to && to.host && to.port && host) pairs.push([host, from, to.host, to.port]);
  });
  (extra || []).forEach(function (pair) {
    pairs.push(pair);
  });
  return {
    host: host,
    port: port,
    location: location,
    st: txt['ha.st'] || '',
    usn: txt['ha.usn'] || '',
    server: txt['ha.server'] || '',
    udn: txt['ha.udn'] || '',
    deviceType: txt['ha.devicetype'] || '',
    friendlyName: txt['ha.friendlyname'] || '',
    manufacturer: txt['ha.manufacturer'] || '',
    modelName: txt['ha.modelname'] || '',
    modelNumber: txt['ha.modelnumber'] || '',
    serialNumber: txt['ha.serialnumber'] || '',
    discovered: txt['ha.source'] === 'ssdp',
    reach: url.reachMap(pairs),
  };
}

/**
 * The URL of the description: the path of `ha.location` on the device's
 * address, where the app read it too (a LOCATION naming another host is not
 * followed); without a location, `fallbackPath` on the device's address;
 * otherwise null.
 */
function descriptionUrl(found, fallbackPath) {
  var parsed = url.parse(found.location);
  if (parsed && found.host && found.port) {
    return url.format({ scheme: 'http', host: found.host, port: found.port, path: parsed.path });
  }
  if (parsed) return url.format(parsed);
  if (found.host && found.port && fallbackPath) return url.format({ scheme: 'http', host: found.host, port: found.port, path: fallbackPath });
  return null;
}

module.exports = {
  fromContext: fromContext,
  descriptionUrl: descriptionUrl,
};
