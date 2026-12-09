// UPnP control (UDA 2.0, 3): SOAP 1.1 envelopes for an action and its
// answer or fault. Only the encoding; sending is in device.js.

'use strict';

var xml = require('./xml.js');

var ENVELOPE_NS = 'http://schemas.xmlsoap.org/soap/envelope/';
var ENCODING = 'http://schemas.xmlsoap.org/soap/encoding/';

function UpnpError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) {
    var keys = Object.keys(extra);
    for (var i = 0; i < keys.length; i++) error[keys[i]] = extra[keys[i]];
  }
  return error;
}

function text(value) {
  if (value === true) return '1';
  if (value === false) return '0';
  if (value === null || value === undefined) return '';
  return String(value);
}

/**
 * The body of an action request. `args` is an object of in-arguments;
 * `order`, when given (the SCPD's in-arguments), fixes the order they are
 * written in and adds the missing ones as empty, as devices expect every
 * argument in that order. Booleans become `1` and `0`.
 */
function request(serviceType, action, args, order) {
  var values = args || {};
  var names = order && order.length ? order : Object.keys(values);
  var body = '';
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    body += '<' + name + '>' + xml.escape(text(values[name])) + '</' + name + '>';
  }
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="' + ENVELOPE_NS + '" s:encodingStyle="' + ENCODING + '">' +
    '<s:Body><u:' + action + ' xmlns:u="' + xml.escape(serviceType) + '">' + body + '</u:' + action + '>' +
    '</s:Body></s:Envelope>'
  );
}

/** The value of the SOAPACTION header: `"<service type>#<action>"`, quotes included. */
function soapAction(serviceType, action) {
  return '"' + serviceType + '#' + action + '"';
}

function bodyOf(root) {
  if (!root || root.local !== 'Envelope') throw UpnpError('protocol', 'the answer is not a SOAP envelope');
  var body = root.child('Body');
  if (!body) throw UpnpError('protocol', 'the SOAP envelope has no body');
  return body;
}

/**
 * The UPnP error in a fault: `{ code, description }` (`code` a number, or
 * null when the fault has no UPnPError), or null when the document is not a
 * fault.
 */
function parseFault(textOrRoot) {
  var root;
  try {
    root = typeof textOrRoot === 'string' ? xml.parse(textOrRoot) : textOrRoot;
  } catch (error) {
    return null;
  }
  var body;
  try {
    body = bodyOf(root);
  } catch (error) {
    return null;
  }
  var fault = body.child('Fault');
  if (!fault) return null;
  var found = fault.find('UPnPError')[0];
  var code = found ? parseInt(found.value('errorCode'), 10) : NaN;
  return {
    code: isNaN(code) ? null : code,
    description: found ? found.value('errorDescription') : fault.value('faultstring'),
  };
}

/**
 * The out-arguments of an answer as an object of strings. Throws an OihError:
 * `upnp_<code>` for a fault with a UPnP error (with `upnpCode` and
 * `description`), `soap_fault` for another fault, `protocol` when the answer
 * is not the action's.
 */
function response(textValue, action) {
  var root = typeof textValue === 'string' ? xml.parse(textValue) : textValue;
  var body = bodyOf(root);
  var fault = parseFault(root);
  if (fault) {
    var message = (action ? action + ': ' : '') + (fault.description || 'UPnP error') + (fault.code !== null ? ' (' + fault.code + ')' : '');
    throw UpnpError(fault.code !== null ? 'upnp_' + fault.code : 'soap_fault', message, {
      upnpCode: fault.code,
      description: fault.description,
    });
  }
  var answer = body.children[0];
  if (!answer) throw UpnpError('protocol', 'the SOAP body is empty');
  if (action && answer.local !== action + 'Response') {
    throw UpnpError('protocol', 'expected ' + action + 'Response, got ' + answer.local);
  }
  var out = {};
  for (var i = 0; i < answer.children.length; i++) out[answer.children[i].local] = answer.children[i].text;
  return out;
}

/** Common UPnP error codes (UDA 2.0, 3.2.2; AVTransport and RenderingControl). */
var ERRORS = {
  401: 'Invalid Action',
  402: 'Invalid Args',
  501: 'Action Failed',
  600: 'Argument Value Invalid',
  601: 'Argument Value Out of Range',
  602: 'Optional Action Not Implemented',
  606: 'Action not authorized',
  701: 'Transition not available',
  702: 'No contents',
  704: 'Format not supported for playback',
  710: 'Seek mode not supported',
  711: 'Illegal seek target',
  712: 'Play mode not supported',
  714: 'Illegal MIME-type',
  716: 'Resource not found',
  718: 'Invalid InstanceID',
};

module.exports = {
  request: request,
  response: response,
  parseFault: parseFault,
  soapAction: soapAction,
  UpnpError: UpnpError,
  ERRORS: ERRORS,
};
