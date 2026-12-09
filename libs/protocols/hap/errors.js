// Errors of libs/protocols/hap: an Error named OihError with a `code`, like
// the SDK's and the other libraries'.

'use strict';

function HapError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra && typeof extra === 'object') {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

module.exports = { HapError: HapError };
