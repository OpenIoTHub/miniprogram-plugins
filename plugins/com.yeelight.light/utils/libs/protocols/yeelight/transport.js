// One UDP socket for the search of a page: the link's datagram channel
// (sdk/link.js, the gateway's network, with multicast when the gateway says
// so) or, without it, the container's wx.createUDPSocket (the phone's own
// network only).

'use strict';

var bytes = require('../../bytes/bytes.js');
var YeelightError = require('./errors.js').YeelightError;

function wxApi() {
  if (typeof wx === 'undefined' || wx === null) {
    throw YeelightError('unsupported', 'libs/protocols/yeelight runs inside a mini program container');
  }
  return wx;
}

function Transport(route) {
  this.route = route;
  this.closed = false;
  this.listeners = [];
  this.closers = [];
  /** true or false when the gateway said whether it sends broadcasts, null when unknown. */
  this.broadcast = null;
  this.multicast = null;
  this.sender = null;
  this.closer = null;
}

/** Calls `listener({ host, port, data })` (data a Uint8Array) for every datagram; returns the remover. */
Transport.prototype.onMessage = function (listener) {
  var list = this.listeners;
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

/** Calls `listener()` once when the socket is gone. */
Transport.prototype.onClose = function (listener) {
  this.closers.push(listener);
};

Transport.prototype.deliver = function (message) {
  var list = this.listeners.slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](message);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Transport.prototype.ended = function () {
  if (this.closed) return;
  this.closed = true;
  var list = this.closers.slice();
  this.closers = [];
  for (var i = 0; i < list.length; i++) {
    try {
      list[i]();
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

/** Sends `data` (bytes or a string) to `host:port`; host is an IPv4 or IPv6 address. */
Transport.prototype.send = function (host, port, data) {
  if (this.closed) throw YeelightError('closed', 'the UDP socket is closed');
  this.sender(String(host), port, bytes.of(data));
};

Transport.prototype.close = function () {
  if (this.closed) return;
  try {
    this.closer();
  } catch (error) {
    // Already closed.
  }
  this.ended();
};

function viaLink(link) {
  return link.datagram().then(function (channel) {
    var transport = new Transport('link');
    transport.sender = function (host, port, data) {
      channel.send(host, port, data);
    };
    transport.closer = function () {
      channel.close();
    };
    channel.onMessage(function (message) {
      transport.deliver({ host: message.host, port: message.port, data: bytes.of(message.data) });
    });
    channel.onClose(function () {
      transport.ended();
    });
    return link.info().then(
      function (info) {
        var list = (info && info.capabilities) || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === 'datagram') {
            transport.broadcast = list[i].broadcast === true;
            transport.multicast = list[i].multicast === true;
          }
        }
        return transport;
      },
      function () {
        return transport;
      }
    );
  });
}

function direct() {
  var socket = wxApi().createUDPSocket();
  if (!socket) throw YeelightError('unsupported', 'this container has no UDP socket');
  socket.bind();
  var transport = new Transport('direct');
  transport.sender = function (host, port, data) {
    socket.send({ address: host, port: port, message: bytes.toArrayBuffer(data) });
  };
  transport.closer = function () {
    socket.close();
  };
  socket.onMessage(function (result) {
    var info = (result && result.remoteInfo) || {};
    transport.deliver({ host: info.address, port: info.port, data: bytes.of(result.message) });
  });
  if (typeof socket.onClose === 'function') {
    socket.onClose(function () {
      transport.ended();
    });
  }
  return transport;
}

/**
 * Opens the socket. `link` is the object of sdk/link.js or null; `route` is
 * `auto` (default: the link when it lists `datagram`), `link` or `direct`.
 * Resolves with a Transport: `send(host, port, data)`, `onMessage`,
 * `onClose`, `close()`, `route`, `broadcast`, `multicast`.
 */
function open(link, options) {
  var route = (options && options.route) || 'auto';
  var usable = !!(link && link.available && (typeof link.has !== 'function' || link.has('datagram')));
  if (route === 'link' || (route === 'auto' && usable)) {
    if (!link || !link.available) {
      return Promise.reject(YeelightError('unsupported', 'this app has no link; update the OpenIoTHub app'));
    }
    if (!usable) return Promise.reject(YeelightError('forbidden', 'declare "datagram" in permissions.network'));
    return viaLink(link);
  }
  if (route !== 'auto' && route !== 'direct') {
    return Promise.reject(YeelightError('bad_request', 'route is auto, link or direct'));
  }
  try {
    return Promise.resolve(direct());
  } catch (error) {
    return Promise.reject(error.code ? error : YeelightError('unsupported', error.message));
  }
}

module.exports = { open: open, Transport: Transport };
