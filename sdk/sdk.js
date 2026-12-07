/*! OpenIoTHub mini program SDK, apiLevel 1
 * https://github.com/OpenIoTHub/miniprogram-plugins/blob/main/docs/API.md
 *
 * The host serves this file at `_oih/sdk.js` with the launch context filled in:
 *   <script src="_oih/sdk.js"></script>
 * After that `window.oih` is available synchronously.
 */
(function (global) {
  'use strict';
  if (global.oih) return;

  var context = /*__OIH_CONTEXT__*/null;
  if (!context) {
    throw new Error('oih: sdk.js must be loaded from the host (_oih/sdk.js)');
  }
  var base = context.baseUrl;
  var wsBase = base.replace(/^http/, 'ws');

  function OihError(code, message) {
    var error = new Error(message || code);
    error.name = 'OihError';
    error.code = code;
    return error;
  }

  function portOf(options) {
    var port = options && options.port;
    if (port == null) return '';
    port = Number(port);
    if (!(port >= 1 && port <= 65535) || port !== Math.floor(port)) {
      throw OihError('bad_request', 'invalid port');
    }
    return '@' + port;
  }

  function devicePath(path) {
    path = path == null ? '/' : String(path);
    return path.charAt(0) === '/' ? path : '/' + path;
  }

  /** Calls a host method: POST _oih/api/<method>. */
  function call(method, args) {
    return fetch(base + '_oih/api/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args || {})
    }).then(function (response) {
      return response.json();
    }).then(function (body) {
      if (!body || body.ok !== true) {
        var error = (body && body.error) || {};
        throw OihError(error.code || 'failed', error.message);
      }
      return body.result;
    }, function (error) {
      // The session is gone (the page outlived it) or the answer was not JSON.
      throw OihError('failed', 'the host did not answer: ' + error.message);
    });
  }

  // ---------------------------------------------------------------- device

  var device = {
    /** Same-origin URL that reaches `path` on the device over HTTP(S). */
    url: function (path, options) {
      var kind = options && options.https ? 'https' : 'http';
      return base + '_oih/' + kind + portOf(options) + devicePath(path);
    },

    /** fetch() against the device. Resolves to a normal Response. */
    fetch: function (path, init, options) {
      return fetch(device.url(path, options), init);
    },

    /** Requests `path` and parses the JSON body; rejects on a status outside 2xx. */
    json: function (path, init, options) {
      return device.fetch(path, init, options).then(function (response) {
        if (!response.ok) {
          throw OihError('http_' + response.status,
            'the device answered HTTP ' + response.status);
        }
        return response.json();
      });
    },

    /** WebSocket to a WebSocket endpoint of the device. */
    webSocket: function (path, protocols, options) {
      var kind = options && options.tls ? 'wss' : 'ws';
      var url = wsBase + '_oih/' + kind + portOf(options) + devicePath(path);
      return protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    },

    /**
     * Raw TCP connection to the device, carried over a WebSocket: every
     * message you send is written to the connection, received bytes arrive as
     * ArrayBuffer messages. Close code 1000 = closed by the device,
     * 4500 = could not connect, 4501 = connection error.
     */
    tcp: function (options) {
      var socket = new WebSocket(wsBase + '_oih/tcp' + portOf(options), 'binary');
      socket.binaryType = 'arraybuffer';
      return socket;
    },

    /** UDP to the device over a WebSocket: one message is one datagram. */
    udp: function (options) {
      var socket = new WebSocket(wsBase + '_oih/udp' + portOf(options), 'binary');
      socket.binaryType = 'arraybuffer';
      return socket;
    },

    /** Makes sure another port of the device can be reached (needs permissions.ports). */
    reach: function (port) {
      return call('device.reach', { port: Number(port) });
    },

    /** Gives the device a new display name in the app. */
    rename: function (name) {
      return call('device.rename', { name: String(name) }).then(function (result) {
        context.endpoint.name = result.name;
        return result.name;
      });
    }
  };

  // ---------------------------------------------------------------- ui

  var ui = {
    setTitle: function (title) {
      return call('ui.setTitle', { title: String(title) });
    },
    toast: function (message, options) {
      return call('ui.toast', {
        message: String(message),
        error: !!(options && options.error)
      });
    },
    close: function () { return call('ui.close'); },
    copy: function (text) { return call('ui.copy', { text: String(text) }); },
    showDeviceInfo: function () { return call('ui.showDeviceInfo'); },
    /** Asks the user, then opens the link outside the app. */
    openExternal: function (url) {
      return call('ui.openExternal', { url: String(url) }).then(function (result) {
        return result.opened;
      });
    }
  };

  // ---------------------------------------------------------------- storage

  function storage(scope) {
    return {
      get: function (key) {
        return call('storage.get', { scope: scope, key: String(key) })
          .then(function (result) { return result.value; });
      },
      set: function (key, value) {
        return call('storage.set', {
          scope: scope,
          key: String(key),
          value: value === undefined ? null : value
        });
      },
      remove: function (key) {
        return call('storage.remove', { scope: scope, key: String(key) });
      },
      keys: function () {
        return call('storage.keys', { scope: scope })
          .then(function (result) { return result.keys; });
      },
      clear: function () { return call('storage.clear', { scope: scope }); }
    };
  }

  var pluginStorage = storage('plugin');
  /** Same API, but every device has its own values. */
  pluginStorage.device = storage('device');

  // ---------------------------------------------------------------- language and theme

  var locale = context.app.locale;

  /** Picks the text for the app language from {en: '…', zh: '…', 'zh-TW': '…'}. */
  function localize(texts) {
    if (texts == null) return '';
    if (typeof texts === 'string') return texts;
    var map = {};
    Object.keys(texts).forEach(function (key) {
      map[key.replace(/_/g, '-').toLowerCase()] = texts[key];
    });
    var tag = locale.replace(/_/g, '-').toLowerCase();
    if (map[tag] != null) return map[tag];
    var parts = tag.split('-');
    if (parts.length > 2 && map[parts[0] + '-' + parts[parts.length - 1]] != null) {
      return map[parts[0] + '-' + parts[parts.length - 1]];
    }
    if (map[parts[0]] != null) return map[parts[0]];
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].split('-')[0] === parts[0]) return map[keys[i]];
    }
    if (map.en != null) return map.en;
    return keys.length ? map[keys[0]] : '';
  }

  // The colours of the app as CSS variables: --oih-primary, --oih-on-surface, …
  (function applyTheme() {
    var theme = context.theme;
    var root = document.documentElement;
    Object.keys(theme).forEach(function (name) {
      var value = theme[name];
      if (typeof value !== 'string') return;
      var css = name.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); });
      root.style.setProperty('--oih-' + css, value);
    });
    root.setAttribute('data-oih-theme', theme.dark ? 'dark' : 'light');
    root.style.colorScheme = theme.dark ? 'dark' : 'light';
    if (!root.getAttribute('lang')) root.setAttribute('lang', locale.replace(/_/g, '-'));
  })();

  global.oih = {
    apiLevel: context.apiLevel,
    context: context,
    endpoint: context.endpoint,
    locale: locale,
    localize: localize,
    device: device,
    ui: ui,
    storage: pluginStorage,
    call: call,
    OihError: OihError
  };
})(window);
