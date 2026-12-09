// Philips Hue pairing and CLIP v2 light resources. Written after Hue's
// published API. No code of aiohue is copied.

'use strict';

var net = require('../../net/index.js');
var bytes = require('../../bytes/bytes.js');

var POLL_MS = 5000;

function HueError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

/** The first item of a pairing response: `{ username }` or `{ button: true }`. */
function pairResult(body) {
  var item = Array.isArray(body) ? body[0] : body;
  if (item && item.success && typeof item.success.username === 'string') {
    return { username: item.success.username };
  }
  if (item && item.error && item.error.type === 101) return { button: true };
  var message = item && item.error && item.error.description ? item.error.description : 'the bridge refused the application key';
  throw HueError('refused', message);
}

/** `{ id, name, on, brightness }` from one CLIP v2 light resource. */
function lightOf(resource) {
  var dimming = resource && resource.dimming;
  return {
    id: resource.id,
    name: (resource.metadata && resource.metadata.name) || 'Hue',
    on: !!(resource.on && resource.on.on),
    brightness: dimming && typeof dimming.brightness === 'number' ? dimming.brightness : null,
  };
}

function lightsOf(body) {
  var list = body && body.data;
  if (!Array.isArray(list)) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].id) out.push(lightOf(list[i]));
  }
  return out;
}

function nameOf(resource, fallback) {
  return (resource.metadata && resource.metadata.name) || fallback;
}

function rows(body) {
  return body && Array.isArray(body.data) ? body.data : [];
}

/** Rooms joined to their grouped light: `{ id, name, on, brightness }`. `id` is the grouped light. */
function roomsOf(roomBody, groupedBody) {
  var grouped = {};
  var lights = lightsOf(groupedBody);
  for (var i = 0; i < lights.length; i++) grouped[lights[i].id] = lights[i];
  var out = [];
  var rooms = rows(roomBody);
  for (var r = 0; r < rooms.length; r++) {
    var room = rooms[r];
    var services = room && room.services;
    var groupedId = null;
    if (Array.isArray(services)) {
      for (var s = 0; s < services.length; s++) {
        if (services[s] && services[s].rtype === 'grouped_light') groupedId = services[s].rid;
      }
    }
    var light = groupedId ? grouped[groupedId] : null;
    if (!light) continue;
    out.push({ id: groupedId, name: nameOf(room, light.name), on: light.on, brightness: light.brightness });
  }
  return out;
}

/** `{ id, name }` for each scene. */
function scenesOf(body) {
  var out = [];
  var list = rows(body);
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].id) out.push({ id: list[i].id, name: nameOf(list[i], 'Scene') });
  }
  return out;
}

/** The body that recalls a scene. */
function recallOf() {
  return { recall: { action: 'active' } };
}

function temperatureOf(resource) {
  var item = resource && resource.temperature;
  if (!item || typeof item.temperature !== 'number' || !resource.id) return null;
  return { id: resource.id, name: nameOf(resource, 'Temperature'), celsius: item.temperature };
}

function motionOf(resource) {
  var item = resource && resource.motion;
  if (!item || typeof item.motion !== 'boolean' || !resource.id) return null;
  return { id: resource.id, name: nameOf(resource, 'Motion'), motion: item.motion };
}

/** Lux from a light_level resource. An invalid reading is null. */
function lightLevelOf(resource) {
  var item = resource && resource.light;
  if (!item || item.light_level_valid === false || typeof item.light_level !== 'number' || !resource.id) return null;
  return {
    id: resource.id,
    name: nameOf(resource, 'Light level'),
    lux: Math.round(Math.pow(10, (item.light_level - 1) / 10000)),
  };
}

function readingsOf(body, parse) {
  var out = [];
  var list = rows(body);
  for (var i = 0; i < list.length; i++) {
    var reading = parse(list[i]);
    if (reading) out.push(reading);
  }
  return out;
}

/** The JSON body of a turn_on / turn_off / toggle call. */
function commandOf(light, service, data) {
  var on = service === 'turn_on' || (service === 'toggle' && !light.on);
  var body = { on: { on: on } };
  if (on && data && typeof data.brightness === 'number') body.dimming = { brightness: data.brightness };
  return body;
}

function Client(link, host) {
  this.link = link;
  this.host = host;
  this.http = net.create(link, { timeout: 8000 });
  this.key = null;
}

Client.prototype.request = function (method, path, body) {
  var headers = {};
  if (this.key) headers['hue-application-key'] = this.key;
  return this.http.request({
    host: this.host,
    method: method,
    path: path,
    json: body,
    headers: headers,
    tls: 'insecure',
  }).then(function (response) {
    var text = response.body && response.body.length ? bytes.toText(response.body) : '';
    var parsed = text ? JSON.parse(text) : null;
    if (response.status >= 400) throw HueError('refused', 'the bridge answered ' + response.status);
    return parsed;
  });
};

/** Resolves with the username, or rejects with code `button` when the link button was not pressed. */
Client.prototype.pair = function (devicetype) {
  var self = this;
  return this.request('POST', '/api', { devicetype: devicetype || 'openiothub#hue', generateclientkey: true }).then(function (body) {
    var result = pairResult(body);
    if (result.button) throw HueError('button', 'press the button on the Hue bridge, then try again');
    self.key = result.username;
    return result.username;
  });
};

Client.prototype.lights = function () {
  return this.request('GET', '/clip/v2/resource/light').then(lightsOf);
};

Client.prototype.putLight = function (id, body) {
  return this.request('PUT', '/clip/v2/resource/light/' + id, body);
};

Client.prototype.resources = function (type) {
  return this.request('GET', '/clip/v2/resource/' + type);
};

Client.prototype.putGrouped = function (id, body) {
  return this.request('PUT', '/clip/v2/resource/grouped_light/' + id, body);
};

Client.prototype.recall = function (id) {
  return this.request('PUT', '/clip/v2/resource/scene/' + id, recallOf());
};

Client.prototype.close = function () {
  this.http.close();
};

function Hub(options) {
  this.link = options.link;
  this.store = options.store;
  this.host = options.host;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.client = new Client(options.link, options.host);
  this.lights = {};
  this.rooms = {};
  this.scenes = {};
  this.timer = null;
  this.closed = false;
  var self = this;
  this.store.handle(function (call) {
    return self.carryOut(call);
  });
}

function slug(id) {
  return String(id).replace(/[^a-z0-9]/gi, '').slice(0, 24);
}

function entityId(id) {
  return 'light.hue_' + slug(id);
}

function roomEntityId(id) {
  return 'light.hue_r' + slug(id);
}

function sceneEntityId(id) {
  return 'button.hue_' + slug(id);
}

Hub.prototype.setKey = function (key) {
  this.client.key = key;
};

Hub.prototype.show = function (lights) {
  var seen = {};
  for (var i = 0; i < lights.length; i++) {
    var light = lights[i];
    this.lights[light.id] = light;
    seen[light.id] = true;
    var id = entityId(light.id);
    var state = light.on ? 'on' : 'off';
    var attributes = { supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: light.brightness };
    if (!this.store.get(id)) {
      this.store.setDevice({ deviceId: 'hue_' + light.id, name: light.name, manufacturer: 'Philips Hue' });
      this.store.add({ entityId: id, deviceId: 'hue_' + light.id, name: light.name, state: state, attributes: attributes });
    } else {
      this.store.update({ entityId: id, state: state, available: true, attributes: attributes });
    }
  }
};

Hub.prototype.showRooms = function (rooms) {
  var seen = {};
  for (var i = 0; i < rooms.length; i++) {
    var room = rooms[i];
    this.rooms[room.id] = room;
    seen[room.id] = true;
    var id = roomEntityId(room.id);
    var attributes = { supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: room.brightness };
    if (!this.store.get(id)) {
      this.store.setDevice({ deviceId: 'hue_room_' + room.id, name: room.name, manufacturer: 'Philips Hue' });
      this.store.add({ entityId: id, deviceId: 'hue_room_' + room.id, name: room.name, state: room.on ? 'on' : 'off', attributes: attributes });
    } else {
      this.store.update({ entityId: id, state: room.on ? 'on' : 'off', available: true, attributes: attributes });
    }
  }
};

Hub.prototype.showScenes = function (scenes) {
  if (!scenes.length) return;
  this.store.setDevice({ deviceId: 'hue_bridge', name: 'Hue', manufacturer: 'Philips Hue' });
  for (var i = 0; i < scenes.length; i++) {
    var scene = scenes[i];
    this.scenes[scene.id] = scene;
    var id = sceneEntityId(scene.id);
    if (!this.store.get(id)) {
      this.store.add({ entityId: id, deviceId: 'hue_bridge', name: scene.name, state: null, attributes: {} });
    }
  }
};

Hub.prototype.showReading = function (entityId, deviceId, name, state, attributes) {
  if (!this.store.get(entityId)) {
    this.store.setDevice({ deviceId: deviceId, name: name, manufacturer: 'Philips Hue' });
    this.store.add({ entityId: entityId, deviceId: deviceId, name: name, state: state, attributes: attributes });
  } else {
    this.store.update({ entityId: entityId, state: state, available: true, attributes: attributes });
  }
};

Hub.prototype.showSensors = function (temperatures, motions, levels) {
  for (var i = 0; i < temperatures.length; i++) {
    var temperature = temperatures[i];
    this.showReading('sensor.hue_' + slug(temperature.id), 'hue_temp_' + temperature.id, temperature.name, temperature.celsius, {
      device_class: 'temperature',
      unit_of_measurement: '°C',
      state_class: 'measurement',
    });
  }
  for (var m = 0; m < motions.length; m++) {
    var motion = motions[m];
    this.showReading('binary_sensor.hue_' + slug(motion.id), 'hue_motion_' + motion.id, motion.name, motion.motion ? 'on' : 'off', {
      device_class: 'motion',
    });
  }
  for (var n = 0; n < levels.length; n++) {
    var level = levels[n];
    this.showReading('sensor.hue_l' + slug(level.id), 'hue_lux_' + level.id, level.name, level.lux, {
      device_class: 'illuminance',
      unit_of_measurement: 'lx',
      state_class: 'measurement',
    });
  }
};

function emptyOnError(promise) {
  return promise.catch(function () {
    return { data: [] };
  });
}

Hub.prototype.refresh = function () {
  var self = this;
  var client = this.client;
  return Promise.all([
    client.lights(),
    emptyOnError(client.resources('grouped_light')),
    emptyOnError(client.resources('room')),
    emptyOnError(client.resources('scene')),
    emptyOnError(client.resources('temperature')),
    emptyOnError(client.resources('motion')),
    emptyOnError(client.resources('light_level')),
  ]).then(function (parts) {
    self.show(parts[0]);
    self.showRooms(roomsOf(parts[2], parts[1]));
    self.showScenes(scenesOf(parts[3]));
    self.showSensors(readingsOf(parts[4], temperatureOf), readingsOf(parts[5], motionOf), readingsOf(parts[6], lightLevelOf));
    return parts[0];
  });
};

Hub.prototype.start = function () {
  var self = this;
  return this.refresh().then(function (lights) {
    if (self.poll && self.timer === null) {
      self.timer = setInterval(function () {
        self.refresh().catch(function () {});
      }, self.poll);
    }
    return lights;
  });
};

function findByEntity(map, idOf, entityId) {
  var ids = Object.keys(map);
  for (var i = 0; i < ids.length; i++) {
    if (idOf(ids[i]) === entityId) return map[ids[i]];
  }
  return null;
}

Hub.prototype.carryOut = function (call) {
  var scene = findByEntity(this.scenes, sceneEntityId, call.entityId);
  if (scene) {
    if (call.service !== 'press') return Promise.reject(HueError('not_supported', call.service + ' is not supported'));
    return this.client.recall(scene.id);
  }
  var room = findByEntity(this.rooms, roomEntityId, call.entityId);
  var light = room || findByEntity(this.lights, entityId, call.entityId);
  if (!light) return Promise.reject(HueError('not_found', 'that light is not on the bridge'));
  var body = commandOf(light, call.service, call.data);
  var self = this;
  var sent = room ? this.client.putGrouped(light.id, body) : this.client.putLight(light.id, body);
  return sent.then(function () {
    light.on = body.on.on;
    if (body.dimming) light.brightness = body.dimming.brightness;
    if (room) self.showRooms([light]);
    else self.show([light]);
  });
};

Hub.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
  this.store.handle(null);
  this.client.close();
};

function createHub(options) {
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  Client: Client,
  pairResult: pairResult,
  lightOf: lightOf,
  lightsOf: lightsOf,
  roomsOf: roomsOf,
  scenesOf: scenesOf,
  recallOf: recallOf,
  temperatureOf: temperatureOf,
  motionOf: motionOf,
  lightLevelOf: lightLevelOf,
  commandOf: commandOf,
  HueError: HueError,
};
