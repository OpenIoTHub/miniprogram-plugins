// A WebSocket client (RFC 6455) over libs/net connections, with the
// interface of a wx SocketTask: onOpen, onMessage, onError, onClose, send,
// close and readyState. No extensions (no permessage-deflate). TLS (wss) is
// made by the app on the link: the `tls` option.

'use strict';

var bytes = require('../bytes/bytes.js');
var transport = require('./transport.js');
var hash = require('./hash.js');
var parseHead = require('./http.js').parseHead;

var CONNECTING = 0;
var OPEN = 1;
var CLOSING = 2;
var CLOSED = 3;
var GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
var MAX_HANDSHAKE = 16 * 1024;
var DEFAULT_MAX_MESSAGE = 16 * 1024 * 1024;
var DEFAULT_TIMEOUT = 10000;
var CLOSE_TIMEOUT = 3000;
// After writing a close frame of its own, the TCP connection stays this long
// for the server to close it (RFC 6455 7.1.1), so the frame is not cut off.
var LINGER = 1000;

function hostHeader(host, port, secure) {
  var name = host.indexOf(':') >= 0 && host.charAt(0) !== '[' ? '[' + host + ']' : host;
  return port === (secure ? 443 : 80) ? name : name + ':' + port;
}

/** The name TLS sends and checks (SNI), which the Host header must carry too. */
function serverNameOf(host, tls) {
  return tls && typeof tls === 'object' && typeof tls.serverName === 'string' && tls.serverName !== ''
    ? tls.serverName
    : host;
}

/** A close code an endpoint may send (RFC 6455 7.4). */
function sendableCode(code) {
  return code === 1000 || (code >= 3000 && code <= 4999);
}

/** A close code that may arrive in a close frame. */
function receivableCode(code) {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
}

/** One frame from the client: masked (RFC 6455 5.2, 5.3). */
function frame(opcode, payload, fin) {
  var length = payload.length;
  var extra = length > 0xffff ? 8 : length > 125 ? 2 : 0;
  var out = new Uint8Array(2 + extra + 4 + length);
  out[0] = (fin === false ? 0 : 0x80) | opcode;
  var offset = 2;
  if (extra === 8) {
    out[1] = 0x80 | 127;
    bytes.setUint64(out, 2, length, false);
    offset = 10;
  } else if (extra === 2) {
    out[1] = 0x80 | 126;
    bytes.setUint16(out, 2, length, false);
    offset = 4;
  } else {
    out[1] = 0x80 | length;
  }
  var mask = bytes.random(4);
  out.set(mask, offset);
  offset += 4;
  for (var i = 0; i < length; i++) out[offset + i] = payload[i] ^ mask[i & 3];
  return out;
}

function settle(options, errMsg) {
  if (!options || typeof options !== 'object') return;
  if (errMsg) {
    if (typeof options.fail === 'function') options.fail({ errMsg: errMsg });
  } else if (typeof options.success === 'function') {
    options.success({ errMsg: 'ok' });
  }
  if (typeof options.complete === 'function') options.complete({ errMsg: errMsg || 'ok' });
}

/**
 * Opens a WebSocket to `ws://host:port/path`, or `wss://` with `tls`.
 * `link` is the object of sdk/link.js or null. `options`: `host`, `port`
 * (default 80, 443 with `tls`), `path`
 * (default /), `protocols` (string or array), `headers` (object, for
 * example Authorization), `timeout` (ms for the connection and the
 * handshake, default 10000), `maxMessage` (bytes, default 16 MiB),
 * `fragmentSize` (split sent messages into frames of at most this many
 * bytes; 0, the default, sends one frame), `route`, `tls` (true,
 * 'verify', 'insecure' or { mode, serverName, alpn, cert, key }, as
 * link.tcp takes it: the app makes the TLS connection on the link; the Host
 * header carries the name TLS checks, `serverName` or else `host`). Without
 * a link that supports('tls') a `tls` socket fails with `unsupported` and
 * sends nothing. onOpen then also has `tls: { peerCertificate, alpn }`.
 *
 * Returns a task like wx.connectSocket's: `onOpen(listener({ header,
 * protocol }))`, `onMessage(listener({ data }))` (a string for text, an
 * ArrayBuffer for binary), `onError(listener({ errMsg, code }))`,
 * `onClose(listener({ code, reason }))`, `send({ data })` (or `send(data)`),
 * `ping(data)`, `close({ code, reason })`, `readyState`, `protocol`.
 */
function connect(link, options) {
  var settings = options || {};
  var host = settings.host;
  var secure = transport.hasTlsOption(settings.tls);
  var port = settings.port === undefined ? (secure ? 443 : 80) : settings.port;
  var path = settings.path === undefined ? '/' : String(settings.path);
  if (path.charAt(0) !== '/') path = '/' + path;
  var timeout = settings.timeout > 0 ? settings.timeout : DEFAULT_TIMEOUT;
  var maxMessage = settings.maxMessage > 0 ? settings.maxMessage : DEFAULT_MAX_MESSAGE;
  var fragmentSize = settings.fragmentSize > 0 ? settings.fragmentSize : 0;
  var protocols = settings.protocols
    ? Array.isArray(settings.protocols)
      ? settings.protocols
      : [String(settings.protocols)]
    : [];

  var listeners = { open: [], message: [], error: [], close: [] };
  var state = CONNECTING;
  var buffer = new Uint8Array(0);
  var fragments = null;
  var fragmentOpcode = 0;
  var fragmentLength = 0;
  var closeSent = false;
  var timer = null;
  var key = bytes.toBase64(bytes.random(16));
  var task;

  function emit(name, value) {
    var list = listeners[name].slice();
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](value);
      } catch (error) {
        if (typeof console !== 'undefined') console.error(error);
      }
    }
  }

  var connectOptions = { route: settings.route, timeout: timeout };
  if (secure) connectOptions.tls = settings.tls;
  var connection = transport.connect(link, host, port, connectOptions);

  function write(data) {
    if (connection.state === 'closed') return false;
    try {
      connection.write(data);
      return true;
    } catch (error) {
      return false;
    }
  }

  /** `linger`: a close frame was just written; the server closes TCP, or it is closed after LINGER. */
  function finish(code, reason, linger) {
    if (state === CLOSED) return;
    state = CLOSED;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (linger && connection.state !== 'closed') {
      var lingering = setTimeout(function () {
        connection.close();
      }, LINGER);
      connection.on('close', function () {
        clearTimeout(lingering);
      });
    } else {
      connection.close();
    }
    emit('close', { code: code, reason: reason || '' });
  }

  /** Writes the close frame once; true when it was written now. */
  function sendClose(code, reason) {
    if (closeSent) return false;
    closeSent = true;
    var text = bytes.fromText(reason || '');
    var payload = code === 1005 ? new Uint8Array(0) : new Uint8Array(2 + text.length);
    if (payload.length > 0) {
      bytes.setUint16(payload, 0, code, false);
      payload.set(text, 2);
    }
    return write(frame(8, payload));
  }

  /** Fails the connection: tells the server why when it is open, reports the error, closes. */
  function fail(code, message, errorCode) {
    if (state === CLOSED) return;
    var told = (state === OPEN || state === CLOSING) && sendClose(code, '');
    emit('error', { errMsg: message, code: errorCode || 'protocol' });
    finish(code, message, told);
  }

  function handshake() {
    var lines = [
      'GET ' + path + ' HTTP/1.1',
      'Host: ' + hostHeader(secure ? serverNameOf(host, settings.tls) : host, port, secure),
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: ' + key,
      'Sec-WebSocket-Version: 13',
    ];
    if (protocols.length > 0) lines.push('Sec-WebSocket-Protocol: ' + protocols.join(', '));
    var headers = settings.headers || {};
    var names = Object.keys(headers);
    for (var i = 0; i < names.length; i++) {
      var lower = names[i].toLowerCase();
      if (/^(host|upgrade|connection|sec-websocket-key|sec-websocket-version)$/.test(lower)) continue;
      if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(names[i]) && !/[\r\n]/.test(String(headers[names[i]]))) {
        lines.push(names[i] + ': ' + headers[names[i]]);
      }
    }
    write(bytes.fromText(lines.join('\r\n') + '\r\n\r\n'));
  }

  /** Reads the answer to the handshake; true once the WebSocket is open. */
  function readHandshake() {
    var end = -1;
    for (var i = 3; i < buffer.length; i++) {
      if (buffer[i - 3] === 13 && buffer[i - 2] === 10 && buffer[i - 1] === 13 && buffer[i] === 10) {
        end = i + 1;
        break;
      }
    }
    if (end < 0) {
      if (buffer.length > MAX_HANDSHAKE) fail(1006, 'the answer to the WebSocket handshake is too long', 'protocol');
      return false;
    }
    var head;
    try {
      head = parseHead(bytes.decodeText(buffer.subarray(0, end)));
    } catch (error) {
      fail(1006, error.message, 'protocol');
      return false;
    }
    buffer = buffer.subarray(end);
    if (head.status !== 101) {
      fail(1006, 'the server refused the WebSocket: ' + head.status + ' ' + head.reason, 'http_' + head.status);
      return false;
    }
    var expected = bytes.toBase64(hash.sha1(bytes.fromText(key + GUID)));
    if (String(head.headers.upgrade || '').toLowerCase() !== 'websocket') {
      fail(1006, 'the server did not upgrade to websocket', 'protocol');
      return false;
    }
    if (head.headers['sec-websocket-accept'] !== expected) {
      fail(1006, 'the server answered a wrong Sec-WebSocket-Accept', 'protocol');
      return false;
    }
    if (head.headers['sec-websocket-extensions']) {
      fail(1006, 'the server chose an extension that was not offered', 'protocol');
      return false;
    }
    var chosen = head.headers['sec-websocket-protocol'] || '';
    if (chosen && protocols.indexOf(chosen) < 0) {
      fail(1006, 'the server chose a subprotocol that was not offered: ' + chosen, 'protocol');
      return false;
    }
    state = OPEN;
    task.protocol = chosen;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    var opened = { header: head.headers, protocol: chosen };
    if (secure) opened.tls = connection.tls;
    emit('open', opened);
    return true;
  }

  function control(opcode, payload) {
    if (opcode === 8) {
      var code = 1005;
      var reason = '';
      if (payload.length === 1) return fail(1002, 'a close frame with a one-byte payload');
      if (payload.length >= 2) {
        code = bytes.getUint16(payload, 0, false);
        if (!receivableCode(code)) return fail(1002, 'a close frame with the code ' + code);
        reason = bytes.toText(payload.subarray(2));
        if (reason === null) return fail(1007, 'a close reason that is not UTF-8');
      }
      finish(code, reason, sendClose(code, ''));
      return;
    }
    if (opcode === 9) {
      if (state === OPEN) write(frame(10, payload));
      return;
    }
    // 10: a pong; nothing to do.
  }

  function message(opcode, payload) {
    if (opcode === 1) {
      var text = bytes.toText(payload);
      if (text === null) return fail(1007, 'a text message that is not UTF-8');
      emit('message', { data: text });
    } else {
      emit('message', { data: bytes.toArrayBuffer(payload) });
    }
  }

  function readFrames() {
    while (state === OPEN || state === CLOSING) {
      if (buffer.length < 2) return;
      var first = buffer[0];
      var second = buffer[1];
      var fin = (first & 0x80) !== 0;
      var opcode = first & 0x0f;
      if (first & 0x70) return fail(1002, 'reserved bits set without an extension');
      if (second & 0x80) return fail(1002, 'the server masked a frame');
      var length = second & 0x7f;
      var offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = bytes.getUint16(buffer, 2, false);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        if (bytes.getUint32(buffer, 2, false) !== 0) return fail(1009, 'a frame larger than 4 GiB');
        length = bytes.getUint32(buffer, 6, false);
        offset = 10;
      }
      if (opcode >= 8) {
        if (!fin || length > 125) return fail(1002, 'a fragmented or long control frame');
        if (opcode > 10) return fail(1002, 'unknown control opcode ' + opcode);
      } else if (opcode > 2) {
        return fail(1002, 'unknown opcode ' + opcode);
      }
      if (length > maxMessage || (opcode === 0 && fragmentLength + length > maxMessage)) {
        return fail(1009, 'a message larger than ' + maxMessage + ' bytes');
      }
      if (buffer.length < offset + length) return;
      var payload = buffer.slice(offset, offset + length);
      buffer = buffer.subarray(offset + length);
      if (opcode >= 8) {
        control(opcode, payload);
        continue;
      }
      if (opcode === 0) {
        if (!fragments) return fail(1002, 'a continuation frame without a message');
        fragments.push(payload);
        fragmentLength += payload.length;
      } else {
        if (fragments) return fail(1002, 'a new message inside a fragmented one');
        fragments = [payload];
        fragmentLength = payload.length;
        fragmentOpcode = opcode;
      }
      if (!fin) continue;
      var data = fragments.length === 1 ? fragments[0] : bytes.concat(fragments);
      fragments = null;
      fragmentLength = 0;
      message(fragmentOpcode, data);
    }
  }

  timer = setTimeout(function () {
    if (state === CONNECTING) {
      emit('error', { errMsg: 'the WebSocket did not open within ' + timeout + ' ms', code: 'timeout' });
      finish(1006, 'timeout');
    }
  }, timeout);

  connection.on('connect', handshake);
  connection.on('data', function (chunk) {
    if (state === CLOSED) return;
    buffer = buffer.length === 0 ? chunk : bytes.concat(buffer, chunk);
    if (state === CONNECTING && !readHandshake()) return;
    readFrames();
  });
  connection.on('close', function (info) {
    if (state === CLOSED) return;
    if (info.error) emit('error', { errMsg: info.error.message, code: info.error.code });
    finish(1006, info.error ? info.error.message : 'the connection was closed');
  });

  function subscribe(name) {
    return function (listener) {
      if (typeof listener === 'function') listeners[name].push(listener);
    };
  }

  task = {
    protocol: '',
    onOpen: subscribe('open'),
    onMessage: subscribe('message'),
    onError: subscribe('error'),
    onClose: subscribe('close'),
    /** `send({ data, success, fail, complete })` or `send(data)`: a string goes as text, bytes as binary. */
    send: function (options) {
      var wrapped = options !== null && typeof options === 'object' && !ArrayBuffer.isView(options) &&
        Object.prototype.toString.call(options) !== '[object ArrayBuffer]' && !Array.isArray(options);
      var call = wrapped ? options : { data: options };
      if (state !== OPEN) {
        settle(call, 'sendSocketMessage:fail WebSocket is not connected');
        return;
      }
      var text = typeof call.data === 'string';
      var payload = bytes.of(call.data);
      var opcode = text ? 1 : 2;
      if (fragmentSize > 0 && payload.length > fragmentSize) {
        for (var offset = 0; offset < payload.length; offset += fragmentSize) {
          var last = offset + fragmentSize >= payload.length;
          write(frame(offset === 0 ? opcode : 0, payload.subarray(offset, offset + fragmentSize), last));
        }
      } else {
        write(frame(opcode, payload));
      }
      settle(call);
    },
    /** Sends a ping (at most 125 bytes); the server answers with a pong. */
    ping: function (data) {
      var payload = bytes.of(data);
      if (state !== OPEN || payload.length > 125) return false;
      return write(frame(9, payload));
    },
    /** `close({ code, reason })` or `close(code, reason)`: code 1000 (default) or 3000–4999. */
    close: function (options, reasonText) {
      var call = options !== null && typeof options === 'object' ? options : { code: options, reason: reasonText };
      var code = call.code === undefined ? 1000 : call.code;
      var reason = call.reason === undefined ? '' : String(call.reason);
      if (!sendableCode(code) || bytes.fromText(reason).length > 123) {
        settle(call, 'closeSocket:fail code is 1000 or 3000-4999 and the reason at most 123 bytes');
        return;
      }
      if (state === OPEN) {
        state = CLOSING;
        sendClose(code, reason);
        timer = setTimeout(function () {
          finish(code, reason);
        }, CLOSE_TIMEOUT);
      } else if (state === CONNECTING) {
        finish(code, reason);
      }
      settle(call);
    },
  };
  Object.defineProperty(task, 'readyState', {
    enumerable: true,
    get: function () {
      return state;
    },
  });
  return task;
}

module.exports = {
  connect: connect,
  CONNECTING: CONNECTING,
  OPEN: OPEN,
  CLOSING: CLOSING,
  CLOSED: CLOSED,
};
