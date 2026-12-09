// Errors of libs/protocols/miio: an Error named OihError with a `code`, as
// sdk/oih.js and the other libraries reject with.

'use strict';

/**
 * Codes: `bad_request` (a wrong argument), `bad_token` (a token is 32 hex
 * digits), `timeout` (no answer: the device is off, or the token is wrong),
 * `checksum` (an answer that does not match the token), `protocol` (not a
 * miIO packet, or not JSON), `device` (the device answered with an error;
 * `deviceCode` holds its code), `unsupported`, `closed`, and the codes of the
 * link (`forbidden`, `gateway`, …).
 */
function MiioError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

module.exports = { MiioError: MiioError };
