// One UDP channel shared by the hello broadcast and every device: the channel of the
// link (link.datagram()) delivers every answer to every listener, so this
// hands each answer to the subscribers and lets them go again.

'use strict';

var bytes = require('../../bytes/bytes.js');

/**
 * Wraps a channel `{ send(host, port, data), onMessage(listener) }`, such as
 * the one link.datagram() resolves with. Returns `{ send, subscribe, close }`;
 * `subscribe(listener)` returns the function that removes the listener, which
 * gets `{ host, port, data }` with `data` a Uint8Array. A wrapped channel is
 * returned as it is.
 */
function wrap(channel) {
  if (channel && typeof channel.subscribe === 'function' && typeof channel.send === 'function') return channel;
  if (!channel || typeof channel.send !== 'function' || typeof channel.onMessage !== 'function') {
    var error = new Error('a datagram channel has send(host, port, data) and onMessage(listener)');
    error.name = 'OihError';
    error.code = 'bad_request';
    throw error;
  }
  var listeners = [];
  channel.onMessage(function (message) {
    if (!message) return;
    var value = { host: message.host, port: message.port, data: bytes.of(message.data) };
    listeners.slice().forEach(function (listener) {
      try {
        listener(value);
      } catch (error) {
        // One listener's mistake does not keep the answer from the others.
      }
    });
  });
  return {
    send: function (host, port, data) {
      channel.send(host, port, bytes.toArrayBuffer(bytes.of(data)));
    },
    subscribe: function (listener) {
      listeners.push(listener);
      return function () {
        var index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    close: function () {
      listeners = [];
      if (typeof channel.close === 'function') channel.close();
    },
  };
}

module.exports = { wrap: wrap };
