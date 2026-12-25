// TCP connections for libs/net: through the link's `tcp` channel (sdk/link.js,
// the gateway's network) or straight from the container (wx.createTCPSocket,
// the phone's own network). A connection has one interface either way. TLS
// is made by the app on the link (`tls`); the container has none.

'use strict';

var bytes = require('../bytes/bytes.js');
var NetError = require('./errors.js').NetError;

var DEFAULT_TIMEOUT = 10000;

function wxApi() {
  if (typeof wx === 'undefined' || wx === null) {
    throw NetError('unsupported', 'libs/net runs inside a mini program container');
  }
  return wx;
}

/** 127.0.0.0/8, ::1 and localhost: always an address of the phone (a tunnel of the app). */
function isLoopback(host) {
  var name = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return name === 'localhost' || name === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name);
}

function linkUsable(link) {
  return !!(
    link &&
    link.available &&
    typeof link.tcp === 'function' &&
    (typeof link.has !== 'function' || link.has('tcp'))
  );
}

/**
 * How a connection to `host` goes: `link` or `direct`. `route` is `auto`
 * (default: the link when it is available with the `tcp` channel, except for
 * loopback addresses, which are the app's own tunnels), `link` or `direct`.
 */
function routeOf(link, host, route) {
  var wanted = route || 'auto';
  if (wanted === 'direct') return 'direct';
  if (wanted === 'link') {
    if (!link || !link.available) throw NetError('unsupported', 'this app has no link; update the OpenIoTHub app');
    if (!linkUsable(link)) throw NetError('forbidden', 'declare "tcp" in permissions.network');
    return 'link';
  }
  if (wanted !== 'auto') throw NetError('bad_request', 'route is auto, link or direct');
  return linkUsable(link) && !isLoopback(host) ? 'link' : 'direct';
}

function hasTlsOption(tls) {
  return tls !== undefined && tls !== null && tls !== false;
}

/** Why TLS cannot be had on this route, or null. */
function tlsRefusal(link, route) {
  if (route !== 'link') {
    return NetError('unsupported', 'TLS goes through the link only: the container has no TLS sockets');
  }
  if (typeof link.supports !== 'function') {
    return NetError('unsupported', 'this copy of utils/link.js has no TLS; copy sdk/link.js again');
  }
  if (link.supports('tls') !== true) {
    return NetError('unsupported', 'this app cannot make TLS connections; update the OpenIoTHub app');
  }
  return null;
}

function checkTarget(host, port) {
  if (typeof host !== 'string' || host === '' || /[\s\/]/.test(host)) {
    throw NetError('bad_request', 'host is a name or an address');
  }
  if (typeof port !== 'number' || port % 1 !== 0 || port < 1 || port > 65535) {
    throw NetError('bad_request', 'a port is an integer from 1 to 65535');
  }
}

/**
 * The connect timeout wx.createTCPSocket takes. Android, iOS and HarmonyOS
 * count it in seconds and default to about 2, too short for a tunnel that is
 * still opening; the desktop runtime counts milliseconds. Unknown platforms
 * keep the container's default.
 */
function containerTimeout(milliseconds) {
  var platform = '';
  try {
    var info = wxApi().getSystemInfoSync();
    platform = String((info && info.platform) || '').toLowerCase();
  } catch (error) {
    platform = '';
  }
  if (/^(android|ios|ohos|harmony|harmonyos)$/.test(platform)) return Math.max(1, Math.ceil(milliseconds / 1000));
  if (/^(mac|windows|linux|devtools)$/.test(platform)) return milliseconds;
  return null;
}

/**
 * One TCP connection. Events (`on(name, listener)` returns a function that
 * removes the listener):
 *   connect   the peer accepted
 *   data      a Uint8Array as it arrived (TCP is a stream: no message bounds)
 *   close     once, at the end: `{ error }`, error null for an orderly close
 * Writes before `connect` are queued.
 */
function Connection(route, host, port) {
  this.route = route;
  this.host = host;
  this.port = port;
  this.state = 'connecting';
  this.error = null;
  this.socket = null;
  this.pending = [];
  this.timer = null;
  /** With `tls`: { peerCertificate (ArrayBuffer, DER), alpn } once connected. */
  this.tls = null;
  this.listeners = { connect: [], data: [], close: [] };
}

Connection.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw NetError('bad_request', 'a connection has the events connect, data and close');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Connection.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

/** Resolves when the peer accepted; rejects with the error that closed the connection first. */
Connection.prototype.opened = function () {
  var self = this;
  if (this.state === 'open') return Promise.resolve(this);
  if (this.state === 'closed') {
    return Promise.reject(this.error || NetError('closed', 'the connection is closed'));
  }
  return new Promise(function (resolve, reject) {
    var offConnect = self.on('connect', function () {
      offClose();
      resolve(self);
    });
    var offClose = self.on('close', function (info) {
      offConnect();
      reject(info.error || NetError('closed', 'the connection closed before it opened'));
    });
  });
};

Connection.prototype.write = function (data) {
  if (this.state === 'closed') throw NetError('closed', 'the connection is closed');
  var buffer = bytes.toArrayBuffer(bytes.of(data));
  if (buffer.byteLength === 0) return;
  if (this.state === 'open') this.socket.write(buffer);
  else this.pending.push(buffer);
};

Connection.prototype.close = function () {
  this.finish(null);
};

Connection.prototype.finish = function (error) {
  if (this.state === 'closed') return;
  this.state = 'closed';
  this.error = error;
  this.pending = [];
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  if (this.socket) {
    try {
      this.socket.close();
    } catch (closeError) {
      // Already closed.
    }
  }
  this.emit('close', { error: error });
};

Connection.prototype.opening = function () {
  if (this.state !== 'connecting') return;
  this.state = 'open';
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  var queued = this.pending;
  this.pending = [];
  for (var i = 0; i < queued.length; i++) this.socket.write(queued[i]);
  this.emit('connect', {});
};

/** Wires the events of a wx TCPSocket (or the link's socket of the same shape). */
Connection.prototype.attach = function (socket) {
  var self = this;
  this.socket = socket;
  socket.onConnect(function (result) {
    self.tls = (result && result.tls) || null;
    self.opening();
  });
  socket.onMessage(function (result) {
    if (self.state !== 'open') return;
    self.emit('data', bytes.of(result && result.message));
  });
  socket.onError(function (result) {
    var connecting = self.state === 'connecting';
    var code = (result && result.code) || (connecting ? 'unreachable' : 'closed');
    var where = self.host + ':' + self.port;
    var fallback = connecting ? 'cannot connect to ' + where : 'the connection to ' + where + ' failed';
    self.finish(NetError(code, (result && result.errMsg) || fallback));
  });
  socket.onClose(function () {
    var connecting = self.state === 'connecting';
    self.finish(connecting ? NetError('unreachable', 'cannot connect to ' + self.host + ':' + self.port) : null);
  });
};

/**
 * A TCP connection to `host:port`. `link` is the object of sdk/link.js
 * (`require('…/link.js').of(oih.context)`) or null. `options`: `route`
 * (auto, link or direct, see routeOf), `timeout` (ms to connect, default
 * 10000) and `tls`, given to link.tcp: true, 'verify', 'insecure' or
 * { mode, serverName, alpn, cert, key } (sdk/link.js). With `tls` the route
 * must be the link of an app that supports('tls'); otherwise the connection
 * closes with `unsupported` before anything is sent, and after `connect`
 * `connection.tls` holds the peer's certificate. Errors, also a refused
 * route, arrive as the `close` event.
 */
function connect(link, host, port, options) {
  var settings = options || {};
  var timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  var route;
  var failure = null;
  try {
    checkTarget(host, port);
    route = routeOf(link, host, settings.route);
    if (hasTlsOption(settings.tls)) failure = tlsRefusal(link, route);
  } catch (error) {
    failure = error;
    route = 'direct';
  }
  var connection = new Connection(route, host, port);
  if (failure) {
    setTimeout(function () {
      connection.finish(failure);
    }, 0);
    return connection;
  }
  connection.timer = setTimeout(function () {
    connection.finish(NetError('timeout', 'no connection to ' + host + ':' + port + ' within ' + timeout + ' ms'));
  }, timeout);
  try {
    if (route === 'link') {
      connection.attach(hasTlsOption(settings.tls) ? link.tcp(host, port, { tls: settings.tls }) : link.tcp(host, port));
    } else {
      var socket = wxApi().createTCPSocket();
      connection.attach(socket);
      setTimeout(function () {
        if (connection.state !== 'connecting') return;
        var target = { address: host, port: port };
        var native = containerTimeout(timeout);
        if (native !== null) target.timeout = native;
        try {
          socket.connect(target);
        } catch (error) {
          connection.finish(NetError('unreachable', error.message));
        }
      }, 0);
    }
  } catch (error) {
    setTimeout(function () {
      connection.finish(error.code ? error : NetError('unsupported', error.message));
    }, 0);
  }
  return connection;
}

module.exports = {
  connect: connect,
  routeOf: routeOf,
  hasTlsOption: hasTlsOption,
  isLoopback: isLoopback,
  Connection: Connection,
};
