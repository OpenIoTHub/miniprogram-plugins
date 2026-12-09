// Datagrams over the link's datagram channel (sdk/link.js): one socket for
// the launch, requests that are sent again until the device answers, and
// probes that collect every answer for a while.

'use strict';

function UdpError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data || new ArrayBuffer(0));
}

/** `channel` is what `link.datagram()` resolves with. */
function Socket(channel) {
  var self = this;
  this.channel = channel;
  this.listeners = [];
  this.closed = false;
  this.broadcast = false;
  this.multicast = false;
  channel.onMessage(function (message) {
    var event = { host: message.host, port: message.port, family: message.family, data: toBytes(message.data) };
    self.listeners.slice().forEach(function (listener) {
      try {
        listener(event);
      } catch (error) {
        // A listener that fails must not stop the others.
      }
    });
  });
  channel.onClose(function () {
    self.closed = true;
    self.listeners.slice().forEach(function (listener) {
      try {
        listener(null);
      } catch (error) {
        // As above.
      }
    });
  });
}

Socket.prototype.send = function (host, port, data) {
  if (this.closed) throw UdpError('closed', 'the datagram channel is closed');
  this.channel.send(host, port, data);
};

/** `listener({ host, port, family, data })`, and `listener(null)` when the channel closes. Returns the remover. */
Socket.prototype.listen = function (listener) {
  var listeners = this.listeners;
  listeners.push(listener);
  return function () {
    var index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
};

/**
 * Sends `payload` to `host:port` until `accept(event)` returns something other
 * than `undefined` for an answer from `host`, or `timeout` ms pass. The first
 * resend is after `retry` ms, then twice as long each time up to `maxRetry`.
 * `payload` may be a function that returns the bytes of each attempt.
 */
Socket.prototype.request = function (options) {
  var self = this;
  var timeout = options.timeout || 5000;
  var retry = options.retry || 500;
  var maxRetry = options.maxRetry || 2000;
  return new Promise(function (resolve, reject) {
    var done = false;
    var resend = null;
    var timer = null;
    var stop = function () {};
    function finish(error, value) {
      if (done) return;
      done = true;
      stop();
      if (resend !== null) clearTimeout(resend);
      if (timer !== null) clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    }
    stop = self.listen(function (event) {
      if (event === null) {
        finish(UdpError('closed', 'the datagram channel closed'));
        return;
      }
      if (event.host !== options.host) return;
      var value;
      try {
        value = options.accept(event);
      } catch (error) {
        finish(error);
        return;
      }
      if (value !== undefined) finish(null, value);
    });
    function send() {
      if (done) return;
      try {
        var payload = typeof options.payload === 'function' ? options.payload() : options.payload;
        self.send(options.host, options.port, payload);
      } catch (error) {
        finish(error);
        return;
      }
      resend = setTimeout(send, retry);
      retry = Math.min(retry * 2, maxRetry);
    }
    timer = setTimeout(function () {
      finish(UdpError('timeout', options.host + ' did not answer'));
    }, timeout);
    send();
  });
};

/**
 * Sends `payload` to `address:port` `repeat` times, `interval` ms apart, and
 * resolves after `timeout` ms with every value `accept(event)` returned for an
 * answer, one per source address.
 */
Socket.prototype.probe = function (options) {
  var self = this;
  var repeat = options.repeat || 3;
  var interval = options.interval || 600;
  var timeout = options.timeout || 3000;
  return new Promise(function (resolve, reject) {
    var found = {};
    var order = [];
    var timers = [];
    var stop = self.listen(function (event) {
      if (event === null) return;
      if (Object.prototype.hasOwnProperty.call(found, event.host)) return;
      var value;
      try {
        value = options.accept(event);
      } catch (error) {
        return;
      }
      if (value === undefined) return;
      found[event.host] = value;
      order.push(event.host);
    });
    function send() {
      try {
        self.send(options.address, options.port, options.payload);
      } catch (error) {
        // A send that fails is a probe nobody answers.
      }
    }
    for (var i = 0; i < repeat; i++) timers.push(setTimeout(send, i * interval));
    timers.push(
      setTimeout(function () {
        stop();
        resolve(
          order.map(function (host) {
            return found[host];
          })
        );
      }, timeout)
    );
    if (self.closed) {
      timers.forEach(clearTimeout);
      stop();
      reject(UdpError('closed', 'the datagram channel is closed'));
    }
  });
};

Socket.prototype.close = function () {
  if (this.closed) return;
  this.closed = true;
  this.channel.close();
};

/**
 * Opens the datagram channel of `link` and reads whether broadcast and
 * multicast work. `options` go to `link.datagram` (`{ port }` binds that
 * local port). `socket.port` is the bound port, or null when the app picked one.
 */
function open(link, options) {
  if (!link || !link.available) return Promise.reject(UdpError('unsupported', 'this app has no link; update the OpenIoTHub app'));
  return link.datagram(options).then(function (channel) {
    var socket = new Socket(channel);
    socket.port = typeof channel.port === 'number' ? channel.port : null;
    return link.info().then(
      function (info) {
        var capabilities = (info && info.capabilities) || [];
        for (var i = 0; i < capabilities.length; i++) {
          if (capabilities[i] && capabilities[i].id === 'datagram') {
            socket.broadcast = capabilities[i].broadcast === true;
            socket.multicast = capabilities[i].multicast === true;
          }
        }
        return socket;
      },
      function () {
        return socket;
      }
    );
  });
}

module.exports = {
  Socket: Socket,
  open: open,
  UdpError: UdpError,
};
