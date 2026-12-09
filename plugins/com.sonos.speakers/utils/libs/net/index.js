// libs/net: HTTP and WebSocket clients and stream readers for mini programs
// that talk to devices over TCP, through the link (sdk/link.js) on the
// gateway's network or straight from the container. API: docs/LIBS.md.
//
// Copy libs/net and libs/bytes to utils/libs/ of the mini program and
// require utils/libs/net/index.js by its relative path.

'use strict';

var errors = require('./errors.js');
var transport = require('./transport.js');
var http = require('./http.js');
var websocket = require('./websocket.js');
var framing = require('./framing.js');
var auth = require('./auth.js');
var hash = require('./hash.js');

function merge(base, extra) {
  var out = {};
  var sources = [base || {}, extra || {}];
  for (var s = 0; s < sources.length; s++) {
    var keys = Object.keys(sources[s]);
    for (var i = 0; i < keys.length; i++) out[keys[i]] = sources[s][keys[i]];
  }
  return out;
}

/**
 * Everything bound to one link: `link` is the object of sdk/link.js (or null
 * on a host without it), `options` those of http.Client (route, timeout,
 * keepAlive, maxSockets, idleTimeout, maxBytes, headers, auth).
 *
 *   request(options)       → Promise<Response>
 *   json(options)          → Promise<value>
 *   webSocket(options)     → a SocketTask-like WebSocket
 *   tcp(host, port, opts)  → a Connection
 *   route(host)            → 'link' or 'direct'
 *   close()                   closes the kept HTTP connections
 */
function create(link, options) {
  var settings = options || {};
  var client = new http.Client(link, settings);
  return {
    client: client,
    request: function (requestOptions) {
      return client.request(requestOptions);
    },
    json: function (requestOptions) {
      return client.json(requestOptions);
    },
    webSocket: function (socketOptions) {
      return websocket.connect(link, merge({ route: settings.route, timeout: settings.timeout }, socketOptions));
    },
    tcp: function (host, port, connectOptions) {
      return transport.connect(link, host, port, merge({ route: settings.route, timeout: settings.timeout }, connectOptions));
    },
    route: function (host) {
      return transport.routeOf(link, host, settings.route);
    },
    close: function () {
      client.close();
    },
  };
}

module.exports = {
  create: create,
  Client: http.Client,
  Response: http.Response,
  encodeQuery: http.encodeQuery,
  webSocket: websocket.connect,
  connect: transport.connect,
  routeOf: transport.routeOf,
  isLoopback: transport.isLoopback,
  framing: framing,
  auth: auth,
  hash: hash,
  NetError: errors.NetError,
};
