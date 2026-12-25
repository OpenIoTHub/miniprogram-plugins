// Errors of libs/net: an Error named OihError with a `code`, as sdk/oih.js
// and sdk/link.js reject with.

'use strict';

/**
 * Codes: `bad_request` (a wrong argument), `unreachable` (the connection
 * failed), `timeout`, `closed` (the peer closed in the middle), `protocol`
 * (the peer broke HTTP or WebSocket), `too_large`, `unsupported`, the codes
 * of the link (`forbidden`, `gateway`, …) and `http_<status>` from json().
 */
function NetError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

module.exports = { NetError: NetError };
