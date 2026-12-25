// Google Cast v2, written from the public channel description: a 4-byte
// big-endian length, then one protobuf CastMessage (protocol 0, string
// payload). The JSON namespaces are connection, heartbeat, receiver, media
// and multizone. No code of PyChromecast is copied.

'use strict';

var bytes = require('../../bytes/bytes.js');
var net = require('../../net/index.js');

var CONNECTION = 'urn:x-cast:com.google.cast.tp.connection';
var HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat';
var RECEIVER = 'urn:x-cast:com.google.cast.receiver';
var MEDIA = 'urn:x-cast:com.google.cast.media';
var MULTIZONE = 'urn:x-cast:com.google.cast.multizone';
var BACKDROP = 'E8C28D3C';
var DEFAULT_MEDIA = 'CC1AD845';
var MAX_FRAME = 1048576;
// PAUSE, VOLUME_SET, VOLUME_MUTE, TURN_ON, TURN_OFF, PLAY_MEDIA, VOLUME_STEP, STOP, PLAY.
var FEATURES = 1 + 4 + 8 + 128 + 256 + 512 + 1024 + 4096 + 16384;
var PLAYER = { PLAYING: 'playing', PAUSED: 'paused', BUFFERING: 'buffering', IDLE: 'idle' };

function CastError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function writeVarint(out, value) {
  var rest = value >>> 0;
  while (rest > 127) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
}

function writeString(out, field, text) {
  var data = bytes.fromText(text);
  writeVarint(out, (field << 3) | 2);
  writeVarint(out, data.length);
  for (var i = 0; i < data.length; i++) out.push(data[i]);
}

/** The protobuf body of one CastMessage. `payload` is a JSON string. */
function encode(message) {
  var out = [];
  writeVarint(out, (1 << 3) | 0);
  writeVarint(out, 0);
  writeString(out, 2, message.sourceId || 'sender-0');
  writeString(out, 3, message.destinationId || 'receiver-0');
  writeString(out, 4, message.namespace);
  writeVarint(out, (5 << 3) | 0);
  writeVarint(out, 0);
  writeString(out, 6, message.payload);
  return new Uint8Array(out);
}

function readVarint(data, cursor) {
  var value = 0;
  var shift = 0;
  var byte = 0;
  do {
    if (cursor.index >= data.length) throw CastError('protocol', 'a cast field is cut off');
    byte = data[cursor.index++];
    value += (byte & 0x7f) * Math.pow(2, shift);
    shift += 7;
    if (shift > 35) throw CastError('protocol', 'a cast varint is too long');
  } while (byte >= 0x80);
  return value;
}

function skip(data, cursor, wire) {
  if (wire === 0) {
    readVarint(data, cursor);
    return;
  }
  if (wire === 1) {
    cursor.index += 8;
  } else if (wire === 5) {
    cursor.index += 4;
  } else if (wire === 2) {
    cursor.index += readVarint(data, cursor);
  } else {
    throw CastError('protocol', 'a cast field has wire type ' + wire);
  }
  if (cursor.index > data.length) throw CastError('protocol', 'a cast field is cut off');
}

/** One CastMessage body as `{ sourceId, destinationId, namespace, payload }`. */
function decode(data) {
  var cursor = { index: 0 };
  var message = { sourceId: '', destinationId: '', namespace: '', payload: '' };
  while (cursor.index < data.length) {
    var tag = readVarint(data, cursor);
    var field = tag >>> 3;
    var wire = tag & 7;
    if (wire !== 2 || (field !== 2 && field !== 3 && field !== 4 && field !== 6)) {
      skip(data, cursor, wire);
      continue;
    }
    var length = readVarint(data, cursor);
    if (cursor.index + length > data.length) throw CastError('protocol', 'a cast field is cut off');
    var text = bytes.decodeText(data.subarray(cursor.index, cursor.index + length));
    cursor.index += length;
    if (field === 2) message.sourceId = text;
    else if (field === 3) message.destinationId = text;
    else if (field === 4) message.namespace = text;
    else message.payload = text;
  }
  return message;
}

/** A length-prefixed frame. */
function frame(message) {
  var body = encode(message);
  var out = new Uint8Array(4 + body.length);
  out[0] = (body.length >>> 24) & 0xff;
  out[1] = (body.length >>> 16) & 0xff;
  out[2] = (body.length >>> 8) & 0xff;
  out[3] = body.length & 0xff;
  out.set(body, 4);
  return out;
}

function concat(left, right) {
  if (!left || left.length === 0) return right;
  var out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

/**
 * Pulls complete frames out of a byte stream. `state.rest` keeps the
 * unfinished tail. Returns the decoded messages.
 */
function take(state, chunk) {
  state.rest = concat(state.rest, chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
  var messages = [];
  while (state.rest.length >= 4) {
    var length = (state.rest[0] << 24) | (state.rest[1] << 16) | (state.rest[2] << 8) | state.rest[3];
    length >>>= 0;
    if (length > MAX_FRAME) throw CastError('protocol', 'a cast frame is larger than 1 MiB');
    if (state.rest.length < 4 + length) break;
    messages.push(decode(state.rest.subarray(4, 4 + length)));
    state.rest = state.rest.subarray(4 + length);
  }
  return messages;
}

function blankView(name) {
  return {
    name: name || 'Google Cast',
    appId: null,
    appName: null,
    sessionId: null,
    transportId: null,
    volume: { level: null, muted: false },
    playerState: 'IDLE',
    title: null,
    mediaSessionId: null,
  };
}

/** A new view after one RECEIVER_STATUS `status` object. */
function receiverView(view, status) {
  var next = blankView(view.name);
  next.volume = {
    level: status.volume && typeof status.volume.level === 'number' ? status.volume.level : view.volume.level,
    muted: status.volume && typeof status.volume.muted === 'boolean' ? status.volume.muted : view.volume.muted,
  };
  var apps = status.applications || [];
  var app = apps.length ? apps[0] : null;
  if (app && app.appId !== BACKDROP) {
    next.appId = app.appId;
    next.appName = app.displayName || app.appId;
    next.sessionId = app.sessionId || null;
    next.transportId = app.transportId || null;
    next.playerState = view.playerState;
    next.title = view.title;
    next.mediaSessionId = view.mediaSessionId;
  }
  return next;
}

/** A new view after a MEDIA_STATUS `status` array. */
function mediaView(view, status) {
  var next = receiverView(view, { volume: { level: view.volume.level, muted: view.volume.muted }, applications: view.appId ? [{ appId: view.appId, displayName: view.appName, sessionId: view.sessionId, transportId: view.transportId }] : [] });
  var item = Array.isArray(status) && status.length ? status[0] : null;
  if (!item) {
    next.playerState = 'IDLE';
    next.title = null;
    next.mediaSessionId = null;
    return next;
  }
  next.mediaSessionId = typeof item.mediaSessionId === 'number' ? item.mediaSessionId : null;
  next.playerState = item.playerState || 'IDLE';
  var meta = item.media && item.media.metadata;
  next.title = meta ? meta.title || meta.seriesTitle || null : null;
  return next;
}

/** The media_player entity for a view. */
function entityOf(view) {
  var attributes = {
    supported_features: FEATURES,
    device_class: 'speaker',
    is_volume_muted: view.volume.muted === true,
    app_name: view.appName,
    media_title: view.title,
  };
  if (typeof view.volume.level === 'number') attributes.volume_level = view.volume.level;
  return {
    entityId: 'media_player.cast',
    name: view.name,
    deviceId: 'cast',
    state: PLAYER[view.playerState] || 'idle',
    attributes: attributes,
  };
}

function Session(link, host, port) {
  this.link = link;
  this.host = host;
  this.port = port || 8009;
  this.view = blankView();
  this.requestId = 1;
  this.pending = {};
  this.stream = { rest: new Uint8Array(0) };
  this.connection = null;
  this.timer = null;
  this.mediaTransport = null;
  this.onStatus = null;
  this.onZones = null;
  this.devices = {};
  this.closed = false;
}

Session.prototype.send = function (namespace, destination, payload) {
  if (!this.connection) return;
  this.connection.write(frame({
    sourceId: 'sender-0',
    destinationId: destination,
    namespace: namespace,
    payload: JSON.stringify(payload),
  }));
};

Session.prototype.request = function (namespace, destination, payload) {
  var id = this.requestId++;
  payload.requestId = id;
  var self = this;
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      if (!self.pending[id]) return;
      delete self.pending[id];
      reject(CastError('timeout', 'the device did not answer'));
    }, 8000);
    self.pending[id] = {
      resolve: function (value) {
        clearTimeout(timer);
        resolve(value);
      },
      reject: function (error) {
        clearTimeout(timer);
        reject(error);
      },
    };
    self.send(namespace, destination, payload);
  });
};

Session.prototype.publish = function () {
  if (typeof this.onStatus === 'function') this.onStatus(this.view);
};

Session.prototype.applyReceiver = function (status) {
  this.view = receiverView(this.view, status);
  if (!this.view.transportId) this.mediaTransport = null;
  else if (this.view.transportId !== this.mediaTransport) {
    this.mediaTransport = this.view.transportId;
    this.send(CONNECTION, this.mediaTransport, { type: 'CONNECT' });
    this.request(MEDIA, this.mediaTransport, { type: 'GET_STATUS' }).catch(function () {});
  }
  this.publish();
};

Session.prototype.applyMedia = function (status) {
  this.view = mediaView(this.view, status);
  this.publish();
};

/** One decoded CastMessage from the device. */
Session.prototype.handle = function (message) {
  var payload = {};
  if (message.payload) {
    try {
      payload = JSON.parse(message.payload);
    } catch (error) {
      return;
    }
  }
  if (payload.type === 'PING') {
    this.send(HEARTBEAT, message.sourceId || 'receiver-0', { type: 'PONG' });
    return;
  }
  if (payload.type === 'RECEIVER_STATUS' && payload.status) this.applyReceiver(payload.status);
  if (payload.type === 'MEDIA_STATUS') this.applyMedia(payload.status);
  if (payload.type === 'MULTIZONE_STATUS') this.replaceZones(payload.status || {});
  if ((payload.type === 'DEVICE_UPDATED' || payload.type === 'DEVICE_ADDED') && payload.device) this.mergeZone(payload.device);
  if (payload.type === 'DEVICE_REMOVED') this.removeZone(payload.deviceId || (payload.device && payload.device.deviceId));
  var wait = payload.requestId !== undefined ? this.pending[payload.requestId] : null;
  if (!wait) return;
  delete this.pending[payload.requestId];
  if (payload.type === 'INVALID_REQUEST' || payload.type === 'LOAD_FAILED') {
    wait.reject(CastError('refused', payload.reason || payload.type));
  } else {
    wait.resolve(payload);
  }
};

Session.prototype.feed = function (chunk) {
  var messages = take(this.stream, chunk);
  for (var i = 0; i < messages.length; i++) this.handle(messages[i]);
};

Session.prototype.failPending = function (error) {
  var ids = Object.keys(this.pending);
  for (var i = 0; i < ids.length; i++) {
    this.pending[ids[i]].reject(error);
    delete this.pending[ids[i]];
  }
};

Session.prototype.start = function () {
  var self = this;
  this.connection = net.connect(this.link, this.host, this.port, { tls: 'insecure', timeout: 8000 });
  this.connection.on('data', function (chunk) {
    try {
      self.feed(chunk);
    } catch (error) {
      self.close();
    }
  });
  this.connection.on('close', function () {
    self.stopTimer();
    self.failPending(CastError('closed', 'the device closed the connection'));
  });
  return this.connection.opened().then(function () {
    self.send(CONNECTION, 'receiver-0', { type: 'CONNECT', origin: {}, userAgent: 'OpenIoTHub' });
    self.timer = setInterval(function () {
      if (self.closed) return;
      self.send(HEARTBEAT, 'receiver-0', { type: 'PING' });
      self.request(RECEIVER, 'receiver-0', { type: 'GET_STATUS' }).catch(function () {});
    }, 5000);
    return self.request(RECEIVER, 'receiver-0', { type: 'GET_STATUS' }).then(function (status) {
      self.request(MULTIZONE, 'receiver-0', { type: 'GET_STATUS' }).catch(function () {});
      return status;
    });
  });
};

Session.prototype.setVolume = function (volume) {
  return this.request(RECEIVER, 'receiver-0', { type: 'SET_VOLUME', volume: volume });
};

/** `{ id, name, level, muted }[]` from a MULTIZONE_STATUS `status`. */
function devicesOf(status) {
  var list = status && status.devices;
  if (!Array.isArray(list)) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var device = list[i];
    if (!device || !device.deviceId) continue;
    var volume = device.volume || {};
    out.push({
      id: device.deviceId,
      name: device.name || device.deviceId,
      level: typeof volume.level === 'number' ? volume.level : null,
      muted: volume.muted === true,
    });
  }
  return out;
}

Session.prototype.zoneList = function () {
  var ids = Object.keys(this.devices);
  var out = [];
  for (var i = 0; i < ids.length; i++) out.push(this.devices[ids[i]]);
  return out;
};

Session.prototype.publishZones = function (removed) {
  if (typeof this.onZones === 'function') this.onZones(this.zoneList(), removed || []);
};

Session.prototype.replaceZones = function (status) {
  var list = devicesOf(status);
  var next = {};
  for (var i = 0; i < list.length; i++) next[list[i].id] = list[i];
  var removed = [];
  var ids = Object.keys(this.devices);
  for (var j = 0; j < ids.length; j++) if (!next[ids[j]]) removed.push(ids[j]);
  this.devices = next;
  this.publishZones(removed);
};

Session.prototype.mergeZone = function (device) {
  var list = devicesOf({ devices: [device] });
  if (!list.length) return;
  this.devices[list[0].id] = list[0];
  this.publishZones([]);
};

Session.prototype.removeZone = function (id) {
  if (!id || !this.devices[id]) return;
  delete this.devices[id];
  this.publishZones([id]);
};

Session.prototype.setDeviceVolume = function (deviceId, volume) {
  return this.request(MULTIZONE, 'receiver-0', {
    type: 'SET_DEVICE_VOLUME',
    deviceId: deviceId,
    volume: volume,
  });
};

var EXTENSIONS = {
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  m4a: 'audio/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  ogv: 'video/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  m3u8: 'application/x-mpegurl',
  mpd: 'application/dash+xml',
};

/** `{ contentId, contentType, streamType }` for a LOAD, or throws. */
function mediaOf(url, contentType) {
  var text = String(url || '').trim();
  if (text.indexOf('https://') !== 0 && text.indexOf('http://') !== 0) {
    throw CastError('invalid', 'the address must be http or https');
  }
  var given = typeof contentType === 'string' && contentType.indexOf('/') > 0 ? contentType : '';
  var path = text.split('?')[0].split('#')[0];
  var dot = path.lastIndexOf('.');
  var extension = dot >= 0 ? path.slice(dot + 1).toLowerCase() : '';
  return {
    contentId: text,
    contentType: given || EXTENSIONS[extension] || 'video/mp4',
    streamType: 'BUFFERED',
  };
}

Session.prototype.ensureReceiver = function () {
  if (this.mediaTransport && this.view.appId === DEFAULT_MEDIA) return Promise.resolve(this.mediaTransport);
  var self = this;
  return this.launch(DEFAULT_MEDIA).then(function () {
    if (!self.mediaTransport) throw CastError('not_found', 'the receiver did not open');
    return self.mediaTransport;
  });
};

/** LOAD `url` on the default media receiver. `contentType` is optional. */
Session.prototype.load = function (url, contentType) {
  var media;
  try {
    media = mediaOf(url, contentType);
  } catch (error) {
    return Promise.reject(error);
  }
  var self = this;
  return this.ensureReceiver().then(function (transport) {
    return self.request(MEDIA, transport, {
      type: 'LOAD',
      autoplay: true,
      currentTime: 0,
      media: media,
    });
  });
};

Session.prototype.launch = function (appId) {
  return this.request(RECEIVER, 'receiver-0', { type: 'LAUNCH', appId: appId || DEFAULT_MEDIA });
};

Session.prototype.stopApp = function () {
  if (!this.view.sessionId) return Promise.resolve();
  return this.request(RECEIVER, 'receiver-0', { type: 'STOP', sessionId: this.view.sessionId });
};

Session.prototype.media = function (type) {
  if (!this.mediaTransport || this.view.mediaSessionId === null) {
    return Promise.reject(CastError('not_found', 'nothing is playing'));
  }
  return this.request(MEDIA, this.mediaTransport, { type: type, mediaSessionId: this.view.mediaSessionId });
};

Session.prototype.stopTimer = function () {
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
};

Session.prototype.close = function () {
  this.closed = true;
  this.stopTimer();
  if (this.connection) this.connection.close();
  this.connection = null;
};

function clampLevel(level) {
  if (typeof level !== 'number' || isNaN(level)) return 0;
  if (level < 0) return 0;
  if (level > 1) return 1;
  return Math.round(level * 100) / 100;
}

function Hub(options) {
  this.store = options.store;
  this.session = new Session(options.link, options.host, options.port);
  this.session.view.name = options.name || 'Google Cast';
  var self = this;
  this.session.onStatus = function (view) {
    self.show(view);
  };
  this.zones = {};
  this.session.onZones = function (list, removed) {
    self.showZones(list, removed);
  };
  this.store.handle(function (call) {
    return self.carryOut(call);
  });
}

Hub.prototype.show = function (view) {
  var entity = entityOf(view);
  if (!this.store.get(entity.entityId)) {
    this.store.setDevice({ deviceId: 'cast', name: view.name, manufacturer: 'Google' });
    this.store.add(entity);
  } else {
    this.store.update({ entityId: entity.entityId, state: entity.state, available: true, attributes: entity.attributes });
  }
};

function zoneEntityId(id) {
  return 'media_player.zone_' + String(id).replace(/[^a-z0-9]/gi, '').slice(0, 40);
}

Hub.prototype.showZones = function (list, removed) {
  var i;
  for (i = 0; i < list.length; i++) {
    var zone = list[i];
    var id = zoneEntityId(zone.id);
    this.zones[id] = zone;
    var attributes = { supported_features: 12, device_class: 'speaker', is_volume_muted: zone.muted };
    if (typeof zone.level === 'number') attributes.volume_level = zone.level;
    if (!this.store.get(id)) {
      this.store.setDevice({ deviceId: 'zone_' + zone.id, name: zone.name, manufacturer: 'Google' });
      this.store.add({ entityId: id, deviceId: 'zone_' + zone.id, name: zone.name, state: 'idle', attributes: attributes });
    } else {
      this.store.update({ entityId: id, name: zone.name, state: 'idle', available: true, attributes: attributes });
    }
  }
  var gone = removed || [];
  for (i = 0; i < gone.length; i++) {
    var entityId = zoneEntityId(gone[i]);
    delete this.zones[entityId];
    if (this.store.get(entityId)) this.store.update({ entityId: entityId, available: false });
  }
};

Hub.prototype.start = function () {
  return this.session.start();
};

Hub.prototype.carryOut = function (call) {
  var zone = this.zones[call.entityId];
  if (zone) {
    var volume = call.data || {};
    if (call.service === 'volume_set') return this.session.setDeviceVolume(zone.id, { level: clampLevel(volume.volume_level) });
    if (call.service === 'volume_mute') return this.session.setDeviceVolume(zone.id, { muted: volume.is_volume_muted === true });
    return Promise.reject(CastError('not_supported', call.service + ' is not supported'));
  }
  if (call.entityId !== 'media_player.cast') {
    return Promise.reject(CastError('not_found', 'that entity is not the Cast player'));
  }
  var data = call.data || {};
  var session = this.session;
  switch (call.service) {
    case 'turn_on':
      return session.launch(DEFAULT_MEDIA);
    case 'turn_off':
      return session.stopApp();
    case 'volume_set':
      return session.setVolume({ level: clampLevel(data.volume_level) });
    case 'volume_mute':
      return session.setVolume({ muted: data.is_volume_muted === true });
    case 'volume_up':
      return session.setVolume({ level: clampLevel((session.view.volume.level || 0) + 0.05) });
    case 'volume_down':
      return session.setVolume({ level: clampLevel((session.view.volume.level || 0) - 0.05) });
    case 'media_play':
      return session.media('PLAY');
    case 'media_pause':
      return session.media('PAUSE');
    case 'media_play_pause':
      return session.media(session.view.playerState === 'PLAYING' ? 'PAUSE' : 'PLAY');
    case 'media_stop':
      return session.media('STOP');
    case 'play_media':
      return session.load(data.media_content_id, data.media_content_type);
    default:
      return Promise.reject(CastError('not_supported', call.service + ' is not supported'));
  }
};

Hub.prototype.close = function () {
  this.store.handle(null);
  this.session.close();
};

function createHub(options) {
  return new Hub(options);
}

module.exports = {
  CONNECTION: CONNECTION,
  HEARTBEAT: HEARTBEAT,
  RECEIVER: RECEIVER,
  MEDIA: MEDIA,
  MULTIZONE: MULTIZONE,
  devicesOf: devicesOf,
  encode: encode,
  decode: decode,
  frame: frame,
  take: take,
  receiverView: receiverView,
  mediaView: mediaView,
  entityOf: entityOf,
  blankView: blankView,
  Session: Session,
  mediaOf: mediaOf,
  createHub: createHub,
  CastError: CastError,
};
