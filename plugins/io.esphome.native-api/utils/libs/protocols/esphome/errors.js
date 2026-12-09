// Errors of the ESPHome library: an Error named OihError with a `code`, like
// the SDK and libs/net.

'use strict';

/**
 * Codes besides those of libs/net and the link (`unreachable`, `timeout`,
 * `closed`, `forbidden`, …):
 *   bad_request           a wrong argument
 *   protocol              the device broke the native API
 *   requires_encryption   the device wants Noise and no key was given
 *   plaintext             a key was given but the device speaks plaintext
 *   invalid_key           the device refused the encryption key
 *   bad_key               the key is not base64 of 32 bytes
 *   handshake             the Noise handshake failed otherwise
 *   bad_name              the device is not the one expected (another name or MAC)
 *   api_version           the device speaks a major API version this library does not know
 *   no_random             the container has no secure random numbers (Noise needs them)
 *   not_connected         a request without an open connection
 *   unsupported           not available (yet) in this library or on this device
 */
function EspError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

/** Errors after which reconnecting with the same settings cannot help. */
var FATAL = ['requires_encryption', 'plaintext', 'invalid_key', 'bad_key', 'bad_name', 'api_version', 'no_random', 'forbidden', 'unsupported'];

function isFatal(error) {
  return !!(error && FATAL.indexOf(error.code) >= 0);
}

module.exports = { EspError: EspError, isFatal: isFatal };
