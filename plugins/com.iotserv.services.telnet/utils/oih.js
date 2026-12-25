// OpenIoTHub helper for mini programs, apiLevel 2.
//
// Copy this file into your mini program (for example utils/oih.js) and
// require it. It reads the launch context the app passes in the query of the
// entry page, builds the addresses of the device, and wraps the standard wx
// APIs and the app's extension module "oih". Documentation: docs/API.md.

'use strict';

var API_LEVEL = 2;
var MODULE = 'oih';
var QUERY_KEY = 'oih';

var state = { context: null, sessionStarted: false };

function OihError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function wxApi() {
  if (typeof wx === 'undefined' || wx === null) {
    throw OihError('unsupported', 'oih.js runs inside a mini program container');
  }
  return wx;
}

// ------------------------------------------------------------- the context

var BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function decodeBase64Url(text) {
  var normalized = String(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  var bytes = [];
  var buffer = 0;
  var bits = 0;
  for (var i = 0; i < normalized.length; i++) {
    var value = BASE64.indexOf(normalized.charAt(i));
    if (value < 0) throw OihError('bad_context', 'the launch context is not base64url');
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

function decodeUtf8(bytes) {
  var out = '';
  var i = 0;
  while (i < bytes.length) {
    var byte = bytes[i];
    if (byte < 0x80) {
      out += String.fromCharCode(byte);
      i += 1;
      continue;
    }
    var need = 0;
    var code = 0;
    if (byte >= 0xc2 && byte < 0xe0) {
      need = 1;
      code = byte & 0x1f;
    } else if (byte >= 0xe0 && byte < 0xf0) {
      need = 2;
      code = byte & 0x0f;
    } else if (byte >= 0xf0 && byte < 0xf5) {
      need = 3;
      code = byte & 0x07;
    } else {
      out += '\ufffd';
      i += 1;
      continue;
    }
    if (i + need >= bytes.length) {
      out += '\ufffd';
      break;
    }
    var broken = false;
    for (var j = 1; j <= need; j += 1) {
      var next = bytes[i + j];
      if ((next & 0xc0) !== 0x80) {
        broken = true;
        break;
      }
      code = (code << 6) | (next & 0x3f);
    }
    if (broken || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      out += '\ufffd';
      i += 1;
      continue;
    }
    out += String.fromCodePoint(code);
    i += need + 1;
  }
  return out;
}

/** Decodes the value of the `oih` query parameter into the launch context. */
function decodeContext(encoded) {
  var text = encoded;
  try {
    text = decodeURIComponent(encoded);
  } catch (error) {
    // Already decoded by the container.
  }
  var context;
  try {
    context = JSON.parse(decodeUtf8(decodeBase64Url(text)));
  } catch (error) {
    if (error && error.code) throw error;
    throw OihError('bad_context', 'the launch context is not JSON');
  }
  if (!context || typeof context !== 'object' || !context.endpoint) {
    throw OihError('bad_context', 'the launch context has no endpoint');
  }
  return context;
}

function queryOf(options) {
  if (!options) return {};
  if (options.query && typeof options.query === 'object') return options.query;
  return options;
}

function startSession() {
  if (state.sessionStarted) return;
  state.sessionStarted = true;
  var api = typeof wx === 'undefined' ? null : wx;
  if (!api || typeof api.extOnBridge !== 'function') return;
  try {
    // The app keeps the tunnels of this launch open while this subscription
    // lives; the container cancels it when the mini program is destroyed.
    api.extOnBridge({ module: MODULE, event: 'session', callBack: function () {} });
  } catch (error) {
    // A container without the extension module (desktop) ends tunnels itself.
  }
}

/**
 * Reads the launch context from the options of App.onLaunch or from the
 * query of a page. Returns the context; throws an OihError with the code
 * `no_context` when the mini program was not opened by the app.
 */
function init(options) {
  var query = queryOf(options);
  if (query[QUERY_KEY] === undefined) {
    if (state.context) return state.context;
    throw OihError('no_context', 'the mini program was not opened by the OpenIoTHub app');
  }
  state.context = decodeContext(query[QUERY_KEY]);
  startSession();
  return state.context;
}

/**
 * Like init, but when the query does not carry the context (for example after
 * the container restarted the mini program) asks the app for it.
 */
function ready(options) {
  try {
    return Promise.resolve(init(options));
  } catch (error) {
    if (error.code !== 'no_context') return Promise.reject(error);
    return call('getContext').then(function (context) {
      if (!context || !context.endpoint) {
        throw OihError('no_context', 'the app did not provide a launch context');
      }
      state.context = context;
      startSession();
      return context;
    });
  }
}

function context() {
  if (!state.context) throw OihError('no_context', 'call oih.init(options) in App.onLaunch first');
  return state.context;
}

// Extra languages, keyed by the English text. A call site only needs en and zh;
// this fills the rest. Missing file: English (and the call site's own zh) still work.
var CATALOG = {};
try {
  CATALOG = require('./i18n.js');
} catch (error) {
  CATALOG = {};
}

function expand(texts) {
  var en = texts.en;
  var extra = typeof en === 'string' ? CATALOG[en] : null;
  if (!extra) return texts;
  var merged = {};
  var extraKeys = Object.keys(extra);
  for (var i = 0; i < extraKeys.length; i++) merged[extraKeys[i]] = extra[extraKeys[i]];
  var own = Object.keys(texts);
  for (var j = 0; j < own.length; j++) merged[own[j]] = texts[own[j]];
  return merged;
}

/** Picks a text: exact tag, Chinese script, same language, English, anything. */
function pick(texts, locale) {
  var tags = {};
  var keys = Object.keys(texts);
  for (var i = 0; i < keys.length; i++) tags[keys[i].toLowerCase()] = texts[keys[i]];
  var tag = String(locale || 'en').replace(/_/g, '-').toLowerCase();
  if (tags[tag] !== undefined) return tags[tag];
  var parts = tag.split('-');
  var language = parts[0] || 'en';
  if (language === 'zh') {
    var traditional = false;
    for (var p = 1; p < parts.length; p++) {
      var piece = parts[p];
      if (piece === 'hant' || piece === 'tw' || piece === 'hk' || piece === 'mo') traditional = true;
    }
    var order = traditional ? ['zh-hant', 'zh-tw', 'zh-hk', 'zh-mo', 'zh'] : ['zh', 'zh-hans', 'zh-cn'];
    for (var k = 0; k < order.length; k++) {
      if (tags[order[k]] !== undefined) return tags[order[k]];
    }
  }
  if (tags[language] !== undefined) return tags[language];
  for (var j = 0; j < keys.length; j++) {
    if (keys[j].toLowerCase().split('-')[0] === language) return texts[keys[j]];
  }
  if (tags.en !== undefined) return tags.en;
  return keys.length > 0 ? texts[keys[0]] : '';
}

function localize(texts) {
  if (texts === null || texts === undefined) return '';
  if (typeof texts === 'string') return texts;
  var locale = state.context && state.context.app ? state.context.app.locale : 'en';
  return pick(expand(texts), locale);
}

/** Inline style that defines the colours of the app as --oih-* variables. */
function themeStyle() {
  var theme = context().theme || {};
  var parts = [];
  var keys = Object.keys(theme);
  for (var i = 0; i < keys.length; i++) {
    var value = theme[keys[i]];
    if (typeof value !== 'string') continue;
    var name = keys[i].replace(/[A-Z]/g, function (letter) {
      return '-' + letter.toLowerCase();
    });
    parts.push('--oih-' + name + ':' + value);
  }
  parts.push('color-scheme:' + (theme.dark ? 'dark' : 'light'));
  return parts.join(';');
}

// ------------------------------------------------------------- the device

function checkPort(port) {
  if (port !== Math.floor(port) || port < 1 || port > 65535) {
    throw OihError('bad_request', 'port must be an integer from 1 to 65535');
  }
}

/** The port of the device itself that the endpoint stands for. */
function devicePort() {
  var endpoint = context().endpoint;
  return endpoint.remotePort !== null && endpoint.remotePort !== undefined
    ? endpoint.remotePort
    : endpoint.port;
}

/**
 * The address the mini program connects to for a port of the device:
 * `{ host, port }`. Without `options.port`, the endpoint itself. Another port
 * must already be reachable: declared in permissions.ports, or opened with
 * reach() during this launch.
 */
function address(options) {
  var endpoint = context().endpoint;
  var port = options && options.port !== undefined ? options.port : undefined;
  if (port === undefined || port === devicePort()) {
    return { host: endpoint.host, port: endpoint.port };
  }
  checkPort(port);
  var granted = (context().ports || {})[String(port)];
  if (!granted) {
    throw OihError('permission_denied', 'port ' + port + ' is not in permissions.ports');
  }
  return { host: granted.host, port: granted.port };
}

function authority(target) {
  var host = target.host.indexOf(':') >= 0 ? '[' + target.host + ']' : target.host;
  return host + ':' + target.port;
}

function devicePath(path) {
  var text = path === undefined || path === null ? '/' : String(path);
  return text.charAt(0) === '/' ? text : '/' + text;
}

/** URL of `path` on the device: `http://<host>:<port><path>`. */
function url(path, options) {
  var scheme = options && options.https ? 'https' : 'http';
  return scheme + '://' + authority(address(options)) + devicePath(path);
}

/**
 * wx.request against the device. Resolves with the result of wx.request
 * (`{ statusCode, header, data }`); rejects with an OihError `unreachable`.
 */
function request(path, init, options) {
  var settings = init || {};
  var target;
  try {
    target = url(path, options);
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise(function (resolve, reject) {
    wxApi().request({
      url: target,
      method: settings.method || 'GET',
      data: settings.data,
      header: settings.header,
      timeout: settings.timeout,
      dataType: settings.dataType,
      responseType: settings.responseType,
      success: resolve,
      fail: function (result) {
        reject(OihError('unreachable', (result && result.errMsg) || 'request failed'));
      },
    });
  });
}

/** Like request, and resolves with the body as JSON; a status outside 2xx rejects with http_<status>. */
function json(path, init, options) {
  var settings = Object.assign({ dataType: 'json' }, init || {});
  return request(path, settings, options).then(function (result) {
    if (result.statusCode < 200 || result.statusCode > 299) {
      throw OihError('http_' + result.statusCode, 'the device answered ' + result.statusCode);
    }
    var data = result.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (error) {
        throw OihError('failed', 'the device did not answer JSON');
      }
    }
    return data;
  });
}

/**
 * A WebSocket to the device with the interface of a wx SocketTask (onOpen,
 * onMessage, onError, onClose, send, close). With `tls` it is
 * wx.connectSocket to wss://; without, a WebSocket client over
 * wx.createTCPSocket, because containers only open wss:// themselves.
 */
function webSocket(path, options) {
  var settings = options || {};
  var target = address(settings);
  if (settings.tls) {
    var task = wxApi().connectSocket({
      url: 'wss://' + authority(target) + devicePath(path),
      protocols: settings.protocols,
      header: settings.header,
      success: function () {},
      fail: function () {},
    });
    if (!task) throw OihError('unsupported', 'wx.connectSocket did not return a SocketTask');
    return task;
  }
  return tcpWebSocket(target, devicePath(path), settings);
}

// ------------------------------------------- WebSocket over TCP (RFC 6455)

var WS_CONNECTING = 0;
var WS_OPEN = 1;
var WS_CLOSING = 2;
var WS_CLOSED = 3;
var WS_MAX_MESSAGE = 16 * 1024 * 1024;
var WS_MAX_HANDSHAKE = 16 * 1024;
var WS_CLOSE_TIMEOUT_MS = 3000;

function encodeUtf8(text) {
  var bytes = [];
  var source = String(text);
  for (var i = 0; i < source.length; i++) {
    var code = source.codePointAt(i);
    if (code > 0xffff) i++;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

var BASE64_STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var chunk = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += BASE64_STANDARD.charAt((chunk >> 18) & 63) + BASE64_STANDARD.charAt((chunk >> 12) & 63);
    out += i + 1 < bytes.length ? BASE64_STANDARD.charAt((chunk >> 6) & 63) : '=';
    out += i + 2 < bytes.length ? BASE64_STANDARD.charAt(chunk & 63) : '=';
  }
  return out;
}

function randomBytes(count) {
  var bytes = new Uint8Array(count);
  for (var i = 0; i < count; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

function concatBytes(a, b) {
  var out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** Bytes of what a container hands over or a caller sends: ArrayBuffer, view or string. */
function bytesOf(data) {
  if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return encodeUtf8(data);
  return new Uint8Array(0);
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** One masked frame from the client (RFC 6455 5.2). Payloads stay below 4 GiB. */
function wsFrame(opcode, payload) {
  var length = payload.length;
  var extra = length > 0xffff ? 8 : length > 125 ? 2 : 0;
  var out = new Uint8Array(2 + extra + 4 + length);
  out[0] = 0x80 | opcode;
  var offset = 2;
  if (extra === 8) {
    out[1] = 0x80 | 127;
    out[6] = (length >>> 24) & 0xff;
    out[7] = (length >>> 16) & 0xff;
    out[8] = (length >>> 8) & 0xff;
    out[9] = length & 0xff;
    offset = 10;
  } else if (extra === 2) {
    out[1] = 0x80 | 126;
    out[2] = (length >> 8) & 0xff;
    out[3] = length & 0xff;
    offset = 4;
  } else {
    out[1] = 0x80 | length;
  }
  var mask = randomBytes(4);
  out.set(mask, offset);
  offset += 4;
  for (var i = 0; i < length; i++) out[offset + i] = payload[i] ^ mask[i & 3];
  return out;
}

function settle(options, errMsg) {
  if (errMsg) {
    if (typeof options.fail === 'function') options.fail({ errMsg: errMsg });
  } else if (typeof options.success === 'function') {
    options.success({ errMsg: 'ok' });
  }
  if (typeof options.complete === 'function') options.complete({ errMsg: errMsg || 'ok' });
}

/** A ws:// client on a wx TCPSocket, with the interface of a SocketTask. */
function tcpWebSocket(target, path, settings) {
  var socket = wxApi().createTCPSocket();
  var listeners = { open: [], message: [], error: [], close: [] };
  var state = WS_CONNECTING;
  var buffer = new Uint8Array(0);
  var fragments = null;
  var fragmentOpcode = 0;
  var closeSent = false;
  var closeTimer = null;

  function emit(name, value) {
    var list = listeners[name].slice();
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](value);
      } catch (error) {
        console.error(error);
      }
    }
  }

  function write(bytes) {
    socket.write(toArrayBuffer(bytes));
  }

  function finish(code, reason) {
    if (state === WS_CLOSED) return;
    state = WS_CLOSED;
    if (closeTimer !== null) clearTimeout(closeTimer);
    try {
      socket.close();
    } catch (error) {
      // Already closed.
    }
    emit('close', { code: code, reason: reason });
  }

  function fail(message) {
    if (state === WS_CLOSED) return;
    emit('error', { errMsg: message });
    finish(1006, message);
  }

  function sendClose(code, reason) {
    if (closeSent) return;
    closeSent = true;
    var text = encodeUtf8(reason || '');
    var payload = new Uint8Array(2 + text.length);
    payload[0] = (code >> 8) & 0xff;
    payload[1] = code & 0xff;
    payload.set(text, 2);
    write(wsFrame(8, payload));
  }

  function handshake() {
    var lines = [
      'GET ' + path + ' HTTP/1.1',
      'Host: ' + authority(target),
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: ' + encodeBase64(randomBytes(16)),
      'Sec-WebSocket-Version: 13',
    ];
    if (settings.protocols && settings.protocols.length > 0) {
      lines.push('Sec-WebSocket-Protocol: ' + settings.protocols.join(', '));
    }
    var header = settings.header || {};
    var names = Object.keys(header);
    for (var i = 0; i < names.length; i++) {
      if (/^[A-Za-z0-9-]+$/.test(names[i]) && !/[\r\n]/.test(String(header[names[i]]))) {
        lines.push(names[i] + ': ' + header[names[i]]);
      }
    }
    write(encodeUtf8(lines.join('\r\n') + '\r\n\r\n'));
  }

  /** Reads the answer to the handshake; true once the WebSocket is open. */
  function readHandshake() {
    for (var i = 3; i < buffer.length; i++) {
      if (buffer[i - 3] === 13 && buffer[i - 2] === 10 && buffer[i - 1] === 13 && buffer[i] === 10) {
        var head = decodeUtf8(buffer.subarray(0, i + 1));
        buffer = buffer.subarray(i + 1);
        var status = /^HTTP\/1\.[01] (\d{3})/.exec(head);
        if (!status || status[1] !== '101') {
          fail('the device refused the WebSocket: ' + head.split('\r\n')[0]);
          return false;
        }
        state = WS_OPEN;
        emit('open', { header: {} });
        return true;
      }
    }
    if (buffer.length > WS_MAX_HANDSHAKE) fail('the answer to the WebSocket handshake is too long');
    return false;
  }

  function handleFrame(fin, opcode, payload) {
    if (opcode === 8) {
      var code = payload.length >= 2 ? (payload[0] << 8) | payload[1] : 1005;
      var reason = payload.length > 2 ? decodeUtf8(payload.subarray(2)) : '';
      sendClose(code === 1005 ? 1000 : code, '');
      finish(code, reason);
      return;
    }
    if (opcode === 9) {
      write(wsFrame(10, payload));
      return;
    }
    if (opcode === 10) return;
    if (opcode === 0) {
      if (!fragments) return fail('a continuation frame without a message');
      fragments = concatBytes(fragments, payload);
    } else if (opcode === 1 || opcode === 2) {
      if (fragments) return fail('a new message inside a fragmented one');
      fragments = payload;
      fragmentOpcode = opcode;
    } else {
      return fail('unknown WebSocket opcode ' + opcode);
    }
    if (fragments.length > WS_MAX_MESSAGE) return fail('a WebSocket message larger than 16 MiB');
    if (!fin) return;
    var data = fragments;
    fragments = null;
    emit('message', { data: fragmentOpcode === 1 ? decodeUtf8(data) : toArrayBuffer(data) });
  }

  function readFrames() {
    while (state === WS_OPEN || state === WS_CLOSING) {
      if (buffer.length < 2) return;
      var fin = (buffer[0] & 0x80) !== 0;
      var opcode = buffer[0] & 0x0f;
      var masked = (buffer[1] & 0x80) !== 0;
      var length = buffer[1] & 0x7f;
      var offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = (buffer[2] << 8) | buffer[3];
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        if (buffer[2] || buffer[3] || buffer[4] || buffer[5]) return fail('a WebSocket frame larger than 4 GiB');
        length = buffer[6] * 0x1000000 + ((buffer[7] << 16) | (buffer[8] << 8) | buffer[9]);
        offset = 10;
      }
      if (length > WS_MAX_MESSAGE) return fail('a WebSocket message larger than 16 MiB');
      var maskOffset = offset;
      if (masked) offset += 4;
      if (buffer.length < offset + length) return;
      var payload = buffer.slice(offset, offset + length);
      if (masked) {
        for (var i = 0; i < length; i++) payload[i] ^= buffer[maskOffset + (i & 3)];
      }
      buffer = buffer.subarray(offset + length);
      handleFrame(fin, opcode, payload);
    }
  }

  socket.onConnect(handshake);
  socket.onMessage(function (result) {
    if (state === WS_CLOSED) return;
    buffer = concatBytes(buffer, bytesOf(result && result.message));
    if (state === WS_CONNECTING && !readHandshake()) return;
    readFrames();
  });
  socket.onError(function (result) {
    fail((result && result.errMsg) || 'the TCP connection failed');
  });
  socket.onClose(function () {
    finish(1006, 'the connection was closed');
  });
  socket.connect({ address: target.host, port: target.port });

  function subscribe(name) {
    return function (listener) {
      if (typeof listener === 'function') listeners[name].push(listener);
    };
  }

  var task = {
    onOpen: subscribe('open'),
    onMessage: subscribe('message'),
    onError: subscribe('error'),
    onClose: subscribe('close'),
    send: function (options) {
      var settings = options || {};
      if (state !== WS_OPEN) {
        settle(settings, 'sendSocketMessage:fail WebSocket is not connected');
        return;
      }
      var text = typeof settings.data === 'string';
      write(wsFrame(text ? 1 : 2, bytesOf(settings.data)));
      settle(settings);
    },
    close: function (options) {
      var settings = options || {};
      var code = settings.code || 1000;
      if (state === WS_OPEN) {
        state = WS_CLOSING;
        sendClose(code, settings.reason);
        closeTimer = setTimeout(function () {
          finish(code, settings.reason || '');
        }, WS_CLOSE_TIMEOUT_MS);
      } else if (state === WS_CONNECTING) {
        finish(code, settings.reason || '');
      }
      settle(settings);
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

/**
 * wx.createTCPSocket to the device; returns the TCPSocket. It connects after
 * the current task, so that listeners registered right away (onConnect,
 * onMessage, onError, onClose) are in place before the container answers.
 *
 * Android, iOS and HarmonyOS count timeout in seconds and default to about 2,
 * which drops a slow LAN connection or a tunnel that is still opening. The
 * desktop runtime counts milliseconds, so 15 there aborts every connection.
 * Unknown platforms omit the field and keep the container default.
 */
function tcpTimeout() {
  var platform = '';
  try {
    var info = wxApi().getSystemInfoSync();
    platform = String((info && info.platform) || '').toLowerCase();
  } catch (error) {
    platform = '';
  }
  if (
    platform === 'android' ||
    platform === 'ios' ||
    platform === 'ohos' ||
    platform === 'harmony' ||
    platform === 'harmonyos'
  ) {
    return 15;
  }
  if (
    platform === 'mac' ||
    platform === 'windows' ||
    platform === 'linux' ||
    platform === 'devtools'
  ) {
    return 15000;
  }
  return null;
}

function tcp(options) {
  var target = address(options);
  var socket = wxApi().createTCPSocket();
  setTimeout(function () {
    var connect = { address: target.host, port: target.port };
    var timeout = tcpTimeout();
    if (timeout != null) connect.timeout = timeout;
    socket.connect(connect);
  }, 0);
  return socket;
}

/**
 * wx.createUDPSocket bound to a free local port, with the device as the
 * destination: `{ socket, send(message), close() }`.
 */
function udp(options) {
  var target = address(options);
  var socket = wxApi().createUDPSocket();
  socket.bind();
  return {
    socket: socket,
    address: target.host,
    port: target.port,
    send: function (message) {
      socket.send({ address: target.host, port: target.port, message: message });
    },
    close: function () {
      socket.close();
    },
  };
}

// --------------------------------------------------------- the app (bridge)

function errorOf(result) {
  var message = (result && result.errMsg) || 'failed';
  var match = /:fail\s+([a-z_]+)(?::\s*(.*))?$/.exec(message);
  if (match) return OihError(match[1], match[2] || message);
  return OihError('failed', message);
}

/** Calls an event of the app's extension module "oih". */
function call(event, data) {
  return new Promise(function (resolve, reject) {
    var api = wxApi();
    if (typeof api.extBridge !== 'function') {
      reject(OihError('unsupported', 'this container has no extension module'));
      return;
    }
    api.extBridge({
      module: MODULE,
      event: event,
      data: data || {},
      success: function (result) {
        resolve(result && Object.prototype.hasOwnProperty.call(result, 'result') ? result.result : result);
      },
      fail: function (result) {
        reject(errorOf(result));
      },
    });
  });
}


function remember(port, address) {
  var current = context();
  if (!current.ports || typeof current.ports !== 'object') current.ports = {};
  current.ports[String(port)] = { host: address.host, port: address.port };
}

/**
 * Another TCP port of this same device: `{ host, port }` to connect to.
 * `port` is the port on the device. A port of a device on the local network
 * is that device's own address. A port behind a gateway is mapped by the app
 * for this launch (at most eight). The endpoint's own port, and a port already
 * granted, do not ask the app again.
 */
function reach(port) {
  try {
    var endpoint = context().endpoint;
    if (port === endpoint.port || port === devicePort()) {
      return Promise.resolve({ host: endpoint.host, port: endpoint.port });
    }
    checkPort(port);
    var granted = (context().ports || {})[String(port)];
    if (granted && granted.host) return Promise.resolve({ host: granted.host, port: granted.port });
    if (
      endpoint.origin === 'lan' &&
      endpoint.host !== '127.0.0.1' &&
      endpoint.host !== 'localhost' &&
      endpoint.host !== '::1'
    ) {
      var local = { host: endpoint.host, port: port };
      remember(port, local);
      return Promise.resolve(local);
    }
  } catch (error) {
    return Promise.reject(error);
  }
  return call('reach', { port: port }).then(function (result) {
    var host = result && result.host;
    var mapped = result && result.port;
    if (typeof host !== 'string' || host === '' || typeof mapped !== 'number') {
      throw OihError('failed', 'the app did not return an address');
    }
    var address = { host: host, port: mapped };
    remember(port, address);
    return address;
  });
}

function rename(name) {
  return call('rename', { name: name }).then(function (result) {
    var stored = result && result.name !== undefined ? result.name : name;
    context().endpoint.name = stored;
    return stored;
  });
}

function wxPromise(method, settings) {
  return new Promise(function (resolve, reject) {
    var api = wxApi();
    if (typeof api[method] !== 'function') {
      reject(OihError('unsupported', 'wx.' + method + ' is not available'));
      return;
    }
    api[method](
      Object.assign({}, settings, {
        success: resolve,
        fail: function (result) {
          reject(OihError('failed', (result && result.errMsg) || method + ' failed'));
        },
      }),
    );
  });
}

var ui = {
  setTitle: function (title) {
    return wxPromise('setNavigationBarTitle', { title: String(title) }).then(function () {});
  },
  toast: function (message, options) {
    var error = options && options.error;
    return wxPromise('showToast', { title: String(message), icon: error ? 'error' : 'none' }).then(
      function () {},
    );
  },
  copy: function (text) {
    return wxPromise('setClipboardData', { data: String(text) }).then(function () {});
  },
  close: function () {
    return wxPromise('exitMiniProgram', {}).then(function () {});
  },
  showDeviceInfo: function () {
    return call('showDeviceInfo').then(function () {});
  },
  openExternal: function (target) {
    return call('openExternal', { url: String(target) }).then(function (result) {
      return Boolean(result && result.opened);
    });
  },
};

// ------------------------------------------------------------- the storage

function storage(scope) {
  function prefix() {
    return scope === 'device' ? 'd:' + context().endpoint.id + ':' : 'p:';
  }
  function checkKey(key) {
    if (typeof key !== 'string' || key.length < 1 || key.length > 120) {
      throw OihError('bad_request', 'a key has 1 to 120 characters');
    }
  }
  function ownKeys() {
    return wxPromise('getStorageInfo', {}).then(function (info) {
      var start = prefix();
      return (info.keys || []).filter(function (key) {
        return key.indexOf(start) === 0;
      });
    });
  }
  return {
    get: function (key) {
      checkKey(key);
      return new Promise(function (resolve) {
        wxApi().getStorage({
          key: prefix() + key,
          success: function (result) {
            resolve(result.data === undefined ? null : result.data);
          },
          fail: function () {
            resolve(null);
          },
        });
      });
    },
    set: function (key, value) {
      checkKey(key);
      return wxPromise('setStorage', {
        key: prefix() + key,
        data: value === undefined ? null : value,
      }).then(function () {});
    },
    remove: function (key) {
      checkKey(key);
      return wxPromise('removeStorage', { key: prefix() + key }).then(function () {});
    },
    keys: function () {
      var start = prefix();
      return ownKeys().then(function (keys) {
        return keys.map(function (key) {
          return key.slice(start.length);
        });
      });
    },
    clear: function () {
      return ownKeys().then(function (keys) {
        return Promise.all(
          keys.map(function (key) {
            return wxPromise('removeStorage', { key: key });
          }),
        ).then(function () {});
      });
    },
  };
}

var pluginStorage = storage('plugin');
pluginStorage.device = storage('device');

var oih = {
  apiLevel: API_LEVEL,
  OihError: OihError,
  init: init,
  ready: ready,
  decodeContext: decodeContext,
  localize: localize,
  themeStyle: themeStyle,
  call: call,
  device: {
    address: address,
    url: url,
    request: request,
    json: json,
    webSocket: webSocket,
    tcp: tcp,
    udp: udp,
    reach: reach,
    rename: rename,
  },
  ui: ui,
  storage: pluginStorage,
};

Object.defineProperty(oih, 'context', { enumerable: true, get: context });
Object.defineProperty(oih, 'endpoint', {
  enumerable: true,
  get: function () {
    return context().endpoint;
  },
});
Object.defineProperty(oih, 'locale', {
  enumerable: true,
  get: function () {
    return (context().app && context().app.locale) || 'en';
  },
});

module.exports = oih;
