// HTTPS requests to a vendor's cloud: over the link's tcp channel with TLS
// made and verified by the app (OIH-TLS: verify), or the container's
// wx.request on an app without link-tls. Errors are libs/net's (OihError
// with a code).

'use strict';

var bytes = require('../bytes/bytes.js');
var net = require('../net/index.js');
var CloudError = require('../net/errors.js').NetError;

var DEFAULT_TIMEOUT = 15000;
var URL_PATTERN = /^https:\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?([\/?][^#\s]*)?(?:#\S*)?$/;

/** { host, port, path } of an https address; path keeps its query. */
function parseUrl(url) {
  var match = typeof url === 'string' ? URL_PATTERN.exec(url) : null;
  if (!match) {
    throw CloudError('bad_request', 'a cloud address is https://host[:port]/path, not ' + String(url).slice(0, 80));
  }
  var port = match[2] ? Number(match[2]) : 443;
  if (port < 1 || port > 65535) throw CloudError('bad_request', 'a port is an integer from 1 to 65535');
  var path = match[3] || '/';
  if (path.charAt(0) === '?') path = '/' + path;
  return { host: match[1].replace(/^\[|\]$/g, ''), port: port, path: path };
}

/** Whether requests go over the link: the app has the tcp channel and makes TLS. */
function linkUsable(link) {
  return !!(
    link &&
    link.available &&
    typeof link.tcp === 'function' &&
    (typeof link.has !== 'function' || link.has('tcp')) &&
    typeof link.supports === 'function' &&
    link.supports('tls') === true
  );
}

function wxRequest() {
  return typeof wx !== 'undefined' && wx !== null && typeof wx.request === 'function' ? wx.request : null;
}

/** An answer: `status`, `ok`, `headers` (lower-case names), `body` (Uint8Array). */
function Answer(status, headers, body) {
  this.status = status;
  this.ok = status >= 200 && status < 300;
  this.headers = headers;
  this.body = body;
}

Answer.prototype.text = function () {
  return bytes.decodeText(this.body);
};

/** The body as JSON; null when empty. Throws `protocol` when it is not JSON. */
Answer.prototype.json = function () {
  var text = this.text();
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw CloudError('protocol', 'the answer is not JSON: ' + error.message, { status: this.status });
  }
};

function lowerHeaders(source) {
  var out = {};
  var names = Object.keys(source || {});
  for (var i = 0; i < names.length; i++) {
    var value = source[names[i]];
    out[names[i].toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

function bodyBytes(data) {
  if (data === undefined || data === null) return new Uint8Array(0);
  if (typeof data === 'string' || ArrayBuffer.isView(data) || Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
    return bytes.of(data);
  }
  return bytes.fromText(JSON.stringify(data));
}

/**
 * A client for one vendor. `link` is the object of sdk/link.js or null.
 * `options`: `timeout` (ms, default 15000), `headers` (sent with every
 * request), `transport` (function(request) → Promise<{ status, headers,
 * body }>, replaces the link and wx.request; for tests).
 */
function Client(link, options) {
  var settings = options || {};
  this.link = link || null;
  this.timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  this.headers = settings.headers || {};
  this.transport = typeof settings.transport === 'function' ? settings.transport : null;
  this.net = null;
}

/** How requests go: `link`, `wx`, `custom`, or null when there is no way. */
Client.prototype.route = function () {
  if (this.transport) return 'custom';
  if (linkUsable(this.link)) return 'link';
  return wxRequest() ? 'wx' : null;
};

Client.prototype.prepare = function (options) {
  var settings = options || {};
  var target = parseUrl(settings.url);
  var method = String(settings.method || 'GET').toUpperCase();
  var query = net.encodeQuery(settings.query);
  var path = query ? target.path + (target.path.indexOf('?') >= 0 ? '&' : '?') + query : target.path;
  var headers = {};
  var seen = {};
  var lists = [settings.headers || {}, this.headers];
  for (var l = 0; l < lists.length; l++) {
    var names = Object.keys(lists[l]);
    for (var n = 0; n < names.length; n++) {
      var lower = names[n].toLowerCase();
      var value = lists[l][names[n]];
      if (seen[lower] || value === undefined || value === null) continue;
      seen[lower] = true;
      headers[names[n]] = String(value);
    }
  }
  var body = null;
  var type = null;
  if (settings.json !== undefined) {
    body = bytes.fromText(JSON.stringify(settings.json));
    type = 'application/json';
  } else if (settings.form !== undefined) {
    body = bytes.fromText(net.encodeQuery(settings.form));
    type = 'application/x-www-form-urlencoded';
  } else if (settings.body !== undefined && settings.body !== null) {
    body = bodyBytes(settings.body);
  }
  if (type && !seen['content-type']) headers['Content-Type'] = type;
  if (!seen.accept) headers.Accept = 'application/json';
  return {
    method: method,
    url: 'https://' + (target.host.indexOf(':') >= 0 ? '[' + target.host + ']' : target.host) + (target.port === 443 ? '' : ':' + target.port) + path,
    host: target.host,
    port: target.port,
    path: path,
    headers: headers,
    body: body,
    timeout: settings.timeout > 0 ? settings.timeout : this.timeout,
  };
};

Client.prototype.overLink = function (request) {
  if (!this.net) this.net = new net.Client(this.link, { route: 'link', timeout: this.timeout });
  return this.net
    .request({
      host: request.host,
      port: request.port,
      method: request.method,
      path: request.path,
      headers: request.headers,
      body: request.body,
      timeout: request.timeout,
      tls: 'verify',
    })
    .then(function (response) {
      return new Answer(response.status, response.headers, response.body);
    });
};

Client.prototype.overWx = function (request) {
  var send = wxRequest();
  return new Promise(function (resolve, reject) {
    var data;
    if (request.body) {
      var text = bytes.toText(request.body);
      data = text === null ? bytes.toArrayBuffer(request.body) : text;
    }
    send({
      url: request.url,
      method: request.method,
      header: request.headers,
      data: data,
      timeout: request.timeout,
      dataType: 'text',
      responseType: 'text',
      success: function (result) {
        resolve(new Answer(Number(result.statusCode), lowerHeaders(result.header), bodyBytes(result.data)));
      },
      fail: function (result) {
        var message = (result && result.errMsg) || 'the request failed';
        reject(CloudError(/time ?out/i.test(message) ? 'timeout' : 'unreachable', message));
      },
    });
  });
};

/**
 * Sends one request. `options`: `url` (https), `method` (default GET),
 * `query` (object), `headers`, one of `json` (sent as JSON), `form` (sent
 * urlencoded) or `body` (string or bytes), `timeout`. Accept is
 * application/json unless given. Resolves with an Answer for every status;
 * rejects when there is no answer.
 */
Client.prototype.request = function (options) {
  var request;
  try {
    request = this.prepare(options);
  } catch (error) {
    return Promise.reject(error);
  }
  var route = this.route();
  if (route === 'custom') {
    return Promise.resolve(this.transport(request)).then(function (result) {
      return new Answer(Number(result.status), lowerHeaders(result.headers), bodyBytes(result.body));
    });
  }
  if (route === 'link') return this.overLink(request);
  if (route === 'wx') return this.overWx(request);
  return Promise.reject(CloudError('unsupported', 'this app cannot reach the internet from a mini program; update the OpenIoTHub app'));
};

/**
 * Like request, resolving with the body as JSON (null when empty). A status
 * outside 2xx rejects with the code `http_<status>`; the error carries
 * `status` and `body` (the JSON answer, or its text).
 */
Client.prototype.json = function (options) {
  return this.request(options).then(jsonOf);
};

function jsonOf(answer) {
  if (answer.ok) return answer.json();
  var body;
  try {
    body = answer.json();
  } catch (error) {
    body = answer.text();
  }
  throw CloudError('http_' + answer.status, 'the cloud answered ' + answer.status + describe(body), {
    status: answer.status,
    body: body,
  });
}

function describe(body) {
  if (body && typeof body === 'object') {
    var detail = body.message || body.msg || body.error_description || body.error;
    if (typeof detail === 'string' && detail !== '') return ': ' + detail.slice(0, 200);
    return '';
  }
  return typeof body === 'string' && body.trim() !== '' ? ': ' + body.trim().slice(0, 200) : '';
}

/** Closes the connections kept for the next request. */
Client.prototype.close = function () {
  if (this.net) this.net.close();
};

module.exports = {
  Client: Client,
  Answer: Answer,
  parseUrl: parseUrl,
  linkUsable: linkUsable,
  jsonOf: jsonOf,
};
