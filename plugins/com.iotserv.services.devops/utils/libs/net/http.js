// An HTTP/1.1 client over libs/net connections (RFC 9112): Content-Length,
// chunked and read-until-close bodies, keep-alive with a small pool per host,
// Basic and Digest authentication, JSON helpers. No TLS and no compression:
// it does not ask for gzip, and a body the server compresses anyway is
// returned as it came.

'use strict';

var bytes = require('../bytes/bytes.js');
var NetError = require('./errors.js').NetError;
var transport = require('./transport.js');
var auth = require('./auth.js');

var DEFAULT_TIMEOUT = 10000;
var DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
var DEFAULT_MAX_SOCKETS = 2;
var DEFAULT_IDLE_TIMEOUT = 4000;
var MAX_HEAD = 64 * 1024;
var MAX_LINE = 8 * 1024;
var MAX_AUTH_ROUNDS = 2;
var TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
var HOP_HEADERS = ['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade'];
// Requests sent again on a new connection when a kept one turns out closed.
var IDEMPOTENT = /^(GET|HEAD|OPTIONS|DELETE)$/;

/** `{ a: 1, b: [2, 3] }` → `a=1&b=2&b=3`; null and undefined are left out. */
function encodeQuery(query) {
  if (!query) return '';
  var parts = [];
  var keys = Object.keys(query);
  for (var i = 0; i < keys.length; i++) {
    var values = Array.isArray(query[keys[i]]) ? query[keys[i]] : [query[keys[i]]];
    for (var j = 0; j < values.length; j++) {
      if (values[j] === null || values[j] === undefined) continue;
      parts.push(encodeURIComponent(keys[i]) + '=' + encodeURIComponent(String(values[j])));
    }
  }
  return parts.join('&');
}

function hostHeader(host, port, secure) {
  var name = host.indexOf(':') >= 0 && host.charAt(0) !== '[' ? '[' + host + ']' : host;
  if ((secure && port === 443) || (!secure && port === 80)) return name;
  return name + ':' + port;
}

function tlsServerName(host, tls) {
  return tls && typeof tls === 'object' && typeof tls.serverName === 'string' && tls.serverName !== ''
    ? tls.serverName
    : host;
}

/** Distinguishes TLS options in the keep-alive pool key so insecure/verify/SNI/mTLS never mix. */
function tlsPoolKey(tls) {
  if (!transport.hasTlsOption(tls)) return '';
  if (tls === true) return '|tls:verify';
  if (typeof tls === 'string') return '|tls:' + tls.toLowerCase();
  if (typeof tls !== 'object') return '|tls';
  var mode = tls.mode === undefined ? 'verify' : String(tls.mode).toLowerCase();
  var sni = typeof tls.serverName === 'string' ? tls.serverName : '';
  var alpn = Array.isArray(tls.alpn) ? tls.alpn.join(',') : '';
  var cert = tls.cert ? bytes.toHex(require('./hash.js').sha256(bytes.of(tls.cert))).slice(0, 16) : '';
  return '|tls:' + mode + ':' + sni + ':' + alpn + ':' + cert;
}

// ------------------------------------------------------------- the answer

/** An HTTP response: `status`, `statusText`, `httpVersion`, `headers` (lower-case names), `rawHeaders`, `body` (Uint8Array). */
function Response(head, body) {
  this.status = head.status;
  this.statusText = head.reason;
  this.httpVersion = head.version;
  this.headers = head.headers;
  this.rawHeaders = head.raw;
  this.body = body;
  this.ok = head.status >= 200 && head.status < 300;
}

/** The body as text (UTF-8). */
Response.prototype.text = function () {
  return bytes.decodeText(this.body);
};

/** The body as JSON; null for an empty body. Throws `protocol` when it is not JSON. */
Response.prototype.json = function () {
  var text = this.text();
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw NetError('protocol', 'the answer is not JSON: ' + error.message, { status: this.status });
  }
};

/** Every value of a header, in order (`set-cookie`, `www-authenticate`). */
Response.prototype.headerValues = function (name) {
  var wanted = String(name).toLowerCase();
  var out = [];
  for (var i = 0; i < this.rawHeaders.length; i++) {
    if (this.rawHeaders[i][0].toLowerCase() === wanted) out.push(this.rawHeaders[i][1]);
  }
  return out;
};

function protocolError(message) {
  return NetError('protocol', message);
}

/** Index just past the blank line that ends a head (CRLF CRLF, or LF LF), or -1. */
function headEnd(buffer) {
  for (var i = 1; i < buffer.length; i++) {
    if (buffer[i] !== 10) continue;
    if (buffer[i - 1] === 10) return i + 1;
    if (buffer[i - 1] === 13 && i >= 3 && buffer[i - 2] === 10 && buffer[i - 3] === 13) return i + 1;
  }
  return -1;
}

function parseHead(text) {
  var lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  var match = /^HTTP\/(\d)\.(\d) (\d{3})(?: (.*))?$/.exec(lines[0]);
  if (!match) throw protocolError('not an HTTP response: ' + lines[0].slice(0, 80));
  var raw = [];
  for (var i = 1; i < lines.length; i++) {
    var line = lines[i];
    if (line === '') continue;
    if ((line.charAt(0) === ' ' || line.charAt(0) === '\t') && raw.length > 0) {
      raw[raw.length - 1][1] += ' ' + line.trim();
      continue;
    }
    var colon = line.indexOf(':');
    if (colon <= 0) throw protocolError('a header line without a name: ' + line.slice(0, 80));
    raw.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  var headers = {};
  for (var j = 0; j < raw.length; j++) {
    var name = raw[j][0].toLowerCase();
    headers[name] = headers[name] === undefined ? raw[j][1] : headers[name] + ', ' + raw[j][1];
  }
  return {
    version: match[1] + '.' + match[2],
    status: Number(match[3]),
    reason: match[4] || '',
    headers: headers,
    raw: raw,
  };
}

function tokens(value) {
  return String(value || '')
    .toLowerCase()
    .split(',')
    .map(function (item) {
      return item.trim();
    })
    .filter(function (item) {
      return item !== '';
    });
}

/** How the body of `head` ends: `none`, `length`, `chunked` or `close` (RFC 9112 6.3). */
function bodyMode(method, head) {
  if (method === 'HEAD' || head.status === 204 || head.status === 304 || head.status < 200) {
    return { mode: 'none' };
  }
  var coding = tokens(head.headers['transfer-encoding']);
  if (coding.length > 0) return { mode: coding[coding.length - 1] === 'chunked' ? 'chunked' : 'close' };
  if (head.headers['content-length'] !== undefined) {
    var values = tokens(head.headers['content-length']);
    for (var i = 0; i < values.length; i++) {
      if (!/^\d{1,15}$/.test(values[i]) || values[i] !== values[0]) {
        throw protocolError('a wrong Content-Length: ' + head.headers['content-length']);
      }
    }
    return { mode: 'length', length: Number(values[0]) };
  }
  return { mode: 'close' };
}

/**
 * Reads one response from the bytes of a connection. push() returns true
 * once the response is complete; end() is for the close of the connection
 * and returns true when that completes it.
 */
function ResponseParser(method, maxBytes) {
  this.method = method;
  this.maxBytes = maxBytes;
  this.buffer = new Uint8Array(0);
  this.state = 'head';
  this.head = null;
  this.mode = null;
  this.remaining = 0;
  this.parts = [];
  this.received = 0;
  this.started = false;
}

ResponseParser.prototype.push = function (chunk) {
  if (this.state === 'done') {
    if (chunk.length > 0) this.leftover = true;
    return true;
  }
  if (chunk.length > 0) this.started = true;
  this.buffer = this.buffer.length === 0 ? chunk : bytes.concat(this.buffer, chunk);
  return this.run();
};

ResponseParser.prototype.body = function (part) {
  if (part.length === 0) return;
  this.received += part.length;
  if (this.received > this.maxBytes) {
    throw NetError('too_large', 'the answer is larger than ' + this.maxBytes + ' bytes');
  }
  this.parts.push(part);
};

/** The next line of the buffer without its line end, or null. */
ResponseParser.prototype.line = function () {
  var index = bytes.indexOf(this.buffer, [10]);
  if (index < 0) {
    if (this.buffer.length > MAX_LINE) throw protocolError('a chunk line longer than ' + MAX_LINE + ' bytes');
    return null;
  }
  var end = index > 0 && this.buffer[index - 1] === 13 ? index - 1 : index;
  var text = bytes.decodeText(this.buffer.subarray(0, end));
  this.buffer = this.buffer.subarray(index + 1);
  return text;
};

ResponseParser.prototype.run = function () {
  for (;;) {
    var line;
    var take;
    switch (this.state) {
      case 'head': {
        var end = headEnd(this.buffer);
        if (end < 0) {
          if (this.buffer.length > MAX_HEAD) throw protocolError('a response head larger than ' + MAX_HEAD + ' bytes');
          return false;
        }
        var head = parseHead(bytes.decodeText(this.buffer.subarray(0, end)));
        this.buffer = this.buffer.subarray(end);
        if (head.status >= 100 && head.status < 200 && head.status !== 101) continue;
        this.head = head;
        var mode = bodyMode(this.method, head);
        this.mode = mode.mode;
        if (mode.mode === 'none' || (mode.mode === 'length' && mode.length === 0)) {
          this.state = 'done';
        } else if (mode.mode === 'length') {
          this.remaining = mode.length;
          this.state = 'length';
        } else if (mode.mode === 'chunked') {
          this.state = 'size';
        } else {
          this.state = 'close';
        }
        continue;
      }
      case 'length':
      case 'data':
        take = Math.min(this.remaining, this.buffer.length);
        this.body(this.buffer.subarray(0, take));
        this.buffer = this.buffer.subarray(take);
        this.remaining -= take;
        if (this.remaining > 0) return false;
        this.state = this.state === 'length' ? 'done' : 'data-end';
        continue;
      case 'close':
        this.body(this.buffer);
        this.buffer = new Uint8Array(0);
        return false;
      case 'size': {
        line = this.line();
        if (line === null) return false;
        var size = line.split(';')[0].trim();
        if (!/^[0-9a-fA-F]{1,8}$/.test(size)) throw protocolError('a wrong chunk size: ' + line.slice(0, 40));
        this.remaining = parseInt(size, 16);
        this.state = this.remaining === 0 ? 'trailer' : 'data';
        continue;
      }
      case 'data-end':
        line = this.line();
        if (line === null) return false;
        if (line !== '') throw protocolError('a chunk is longer than its size');
        this.state = 'size';
        continue;
      case 'trailer':
        line = this.line();
        if (line === null) return false;
        if (line === '') this.state = 'done';
        continue;
      case 'done':
        if (this.buffer.length > 0) this.leftover = true;
        return true;
      default:
        throw protocolError('parser state ' + this.state);
    }
  }
};

/** The connection closed: true when that ends a read-until-close body; throws when the answer is cut. */
ResponseParser.prototype.end = function () {
  if (this.state === 'done') return true;
  if (this.state === 'close') {
    this.state = 'done';
    return true;
  }
  if (!this.started) throw NetError('closed', 'the connection closed without an answer');
  throw NetError('closed', 'the connection closed in the middle of the answer');
};

ResponseParser.prototype.response = function () {
  return new Response(this.head, bytes.concat(this.parts));
};

/** Whether the connection can carry the next request after this response. */
ResponseParser.prototype.reusable = function () {
  if (this.mode === 'close' || this.leftover || !this.head || this.head.status === 101) return false;
  var connection = tokens(this.head.headers.connection);
  if (connection.indexOf('close') >= 0) return false;
  if (this.head.version === '1.0') return connection.indexOf('keep-alive') >= 0;
  return true;
};

// ------------------------------------------------------------- the client

/**
 * An HTTP client. `link` is the object of sdk/link.js or null (then every
 * connection is the container's own). `options`: `route` (auto, link or
 * direct), `timeout` (ms per request, default 10000), `keepAlive` (default
 * true), `maxSockets` per host (default 2), `idleTimeout` (ms a kept
 * connection waits, default 4000), `maxBytes` (largest body, default 16 MiB),
 * `headers` (sent with every request), `auth` ({ username, password }).
 * A request's `tls` is the same value as `link.tcp`'s: the app makes the TLS
 * connection and the request is plaintext on it. The default port is then 443.
 */
function Client(link, options) {
  var settings = options || {};
  this.link = link || null;
  this.route = settings.route || 'auto';
  this.timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  this.keepAlive = settings.keepAlive !== false;
  this.maxSockets = settings.maxSockets > 0 ? settings.maxSockets : DEFAULT_MAX_SOCKETS;
  this.idleTimeout = settings.idleTimeout > 0 ? settings.idleTimeout : DEFAULT_IDLE_TIMEOUT;
  this.maxBytes = settings.maxBytes > 0 ? settings.maxBytes : DEFAULT_MAX_BYTES;
  this.headers = settings.headers || {};
  this.auth = settings.auth || null;
  this.pools = {};
  this.challenges = {};
  this.closed = false;
}

Client.prototype.pool = function (key) {
  if (!this.pools[key]) this.pools[key] = { idle: [], busy: 0, waiting: [] };
  return this.pools[key];
};

/** Takes a kept connection or opens one; waits while maxSockets are busy. */
Client.prototype.acquire = function (target, job, fresh) {
  var self = this;
  var pool = this.pool(target.key);
  return new Promise(function (resolve, reject) {
    function attempt() {
      if (job.cancelled) return;
      if (!fresh) {
        while (pool.idle.length > 0) {
          var entry = pool.idle.pop();
          entry.dispose();
          if (entry.connection.state === 'open') {
            pool.busy += 1;
            resolve({ connection: entry.connection, reused: true });
            return;
          }
        }
      }
      if (pool.busy >= self.maxSockets) {
        pool.waiting.push(attempt);
        return;
      }
      pool.busy += 1;
      var connection = transport.connect(self.link, target.host, target.port, {
        route: target.route,
        timeout: target.timeout,
        tls: target.tls,
      });
      resolve({ connection: connection, reused: false });
    }
    try {
      attempt();
    } catch (error) {
      reject(error);
    }
  });
};

/** Gives a connection back: kept for the next request when `reusable`, closed otherwise. */
Client.prototype.release = function (target, connection, reusable) {
  var pool = this.pool(target.key);
  pool.busy -= 1;
  if (reusable && this.keepAlive && !this.closed && connection.state === 'open') {
    var entry = { connection: connection };
    var remove = function () {
      var index = pool.idle.indexOf(entry);
      if (index >= 0) pool.idle.splice(index, 1);
      entry.dispose();
    };
    // Anything the server sends to an idle connection, and its close, end it.
    var offData = connection.on('data', function () {
      remove();
      connection.close();
    });
    var offClose = connection.on('close', remove);
    var timer = setTimeout(function () {
      remove();
      connection.close();
    }, this.idleTimeout);
    entry.dispose = function () {
      offData();
      offClose();
      clearTimeout(timer);
    };
    pool.idle.push(entry);
  } else {
    connection.close();
  }
  this.next(pool);
};

/** Lets the first waiting request that is still wanted go ahead. */
Client.prototype.next = function (pool) {
  var rounds = pool.waiting.length;
  while (rounds > 0 && pool.waiting.length > 0 && (pool.busy < this.maxSockets || pool.idle.length > 0)) {
    rounds -= 1;
    var before = pool.busy;
    pool.waiting.shift()();
    if (pool.busy !== before) return;
  }
};

/** Validates a request and gathers what sending it needs. */
Client.prototype.prepare = function (options) {
  var settings = options || {};
  var host = settings.host;
  var secure = transport.hasTlsOption(settings.tls);
  var port = settings.port === undefined ? (secure ? 443 : 80) : settings.port;
  if (typeof host !== 'string' || host === '' || /[\s\/]/.test(host)) {
    throw NetError('bad_request', 'host is a name or an address');
  }
  if (typeof port !== 'number' || port % 1 !== 0 || port < 1 || port > 65535) {
    throw NetError('bad_request', 'a port is an integer from 1 to 65535');
  }
  var method = String(settings.method || 'GET').toUpperCase();
  if (!TOKEN.test(method)) throw NetError('bad_request', 'not an HTTP method: ' + method);
  var path = settings.path === undefined ? '/' : String(settings.path);
  if (path !== '*' && path.charAt(0) !== '/') path = '/' + path;
  var query = encodeQuery(settings.query);
  if (query) path += (path.indexOf('?') >= 0 ? '&' : '?') + query;
  if (/[\s\u0000-\u001f\u007f]/.test(path)) throw NetError('bad_request', 'the path has spaces or control characters');

  var headers = [];
  var seen = {};
  var lists = [settings.headers || {}, this.headers];
  for (var l = 0; l < lists.length; l++) {
    var names = Object.keys(lists[l]);
    for (var n = 0; n < names.length; n++) {
      var name = names[n];
      var lower = name.toLowerCase();
      var value = lists[l][name];
      if (seen[lower] || value === undefined || value === null) continue;
      if (!TOKEN.test(name)) throw NetError('bad_request', 'not a header name: ' + name);
      if (/[\r\n\u0000]/.test(String(value))) throw NetError('bad_request', 'a header value has a line break: ' + name);
      seen[lower] = true;
      if (HOP_HEADERS.indexOf(lower) >= 0 && lower !== 'host') continue;
      headers.push([name, String(value)]);
    }
  }

  var body = null;
  var type = null;
  if (settings.json !== undefined) {
    body = bytes.fromText(JSON.stringify(settings.json));
    type = 'application/json';
  } else if (settings.form !== undefined) {
    body = bytes.fromText(encodeQuery(settings.form));
    type = 'application/x-www-form-urlencoded';
  } else if (settings.body !== undefined && settings.body !== null) {
    var raw = settings.body;
    var binary =
      typeof raw === 'string' ||
      Array.isArray(raw) ||
      ArrayBuffer.isView(raw) ||
      Object.prototype.toString.call(raw) === '[object ArrayBuffer]';
    if (binary) {
      body = bytes.of(raw);
    } else {
      body = bytes.fromText(JSON.stringify(raw));
      type = 'application/json';
    }
  }
  if (type && !seen['content-type']) headers.push(['Content-Type', type]);

  var credentials = settings.auth === undefined ? this.auth : settings.auth;
  if (credentials && (typeof credentials.username !== 'string' || typeof credentials.password !== 'string')) {
    throw NetError('bad_request', 'auth is { username, password }');
  }
  var route = settings.route || this.route;
  return {
    host: host,
    port: port,
    method: method,
    path: path,
    headers: headers,
    hasHost: !!seen.host,
    body: body,
    credentials: credentials || null,
    preemptive: !!(credentials && credentials.basic),
    keepAlive: settings.keepAlive === undefined ? this.keepAlive : settings.keepAlive !== false,
    timeout: settings.timeout > 0 ? settings.timeout : this.timeout,
    maxBytes: settings.maxBytes > 0 ? settings.maxBytes : this.maxBytes,
    tls: secure ? settings.tls : undefined,
    target: {
      key: route + '|' + host + '|' + port + tlsPoolKey(settings.tls),
      host: host,
      port: port,
      route: route,
      tls: secure ? settings.tls : undefined,
      timeout: settings.timeout > 0 ? settings.timeout : this.timeout,
    },
  };
};

function serialize(request, authorization) {
  var secure = transport.hasTlsOption(request.tls);
  var lines = [request.method + ' ' + request.path + ' HTTP/1.1'];
  if (!request.hasHost) lines.push('Host: ' + hostHeader(secure ? tlsServerName(request.host, request.tls) : request.host, request.port, secure));
  for (var i = 0; i < request.headers.length; i++) {
    lines.push(request.headers[i][0] + ': ' + request.headers[i][1]);
  }
  if (authorization) lines.push('Authorization: ' + authorization);
  lines.push('Connection: ' + (request.keepAlive ? 'keep-alive' : 'close'));
  var length = request.body ? request.body.length : 0;
  if (length > 0 || /^(POST|PUT|PATCH)$/.test(request.method)) lines.push('Content-Length: ' + length);
  var head = bytes.fromText(lines.join('\r\n') + '\r\n\r\n');
  return request.body && request.body.length > 0 ? bytes.concat(head, request.body) : head;
}

/** Sends a prepared request once and resolves with the Response. */
Client.prototype.exchange = function (request, authorization) {
  var self = this;
  var target = request.target;
  return new Promise(function (resolve, reject) {
    var job = { cancelled: false };
    var done = false;
    var lease = null;
    var timer = setTimeout(function () {
      fail(NetError('timeout', request.method + ' ' + request.path + ' got no answer within ' + request.timeout + ' ms'));
    }, request.timeout);

    function drop(reusable) {
      if (!lease) return;
      var current = lease;
      lease = null;
      current.dispose();
      self.release(target, current.connection, reusable);
    }

    function fail(error) {
      if (done) return;
      done = true;
      job.cancelled = true;
      clearTimeout(timer);
      drop(false);
      reject(error);
    }

    function succeed(parser) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      var response = parser.response();
      drop(request.keepAlive && parser.reusable());
      resolve(response);
    }

    function run(fresh) {
      self.acquire(target, job, fresh).then(function (acquired) {
        if (done) {
          self.release(target, acquired.connection, acquired.reused && acquired.connection.state === 'open');
          return;
        }
        var connection = acquired.connection;
        var parser = new ResponseParser(request.method, request.maxBytes);
        var offs = [];
        lease = {
          connection: connection,
          dispose: function () {
            for (var i = 0; i < offs.length; i++) offs[i]();
          },
        };
        offs.push(
          connection.on('data', function (chunk) {
            try {
              if (parser.push(chunk)) succeed(parser);
            } catch (error) {
              fail(error);
            }
          })
        );
        offs.push(
          connection.on('close', function (info) {
            if (done) return;
            if (!parser.started && acquired.reused) {
              // A kept connection the server had closed: try once more on a new
              // one, unless the server may have carried the request out already.
              if (!IDEMPOTENT.test(request.method)) {
                fail(NetError('closed', 'the connection closed before ' + request.method + ' ' + request.path + ' was answered; it is not sent again'));
                return;
              }
              drop(false);
              run(true);
              return;
            }
            if (!parser.started && info.error) {
              fail(info.error);
              return;
            }
            try {
              if (parser.end()) succeed(parser);
            } catch (error) {
              fail(error);
            }
          })
        );
        try {
          connection.write(serialize(request, authorization));
        } catch (error) {
          fail(error);
        }
      }, fail);
    }

    run(false);
  });
};

/** Sends a request, answering authentication challenges with the credentials. */
Client.prototype.send = function (request, round) {
  var self = this;
  var key = request.target.key;
  var state = request.credentials ? this.challenges[key] : null;
  if (state && !state.serves(request.credentials)) state = null;
  var authorization = null;
  if (state) authorization = state.authorize(request.method, request.path, request.body);
  else if (request.preemptive) authorization = auth.basicHeader(request.credentials);
  return this.exchange(request, authorization).then(function (response) {
    if (response.status !== 401 || !request.credentials || round >= MAX_AUTH_ROUNDS) return response;
    var next = auth.choose(auth.parseChallenges(response.headerValues('www-authenticate')), request.credentials);
    if (!next) return response;
    var retried = authorization !== null;
    if (retried && next.scheme === 'basic') return response;
    if (retried && state && next.scheme === 'digest' && next.nonce === state.nonce && !next.stale) return response;
    self.challenges[key] = next;
    return self.send(request, round + 1);
  });
};

/**
 * Sends one request. `options`: `host`, `port` (default 80), `method`
 * (default GET), `path` (default /), `query` (object), `headers` (object),
 * one of `body` (string, bytes or a JSON value), `json` (any value, sent as
 * JSON) or `form` (object, sent urlencoded), `auth` ({ username, password,
 * basic? }), `timeout`, `maxBytes`, `keepAlive`, `route`. Resolves with a
 * Response for every status; rejects only when there is no answer.
 */
Client.prototype.request = function (options) {
  if (this.closed) return Promise.reject(NetError('closed', 'the HTTP client is closed'));
  var request;
  try {
    request = this.prepare(options);
  } catch (error) {
    return Promise.reject(error);
  }
  return this.send(request, 0);
};

/**
 * Like request, with `Accept: application/json`, and resolves with the body
 * as JSON (null when empty). A status outside 2xx rejects with the code
 * `http_<status>`; the error carries `status` and `response`.
 */
Client.prototype.json = function (options) {
  var settings = {};
  var keys = Object.keys(options || {});
  for (var i = 0; i < keys.length; i++) settings[keys[i]] = options[keys[i]];
  var headers = {};
  var given = settings.headers || {};
  var names = Object.keys(given);
  var accept = false;
  for (var j = 0; j < names.length; j++) {
    headers[names[j]] = given[names[j]];
    if (names[j].toLowerCase() === 'accept') accept = true;
  }
  if (!accept) headers.Accept = 'application/json';
  settings.headers = headers;
  return this.request(settings).then(function (response) {
    if (!response.ok) {
      throw NetError('http_' + response.status, 'the device answered ' + response.status + ' ' + response.statusText, {
        status: response.status,
        response: response,
      });
    }
    return response.json();
  });
};

/** Closes the kept connections; requests already sent finish. */
Client.prototype.close = function () {
  this.closed = true;
  var keys = Object.keys(this.pools);
  for (var i = 0; i < keys.length; i++) {
    var idle = this.pools[keys[i]].idle.slice();
    for (var j = 0; j < idle.length; j++) idle[j].connection.close();
  }
};

module.exports = {
  Client: Client,
  Response: Response,
  ResponseParser: ResponseParser,
  encodeQuery: encodeQuery,
  parseHead: parseHead,
};
