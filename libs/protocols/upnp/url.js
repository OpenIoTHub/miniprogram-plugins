// URLs of UPnP descriptions (LOCATION, URLBase, controlURL, …) and where to
// connect for them. A device behind a gateway, or found by the app on the
// phone's own network, is reached through an address the app made (a port
// on 127.0.0.1); the URLs the device hands out name its real address. A
// `reach` function turns one into the other.

'use strict';

function UrlError(message) {
  var error = new Error(message);
  error.name = 'OihError';
  error.code = 'bad_request';
  return error;
}

var ABSOLUTE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(\[[^\]]*\]|[^\/:?#]*)(?::(\d*))?([^#]*)/;

/**
 * `{ scheme, host, port, path }` of an absolute http URL, `path` with its
 * query and at least `/`; an IPv6 host without brackets. null when it is not
 * an absolute http(s) URL.
 */
function parse(url) {
  var match = ABSOLUTE.exec(String(url || '').trim());
  if (!match) return null;
  var scheme = match[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  var host = match[2];
  if (host.charAt(0) === '[') host = host.slice(1, -1);
  if (host === '') return null;
  var port = match[3] ? parseInt(match[3], 10) : scheme === 'https' ? 443 : 80;
  if (!(port >= 1 && port <= 65535)) return null;
  var path = match[4] || '/';
  if (path.charAt(0) !== '/') path = '/' + path;
  return { scheme: scheme, host: host.toLowerCase(), port: port, path: path };
}

function hostText(host) {
  return host.indexOf(':') >= 0 ? '[' + host + ']' : host;
}

/** The URL of `{ scheme, host, port, path }`. */
function format(parts) {
  var scheme = parts.scheme || 'http';
  var standard = (scheme === 'http' && parts.port === 80) || (scheme === 'https' && parts.port === 443);
  return scheme + '://' + hostText(parts.host) + (standard ? '' : ':' + parts.port) + (parts.path || '/');
}

/** `/a/./b/../c` → `/a/c`, keeping the query. */
function normalizePath(path) {
  var query = '';
  var mark = path.indexOf('?');
  if (mark >= 0) {
    query = path.slice(mark);
    path = path.slice(0, mark);
  }
  var out = [];
  var segments = path.split('/');
  for (var i = 0; i < segments.length; i++) {
    var segment = segments[i];
    if (segment === '.') continue;
    if (segment === '..') {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(segment);
  }
  var result = out.join('/');
  if (result.charAt(0) !== '/') result = '/' + result;
  if ((segments[segments.length - 1] === '.' || segments[segments.length - 1] === '..') && result.charAt(result.length - 1) !== '/') {
    result += '/';
  }
  return result + query;
}

/** `relative` against the absolute URL `base`, as a browser would (RFC 3986, enough for UPnP). */
function resolve(base, relative) {
  var target = String(relative === null || relative === undefined ? '' : relative).trim();
  if (parse(target)) return format(parse(target));
  var from = parse(base);
  if (!from) throw UrlError('not an absolute http URL: ' + base);
  if (target.slice(0, 2) === '//') return format(parse(from.scheme + ':' + target) || from);
  if (target === '') return format(from);
  var path;
  if (target.charAt(0) === '/') {
    path = target;
  } else if (target.charAt(0) === '?') {
    var mark = from.path.indexOf('?');
    path = (mark >= 0 ? from.path.slice(0, mark) : from.path) + target;
  } else {
    var basePath = from.path;
    var q = basePath.indexOf('?');
    if (q >= 0) basePath = basePath.slice(0, q);
    path = basePath.slice(0, basePath.lastIndexOf('/') + 1) + target;
  }
  return format({ scheme: from.scheme, host: from.host, port: from.port, path: normalizePath(path) });
}

/** A key for an address: `host:port` in lower case, IPv6 in brackets. */
function key(host, port) {
  return hostText(String(host).toLowerCase()) + ':' + port;
}

/**
 * A `reach(host, port)` function from pairs `[[fromHost, fromPort, toHost,
 * toPort], …]`; addresses not listed come back unchanged. The result is
 * `{ host, port, mapped }`.
 */
function reachMap(pairs) {
  var table = {};
  for (var i = 0; i < (pairs || []).length; i++) {
    var pair = pairs[i];
    if (!pair || !pair[0] || !pair[1] || !pair[2] || !pair[3]) continue;
    var from = key(pair[0], pair[1]);
    if (!table[from]) table[from] = { host: String(pair[2]), port: Number(pair[3]) };
  }
  return function (host, port) {
    var found = table[key(host, port)];
    return found ? { host: found.host, port: found.port, mapped: true } : { host: host, port: port, mapped: false };
  };
}

module.exports = {
  parse: parse,
  format: format,
  resolve: resolve,
  normalizePath: normalizePath,
  key: key,
  reachMap: reachMap,
  hostText: hostText,
};
