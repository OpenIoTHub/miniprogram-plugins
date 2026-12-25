// OpenIoTHub link client for mini programs, apiLevel 2.
//
// Copy this file next to oih.js (for example utils/link.js) when the mini
// program needs more than the endpoint it was opened for: other hosts of the
// local network (TCP, with TLS made by the app), UDP datagrams with broadcast
// and multicast, the gateway's Bluetooth LE and serial ports, mDNS browsing,
// secure random bytes, configuration stored with the user's account, the devices the
// user added with this mini program (device records), a vendor login in the
// system browser and, on the cloud route, TCP to the internet. The app runs
// the link service for each launch on 127.0.0.1 and passes its address in the
// launch context (`link`); this file speaks its protocol over
// wx.createTCPSocket. Documentation: docs/API.md, protocol: docs/STANDARD.md 4.4.
//
//   var oih = require('./oih.js');
//   var link = require('./link.js').of(oih.context);
//   if (!link.available) ...           // an older app: ask the user to update

'use strict';

var CHANNELS = ['tcp', 'datagram', 'ble', 'serial', 'mdns'];
var DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/;
var MAX_HEAD = 8192;
var MAX_BODY = 1024 * 1024;
var MAX_FRAME = 65535;
var MAX_RANDOM = 1024;
// libs/crypto looks for the random source of the link under this global name.
var RANDOM_HOOK = '__oihLinkRandom';

function LinkError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function globalObject() {
  if (typeof globalThis !== 'undefined') return globalThis;
  if (typeof self !== 'undefined') return self;
  if (typeof global !== 'undefined') return global;
  return null;
}

function wxApi() {
  if (typeof wx === 'undefined' || wx === null) {
    throw LinkError('unsupported', 'link.js runs inside a mini program container');
  }
  return wx;
}

// ------------------------------------------------------------------ bytes

function encodeUtf8(text) {
  var bytes = [];
  var value = String(text);
  for (var i = 0; i < value.length; i++) {
    var code = value.codePointAt(i);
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

/** A string (UTF-8), an ArrayBuffer, a typed array or an array of bytes. */
function bytesOf(data) {
  if (data === undefined || data === null) return new Uint8Array(0);
  if (typeof data === 'string') return encodeUtf8(data);
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer || Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
    return new Uint8Array(data);
  }
  if (Array.isArray(data)) return new Uint8Array(data);
  throw LinkError('bad_request', 'data must be a string, an ArrayBuffer or bytes');
}

function concatBytes(a, b) {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  var out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
}

function indexOfHeadEnd(bytes) {
  for (var i = 3; i < bytes.length; i++) {
    if (bytes[i - 3] === 13 && bytes[i - 2] === 10 && bytes[i - 1] === 13 && bytes[i] === 10) return i + 1;
  }
  return -1;
}

// ---------------------------------------------------------------- addresses

function parseIPv4(text) {
  var parts = String(text).split('.');
  if (parts.length !== 4) return null;
  var out = [];
  for (var i = 0; i < 4; i++) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(parts[i])) return null;
    var value = Number(parts[i]);
    if (value > 255) return null;
    out.push(value);
  }
  return out;
}

function parseIPv6(text) {
  var value = String(text).replace(/^\[|\]$/g, '').toLowerCase();
  if (value.indexOf('%') >= 0) value = value.slice(0, value.indexOf('%'));
  var halves = value.split('::');
  if (halves.length > 2) return null;
  function groups(part) {
    if (part === '') return [];
    var out = [];
    var items = part.split(':');
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (i === items.length - 1 && item.indexOf('.') >= 0) {
        var v4 = parseIPv4(item);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
        out.push(parseInt(item, 16));
      }
    }
    return out;
  }
  var head = groups(halves[0]);
  var tail = halves.length === 2 ? groups(halves[1]) : [];
  if (!head || !tail) return null;
  var missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  var all = head.concat(new Array(halves.length === 2 ? missing : 0).fill(0), tail);
  var bytes = [];
  for (var j = 0; j < 8; j++) bytes.push(all[j] >> 8, all[j] & 0xff);
  return bytes;
}

function formatIPv6(bytes) {
  var groups = [];
  for (var i = 0; i < 16; i += 2) groups.push((bytes[i] << 8) | bytes[i + 1]);
  var bestStart = -1;
  var bestLength = 0;
  for (var start = 0; start < 8; start++) {
    var length = 0;
    while (start + length < 8 && groups[start + length] === 0) length++;
    if (length > bestLength && length > 1) {
      bestStart = start;
      bestLength = length;
    }
  }
  function hex(list) {
    return list
      .map(function (group) {
        return group.toString(16);
      })
      .join(':');
  }
  if (bestStart < 0) return hex(groups);
  return hex(groups.slice(0, bestStart)) + '::' + hex(groups.slice(bestStart + bestLength));
}

function checkPort(port) {
  if (typeof port !== 'number' || port % 1 !== 0 || port < 1 || port > 65535) {
    throw LinkError('bad_request', 'a port is an integer from 1 to 65535');
  }
}

function hostPort(host, port) {
  var name = String(host);
  return (name.indexOf(':') >= 0 ? '[' + name + ']' : name) + ':' + port;
}

// ------------------------------------------------------------------ the link

function linkOf(context) {
  var value = context && typeof context === 'object' ? context.link : null;
  if (!value || typeof value !== 'object') return null;
  var match = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):([0-9]{1,5})\/?$/.exec(String(value.url || ''));
  if (!match || typeof value.token !== 'string' || value.token === '') return null;
  return {
    host: match[1] === '[::1]' ? '::1' : match[1],
    port: Number(match[2]),
    authority: match[1] + ':' + match[2],
    token: value.token,
    gateway: typeof value.gateway === 'string' ? value.gateway : '',
    lan: value.lan === true,
    // An app older than the cloud route has no `via`: it is always local.
    via: value.via === 'cloud' ? 'cloud' : 'local',
    device: typeof value.device === 'string' ? value.device : '',
    network: Array.isArray(value.network)
      ? value.network.filter(function (name) {
          return CHANNELS.indexOf(name) >= 0;
        })
      : [],
    // An app older than this list has none: supports() is then false for everything.
    features: Array.isArray(value.features)
      ? value.features.filter(function (name) {
          return typeof name === 'string';
        })
      : [],
  };
}

/** 'tls' and 'link-tls' are the same feature; 'link' is the link itself. */
function featureName(name) {
  var text = String(name);
  return text === 'link' || text.indexOf('link-') === 0 ? text : 'link-' + text;
}

var STATUS_CODES = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  413: 'too_large',
  501: 'unsupported',
  409: 'busy',
  502: 'gateway',
  507: 'quota',
};

// Codes the link may give in the body, beside the one of the status.
var BODY_CODES = ['tls_certificate', 'tls_handshake'];

function statusError(status, body) {
  var message = body && typeof body.error === 'string' ? body.error : 'the link answered ' + status;
  var code = body && BODY_CODES.indexOf(body.code) >= 0 ? body.code : STATUS_CODES[status] || 'failed';
  return LinkError(code, message);
}

var BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var a = bytes[i];
    var b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    var c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64.charAt(a >> 2) + BASE64.charAt(((a & 3) << 4) | (b >> 4));
    out += i + 1 < bytes.length ? BASE64.charAt(((b & 15) << 2) | (c >> 6)) : '=';
    out += i + 2 < bytes.length ? BASE64.charAt(c & 63) : '=';
  }
  return out;
}

function decodeBase64(text) {
  var clean = String(text).replace(/[^A-Za-z0-9+/]/g, '');
  var out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  var bits = 0;
  var value = 0;
  var n = 0;
  for (var i = 0; i < clean.length; i++) {
    value = (value << 6) | BASE64.indexOf(clean.charAt(i));
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (value >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

/**
 * The OIH-TLS request headers of `tls`: true or 'verify', 'insecure', or
 * { mode, serverName, alpn, cert, key } with PEM text (or bytes) for cert and key.
 */
function tlsHeaders(tls) {
  if (tls === undefined || tls === null || tls === false) return '';
  var options = typeof tls === 'object' ? tls : { mode: tls === true ? 'verify' : tls };
  var mode = options.mode === undefined ? 'verify' : options.mode;
  if (mode !== 'verify' && mode !== 'insecure') {
    throw LinkError('bad_request', 'tls is true, "verify", "insecure" or { mode, serverName, alpn, cert, key }');
  }
  var head = 'OIH-TLS: ' + mode + '\r\n';
  if (options.serverName !== undefined && options.serverName !== null) {
    if (!/^[A-Za-z0-9._-]{1,253}$/.test(String(options.serverName))) {
      throw LinkError('bad_request', 'tls.serverName is a host name');
    }
    head += 'OIH-TLS-SNI: ' + options.serverName + '\r\n';
  }
  if (options.alpn !== undefined) {
    if (!Array.isArray(options.alpn) || options.alpn.some(function (item) {
      return typeof item !== 'string' || item === '' || /[,\s]/.test(item);
    })) {
      throw LinkError('bad_request', 'tls.alpn is an array of protocol names');
    }
    if (options.alpn.length > 0) head += 'OIH-TLS-ALPN: ' + options.alpn.join(', ') + '\r\n';
  }
  var hasCert = options.cert !== undefined && options.cert !== null;
  var hasKey = options.key !== undefined && options.key !== null;
  if (hasCert !== hasKey) throw LinkError('bad_request', 'tls.cert and tls.key come together');
  if (hasCert) {
    head += 'OIH-TLS-Cert: ' + encodeBase64(bytesOf(options.cert)) + '\r\n';
    head += 'OIH-TLS-Key: ' + encodeBase64(bytesOf(options.key)) + '\r\n';
  }
  return head;
}

/** The status line and the body of an HTTP/1.1 response. */
function parseHead(bytes) {
  var text = decodeUtf8(bytes);
  var lines = text.split('\r\n');
  var match = /^HTTP\/1\.[01] ([0-9]{3})/.exec(lines[0]);
  if (!match) throw LinkError('failed', 'the link did not answer HTTP');
  var headers = {};
  for (var i = 1; i < lines.length; i++) {
    var colon = lines[i].indexOf(':');
    if (colon > 0) headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim();
  }
  return { status: Number(match[1]), headers: headers };
}

function parseJson(bytes) {
  if (bytes.length === 0) return null;
  try {
    return JSON.parse(decodeUtf8(bytes));
  } catch (error) {
    return null;
  }
}

/**
 * Opens a TCP connection to the link, writes `head` (and `body`) when it is
 * connected and hands the response head to `onHead(head, rest)`. Returns the
 * container socket; the caller sees the rest of the stream.
 */
function openToLink(state, head, body, handlers) {
  var socket = wxApi().createTCPSocket();
  var buffer = new Uint8Array(0);
  var answered = false;
  socket.onConnect(function () {
    var bytes = encodeUtf8(head);
    if (body) bytes = concatBytes(bytes, body);
    socket.write(toArrayBuffer(bytes));
  });
  socket.onMessage(function (result) {
    var data = bytesOf(result && result.message);
    if (answered) {
      handlers.data(data);
      return;
    }
    buffer = concatBytes(buffer, data);
    var end = indexOfHeadEnd(buffer);
    if (end < 0) {
      if (buffer.length > MAX_HEAD) {
        answered = true;
        handlers.error(LinkError('failed', 'the link answered a head larger than 8 KiB'));
        socket.close();
      }
      return;
    }
    answered = true;
    var parsed;
    try {
      parsed = parseHead(buffer.subarray(0, end - 4));
    } catch (error) {
      handlers.error(error);
      socket.close();
      return;
    }
    var rest = buffer.subarray(end);
    buffer = new Uint8Array(0);
    handlers.head(parsed, rest);
  });
  socket.onError(function (result) {
    handlers.error(LinkError('failed', (result && result.errMsg) || 'the link connection failed'));
  });
  socket.onClose(function () {
    handlers.close();
  });
  var cancelled = false;
  var connectTimer = setTimeout(function () {
    connectTimer = null;
    if (!cancelled) socket.connect({ address: state.host, port: state.port });
  }, 0);
  var origClose = socket.close.bind(socket);
  socket.close = function () {
    cancelled = true;
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    origClose();
  };
  return socket;
}

/**
 * One request, one connection: resolves with the JSON body of a 2xx answer,
 * or with its bytes (a Uint8Array) when `binary` is true.
 */
function request(state, method, path, value, binary) {
  return new Promise(function (resolve, reject) {
    var body = value === undefined ? null : encodeUtf8(JSON.stringify(value));
    var head =
      method + ' ' + path + ' HTTP/1.1\r\n' +
      'Host: ' + state.authority + '\r\n' +
      'Authorization: Bearer ' + state.token + '\r\n' +
      'Connection: close\r\n' +
      (body ? 'Content-Type: application/json\r\nContent-Length: ' + body.length + '\r\n' : '') +
      '\r\n';
    var response = null;
    var received = new Uint8Array(0);
    var done = false;
    var socket;
    function finish() {
      if (done) return;
      if (!response) {
        done = true;
        reject(LinkError('failed', 'the link closed the connection without an answer'));
        return;
      }
      var length = Number(response.headers['content-length']);
      if (!isNaN(length) && received.length < length) {
        done = true;
        reject(LinkError('failed', 'the link closed the connection in the middle of the answer'));
        return;
      }
      done = true;
      var body = isNaN(length) ? received : received.subarray(0, length);
      var ok = response.status >= 200 && response.status < 300;
      if (ok && binary) resolve(new Uint8Array(body));
      else if (ok) resolve(parseJson(body));
      else reject(statusError(response.status, parseJson(body)));
      socket.close();
    }
    function take(data) {
      received = concatBytes(received, data);
      if (received.length > MAX_BODY) {
        done = true;
        reject(LinkError('failed', 'the link answered more than 1 MiB'));
        socket.close();
        return;
      }
      var length = Number(response.headers['content-length']);
      if (!isNaN(length) && received.length >= length) finish();
    }
    socket = openToLink(state, head, body, {
      head: function (parsed, rest) {
        response = parsed;
        if (response.status === 204 || response.headers['content-length'] === '0') {
          finish();
          return;
        }
        take(rest);
      },
      data: take,
      error: function (error) {
        if (done) return;
        done = true;
        reject(error);
      },
      close: finish,
    });
  });
}

/**
 * `GET path` with `Upgrade: protocol`. Resolves after the 101 with
 * { write(bytes), onClose(listener), close() }; `onData(bytes)` receives what
 * the link sends from then on. A refusal rejects with the link's error.
 */
function upgradeTo(state, path, protocol, onData) {
  return new Promise(function (resolve, reject) {
    var closeListeners = [];
    var upgraded = false;
    var settled = false;
    var closed = false;
    var errorStatus = null;
    var errorBody = new Uint8Array(0);
    var socket = openToLink(
      state,
      'GET ' + path + ' HTTP/1.1\r\n' +
        'Host: ' + state.authority + '\r\n' +
        'Authorization: Bearer ' + state.token + '\r\n' +
        'Upgrade: ' + protocol + '\r\nConnection: Upgrade\r\n\r\n',
      null,
      {
        head: function (parsed, rest) {
          if (parsed.status !== 101) {
            errorStatus = parsed.status;
            errorBody = rest;
            return;
          }
          upgraded = true;
          settled = true;
          resolve(pipe);
          if (rest.length > 0) onData(rest, pipe);
        },
        data: function (data) {
          if (errorStatus !== null) errorBody = concatBytes(errorBody, data);
          else onData(data, pipe);
        },
        error: function (error) {
          if (settled) return;
          settled = true;
          reject(error);
        },
        close: function () {
          if (closed) return;
          closed = true;
          if (!settled) {
            settled = true;
            reject(
              errorStatus !== null
                ? statusError(errorStatus, parseJson(errorBody))
                : LinkError('failed', 'the link closed the connection without an answer')
            );
          }
          if (upgraded) {
            closeListeners.slice().forEach(function (listener) {
              listener({});
            });
          }
        },
      }
    );
    var pipe = {
      write: function (bytes) {
        if (!closed) socket.write(toArrayBuffer(bytes));
      },
      onClose: function (listener) {
        if (typeof listener === 'function') closeListeners.push(listener);
      },
      close: function () {
        socket.close();
      },
    };
  });
}

/** `port` of datagram({ port }): a local UDP port from 1 to 65535. */
function localUdpPort(value) {
  if (typeof value !== 'number' || value % 1 !== 0 || value < 1 || value > 65535) {
    throw LinkError('bad_request', 'port is a local UDP port from 1 to 65535');
  }
  return value;
}

/** `group:port` of datagram({ listen }): an IPv4 multicast group (224.0.0.0/4) and a port. */
function multicastTarget(value) {
  var match = typeof value === 'string' ? /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/.exec(value) : null;
  var port = match ? Number(match[5]) : 0;
  var valid =
    match !== null &&
    Number(match[1]) >= 224 &&
    Number(match[1]) <= 239 &&
    Number(match[2]) <= 255 &&
    Number(match[3]) <= 255 &&
    Number(match[4]) <= 255 &&
    port >= 1 &&
    port <= 65535;
  if (!valid) throw LinkError('bad_request', 'listen is an IPv4 multicast group and a port, such as 224.0.1.187:5683');
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])].join('.') + ':' + port;
}

// ------------------------------------------------------------------- ble

var MAX_BLE_FRAME = 65536;
var BLE_ERRORS = ['bad_request', 'busy', 'not_connected', 'timeout', 'gatt', 'failed'];

function toHex(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out;
}

function fromHex(text) {
  var value = typeof text === 'string' ? text : '';
  if (value.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(value)) return new Uint8Array(0);
  var out = new Uint8Array(value.length / 2);
  for (var i = 0; i < out.length; i++) out[i] = parseInt(value.substr(2 * i, 2), 16);
  return out;
}

function encodeBleFrame(message) {
  var body = encodeUtf8(JSON.stringify(message));
  var frame = new Uint8Array(4 + body.length);
  frame[0] = (body.length >>> 24) & 0xff;
  frame[1] = (body.length >>> 16) & 0xff;
  frame[2] = (body.length >>> 8) & 0xff;
  frame[3] = body.length & 0xff;
  frame.set(body, 4);
  return frame;
}

function bleError(reply) {
  var code = BLE_ERRORS.indexOf(reply.error) >= 0 ? reply.error : 'failed';
  var error = LinkError(code, typeof reply.message === 'string' ? reply.message : 'ble ' + code);
  if (typeof reply.att === 'number') error.att = reply.att;
  return error;
}

function checkConn(conn) {
  if (typeof conn !== 'number' || conn % 1 !== 0) throw LinkError('bad_request', 'conn is the number connect() gave');
}

function checkHandle(handle) {
  if (typeof handle !== 'number' || handle % 1 !== 0 || handle < 1 || handle > 0xffff) {
    throw LinkError('bad_request', 'a handle is an integer from 1 to 65535, taken from services()');
  }
}

// ----------------------------------------------------------------- serial

var SERIAL_OPTIONS = {
  baudRate: 'number',
  dataBits: 'number',
  stopBits: 'number',
  parity: 'string',
  rtscts: 'boolean',
  interCharacterTimeout: 'number',
  minimumReadSize: 'number',
};

var RS485_OPTIONS = {
  enable: 'rs485',
  rtsHighDuringSend: 'rs485RtsHighDuringSend',
  rtsHighAfterSend: 'rs485RtsHighAfterSend',
  rxDuringTx: 'rs485RxDuringTx',
  delayRtsBeforeSend: 'rs485DelayRtsBeforeSend',
  delayRtsAfterSend: 'rs485DelayRtsAfterSend',
};

function serialQuery(name, options) {
  if (typeof name !== 'string' || name === '') throw LinkError('bad_request', 'name is a serial port of the gateway');
  var parts = ['name=' + encodeURIComponent(name)];
  var given = options || {};
  Object.keys(SERIAL_OPTIONS).forEach(function (key) {
    if (given[key] === undefined) return;
    if (typeof given[key] !== SERIAL_OPTIONS[key]) throw LinkError('bad_request', key + ' is a ' + SERIAL_OPTIONS[key]);
    parts.push(key + '=' + encodeURIComponent(String(given[key])));
  });
  if (given.rs485 !== undefined) {
    if (!given.rs485 || typeof given.rs485 !== 'object') throw LinkError('bad_request', 'rs485 is an object');
    Object.keys(RS485_OPTIONS).forEach(function (key) {
      if (given.rs485[key] !== undefined) parts.push(RS485_OPTIONS[key] + '=' + encodeURIComponent(String(given.rs485[key])));
    });
  }
  return parts.join('&');
}

function unavailable() {
  return LinkError('unsupported', 'this app has no link; update the OpenIoTHub app');
}

function create(context) {
  var state = linkOf(context);

  function permit(channel) {
    if (!state) throw unavailable();
    if (channel && state.network.indexOf(channel) < 0) {
      throw LinkError('forbidden', 'declare "' + channel + '" in permissions.network');
    }
  }

  function attempt(channel, run) {
    try {
      permit(channel);
      return run();
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * A TCP connection to host:port of the gateway's network (or of the local
   * network), shaped like wx.createTCPSocket(): onConnect, onMessage({ message:
   * ArrayBuffer }), onError({ errMsg }), onClose, write(data), close(). It
   * connects after the current task, so listeners registered right away are
   * in place; onConnect fires when the device accepted the connection.
   *
   * `options.tls` makes the app a TLS client on the connection, so the bytes
   * here are plaintext: true or 'verify' (system roots and host name),
   * 'insecure' (any certificate; compare it yourself), or { mode, serverName,
   * alpn, cert, key }. onConnect then receives { tls: { peerCertificate
   * (ArrayBuffer of DER), alpn (or null) } }; a failed handshake is an
   * onError with the code tls_certificate or tls_handshake, and an app
   * without TLS (supports('tls') false) gives onError with `unsupported`
   * before anything is sent.
   */
  function tcp(host, port, options) {
    permit('tcp');
    checkPort(port);
    if (typeof host !== 'string' || host === '' || /[\s/]/.test(host)) {
      throw LinkError('bad_request', 'host is a name or an address');
    }
    var tls = tlsHeaders(options ? options.tls : undefined);
    var listeners = { connect: [], message: [], error: [], close: [] };
    var open = false;
    var closed = false;
    var closing = false;
    var pending = [];
    function emit(name, value) {
      listeners[name].slice().forEach(function (listener) {
        listener(value);
      });
    }
    var target = hostPort(host, port);
    var errorBody = new Uint8Array(0);
    var refused = null;
    var socket = openToLink(
      state,
      'CONNECT ' + target + ' HTTP/1.1\r\n' +
        'Host: ' + target + '\r\n' +
        'Proxy-Authorization: Bearer ' + state.token + '\r\n' +
        tls +
        '\r\n',
      null,
      {
        head: function (parsed, rest) {
          if (parsed.status !== 200) {
            refused = parsed.status;
            errorBody = rest;
            return;
          }
          if (tls && !parsed.headers['oih-tls-peer-certificate']) {
            // An app without link-tls ignored OIH-TLS: nothing queued may go out in plain text.
            pending = [];
            emit('error', { errMsg: 'this app cannot make TLS connections; update the OpenIoTHub app', code: 'unsupported' });
            socket.close();
            return;
          }
          open = true;
          pending.forEach(function (data) {
            socket.write(data);
          });
          pending = [];
          var result = {};
          if (tls) {
            result.tls = {
              peerCertificate: toArrayBuffer(decodeBase64(parsed.headers['oih-tls-peer-certificate'])),
              alpn: parsed.headers['oih-tls-alpn'] || null,
            };
          }
          emit('connect', result);
          if (rest.length > 0) emit('message', { message: toArrayBuffer(rest) });
        },
        data: function (data) {
          if (refused !== null) {
            errorBody = concatBytes(errorBody, data);
            return;
          }
          emit('message', { message: toArrayBuffer(data) });
        },
        error: function (error) {
          emit('error', { errMsg: error.message, code: error.code });
        },
        close: function () {
          if (closed) return;
          closed = true;
          if (refused !== null) {
            var error = statusError(refused, parseJson(errorBody));
            emit('error', { errMsg: error.message, code: error.code });
          }
          emit('close', {});
        },
      },
    );
    function subscribe(name) {
      return function (listener) {
        if (typeof listener === 'function') listeners[name].push(listener);
      };
    }
    return {
      onConnect: subscribe('connect'),
      onMessage: subscribe('message'),
      onError: subscribe('error'),
      onClose: subscribe('close'),
      write: function (data) {
        if (closed || closing) return;
        var bytes = toArrayBuffer(bytesOf(data));
        if (open) socket.write(bytes);
        else pending.push(bytes);
      },
      close: function () {
        if (closed || closing) return;
        closing = true;
        pending = [];
        socket.close();
      },
    };
  }

  /**
   * A UDP socket on the gateway (or in the app on the local network). Resolves
   * with { send(host, port, data), onMessage(listener({ host, port, family,
   * data })), onClose(listener), close() }. Broadcast and multicast targets
   * work when info() lists them in the capability "datagram".
   *
   * With `{ listen: 'group:port' }` (an IPv4 multicast group) the channel
   * receives what is sent to that group instead and cannot send. Through a
   * gateway the source is not known: `host` is '0.0.0.0' and `port` 0.
   */
  function datagram(options) {
    return attempt('datagram', function () {
      var listen = options && options.listen !== undefined ? multicastTarget(options.listen) : null;
      var port = options && options.port !== undefined ? localUdpPort(options.port) : null;
      if (listen !== null && port !== null) throw LinkError('bad_request', 'give listen or port, not both');
      var path =
        listen !== null
          ? '/v1/datagram?listen=' + encodeURIComponent(listen)
          : port !== null
            ? '/v1/datagram?port=' + port
            : '/v1/datagram';
      return new Promise(function (resolve, reject) {
        var listeners = { message: [], close: [] };
        var queued = [];
        var buffer = new Uint8Array(0);
        var upgraded = false;
        var settled = false;
        var errorStatus = null;
        var errorBody = new Uint8Array(0);
        var closed = false;
        function emit(name, value) {
          if (name === 'message' && listeners.message.length === 0) {
            queued.push(value);
            return;
          }
          listeners[name].slice().forEach(function (listener) {
            listener(value);
          });
        }
        function readFrames(data) {
          buffer = concatBytes(buffer, data);
          while (buffer.length >= 2) {
            var length = (buffer[0] << 8) | buffer[1];
            if (buffer.length < 2 + length) return;
            var body = buffer.subarray(2, 2 + length);
            buffer = buffer.subarray(2 + length);
            var family = body[0];
            var size = family === 4 ? 4 : family === 6 ? 16 : -1;
            if (size < 0 || body.length < 3 + size) continue;
            var address = body.subarray(1, 1 + size);
            emit('message', {
              family: family,
              host: family === 4 ? Array.prototype.join.call(address, '.') : formatIPv6(address),
              port: (body[1 + size] << 8) | body[2 + size],
              data: toArrayBuffer(body.subarray(3 + size)),
            });
          }
        }
        var socket = openToLink(
          state,
          'GET ' + path + ' HTTP/1.1\r\n' +
            'Host: ' + state.authority + '\r\n' +
            'Authorization: Bearer ' + state.token + '\r\n' +
            'Upgrade: oih-datagram\r\nConnection: Upgrade\r\n\r\n',
          null,
          {
            head: function (parsed, rest) {
              if (parsed.status !== 101) {
                errorStatus = parsed.status;
                errorBody = rest;
                return;
              }
              settled = true;
              if (listen !== null && parsed.headers['oih-datagram-listen'] === undefined) {
                // An app older than multicast listening opened an ordinary socket.
                reject(LinkError('unsupported', 'this app cannot listen to multicast; update the OpenIoTHub app'));
                socket.close();
                return;
              }
              if (port !== null) {
                // An app older than local-port binding ignores `port` and binds one the system picks.
                var reported = Number(parsed.headers['oih-datagram-port']);
                if (reported !== port) {
                  reject(LinkError('unsupported', 'this app cannot bind a local UDP port; update the OpenIoTHub app'));
                  socket.close();
                  return;
                }
                channel.port = port;
              }
              upgraded = true;
              resolve(channel);
              if (rest.length > 0) readFrames(rest);
            },
            data: function (data) {
              if (errorStatus !== null) errorBody = concatBytes(errorBody, data);
              else readFrames(data);
            },
            error: function (error) {
              if (settled) return;
              settled = true;
              reject(error);
            },
            close: function () {
              if (closed) return;
              closed = true;
              if (!settled) {
                settled = true;
                reject(
                  errorStatus !== null
                    ? statusError(errorStatus, parseJson(errorBody))
                    : LinkError('failed', 'the link closed the connection without an answer'),
                );
              }
              if (upgraded) emit('close', {});
            },
          },
        );
        var channel = {
          /** The local port this channel was bound to, or null when the app picked one. */
          port: null,
          send: function (host, port, data) {
            if (listen !== null) throw LinkError('bad_request', 'a channel that listens to a multicast group only receives');
            checkPort(port);
            var v4 = parseIPv4(host);
            var address = v4 || parseIPv6(host);
            if (!address) throw LinkError('bad_request', 'host is an IPv4 or IPv6 address');
            var payload = bytesOf(data);
            var length = 1 + address.length + 2 + payload.length;
            if (length > MAX_FRAME) throw LinkError('too_large', 'a datagram is at most 65 KiB');
            var frame = new Uint8Array(2 + length);
            frame[0] = length >> 8;
            frame[1] = length & 0xff;
            frame[2] = v4 ? 4 : 6;
            frame.set(address, 3);
            frame[3 + address.length] = port >> 8;
            frame[4 + address.length] = port & 0xff;
            frame.set(payload, 5 + address.length);
            socket.write(toArrayBuffer(frame));
          },
          onMessage: function (listener) {
            if (typeof listener !== 'function') return;
            listeners.message.push(listener);
            // A frame can arrive with the 101, before the caller listens.
            var pending = queued;
            queued = [];
            pending.forEach(listener);
          },
          onClose: function (listener) {
            if (typeof listener === 'function') listeners.close.push(listener);
          },
          close: function () {
            socket.close();
          },
        };
      });
    });
  }

  /**
   * The gateway's Bluetooth (or the phone's own on the local network, where
   * the app can give real addresses: Android). Resolves with a channel whose
   * commands return Promises; see docs/API.md. The frames are those of the
   * gateway protocol (PROTOCOL §6.6), with binary values as ArrayBuffers here.
   */
  function ble() {
    return attempt('ble', function () {
      var listeners = { advertisement: [], notify: [], disconnected: [], close: [] };
      var pending = {};
      var nextId = 1;
      var buffer = new Uint8Array(0);
      var pipe = null;
      var ended = false;
      function emit(name, value) {
        listeners[name].slice().forEach(function (listener) {
          listener(value);
        });
      }
      function dispatch(message) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) return;
        if (typeof message.event === 'string') {
          if (message.event === 'adv') {
            emit('advertisement', {
              address: message.address,
              addressType: typeof message.addressType === 'string' ? message.addressType : null,
              rssi: typeof message.rssi === 'number' ? message.rssi : 127,
              data: toArrayBuffer(fromHex(message.data)),
              scanResponse: typeof message.scanResponse === 'string' ? toArrayBuffer(fromHex(message.scanResponse)) : null,
              connectable: message.connectable !== false,
            });
          } else if (message.event === 'notify') {
            emit('notify', { conn: message.conn, handle: message.handle, value: toArrayBuffer(fromHex(message.value)) });
          } else if (message.event === 'disconnected') {
            emit('disconnected', { conn: message.conn, reason: typeof message.reason === 'number' ? message.reason : 0 });
          }
          return;
        }
        var waiting = typeof message.id === 'number' ? pending[message.id] : null;
        if (!waiting) return;
        delete pending[message.id];
        if (message.ok === true) waiting.resolve(message);
        else waiting.reject(bleError(message));
      }
      function readFrames(data, opened) {
        buffer = concatBytes(buffer, data);
        while (buffer.length >= 4) {
          var length = buffer[0] * 16777216 + (buffer[1] << 16) + (buffer[2] << 8) + buffer[3];
          if (length === 0 || length > MAX_BLE_FRAME) {
            opened.close();
            return;
          }
          if (buffer.length < 4 + length) return;
          var text = decodeUtf8(buffer.subarray(4, 4 + length));
          buffer = buffer.subarray(4 + length);
          var message;
          try {
            message = JSON.parse(text);
          } catch (error) {
            opened.close();
            return;
          }
          dispatch(message);
        }
      }
      function end() {
        if (ended) return;
        ended = true;
        Object.keys(pending).forEach(function (id) {
          pending[id].reject(LinkError('failed', 'the ble channel closed'));
        });
        pending = {};
        emit('close', {});
      }
      /** Sends { op, ...fields } and resolves with the whole reply. */
      function send(op, fields) {
        return new Promise(function (resolve, reject) {
          if (ended) throw LinkError('failed', 'the ble channel is closed');
          var id = nextId++;
          var message = { id: id, op: op };
          Object.keys(fields || {}).forEach(function (key) {
            if (key !== 'id' && key !== 'op') message[key] = fields[key];
          });
          var frame = encodeBleFrame(message);
          if (frame.length - 4 > MAX_BLE_FRAME) throw LinkError('too_large', 'a ble frame is at most 64 KiB');
          pending[id] = { resolve: resolve, reject: reject };
          pipe.write(frame);
        });
      }
      function command(op, fields, check) {
        try {
          if (check) check();
          return send(op, fields);
        } catch (error) {
          return Promise.reject(error);
        }
      }
      function on(name) {
        return function (listener) {
          if (typeof listener === 'function') listeners[name].push(listener);
        };
      }
      var channel = {
        /** Starts (or changes) the scan; `active` asks for scan responses. */
        scan: function (options) {
          return command('scan', { active: !!(options && options.active) }).then(function () {});
        },
        stopScan: function () {
          return command('stopScan', {}).then(function () {});
        },
        /** Resolves with { conn, mtu }. `options`: addressType ('public' | 'random'), timeout (ms). */
        connect: function (address, options) {
          var fields = { address: String(address || '').toUpperCase() };
          var given = options || {};
          if (given.addressType !== undefined) fields.addressType = given.addressType;
          if (given.timeout !== undefined) fields.timeout = given.timeout;
          return command('connect', fields, function () {
            if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(fields.address)) {
              throw LinkError('bad_request', 'address is AA:BB:CC:DD:EE:FF');
            }
          }).then(function (reply) {
            return { conn: reply.conn, mtu: reply.mtu };
          });
        },
        disconnect: function (conn) {
          return command('disconnect', { conn: conn }, function () {
            checkConn(conn);
          }).then(function () {});
        },
        /** The primary services with their characteristics and descriptors (and their handles). */
        services: function (conn) {
          return command('services', { conn: conn }, function () {
            checkConn(conn);
          }).then(function (reply) {
            return reply.services || [];
          });
        },
        /** Resolves with the value as an ArrayBuffer. */
        read: function (conn, handle) {
          return command('read', { conn: conn, handle: handle }, function () {
            checkConn(conn);
            checkHandle(handle);
          }).then(function (reply) {
            return toArrayBuffer(fromHex(reply.value));
          });
        },
        /** `options.response` (default true): a write request rather than a write command. */
        write: function (conn, handle, value, options) {
          var fields = { conn: conn, handle: handle, response: !(options && options.response === false) };
          return command('write', fields, function () {
            checkConn(conn);
            checkHandle(handle);
            fields.value = toHex(bytesOf(value));
          }).then(function () {});
        },
        /** Notifications of a characteristic value handle; `options`: enable (default true), indicate. */
        subscribe: function (conn, handle, options) {
          var given = options || {};
          var fields = { conn: conn, handle: handle, enable: given.enable !== false, indicate: !!given.indicate };
          return command('subscribe', fields, function () {
            checkConn(conn);
            checkHandle(handle);
          }).then(function () {});
        },
        /** Any command of the gateway protocol: resolves with its reply. */
        request: function (op, fields) {
          return command(String(op), fields || {});
        },
        onAdvertisement: on('advertisement'),
        onNotify: on('notify'),
        onDisconnected: on('disconnected'),
        onClose: on('close'),
        close: function () {
          pipe.close();
        },
      };
      return upgradeTo(state, '/v1/ble', 'oih-ble', readFrames).then(function (opened) {
        pipe = opened;
        pipe.onClose(end);
        return channel;
      });
    });
  }

  /** Serial ports on the gateway: list() and open(name, options). */
  var serial = {
    /**
     * The ports of the gateway with their USB ids: [{ name, description,
     * manufacturer, serialNumber, vid, pid }]. Fails with `unsupported` when
     * the gateway cannot list them (ask the user for the name instead).
     */
    list: function () {
      return attempt('serial', function () {
        return request(state, 'GET', '/v1/serial').then(function (result) {
          return (result && result.ports) || [];
        });
      });
    },
    /**
     * Opens a port. `options`: baudRate (115200), dataBits (8), stopBits (1),
     * parity ('none' | 'odd' | 'even'), rtscts, interCharacterTimeout (ms),
     * minimumReadSize (1), rs485 { enable, rtsHighDuringSend,
     * rtsHighAfterSend, rxDuringTx, delayRtsBeforeSend, delayRtsAfterSend }.
     * Resolves with { write(data), onMessage(listener({ message })),
     * onClose(listener), close() }.
     */
    open: function (name, options) {
      return attempt('serial', function () {
        var query = serialQuery(name, options);
        var messageListeners = [];
        var early = [];
        return upgradeTo(state, '/v1/serial?' + query, 'oih-serial', function (data) {
          var copy = toArrayBuffer(data);
          if (messageListeners.length === 0) {
            early.push(copy);
            return;
          }
          messageListeners.slice().forEach(function (listener) {
            listener({ message: copy });
          });
        }).then(function (pipe) {
          return {
            write: function (data) {
              pipe.write(bytesOf(data));
            },
            onMessage: function (listener) {
              if (typeof listener !== 'function') return;
              messageListeners.push(listener);
              var queued = early;
              early = [];
              queued.forEach(function (message) {
                listener({ message: message });
              });
            },
            onClose: pipe.onClose,
            close: pipe.close,
          };
        });
      });
    },
  };

  /**
   * Browses an mDNS service type on the gateway's network (or the local one).
   * `options.timeout` in milliseconds, 500 to 10000, default 3000. Resolves
   * with [{ name, type, domain, hostname, port, text, ttl, addripv4, addripv6 }].
   */
  function mdns(type, options) {
    return attempt('mdns', function () {
      var timeout = options && typeof options.timeout === 'number' ? options.timeout : 3000;
      return request(state, 'POST', '/v1/mdns', { type: String(type), timeout: timeout }).then(
        function (result) {
          return (result && result.services) || [];
        },
      );
    });
  }

  /**
   * n (1 to 1024) bytes from the app's secure random generator, as a
   * Uint8Array. Needs no channel. libs/crypto takes its seed from here when
   * the container has no wx.getRandomValues.
   */
  function random(n) {
    return attempt(null, function () {
      if (typeof n !== 'number' || n % 1 !== 0 || n < 1 || n > MAX_RANDOM) {
        throw LinkError('bad_request', 'n is an integer from 1 to ' + MAX_RANDOM);
      }
      return request(state, 'GET', '/v1/random?n=' + n, undefined, true).then(function (bytes) {
        if (bytes.length !== n) throw LinkError('failed', 'the link answered ' + bytes.length + ' random bytes');
        return bytes;
      });
    });
  }

  /**
   * Signs the user in to a vendor account in the system browser. `options`:
   * `url` the https address of the vendor's login page; `redirect` (optional)
   * the address the vendor sends the browser back to,
   * http://127.0.0.1:<port>/<path> or http://localhost:<port>/<path> with a
   * port from 1024 to 65535; `timeout` (optional) in milliseconds, at most
   * 900000, default 300000. The app listens on that port, then opens the
   * browser. Resolves with { id, listening, wait(), cancel() }: wait()
   * resolves with the full address the browser came back to (with its
   * ?code=… query), or null when the login expired, was cancelled or
   * replaced, or the app could not listen (`listening` false). Always offer
   * to paste the address as well: the app may never see it (iOS suspends it,
   * the port may be taken). Needs supports('authorize').
   */
  function authorize(options) {
    return attempt(null, function () {
      if (state.features.indexOf('link-authorize') < 0) {
        throw LinkError('unsupported', 'this app cannot open a login in the browser; update the OpenIoTHub app');
      }
      if (!options || typeof options !== 'object' || typeof options.url !== 'string') {
        throw LinkError('bad_request', 'authorize({ url, redirect, timeout })');
      }
      var body = { url: options.url };
      if (options.redirect !== undefined && options.redirect !== null) {
        if (typeof options.redirect !== 'string') throw LinkError('bad_request', 'redirect is a string');
        body.redirect = options.redirect;
      }
      if (options.timeout !== undefined && options.timeout !== null) {
        if (typeof options.timeout !== 'number') throw LinkError('bad_request', 'timeout is a number of milliseconds');
        body.timeout = options.timeout;
      }
      return request(state, 'POST', '/v1/authorize', body).then(function (started) {
        var path = '/v1/authorize/' + encodeURIComponent(String(started && started.id));
        var cancelled = false;
        var result = null;
        function wait() {
          if (result) return result;
          result = new Promise(function (resolve, reject) {
            function poll() {
              if (cancelled) return resolve(null);
              request(state, 'GET', path).then(
                function (answer) {
                  if (cancelled) return resolve(null);
                  if (answer && answer.state === 'waiting') return poll();
                  resolve(answer && answer.state === 'done' && typeof answer.url === 'string' ? answer.url : null);
                },
                function (error) {
                  if (cancelled || error.code === 'not_found') return resolve(null);
                  reject(error);
                },
              );
            }
            poll();
          });
          return result;
        }
        return {
          id: started.id,
          listening: started.listening === true,
          wait: wait,
          /** Stops waiting; wait() then resolves with null. */
          cancel: function () {
            if (cancelled) return Promise.resolve();
            cancelled = true;
            return request(state, 'DELETE', path).then(
              function () {},
              function () {},
            );
          },
        };
      });
    });
  }

  /** { gateway, lan, via, network, capabilities } of this launch. */
  function gateway() {
    return attempt(null, function () {
      return request(state, 'GET', '/v1/gateway');
    });
  }

  function config(deviceId) {
    var query = deviceId === undefined ? '' : '?device=' + encodeURIComponent(String(deviceId));
    function path(name) {
      if (typeof name !== 'string' || name === '') throw LinkError('bad_request', 'a config name is a string');
      return '/v1/config/' + encodeURIComponent(name) + query;
    }
    var api = {
      /** The value stored under `name`, or null. */
      get: function (name) {
        return attempt(null, function () {
          return request(state, 'GET', path(name)).then(
            function (result) {
              return result ? result.value : null;
            },
            function (error) {
              if (error.code === 'not_found') return null;
              throw error;
            },
          );
        });
      },
      /** Every value of this scope: { name: value }. */
      all: function () {
        return attempt(null, function () {
          return request(state, 'GET', '/v1/config' + query).then(function (result) {
            return (result && result.values) || {};
          });
        });
      },
      /** Stores any JSON value; synced to the user's other phones. */
      set: function (name, value) {
        return attempt(null, function () {
          return request(state, 'PUT', path(name), { value: value === undefined ? null : value }).then(
            function () {},
          );
        });
      },
      remove: function (name) {
        return attempt(null, function () {
          return request(state, 'DELETE', path(name)).then(function () {});
        });
      },
    };
    if (deviceId === undefined) {
      /** The values this mini program keeps for one device of the account. */
      api.device = function (id) {
        return config(checkDeviceId(id));
      };
    }
    return api;
  }

  /**
   * The device records of this mini program: devices the user added with it,
   * listed by the app with the user's devices on every phone of the account.
   * A record is { v, updated, id, plugin, name, gateway, room, hints }, with
   * via: 'cloud' when the device is reached through the internet; a newer app
   * may add other members.
   */
  function devices() {
    function path(id) {
      return '/v1/devices/' + checkDeviceId(id);
    }
    function fields(source, create) {
      if (!source || typeof source !== 'object' || Array.isArray(source)) {
        throw LinkError('bad_request', create ? 'add({ name, room, hints })' : 'update(id, { name, room, hints })');
      }
      var body = {};
      if (create || source.name !== undefined) {
        if (typeof source.name !== 'string') throw LinkError('bad_request', 'name is a string');
        body.name = source.name;
      }
      if (source.room !== undefined) {
        if (typeof source.room !== 'string') throw LinkError('bad_request', 'room is a string');
        body.room = source.room;
      }
      if (source.hints !== undefined) {
        if (!source.hints || typeof source.hints !== 'object' || Array.isArray(source.hints)) {
          throw LinkError('bad_request', 'hints is an object');
        }
        body.hints = source.hints;
      }
      return body;
    }
    function record(result) {
      return result ? result.device : null;
    }
    return {
      /** Every record of this mini program. */
      list: function () {
        return attempt(null, function () {
          return request(state, 'GET', '/v1/devices').then(function (result) {
            return (result && result.devices) || [];
          });
        });
      },
      /** A new record; the host picks its id and sets plugin and gateway. */
      add: function (device) {
        return attempt(null, function () {
          return request(state, 'POST', '/v1/devices', fields(device, true)).then(record);
        });
      },
      /** The record with this id, or null. */
      get: function (id) {
        return attempt(null, function () {
          return request(state, 'GET', path(id)).then(record, function (error) {
            if (error.code === 'not_found') return null;
            throw error;
          });
        });
      },
      /** Replaces the members given (name, room, hints); resolves with the record. */
      update: function (id, patch) {
        return attempt(null, function () {
          return request(state, 'PUT', path(id), fields(patch, false)).then(record);
        });
      },
      /** Removes the record and the values of config.device(id). */
      remove: function (id) {
        return attempt(null, function () {
          return request(state, 'DELETE', path(id)).then(function () {});
        });
      },
    };
  }

  if (state) {
    var root = globalObject();
    if (root) root[RANDOM_HOOK] = random;
  }

  return {
    available: state !== null,
    gateway: state ? state.gateway : '',
    lan: state ? state.lan : false,
    /**
     * 'cloud' when the launch is on the cloud route (tcp reaches the
     * internet, not a local network; records added are cloud records),
     * 'local' otherwise.
     */
    via: state ? state.via : 'local',
    network: state ? state.network.slice() : [],
    /** The id of the device record this launch was opened from, or ''. */
    device: state ? state.device : '',
    has: function (channel) {
      return state !== null && state.network.indexOf(channel) >= 0;
    },
    /**
     * Whether the app knows a feature of the link: 'tls', 'ble', 'serial',
     * 'multicast', 'random', 'cloud', 'authorize' (or their requires.host
     * names, 'link-tls' …).
     * False for everything in an app older than this list. Whether the
     * gateway of this launch has the hardware shows in info().capabilities.
     */
    supports: function (feature) {
      if (state === null) return false;
      var name = featureName(feature);
      return name === 'link' || state.features.indexOf(name) >= 0;
    },
    features: state ? state.features.slice() : [],
    info: gateway,
    random: random,
    authorize: authorize,
    tcp: tcp,
    datagram: datagram,
    ble: ble,
    serial: serial,
    mdns: mdns,
    config: config(),
    devices: devices(),
  };
}

function checkDeviceId(id) {
  if (typeof id !== 'string' || !DEVICE_ID.test(id)) {
    throw LinkError('bad_request', 'a device id has 1 to 64 letters, digits, "_" or "-"');
  }
  return id;
}

/**
 * The link of a launch context (`oih.context`). Always returns an object;
 * `available` is false when the app is older than the link or could not
 * start it, and every call then fails with the code `unsupported`.
 */
function of(context) {
  return create(context);
}

module.exports = {
  of: of,
  channels: CHANNELS.slice(),
  parseIPv6: parseIPv6,
  formatIPv6: formatIPv6,
};
