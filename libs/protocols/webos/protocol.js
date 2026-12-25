// LG webOS SSAP over a WebSocket. Written from the public channel: a JSON
// message with type, id, uri and payload. The signed manifest is the sample
// registration published for the remote app; newer firmware rejects that
// certificate, and registration is then sent again without the signature.
// No client library is copied.

'use strict';

var net = require('../../net/index.js');

// PAUSE, VOLUME_SET, VOLUME_MUTE, TURN_ON, TURN_OFF, VOLUME_STEP, SELECT_SOURCE, STOP, PLAY.
var FEATURES = 1 + 4 + 8 + 128 + 256 + 1024 + 2048 + 4096 + 16384;

var PUBLIC_PERMISSIONS = [
  'LAUNCH', 'LAUNCH_WEBAPP', 'APP_TO_APP', 'CLOSE', 'TEST_OPEN', 'TEST_PROTECTED',
  'CONTROL_AUDIO', 'CONTROL_DISPLAY', 'CONTROL_INPUT_JOYSTICK', 'CONTROL_INPUT_MEDIA_RECORDING',
  'CONTROL_INPUT_MEDIA_PLAYBACK', 'CONTROL_INPUT_TV', 'CONTROL_POWER', 'READ_APP_STATUS',
  'READ_CURRENT_CHANNEL', 'READ_INPUT_DEVICE_LIST', 'READ_NETWORK_STATE', 'READ_RUNNING_APPS',
  'READ_TV_CHANNEL_LIST', 'WRITE_NOTIFICATION_TOAST', 'READ_POWER_STATE', 'READ_COUNTRY_INFO',
  'READ_SETTINGS', 'CONTROL_TV_SCREEN', 'CONTROL_TV_STANBY', 'CONTROL_FAVORITE_GROUP',
  'CONTROL_USER_INFO', 'CHECK_BLUETOOTH_DEVICE', 'CONTROL_BLUETOOTH', 'CONTROL_TIMER_INFO',
  'STB_INTERNAL_CONNECTION', 'CONTROL_RECORDING', 'READ_RECORDING_STATE', 'WRITE_RECORDING_LIST',
  'READ_RECORDING_LIST', 'READ_RECORDING_SCHEDULE', 'WRITE_RECORDING_SCHEDULE',
  'READ_STORAGE_DEVICE_LIST', 'READ_TV_PROGRAM_INFO', 'CONTROL_BOX_CHANNEL',
  'READ_TV_ACR_AUTH_TOKEN', 'READ_TV_CONTENT_STATE', 'READ_TV_CURRENT_TIME',
  'ADD_LAUNCHER_CHANNEL', 'SET_CHANNEL_SKIP', 'RELEASE_CHANNEL_SKIP', 'CONTROL_CHANNEL_BLOCK',
  'DELETE_SELECT_CHANNEL', 'CONTROL_CHANNEL_GROUP', 'SCAN_TV_CHANNELS', 'CONTROL_TV_POWER',
  'CONTROL_WOL',
];

var SIGNED_PERMISSIONS = [
  'TEST_SECURE', 'CONTROL_INPUT_TEXT', 'CONTROL_MOUSE_AND_KEYBOARD', 'READ_INSTALLED_APPS',
  'READ_LGE_SDX', 'READ_NOTIFICATIONS', 'SEARCH', 'WRITE_SETTINGS', 'WRITE_NOTIFICATION_ALERT',
  'CONTROL_POWER', 'READ_CURRENT_CHANNEL', 'READ_RUNNING_APPS', 'READ_UPDATE_INFO',
  'UPDATE_FROM_REMOTE_APP', 'READ_LGE_TV_INPUT_EVENTS', 'READ_TV_CURRENT_TIME',
];

var SAMPLE_SIGNATURE = 'eyJhbGdvcml0aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbmctY2VydCIsInNpZ25hdHVyZVZlcnNpb24iOjF9.hrVRgjCwXVvE2OOSpDZ58hR+59aFNwYDyjQgKk3auukd7pcegmE2CzPCa0bJ0ZsRAcKkCTJrWo5iDzNhMBWRyaMOv5zWSrthlf7G128qvIlpMT0YNY+n/FaOHE73uLrS/g7swl3/qH/BGFG2Hu4RlL48eb3lLKqTt2xKHdCs6Cd4RMfJPYnzgvI4BNrFUKsjkcu+WD4OO2A27Pq1n50cMchmcaXadJhGrOqH5YmHdOCj5NSHzJYrsW0HPlpuAx/ECMeIZYDh6RMqaFM2DXzdKX9NmmyqzJ3o/0lkk/N97gfVRLW5hA29yeAwaCViZNCP8iC9aO0q9fQojoa7NQnAtw==';

/** Six address bytes from `aa:bb:cc:dd:ee:ff` or `aabbccddeeff`, or null. */
function macBytes(text) {
  var hex = String(text || '').replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 12) return null;
  var out = new Uint8Array(6);
  for (var i = 0; i < 6; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/** The Wake-on-LAN magic packet: six 0xFF bytes, then the MAC sixteen times. */
function magicPacket(mac) {
  var address = macBytes(mac);
  if (!address) throw WebosError('invalid', 'the TV address is not a MAC');
  var out = new Uint8Array(102);
  for (var i = 0; i < 6; i++) out[i] = 0xff;
  for (var n = 0; n < 16; n++) out.set(address, 6 + n * 6);
  return out;
}

/** A MAC from `connectionmanager/getinfo`. A connected interface wins. */
function macOf(payload) {
  var groups = [
    payload && payload.wiredInfo,
    payload && payload.wifiInfo,
    payload && payload.wired,
    payload && payload.wifi,
  ];
  var fallback = null;
  for (var i = 0; i < groups.length; i++) {
    var group = groups[i];
    if (!group || !group.macAddress || !macBytes(group.macAddress)) continue;
    if (!fallback) fallback = group.macAddress;
    if (group.state === 'connected') return group.macAddress;
  }
  return fallback;
}

/** Send the magic packet to the broadcast address, port 9. */
function wake(link, mac) {
  var packet = magicPacket(mac);
  if (!link || typeof link.datagram !== 'function') {
    return Promise.reject(WebosError('unsupported', 'this app cannot send a wake packet'));
  }
  if (typeof link.supports === 'function' && link.supports('datagram') === false) {
    return Promise.reject(WebosError('unsupported', 'this app cannot send a wake packet'));
  }
  return link.datagram().then(function (channel) {
    try {
      channel.send('255.255.255.255', 9, packet);
    } finally {
      channel.close();
    }
  });
}

function WebosError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function uniqueSorted(lists) {
  var seen = {};
  var out = [];
  for (var l = 0; l < lists.length; l++) {
    for (var i = 0; i < lists[l].length; i++) {
      var name = lists[l][i];
      if (seen[name]) continue;
      seen[name] = true;
      out.push(name);
    }
  }
  out.sort();
  return out;
}

/** The registration manifest. `signed` false drops the certificate newer TVs reject. */
function manifest(signed) {
  var body = { appVersion: '1.1', manifestVersion: 1, permissions: PUBLIC_PERMISSIONS.slice() };
  if (!signed) {
    body.permissions = uniqueSorted([PUBLIC_PERMISSIONS, SIGNED_PERMISSIONS]);
    return body;
  }
  body.signatures = [{ signature: SAMPLE_SIGNATURE, signatureVersion: 1 }];
  body.signed = {
    appId: 'com.lge.test',
    created: '20140509',
    localizedAppNames: { '': 'LG Remote App', 'ko-KR': '리모컨 앱', 'zxx-XX': 'ЛГ Rэмotэ AПП' },
    localizedVendorNames: { '': 'LG Electronics' },
    permissions: SIGNED_PERMISSIONS.slice(),
    serial: '2f930e2d2cfe083771f68e4fe7bb07',
    vendorId: 'com.lge',
  };
  return body;
}

/** One `register` message. `key` is omitted the first time. */
function registerMessage(key, signed) {
  var payload = { forcePairing: false, pairingType: 'PROMPT', manifest: manifest(signed !== false) };
  if (key) payload['client-key'] = key;
  return { type: 'register', id: 'register', payload: payload };
}

/**
 * What a registration reply means: `{ prompt: true }`, `{ key }`,
 * `{ blacklist: true, error }` or `{ error }`.
 */
function registrationOf(message) {
  if (!message || message.type === 'error') {
    var text = (message && message.error) || 'the TV refused';
    if (/blacklist/i.test(String(text))) return { blacklist: true, error: text };
    return { error: text };
  }
  var payload = message.payload || {};
  if (message.type === 'registered' || typeof payload['client-key'] === 'string') {
    return { key: payload['client-key'] || null };
  }
  if (payload.pairingType === 'PROMPT') return { prompt: true };
  if (payload.returnValue === false) return { error: payload.errorText || 'the TV refused' };
  return { pending: true };
}

/** `{ level, muted }` from an audio payload. `level` is 0 to 1. */
function volumeOf(payload) {
  var volume = payload && payload.volume;
  return {
    level: typeof volume === 'number' ? Math.round(volume) / 100 : null,
    muted: !!(payload && (payload.muted === true || payload.mute === true)),
  };
}

function inputsOf(payload) {
  var devices = payload && (payload.devices || payload.inputList) || [];
  var out = [];
  for (var i = 0; i < devices.length; i++) {
    if (!devices[i] || !devices[i].id) continue;
    out.push({ id: devices[i].id, label: devices[i].label || devices[i].id, kind: 'input' });
  }
  return out;
}

function appsOf(payload) {
  var points = payload && (payload.launchPoints || payload.apps) || [];
  var out = [];
  for (var i = 0; i < points.length; i++) {
    if (!points[i] || !points[i].id) continue;
    out.push({ id: points[i].id, label: points[i].title || points[i].id, kind: 'app' });
  }
  return out;
}

function blankView(name) {
  return {
    name: name || 'LG webOS',
    volume: { level: null, muted: false },
    inputs: [],
    apps: [],
    appId: null,
    title: null,
    power: true,
  };
}

/** Fills `view` from one SSAP payload. Returns the view. */
function applyPayload(view, uri, payload) {
  if (uri === 'ssap://audio/getVolume' || uri === 'ssap://audio/setVolume' || uri === 'ssap://audio/setMute') {
    var volume = volumeOf(payload);
    if (volume.level !== null) view.volume.level = volume.level;
    if (payload && (payload.muted !== undefined || payload.mute !== undefined)) view.volume.muted = volume.muted;
  } else if (uri === 'ssap://com.webos.applicationManager/getForegroundAppInfo') {
    view.appId = payload && payload.appId ? payload.appId : null;
    view.title = payload ? payload.title || payload.appId || null : null;
  } else if (uri === 'ssap://tv/getExternalInputList') {
    view.inputs = inputsOf(payload);
  } else if (uri === 'ssap://com.webos.applicationManager/listLaunchPoints') {
    view.apps = appsOf(payload);
  }
  return view;
}

/** Labels for inputs and apps, and the label of the foreground app. */
function sourcesOf(view) {
  var byLabel = {};
  var list = [];
  function add(item) {
    var label = item.label;
    if (Object.prototype.hasOwnProperty.call(byLabel, label)) label = item.label + ' (' + item.id + ')';
    byLabel[label] = { id: item.id, kind: item.kind };
    list.push(label);
  }
  var inputs = view.inputs || [];
  var apps = view.apps || [];
  for (var i = 0; i < inputs.length; i++) add(inputs[i]);
  for (var a = 0; a < apps.length; a++) add(apps[a]);
  var current = null;
  var labels = Object.keys(byLabel);
  for (var n = 0; n < labels.length; n++) {
    if (byLabel[labels[n]].id === view.appId) current = labels[n];
  }
  return { list: list, current: current, byLabel: byLabel };
}

function entityOf(view) {
  var sources = sourcesOf(view);
  var attributes = {
    supported_features: FEATURES,
    device_class: 'tv',
    is_volume_muted: view.volume.muted === true,
    source_list: sources.list,
    source: sources.current,
    media_title: view.title,
    app_name: view.title,
  };
  if (typeof view.volume.level === 'number') attributes.volume_level = view.volume.level;
  return {
    entityId: 'media_player.webos',
    name: view.name,
    deviceId: 'webos',
    state: view.power === false ? 'off' : 'on',
    attributes: attributes,
  };
}

function Session(link, host) {
  this.link = link;
  this.host = host;
  this.signed = true;
  this.secure = false;
  this.key = null;
  this.socket = null;
  this.waiters = {};
  this.uris = {};
  this.n = 0;
  this.view = blankView();
  this.onStatus = null;
  this.onPrompt = null;
  this.closed = false;
}

Session.prototype.tlsOk = function () {
  return !!(this.link && typeof this.link.supports === 'function' && this.link.supports('tls') === true);
};

Session.prototype.send = function (message) {
  if (this.socket) this.socket.send(JSON.stringify(message));
};

Session.prototype.handle = function (text) {
  var message;
  try {
    message = JSON.parse(text);
  } catch (error) {
    return;
  }
  if (message.id && this.uris[message.id]) applyPayload(this.view, this.uris[message.id], message.payload || {});
  if (message.id && this.uris[message.id] && typeof this.onStatus === 'function') this.onStatus(this.view);
  var wait = message.id ? this.waiters[message.id] : null;
  if (!wait) return;
  if (message.id === 'register') {
    this.onRegister(message, wait);
    return;
  }
  delete this.waiters[message.id];
  if (message.type === 'error' || (message.payload && message.payload.returnValue === false)) {
    wait.reject(WebosError('refused', message.error || (message.payload && message.payload.errorText) || 'the TV refused'));
  } else {
    wait.resolve(message.payload || {});
  }
};

Session.prototype.onRegister = function (message, wait) {
  var result = registrationOf(message);
  if (result.prompt) {
    if (typeof this.onPrompt === 'function') this.onPrompt();
    return;
  }
  delete this.waiters.register;
  if (wait.timer) clearTimeout(wait.timer);
  if (result.blacklist) {
    var blocked = WebosError('blacklist', result.error);
    wait.reject(blocked);
    return;
  }
  if (result.error) {
    wait.reject(WebosError('refused', result.error));
    return;
  }
  if (result.key) this.key = result.key;
  wait.resolve(this.key);
};

Session.prototype.register = function (key) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var wait = {
      resolve: resolve,
      reject: reject,
      timer: setTimeout(function () {
        delete self.waiters.register;
        reject(WebosError('timeout', 'accept the connection on the TV'));
      }, 60000),
    };
    self.waiters.register = wait;
    self.send(registerMessage(key, self.signed));
  });
};

Session.prototype.command = function (uri, payload) {
  var id = 'c' + ++this.n;
  this.uris[id] = uri;
  var message = { type: 'request', id: id, uri: uri };
  if (payload) message.payload = payload;
  var self = this;
  return new Promise(function (resolve, reject) {
    var wait = {
      resolve: function (value) {
        clearTimeout(wait.timer);
        resolve(value);
      },
      reject: function (error) {
        clearTimeout(wait.timer);
        reject(error);
      },
      timer: setTimeout(function () {
        delete self.waiters[id];
        reject(WebosError('timeout', 'the TV did not answer'));
      }, 8000),
    };
    self.waiters[id] = wait;
    self.send(message);
  });
};

Session.prototype.subscribe = function (uri) {
  var id = 's' + ++this.n;
  this.uris[id] = uri;
  this.send({ type: 'subscribe', id: id, uri: uri });
};

Session.prototype.subscribeAll = function () {
  this.subscribe('ssap://audio/getVolume');
  this.subscribe('ssap://com.webos.applicationManager/getForegroundAppInfo');
  return Promise.all([
    this.command('ssap://tv/getExternalInputList').catch(function () { return {}; }),
    this.command('ssap://com.webos.applicationManager/listLaunchPoints').catch(function () { return {}; }),
  ]);
};

Session.prototype.rememberMac = function () {
  var self = this;
  return this.command('ssap://com.webos.service.connectionmanager/getinfo').then(function (payload) {
    var mac = macOf(payload);
    if (mac) self.mac = mac;
    return mac;
  }).catch(function () {
    return null;
  });
};

Session.prototype.closeSocket = function () {
  var socket = this.socket;
  this.socket = null;
  if (!socket) return;
  try {
    socket.close();
  } catch (error) {
    // Already closed.
  }
};

Session.prototype.connect = function (secure) {
  var self = this;
  if (secure && !this.tlsOk()) return Promise.reject(WebosError('unsupported', 'this app cannot make TLS connections'));
  this.closeSocket();
  this.secure = !!secure;
  var task = net.webSocket(this.link, {
    host: this.host,
    port: secure ? 3001 : 3000,
    path: '/',
    timeout: 8000,
    tls: secure ? 'insecure' : undefined,
  });
  this.socket = task;
  return new Promise(function (resolve, reject) {
    var settled = false;
    function finish(error) {
      if (settled) return;
      settled = true;
      if (self._open && self._open.task === task) self._open = null;
      if (error) reject(error);
      else resolve();
    }
    self._open = {
      task: task,
      reject: function (error) {
        finish(error);
      },
    };
    task.onOpen(function () {
      if (self.socket !== task) return;
      finish(null);
    });
    task.onError(function (event) {
      if (self.socket !== task) return;
      finish(WebosError('unreachable', (event && event.errMsg) || 'the TV did not connect'));
    });
    task.onClose(function () {
      if (self.socket !== task) return;
      self.socket = null;
      if (!settled) {
        finish(WebosError('closed', 'the TV closed the connection'));
        return;
      }
      self.failOpen();
    });
    task.onMessage(function (event) {
      if (self.socket !== task) return;
      if (typeof event.data === 'string') self.handle(event.data);
    });
  });
};

Session.prototype.failOpen = function () {
  var ids = Object.keys(this.waiters);
  var saved = this.waiters;
  this.waiters = {};
  var error = WebosError('closed', 'the TV closed the connection');
  for (var i = 0; i < ids.length; i++) {
    if (saved[ids[i]].timer) clearTimeout(saved[ids[i]].timer);
    saved[ids[i]].reject(error);
  }
};

Session.prototype.pair = function (key) {
  var self = this;
  return this.register(key).catch(function (error) {
    if (error.code !== 'blacklist' || self.signed === false) throw error;
    self.signed = false;
    return self.connect(self.secure).then(function () {
      return self.register(key);
    });
  });
};

Session.prototype.start = function (key) {
  var self = this;
  var open = this.tlsOk()
    ? this.connect(true).catch(function () { return self.connect(false); })
    : this.connect(false);
  return open.then(function () {
    return self.pair(key);
  }).then(function (saved) {
    return self.subscribeAll().then(function () { return saved; });
  });
};

Session.prototype.close = function () {
  this.closed = true;
  if (this._open) this._open.reject(WebosError('closed', 'the TV closed the connection'));
  this.failOpen();
  this.closeSocket();
};

function clampLevel(level) {
  if (typeof level !== 'number' || isNaN(level)) return 0;
  if (level < 0) level = 0;
  if (level > 1) level = 1;
  return Math.round(level * 100);
}

function Hub(options) {
  this.store = options.store;
  this.session = new Session(options.link, options.host);
  this.session.view.name = options.name || 'LG webOS';
  this.sources = {};
  this.mac = options.mac || null;
  this.onMac = null;
  var self = this;
  this.session.onStatus = function () {
    self.show();
  };
  this.store.handle(function (call) {
    return self.carryOut(call);
  });
}

Hub.prototype.show = function () {
  var entity = entityOf(this.session.view);
  this.sources = sourcesOf(this.session.view).byLabel;
  if (!this.store.get(entity.entityId)) {
    this.store.setDevice({ deviceId: 'webos', name: this.session.view.name, manufacturer: 'LG' });
    this.store.add(entity);
  } else {
    this.store.update({ entityId: entity.entityId, state: entity.state, available: true, attributes: entity.attributes });
  }
};

Hub.prototype.showOff = function () {
  this.session.view.power = false;
  this.show();
};

Hub.prototype.start = function (key) {
  var self = this;
  return this.session.start(key).then(function (saved) {
    self.session.view.power = true;
    return self.session.rememberMac().then(function (mac) {
      if (mac) self.mac = mac;
      if (mac && typeof self.onMac === 'function') return Promise.resolve(self.onMac(mac)).then(function () { return saved; });
      return saved;
    });
  }).then(function (saved) {
    self.show();
    return saved;
  });
};

Hub.prototype.carryOut = function (call) {
  if (call.entityId !== 'media_player.webos') {
    return Promise.reject(WebosError('not_found', 'that entity is not the TV'));
  }
  var data = call.data || {};
  var session = this.session;
  switch (call.service) {
    case 'turn_on':
      var hub = this;
      return wake(session.link, this.mac || session.mac).then(function () {
        session.view.power = true;
        hub.show();
      });
    case 'turn_off':
      return session.command('ssap://system/turnOff');
    case 'volume_set':
      return session.command('ssap://audio/setVolume', { volume: clampLevel(data.volume_level) });
    case 'volume_mute':
      return session.command('ssap://audio/setMute', { mute: data.is_volume_muted === true });
    case 'volume_up':
      return session.command('ssap://audio/volumeUp');
    case 'volume_down':
      return session.command('ssap://audio/volumeDown');
    case 'media_play':
      return session.command('ssap://media.controls/play');
    case 'media_pause':
      return session.command('ssap://media.controls/pause');
    case 'media_play_pause':
      return session.command('ssap://media.controls/play');
    case 'media_stop':
      return session.command('ssap://media.controls/stop');
    case 'select_source':
      return this.select(data.source);
    default:
      return Promise.reject(WebosError('not_supported', call.service + ' is not supported'));
  }
};

Hub.prototype.select = function (label) {
  var source = this.sources[label];
  if (!source) return Promise.reject(WebosError('not_found', 'that source is not on the TV'));
  if (source.kind === 'input') return this.session.command('ssap://tv/switchInput', { inputId: source.id });
  return this.session.command('ssap://system.launcher/launch', { id: source.id });
};

Hub.prototype.close = function () {
  this.store.handle(null);
  this.session.close();
};

function createHub(options) {
  return new Hub(options);
}

module.exports = {
  FEATURES: FEATURES,
  manifest: manifest,
  registerMessage: registerMessage,
  registrationOf: registrationOf,
  volumeOf: volumeOf,
  inputsOf: inputsOf,
  appsOf: appsOf,
  applyPayload: applyPayload,
  sourcesOf: sourcesOf,
  entityOf: entityOf,
  macBytes: macBytes,
  magicPacket: magicPacket,
  macOf: macOf,
  wake: wake,
  blankView: blankView,
  Session: Session,
  createHub: createHub,
  WebosError: WebosError,
};
