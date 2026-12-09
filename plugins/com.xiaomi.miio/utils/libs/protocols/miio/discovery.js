// Finding miIO devices: every device answers the hello on UDP 54321, sent
// to the broadcast address or to one address. The mDNS service `_miio._udp`
// names the model and the device id in its instance name
// (`chuangmi-plug-m1_miio12345678`); parseInstance() reads it.

'use strict';

var packet = require('./packet.js');

var BROADCAST = '255.255.255.255';
var DEFAULT_TIMEOUT = 3000;
var REPEAT_MS = 1000;

/**
 * Sends the hello to `options.address` (default the broadcast address; or
 * `options.hosts`, a list of addresses) three times within `timeout` ms
 * (3000) and resolves with the devices that answered:
 * `[{ host, port, deviceId, stamp, token }]`, one per device id.
 * `onFound(device)` is called as they come.
 */
function discover(transport, options) {
  var settings = options || {};
  var timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  var targets = Array.isArray(settings.hosts) && settings.hosts.length > 0 ? settings.hosts : [settings.address || BROADCAST];
  var found = {};
  var order = [];
  return new Promise(function (resolve) {
    var off = transport.onMessage(function (message) {
      if (message.port !== packet.PORT) return;
      var hello = packet.parseHello(message.data);
      if (!hello) return;
      var key = String(hello.deviceId);
      if (found[key]) return;
      var device = { host: message.host, port: message.port, deviceId: hello.deviceId, stamp: hello.stamp, token: hello.token };
      found[key] = device;
      order.push(key);
      if (typeof settings.onFound === 'function') {
        try {
          settings.onFound(device);
        } catch (error) {
          if (typeof console !== 'undefined') console.error(error);
        }
      }
    });
    var timers = [];
    function probe() {
      for (var i = 0; i < targets.length; i++) {
        try {
          transport.send(targets[i], packet.PORT, packet.hello());
        } catch (error) {
          // A closed socket or a refused address: what answered so far stands.
        }
      }
    }
    probe();
    for (var at = REPEAT_MS; at < timeout; at += REPEAT_MS) timers.push(setTimeout(probe, at));
    timers.push(
      setTimeout(function () {
        off();
        for (var t = 0; t < timers.length; t++) clearTimeout(timers[t]);
        resolve(
          order.map(function (key) {
            return found[key];
          })
        );
      }, timeout)
    );
  });
}

/**
 * The model and device id in an mDNS instance name of `_miio._udp`:
 * `zhimi-airpurifier-mb3_miio123456789` → `{ model: 'zhimi.airpurifier.mb3',
 * deviceId: 123456789 }`. The model's dots are dashes in the name; the
 * vendor and the last part never contain a dash, so the first and last dash
 * become dots and the others stay. Null when the name is not of this form.
 */
function parseInstance(name) {
  var match = /^([A-Za-z0-9]+)-(.+)-([A-Za-z0-9]+)_miio([0-9]+)$/.exec(String(name || ''));
  if (!match) return null;
  return {
    model: (match[1] + '.' + match[2] + '.' + match[3]).toLowerCase(),
    deviceId: Number(match[4]),
  };
}

module.exports = {
  BROADCAST: BROADCAST,
  discover: discover,
  parseInstance: parseInstance,
};
