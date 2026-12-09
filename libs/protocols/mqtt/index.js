// libs/protocols/mqtt: an MQTT 3.1.1 client for mini programs (TCP, TLS when
// the host offers it, WebSocket, secure WebSocket) with Home Assistant MQTT
// discovery and Tasmota discovery into a libs/entities store. After the MQTT
// 3.1.1 standard, paho-mqtt 2.1.0, HA's components/mqtt (64337aea) and
// HATasmota 0.11.0. The API: README.md.

'use strict';

var client = require('./client.js');
var packet = require('./packet.js');
var topic = require('./topic.js');
var transport = require('./transport.js');
var template = require('./template.js');
var discovery = require('./discovery.js');
var tasmota = require('./tasmota.js');
var light = require('./light.js');
var errors = require('./errors.js');

var SERVICE_TYPE = '_mqtt._tcp';

/**
 * Follows HA MQTT discovery and/or Tasmota discovery with `mqttClient` and
 * hands the calls of `store` to the one that made the entity. Options:
 * `ha` (true, false or Discovery options; default true), `tasmota` (true,
 * false or Tasmota options; default false), `onChange()` (both),
 * `fallback(call)` for entities neither owns (default: rejects
 * `not_found`). Returns `{ ha, tasmota, devices(), skipped(), stop() }`;
 * stop() removes their entities and the store's handler.
 */
function attach(mqttClient, store, options) {
  var settings = options || {};
  function optionsOf(value) {
    var out = {};
    if (value && typeof value === 'object') {
      var keys = Object.keys(value);
      for (var i = 0; i < keys.length; i++) out[keys[i]] = value[keys[i]];
    }
    if (!out.onChange && settings.onChange) out.onChange = settings.onChange;
    return out;
  }
  var ha = settings.ha === false ? null : new discovery.Discovery(mqttClient, store, optionsOf(settings.ha));
  var tas = settings.tasmota ? new tasmota.Tasmota(mqttClient, store, optionsOf(settings.tasmota)) : null;
  var fallback = typeof settings.fallback === 'function' ? settings.fallback : null;
  store.handle(function (call) {
    if (ha && ha.owns(call.entityId)) return ha.call(call);
    if (tas && tas.owns(call.entityId)) return tas.call(call);
    if (fallback) return fallback(call);
    return Promise.reject(errors.MqttError('not_found', 'no MQTT entity ' + call.entityId));
  });
  if (ha) ha.start();
  if (tas) tas.start();
  return {
    ha: ha,
    tasmota: tas,
    devices: function () {
      return (ha ? ha.devices() : []).concat(tas ? tas.devices() : []);
    },
    skipped: function () {
      return ha ? ha.skippedComponents() : [];
    },
    stop: function () {
      if (ha) ha.stop();
      if (tas) tas.stop();
      store.handle(null);
    },
  };
}

module.exports = {
  SERVICE_TYPE: SERVICE_TYPE,
  DEFAULT_PORTS: transport.DEFAULT_PORTS,
  Client: client.Client,
  Message: client.Message,
  connect: client.connect,
  check: transport.check,
  linkHasTls: transport.linkHasTls,
  open: transport.open,
  attach: attach,
  Discovery: discovery.Discovery,
  Tasmota: tasmota.Tasmota,
  packet: packet,
  topic: topic,
  template: template,
  discovery: discovery,
  tasmota: tasmota,
  light: light,
  MqttError: errors.MqttError,
};
