// The HAP connection: HTTP/1.1 over TCP, first in the clear (pair-setup,
// pair-verify), then in encrypted frames once Pair Verify gave the session
// keys. An accessory also sends `EVENT/1.0` messages on the connection
// between the answers. The TCP connection comes from libs/net (the link's
// `tcp` channel or the container's socket); the HTTP is spoken here because
// the net HTTP client cannot run inside the frames and does not know EVENT.
//
// Frames (HAP "Session Security"): a 2-byte little-endian length N (at most
// 1024 from the controller), N bytes of ChaCha20-Poly1305 ciphertext and a
// 16-byte tag; the length bytes are the additional data and the nonce is 4
// zero bytes and a 64-bit little-endian counter, one counter per direction.

'use strict';

var bytes = require('../../bytes/bytes.js');
var crypto = require('../../crypto/index.js');
var net = require('../../net/index.js');
var HapError = require('./errors.js').HapError;

var FRAME = 1024;
var TAG = 16;
var MAX_HEAD = 16384;
var MAX_BODY = 4 * 1024 * 1024;
var REQUEST_TIMEOUT = 30000;
var CONNECT_TIMEOUT = 10000;

/** The 8-byte nonce of a frame counter (the library puts the 4 zero bytes in front). */
function counterNonce(counter) {
  var out = new Uint8Array(8);
  var rest = counter;
  for (var i = 0; i < 8; i++) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  return out;
}

/** Seals plaintext into frames, counting from 0. */
function Encryptor(key) {
  this.key = bytes.of(key);
  this.counter = 0;
}

Encryptor.prototype.seal = function (plain) {
  var data = bytes.of(plain);
  var parts = [];
  for (var offset = 0; offset < data.length; offset += FRAME) {
    var piece = data.subarray(offset, Math.min(data.length, offset + FRAME));
    var length = new Uint8Array([piece.length & 0xff, piece.length >> 8]);
    parts.push(length);
    parts.push(crypto.chacha20poly1305.encrypt(this.key, counterNonce(this.counter), piece, length));
    this.counter++;
  }
  return bytes.concat(parts);
};

/** Opens frames as they arrive; push() returns the plaintext of the frames it completed. */
function Decryptor(key) {
  this.key = bytes.of(key);
  this.counter = 0;
  this.buffer = new Uint8Array(0);
}

Decryptor.prototype.push = function (chunk) {
  this.buffer = this.buffer.length === 0 ? bytes.of(chunk) : bytes.concat(this.buffer, chunk);
  var out = [];
  while (this.buffer.length >= 2) {
    var length = this.buffer[0] | (this.buffer[1] << 8);
    var total = 2 + length + TAG;
    if (this.buffer.length < total) break;
    var plain = crypto.chacha20poly1305.decrypt(
      this.key,
      counterNonce(this.counter),
      this.buffer.subarray(2, total),
      this.buffer.subarray(0, 2)
    );
    if (!plain) throw HapError('decrypt', 'a frame from the accessory does not authenticate');
    this.counter++;
    out.push(plain);
    this.buffer = this.buffer.subarray(total);
  }
  return bytes.concat(out);
};

// ------------------------------------------------------------ the messages

function headEnd(buffer) {
  for (var i = 3; i < buffer.length; i++) {
    if (buffer[i] === 10 && buffer[i - 1] === 13 && buffer[i - 2] === 10 && buffer[i - 3] === 13) return i + 1;
  }
  return -1;
}

function parseHead(text) {
  var lines = text.split('\r\n');
  var match = /^(HTTP|EVENT)\/(\d\.\d) (\d{3})(?: (.*))?$/.exec(lines[0]);
  if (!match) throw HapError('protocol', 'not an HTTP or EVENT message: ' + lines[0].slice(0, 80));
  var headers = {};
  for (var i = 1; i < lines.length; i++) {
    if (lines[i] === '') continue;
    var colon = lines[i].indexOf(':');
    if (colon <= 0) throw HapError('protocol', 'a header line without a name: ' + lines[i].slice(0, 80));
    var name = lines[i].slice(0, colon).trim().toLowerCase();
    var value = lines[i].slice(colon + 1).trim();
    headers[name] = headers[name] === undefined ? value : headers[name] + ', ' + value;
  }
  return { protocol: match[1], version: match[2], status: Number(match[3]), reason: match[4] || '', headers: headers };
}

/**
 * Reads HTTP responses and EVENT messages from the plaintext of a
 * connection. push() returns the messages it completed: `{ protocol ('HTTP'
 * or 'EVENT'), version, status, reason, headers, body }`. A body ends by
 * Content-Length or chunked coding; without either it is empty (the
 * connection stays open, so there is no reading to the close).
 */
function MessageParser() {
  this.buffer = new Uint8Array(0);
  this.message = null;
  this.state = 'head';
  this.remaining = 0;
  this.parts = [];
}

MessageParser.prototype.line = function () {
  var index = bytes.indexOf(this.buffer, [13, 10]);
  if (index < 0) {
    if (this.buffer.length > 1024) throw HapError('protocol', 'a chunk line longer than 1 KiB');
    return null;
  }
  var text = bytes.decodeText(this.buffer.subarray(0, index));
  this.buffer = this.buffer.subarray(index + 2);
  return text;
};

MessageParser.prototype.finish = function (out) {
  this.message.body = bytes.concat(this.parts);
  out.push(this.message);
  this.message = null;
  this.parts = [];
  this.state = 'head';
};

MessageParser.prototype.push = function (chunk) {
  var data = bytes.of(chunk);
  this.buffer = this.buffer.length === 0 ? data : bytes.concat(this.buffer, data);
  var out = [];
  for (;;) {
    if (this.state === 'head') {
      var end = headEnd(this.buffer);
      if (end < 0) {
        if (this.buffer.length > MAX_HEAD) throw HapError('protocol', 'a message head larger than 16 KiB');
        return out;
      }
      this.message = parseHead(bytes.decodeText(this.buffer.subarray(0, end - 4)));
      this.buffer = this.buffer.subarray(end);
      var coding = String(this.message.headers['transfer-encoding'] || '').toLowerCase();
      var length = this.message.headers['content-length'];
      if (coding.indexOf('chunked') >= 0) {
        this.state = 'size';
      } else if (length !== undefined) {
        if (!/^\d{1,9}$/.test(String(length).trim())) throw HapError('protocol', 'a wrong Content-Length: ' + length);
        this.remaining = Number(String(length).trim());
        if (this.remaining > MAX_BODY) throw HapError('too_large', 'a message body larger than 4 MiB');
        this.state = 'body';
      } else {
        this.finish(out);
        continue;
      }
    }
    if (this.state === 'body' || this.state === 'data') {
      var take = Math.min(this.remaining, this.buffer.length);
      if (take > 0) this.parts.push(new Uint8Array(this.buffer.subarray(0, take)));
      this.buffer = this.buffer.subarray(take);
      this.remaining -= take;
      if (this.remaining > 0) return out;
      if (this.state === 'body') {
        this.finish(out);
        continue;
      }
      this.state = 'data-end';
    }
    var line;
    if (this.state === 'size') {
      line = this.line();
      if (line === null) return out;
      var size = line.split(';')[0].trim();
      if (!/^[0-9a-fA-F]{1,7}$/.test(size)) throw HapError('protocol', 'a wrong chunk size: ' + line.slice(0, 40));
      this.remaining = parseInt(size, 16);
      this.state = this.remaining === 0 ? 'trailer' : 'data';
      continue;
    }
    if (this.state === 'data-end') {
      line = this.line();
      if (line === null) return out;
      if (line !== '') throw HapError('protocol', 'a chunk is longer than its size');
      this.state = 'size';
      continue;
    }
    if (this.state === 'trailer') {
      line = this.line();
      if (line === null) return out;
      if (line === '') this.finish(out);
      continue;
    }
    return out;
  }
};

/** What is left in the buffer (bytes that came after the last complete message). */
MessageParser.prototype.take = function () {
  var rest = this.buffer;
  this.buffer = new Uint8Array(0);
  return rest;
};

// ---------------------------------------------------------- the connection

function hostHeader(host) {
  return host.indexOf(':') >= 0 && host.charAt(0) !== '[' ? '[' + host + ']' : host;
}

/**
 * One HAP connection to `host:port`. `options`: `link` (sdk/link.js, or
 * null), `route` (net's: auto, link, direct), `timeout` (ms to connect,
 * default 10000), `requestTimeout` (ms for an answer, default 30000).
 * Events with `on(name, listener)` (returns the function that removes it):
 * `event` (an EVENT message), `close` (`{ error }`, once).
 */
function Connection(host, port, options) {
  var settings = options || {};
  this.host = host;
  this.port = port;
  this.link = settings.link || null;
  this.route = settings.route;
  this.timeout = settings.timeout > 0 ? settings.timeout : CONNECT_TIMEOUT;
  this.requestTimeout = settings.requestTimeout > 0 ? settings.requestTimeout : REQUEST_TIMEOUT;
  this.socket = null;
  this.parser = new MessageParser();
  this.encryptor = null;
  this.decryptor = null;
  this.queue = [];
  this.current = null;
  this.closed = false;
  this.error = null;
  this.listeners = { event: [], close: [] };
}

Connection.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw HapError('bad_request', 'a HAP connection has the events event and close');
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Connection.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

/** Opens the TCP connection; resolves with this connection. */
Connection.prototype.open = function () {
  var self = this;
  if (this.socket) return this.socket.opened().then(function () { return self; });
  var socket = net.connect(this.link, this.host, this.port, { route: this.route, timeout: this.timeout });
  this.socket = socket;
  socket.on('data', function (chunk) {
    self.receive(chunk);
  });
  socket.on('close', function (info) {
    self.finish(info.error || HapError('closed', 'the accessory closed the connection'));
  });
  this.next();
  return socket.opened().then(function () {
    return self;
  });
};

Connection.prototype.receive = function (chunk) {
  if (this.closed) return;
  var messages;
  try {
    var plain = this.decryptor ? this.decryptor.push(chunk) : chunk;
    messages = plain.length > 0 ? this.parser.push(plain) : [];
  } catch (error) {
    this.finish(error);
    return;
  }
  for (var i = 0; i < messages.length; i++) {
    var message = messages[i];
    if (message.protocol === 'EVENT') {
      this.emit('event', message);
      continue;
    }
    var waiting = this.current;
    if (!waiting) continue;
    this.current = null;
    clearTimeout(waiting.timer);
    waiting.resolve(message);
  }
  this.next();
};

Connection.prototype.next = function () {
  if (this.closed || this.current || this.queue.length === 0) return;
  var self = this;
  var request = this.queue.shift();
  this.current = request;
  request.timer = setTimeout(function () {
    // The frame counters are out of step once an answer is missing: drop the connection.
    self.finish(HapError('timeout', 'no answer to ' + request.what + ' within ' + self.requestTimeout + ' ms'));
  }, this.requestTimeout);
  try {
    this.socket.write(this.encryptor ? this.encryptor.seal(request.data) : request.data);
  } catch (error) {
    this.finish(error);
  }
};

/**
 * Sends a request and resolves with the answer message (any status).
 * `options`: `headers` (object), `body` (bytes, a string, or any value sent
 * as JSON), `contentType`. Requests go one at a time, in order.
 */
Connection.prototype.request = function (method, path, options) {
  var self = this;
  var settings = options || {};
  if (this.closed) return Promise.reject(this.error || HapError('closed', 'the connection is closed'));
  var body = null;
  var contentType = settings.contentType;
  if (settings.body !== undefined && settings.body !== null) {
    if (typeof settings.body === 'string' || settings.body instanceof Uint8Array || settings.body instanceof ArrayBuffer) {
      body = bytes.of(settings.body);
    } else {
      body = bytes.fromText(JSON.stringify(settings.body));
      contentType = contentType || 'application/hap+json';
    }
  }
  var head = method + ' ' + path + ' HTTP/1.1\r\nHost: ' + hostHeader(this.host) + '\r\n';
  var headers = settings.headers || {};
  var names = Object.keys(headers);
  for (var i = 0; i < names.length; i++) head += names[i] + ': ' + headers[names[i]] + '\r\n';
  if (body) head += 'Content-Type: ' + (contentType || 'application/octet-stream') + '\r\nContent-Length: ' + body.length + '\r\n';
  head += '\r\n';
  var data = body ? bytes.concat(bytes.fromText(head), body) : bytes.fromText(head);
  return new Promise(function (resolve, reject) {
    self.queue.push({ what: method + ' ' + path, data: data, resolve: resolve, reject: reject, timer: null });
    if (self.socket) self.next();
  });
};

/**
 * POSTs TLV8 and resolves with the TLV8 body of the answer. Pairing errors
 * come back as TLV8 with any status (often 400 or 470), so the body counts,
 * not the status; an empty body with an error status rejects `http_<status>`.
 */
Connection.prototype.postTlv = function (path, body) {
  return this.request('POST', path, { body: bytes.of(body), contentType: 'application/pairing+tlv8' }).then(function (message) {
    if (message.body.length === 0 && message.status >= 400) {
      throw HapError('http_' + message.status, path + ' answered ' + message.status, { status: message.status });
    }
    return message.body;
  });
};

/** Switches to encrypted frames with the keys of Pair Verify. Call with no request waiting. */
Connection.prototype.secure = function (keys) {
  this.encryptor = new Encryptor(keys.writeKey);
  this.decryptor = new Decryptor(keys.readKey);
  var rest = this.parser.take();
  if (rest.length > 0) this.receive(rest);
};

Connection.prototype.finish = function (error) {
  if (this.closed) return;
  this.closed = true;
  this.error = error || null;
  var pending = this.current ? [this.current].concat(this.queue) : this.queue;
  this.current = null;
  this.queue = [];
  var reason = error || HapError('closed', 'the connection is closed');
  for (var i = 0; i < pending.length; i++) {
    if (pending[i].timer) clearTimeout(pending[i].timer);
    pending[i].reject(reason);
  }
  if (this.socket) this.socket.close();
  this.emit('close', { error: error || null });
};

Connection.prototype.close = function () {
  this.finish(null);
};

module.exports = {
  Connection: Connection,
  MessageParser: MessageParser,
  Encryptor: Encryptor,
  Decryptor: Decryptor,
  counterNonce: counterNonce,
};
