// The byte streams MQTT runs on: TCP (libs/net, through the link or straight
// from the container), TLS (libs/net on the link, the app making the TLS
// connection, when link.supports('tls')), WebSocket (libs/net) and secure
// WebSocket (libs/net on such a link, else wx.connectSocket of the
// container). Every stream has the interface of a libs/net connection:
// `on('connect' | 'data' | 'close', listener)` (returns a function that
// removes the listener), `write(bytes)`, `close()`, `state` ('connecting',
// 'open', 'closed'), plus `kind` and `route`.

'use strict';

var bytes = require('../../bytes/bytes.js');
var net = require('../../net/index.js');
var MqttError = require('./errors.js').MqttError;

var KINDS = ['tcp', 'tls', 'ws', 'wss'];
var DEFAULT_PORTS = { tcp: 1883, tls: 8883, ws: 80, wss: 443 };
var DEFAULT_TIMEOUT = 10000;

/**
 * Whether the app makes TLS connections on the link (`link.supports('tls')`,
 * the `link-tls` feature). An older app or an older copy of utils/link.js
 * says no. The link client also refuses a TLS answer without the peer's
 * certificate before anything is sent, so plain bytes never reach a TLS port.
 */
function linkHasTls(link) {
  if (!link || !link.available || typeof link.tcp !== 'function' || typeof link.supports !== 'function') return false;
  if (typeof link.has === 'function' && !link.has('tcp')) return false;
  try {
    return link.supports('tls') === true;
  } catch (error) {
    return false;
  }
}

var NO_TLS_MESSAGE =
  'this version of the OpenIoTHub app cannot open TLS connections yet; update the app, or use the plain MQTT port (1883) or a WebSocket';

/** A stream over a socket with onConnect/onOpen, onMessage, onError, onClose (a link socket, a SocketTask). */
function Stream(kind, route, host, port) {
  this.kind = kind;
  this.route = route;
  this.host = host;
  this.port = port;
  this.state = 'connecting';
  this.error = null;
  this.socket = null;
  this.send = null;
  this.pending = [];
  this.timer = null;
  this.listeners = { connect: [], data: [], close: [] };
}

Stream.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw MqttError('bad_request', 'a stream has the events connect, data and close');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Stream.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Stream.prototype.write = function (data) {
  if (this.state === 'closed') throw MqttError('closed', 'the connection is closed');
  var chunk = bytes.of(data);
  if (chunk.length === 0) return;
  if (this.state === 'open') this.send(chunk);
  else this.pending.push(chunk);
};

Stream.prototype.close = function () {
  this.finish(null);
};

Stream.prototype.finish = function (error) {
  if (this.state === 'closed') return;
  this.state = 'closed';
  this.error = error;
  this.pending = [];
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  if (this.socket) {
    try {
      this.socket.close({ code: 1000 });
    } catch (closeError) {
      // Already closed.
    }
  }
  this.emit('close', { error: error });
};

Stream.prototype.opening = function () {
  if (this.state !== 'connecting') return;
  this.state = 'open';
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  var queued = this.pending;
  this.pending = [];
  for (var i = 0; i < queued.length; i++) this.send(queued[i]);
  this.emit('connect', {});
};

Stream.prototype.received = function (data) {
  if (this.state !== 'open') return;
  if (typeof data === 'string') {
    this.finish(MqttError('protocol', 'the broker sent a text WebSocket message; MQTT uses binary messages'));
    return;
  }
  this.emit('data', bytes.of(data));
};

Stream.prototype.failed = function (result, fallbackCode) {
  var connecting = this.state === 'connecting';
  var where = this.host + ':' + this.port;
  var code = (result && result.code) || (connecting ? 'unreachable' : fallbackCode || 'closed');
  var message = (result && result.errMsg) || (connecting ? 'cannot connect to ' + where : 'the connection to ' + where + ' failed');
  this.finish(MqttError(code, message));
};

function failLater(stream, error) {
  setTimeout(function () {
    stream.finish(error);
  }, 0);
  return stream;
}

function startTimer(stream, timeout) {
  stream.timer = setTimeout(function () {
    stream.finish(MqttError('timeout', 'no connection to ' + stream.host + ':' + stream.port + ' within ' + timeout + ' ms'));
  }, timeout);
}

function tlsOf(settings) {
  return settings.tls === undefined || settings.tls === null ? true : settings.tls;
}

/** The route of a `tls` stream: the link of an app that makes TLS, else an error. */
function tlsRoute(link, settings) {
  if (settings.route === 'direct') throw MqttError('unsupported', 'the container has no TLS for TCP; MQTT over TLS goes through the link');
  if (!link || !link.available) throw MqttError('unsupported', 'MQTT over TLS needs the link of the OpenIoTHub app; update the app');
  if (typeof link.has === 'function' && !link.has('tcp')) throw MqttError('forbidden', 'declare "tcp" in permissions.network');
  if (!linkHasTls(link)) throw MqttError('unsupported', NO_TLS_MESSAGE);
  return 'link';
}

/**
 * The route of a `wss` stream: the link when the app makes TLS (also for
 * route auto), else straight from the container (route auto or direct).
 */
function wssRoute(link, settings) {
  if (settings.route === 'direct') return 'direct';
  if (settings.route === 'link') return tlsRoute(link, settings);
  return linkHasTls(link) ? 'link' : 'direct';
}

/** TLS through the link (libs/net with `tls`): the app does the TLS client and hands over plain bytes. */
function openTls(link, host, port, settings, timeout) {
  try {
    tlsRoute(link, settings);
  } catch (error) {
    return failLater(new Stream('tls', 'link', host, port), error);
  }
  var connection = net.connect(link, host, port, { route: 'link', timeout: timeout, tls: tlsOf(settings) });
  connection.kind = 'tls';
  connection.peerCertificate = null;
  connection.on('connect', function () {
    connection.peerCertificate = (connection.tls && connection.tls.peerCertificate) || null;
  });
  return connection;
}

/** A SocketTask-like WebSocket (libs/net or wx.connectSocket) as a stream. */
function wireSocket(stream, socket) {
  stream.socket = socket;
  stream.send = function (chunk) {
    socket.send({ data: bytes.toArrayBuffer(chunk) });
  };
  var failure = null;
  socket.onOpen(function (event) {
    if (event && event.tls) stream.peerCertificate = event.tls.peerCertificate || null;
    stream.opening();
  });
  socket.onMessage(function (event) {
    stream.received(event && event.data);
  });
  socket.onError(function (event) {
    failure = event || {};
  });
  socket.onClose(function (event) {
    if (stream.state === 'closed') return;
    var connecting = stream.state === 'connecting';
    if (failure || connecting) {
      stream.failed(failure || { errMsg: 'the WebSocket closed' + (event && event.code ? ' (' + event.code + ')' : '') });
    } else {
      stream.finish(null);
    }
  });
}

function protocolsOf(settings) {
  if (settings.protocols === undefined) return ['mqtt'];
  return Array.isArray(settings.protocols) ? settings.protocols : [String(settings.protocols)];
}

function pathOf(settings) {
  var path = settings.path === undefined || settings.path === null || settings.path === '' ? '/' : String(settings.path);
  return path.charAt(0) === '/' ? path : '/' + path;
}

function openWs(link, host, port, settings, timeout) {
  var route;
  try {
    route = net.routeOf(link, host, settings.route);
  } catch (error) {
    return failLater(new Stream('ws', 'direct', host, port), error);
  }
  var stream = new Stream('ws', route, host, port);
  startTimer(stream, timeout);
  var socket = net.webSocket(link, {
    host: host,
    port: port,
    path: pathOf(settings),
    protocols: protocolsOf(settings),
    headers: settings.headers,
    timeout: timeout,
    route: settings.route,
    maxMessage: settings.maxPacket ? settings.maxPacket + 8 : undefined,
  });
  wireSocket(stream, socket);
  return stream;
}

function openWss(link, host, port, settings, timeout) {
  var route;
  try {
    route = wssRoute(link, settings);
  } catch (error) {
    return failLater(new Stream('wss', 'link', host, port), error);
  }
  var stream = new Stream('wss', route, host, port);
  if (route === 'link') {
    startTimer(stream, timeout);
    wireSocket(
      stream,
      net.webSocket(link, {
        host: host,
        port: port,
        path: pathOf(settings),
        protocols: protocolsOf(settings),
        headers: settings.headers,
        timeout: timeout,
        route: 'link',
        tls: tlsOf(settings),
        maxMessage: settings.maxPacket ? settings.maxPacket + 8 : undefined,
      })
    );
    return stream;
  }
  if (typeof wx === 'undefined' || wx === null || typeof wx.connectSocket !== 'function') {
    return failLater(stream, MqttError('unsupported', 'this container has no wx.connectSocket'));
  }
  startTimer(stream, timeout);
  var name = host.indexOf(':') >= 0 && host.charAt(0) !== '[' ? '[' + host + ']' : host;
  var socket;
  try {
    socket = wx.connectSocket({
      url: 'wss://' + name + (port === 443 ? '' : ':' + port) + pathOf(settings),
      protocols: protocolsOf(settings),
      header: settings.headers || {},
      timeout: timeout,
    });
  } catch (error) {
    return failLater(stream, MqttError('unreachable', error.message));
  }
  if (!socket) return failLater(stream, MqttError('unsupported', 'wx.connectSocket returned no task'));
  wireSocket(stream, socket);
  return stream;
}

/**
 * Opens the stream for `options`: `transport` (`tcp` default, `tls`, `ws`,
 * `wss`), `host`, `port` (1883, 8883, 80, 443 by transport), `route` (auto,
 * link, direct as in libs/net), `timeout` (ms, default 10000), `tls` for
 * `tls` and `wss` (handed to libs/net and link.tcp unchanged; default true:
 * verify the certificate; a `wss` straight from the container always
 * verifies), `path` (default /), `protocols` (default ['mqtt']) and
 * `headers` for WebSockets. Failures, also a transport the host lacks,
 * arrive as `close` with an error.
 */
function open(link, options) {
  var settings = options || {};
  var kind = settings.transport || 'tcp';
  var host = settings.host;
  var port = settings.port === undefined || settings.port === null ? DEFAULT_PORTS[kind] : settings.port;
  var timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  if (KINDS.indexOf(kind) < 0) {
    return failLater(new Stream('tcp', 'direct', host, port), MqttError('bad_request', 'transport is tcp, tls, ws or wss'));
  }
  if (typeof host !== 'string' || host === '' || /[\s\/]/.test(host)) {
    return failLater(new Stream(kind, 'direct', host, port), MqttError('bad_request', 'host is a name or an address'));
  }
  if (typeof port !== 'number' || port % 1 !== 0 || port < 1 || port > 65535) {
    return failLater(new Stream(kind, 'direct', host, port), MqttError('bad_request', 'a port is an integer from 1 to 65535'));
  }
  if (kind === 'tcp') {
    var connection = net.connect(link, host, port, { route: settings.route, timeout: timeout });
    connection.kind = 'tcp';
    return connection;
  }
  if (kind === 'tls') return openTls(link, host, port, settings, timeout);
  if (kind === 'ws') return openWs(link, host, port, settings, timeout);
  return openWss(link, host, port, settings, timeout);
}

/**
 * What `open` would do without opening anything: `{ ok, route, code?,
 * message? }`. For a page that shows why a broker setting cannot work here.
 */
function check(link, options) {
  var settings = options || {};
  var kind = settings.transport || 'tcp';
  try {
    if (KINDS.indexOf(kind) < 0) throw MqttError('bad_request', 'transport is tcp, tls, ws or wss');
    if (kind === 'tls') return { ok: true, route: tlsRoute(link, settings) };
    if (kind === 'wss') return { ok: true, route: wssRoute(link, settings) };
    return { ok: true, route: net.routeOf(link, String(settings.host || ''), settings.route) };
  } catch (error) {
    return { ok: false, route: null, code: error.code, message: error.message };
  }
}

module.exports = {
  open: open,
  check: check,
  linkHasTls: linkHasTls,
  KINDS: KINDS,
  DEFAULT_PORTS: DEFAULT_PORTS,
};
