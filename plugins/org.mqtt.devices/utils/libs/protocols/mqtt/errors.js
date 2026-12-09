// Errors of libs/protocols/mqtt: an Error named OihError with a `code`, as
// sdk/oih.js, sdk/link.js and libs/net reject with.

'use strict';

/**
 * Codes: `bad_request` (a wrong argument), `unsupported` (the host cannot do
 * it: no link, no TLS), `unreachable`, `timeout`, `closed`, `protocol` (the
 * broker broke MQTT), `refused` (CONNACK or SUBACK refused; `returnCode`),
 * `offline` (not connected and the queue is full), the codes of libs/net and
 * of the link (`forbidden`, `gateway`, …).
 */
function MqttError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

module.exports = { MqttError: MqttError };
