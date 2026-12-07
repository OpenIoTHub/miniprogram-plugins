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
    var byte = bytes[i++];
    var code;
    if (byte < 0x80) {
      code = byte;
    } else if (byte >= 0xc0 && byte < 0xe0) {
      code = ((byte & 0x1f) << 6) | (bytes[i++] & 0x3f);
    } else if (byte >= 0xe0 && byte < 0xf0) {
      code = ((byte & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    } else {
      code =
        ((byte & 0x07) << 18) |
        ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) |
        (bytes[i++] & 0x3f);
    }
    out += String.fromCodePoint(code);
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

/** Picks a text: exact language tag, same language, English, anything. */
function localize(texts) {
  if (texts === null || texts === undefined) return '';
  if (typeof texts === 'string') return texts;
  var locale = state.context && state.context.app ? state.context.app.locale : 'en';
  var tag = String(locale || 'en').replace(/_/g, '-').toLowerCase();
  var language = tag.split('-')[0];
  var tags = {};
  var keys = Object.keys(texts);
  for (var i = 0; i < keys.length; i++) tags[keys[i].toLowerCase()] = texts[keys[i]];
  if (tags[tag] !== undefined) return tags[tag];
  if (tags[language] !== undefined) return tags[language];
  for (var j = 0; j < keys.length; j++) {
    if (keys[j].toLowerCase().split('-')[0] === language) return texts[keys[j]];
  }
  if (tags.en !== undefined) return tags.en;
  return keys.length > 0 ? texts[keys[0]] : '';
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
 * must be listed in permissions.ports of oih.plugin.json.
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

/** wx.connectSocket to the device; returns the SocketTask. */
function webSocket(path, options) {
  var settings = options || {};
  var target = address(settings);
  var scheme = settings.tls ? 'wss' : 'ws';
  return wxApi().connectSocket({
    url: scheme + '://' + authority(target) + devicePath(path),
    protocols: settings.protocols,
    header: settings.header,
  });
}

/** wx.createTCPSocket connected to the device; returns the TCPSocket. */
function tcp(options) {
  var target = address(options);
  var socket = wxApi().createTCPSocket();
  socket.connect({ address: target.host, port: target.port });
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
