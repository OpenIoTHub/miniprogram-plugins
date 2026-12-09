// Errors of libs/protocols/yeelight: an Error named OihError with a `code`.

'use strict';

/**
 * Codes: `bad_request`, `timeout` (no answer), `closed` (the connection
 * ended before the answer), `unreachable` (no connection: the lamp is off or
 * its LAN control is disabled), `protocol` (not JSON), `device` (the lamp
 * answered an error; `deviceCode` holds its code), `unsupported`, and the
 * codes of the link and libs/net.
 */
function YeelightError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

module.exports = { YeelightError: YeelightError };
