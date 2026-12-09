// Finding Yeelight lamps: an SSDP-style M-SEARCH with `ST: wifi_bulb` sent to
// 239.255.255.250:1982. Every lamp with LAN control on answers to the
// sender's address and port with an HTTP-like head: `Location:
// yeelight://<ip>:55443`, `id`, `model`, `fw_ver`, `support` (its methods)
// and its current `power`, `bright`, `color_mode`, `ct`, `rgb`, `hue`,
// `sat` and `name`. Written after the Yeelight WiFi Light Inter-Operation
// Specification and Home Assistant's yeelight scanner (const.py SSDP_TARGET,
// SSDP_ST at 64337aea).

'use strict';

var bytes = require('../../bytes/bytes.js');
var YeelightError = require('./errors.js').YeelightError;

var GROUP = '239.255.255.250';
var SEARCH_PORT = 1982;
var CONTROL_PORT = 55443;
var DEFAULT_TIMEOUT = 3000;
var REPEAT_MS = 1000;

/** The search request, as bytes. */
function searchMessage() {
  return bytes.fromText(
    'M-SEARCH * HTTP/1.1\r\n' + 'HOST: ' + GROUP + ':' + SEARCH_PORT + '\r\n' + 'MAN: "ssdp:discover"\r\n' + 'ST: wifi_bulb\r\n'
  );
}

/**
 * A search answer or a NOTIFY of a lamp as `{ id, host, port, model, fwVer,
 * support: [methods], name, power, bright, colorMode, ct, rgb, hue, sat,
 * location, headers }`, or null when it is not one. `data` is bytes, text or
 * hex (the `ha.payload` of a discovered endpoint).
 */
function parseAnswer(data) {
  var text;
  if (typeof data === 'string' && /^([0-9a-f]{2})+$/i.test(data) && data.indexOf('HTTP') < 0) {
    var raw = bytes.fromHex(data);
    text = raw ? bytes.decodeText(raw) : '';
  } else {
    text = typeof data === 'string' ? data : bytes.decodeText(bytes.of(data));
  }
  var lines = text.split(/\r?\n/);
  if (!/^(HTTP\/1\.[01] 200|NOTIFY \* HTTP\/1\.[01])/i.test(lines[0] || '')) return null;
  var headers = {};
  for (var i = 1; i < lines.length; i++) {
    var colon = lines[i].indexOf(':');
    if (colon > 0) headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim();
  }
  var location = /^yeelight:\/\/([^:\/]+):([0-9]+)/i.exec(headers.location || '');
  if (!location || !headers.id) return null;
  function number(name) {
    var value = headers[name];
    if (value === undefined || value === '') return null;
    var parsed = Number(value);
    return isFinite(parsed) ? parsed : null;
  }
  return {
    id: headers.id,
    host: location[1],
    port: Number(location[2]) || CONTROL_PORT,
    model: headers.model || '',
    fwVer: headers.fw_ver || '',
    support: (headers.support || '').split(/\s+/).filter(function (name) {
      return name !== '';
    }),
    name: headers.name || '',
    power: headers.power || null,
    bright: number('bright'),
    colorMode: number('color_mode'),
    ct: number('ct'),
    rgb: number('rgb'),
    hue: number('hue'),
    sat: number('sat'),
    location: headers.location,
    headers: headers,
  };
}

/**
 * Sends the search three times within `timeout` ms (3000) through a datagram
 * transport (`send(host, port, data)`, `onMessage`) and resolves with the
 * lamps that answered, one per id. `onFound(lamp)` is called as they come.
 * Needs a gateway that sends multicast (`transport.multicast` not false).
 */
function search(transport, options) {
  var settings = options || {};
  if (transport.multicast === false) {
    return Promise.reject(YeelightError('unsupported', 'the gateway does not send multicast; update the gateway or add the lamp by its address'));
  }
  var timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  var targets = Array.isArray(settings.hosts) && settings.hosts.length > 0 ? settings.hosts : [GROUP];
  var found = {};
  var order = [];
  return new Promise(function (resolve) {
    var off = transport.onMessage(function (message) {
      var lamp = parseAnswer(message.data);
      if (!lamp || found[lamp.id]) return;
      found[lamp.id] = lamp;
      order.push(lamp.id);
      if (typeof settings.onFound === 'function') {
        try {
          settings.onFound(lamp);
        } catch (error) {
          if (typeof console !== 'undefined') console.error(error);
        }
      }
    });
    var timers = [];
    function probe() {
      for (var i = 0; i < targets.length; i++) {
        try {
          transport.send(targets[i], SEARCH_PORT, searchMessage());
        } catch (error) {
          // A closed socket: what answered so far stands.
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
          order.map(function (id) {
            return found[id];
          })
        );
      }, timeout)
    );
  });
}

module.exports = {
  GROUP: GROUP,
  SEARCH_PORT: SEARCH_PORT,
  CONTROL_PORT: CONTROL_PORT,
  searchMessage: searchMessage,
  parseAnswer: parseAnswer,
  search: search,
};
