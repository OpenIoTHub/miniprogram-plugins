// Philips Hue pairing and CLIP v2. Written after Hue's published API.
// The event stream is GET /eventstream/clip/v2, chunked text/event-stream.
// No code of aiohue is copied.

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

var DEFAULT_MIN_MIREK = 153;
var DEFAULT_MAX_MIREK = 500;

/** Convert Hue CLIP v2 brightness (0..100) to HA brightness (0..255). */
function hueBrightnessToHa(brightness) {
  if (typeof brightness !== 'number' || !isFinite(brightness)) return null;
  return Math.max(0, Math.min(255, Math.round((brightness / 100) * 255)));
}

/** Convert HA brightness (0..255) to Hue CLIP v2 brightness (0..100). */
function haBrightnessToHue(brightness) {
  var pct = (brightness / 255) * 100;
  return Math.max(0, Math.min(100, Math.round(pct * 100) / 100));
}

function hsToRgb(hs) {
  var h = (((hs[0] % 360) + 360) % 360) / 60;
  var s = Math.max(0, Math.min(100, hs[1])) / 100;
  var c = s;
  var x = c * (1 - Math.abs((h % 2) - 1));
  var m = 1 - c;
  var rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [Math.round((rgb[0] + m) * 255), Math.round((rgb[1] + m) * 255), Math.round((rgb[2] + m) * 255)];
}

/** Convert sRGB [r, g, b] (0..255) to CIE 1931 xy for Hue CLIP v2. */
function rgbToXy(rgb) {
  function linear(channel) {
    var c = Math.max(0, Math.min(255, channel)) / 255;
    return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
  }
  var r = linear(rgb[0]);
  var g = linear(rgb[1]);
  var b = linear(rgb[2]);
  var X = r * 0.664511 + g * 0.154324 + b * 0.162028;
  var Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  var Z = r * 0.000088 + g * 0.072310 + b * 0.986039;
  var sum = X + Y + Z;
  if (sum === 0) return [0.3127, 0.329];
  return [Math.round((X / sum) * 10000) / 10000, Math.round((Y / sum) * 10000) / 10000];
}

/** `{ id, name, on, brightness, ... }` from one CLIP v2 light resource. */
function lightOf(resource) {
  var dimming = resource && resource.dimming;
  var ct = resource && resource.color_temperature;
  var schema = ct && ct.mirek_schema;
  var color = resource && resource.color;
  var xy = color && color.xy && typeof color.xy.x === 'number' && typeof color.xy.y === 'number' ? [color.xy.x, color.xy.y] : null;
  return {
    id: resource.id,
    name: (resource.metadata && resource.metadata.name) || 'Hue',
    on: !!(resource.on && resource.on.on),
    brightness: dimming && typeof dimming.brightness === 'number' ? dimming.brightness : null,
    hasColorTemp: !!ct,
    mirek: ct && typeof ct.mirek === 'number' && ct.mirek > 0 ? ct.mirek : null,
    mirekValid: !!(ct && ct.mirek_valid),
    mirekMin: schema && typeof schema.mirek_minimum === 'number' ? schema.mirek_minimum : DEFAULT_MIN_MIREK,
    mirekMax: schema && typeof schema.mirek_maximum === 'number' ? schema.mirek_maximum : DEFAULT_MAX_MIREK,
    hasColor: !!color,
    xy: xy,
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

function concatBytes(left, right) {
  if (!left || !left.length) return right;
  if (!right || !right.length) return left;
  var out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

function latin1(data) {
  var text = '';
  for (var i = 0; i < data.length; i++) text += String.fromCharCode(data[i]);
  return text;
}

/** One SSE block → the JSON value, or null when it has no data or is not JSON. */
function eventData(block) {
  var lines = String(block || '').split(/\r\n|\n|\r/);
  var data = [];
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('data:') !== 0) continue;
    data.push(lines[i].slice(5).replace(/^ /, ''));
  }
  if (!data.length) return null;
  try {
    return JSON.parse(data.join('\n'));
  } catch (error) {
    return null;
  }
}

function takeSse(buffer) {
  var events = [];
  var rest = buffer;
  while (rest.length) {
    var rn = rest.indexOf('\r\n\r\n');
    var n = rest.indexOf('\n\n');
    var at = -1;
    var width = 0;
    if (rn >= 0 && (n < 0 || rn <= n)) {
      at = rn;
      width = 4;
    } else if (n >= 0) {
      at = n;
      width = 2;
    } else break;
    var parsed = eventData(rest.slice(0, at));
    if (parsed) events.push(parsed);
    rest = rest.slice(at + width);
  }
  return { events: events, rest: rest };
}

function utf8CompleteLength(buf) {
  var len = buf.length;
  if (!len) return 0;
  var i = len - 1;
  var limit = Math.max(0, len - 4);
  while (i >= limit && (buf[i] & 0xc0) === 0x80) i--;
  if (i < limit) return len;
  var lead = buf[i];
  var need = lead < 0x80 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
  return len - i < need ? i : len;
}

/**
 * Reads a CLIP event-stream response. `push` takes bytes. Once the status
 * line is in, `status` is set. Each complete `data:` event is handed to
 * `onEvent` as the parsed JSON value.
 */
function EventReader(onEvent) {
  this.onEvent = onEvent;
  this.raw = new Uint8Array(0);
  this.utf8Tail = new Uint8Array(0);
  this.mode = 'head';
  this.status = 0;
  this.chunkLeft = null;
  this.sse = '';
}

EventReader.prototype.decodeAndEmit = function (data) {
  if (!data || !data.length) return;
  var combined = this.utf8Tail.length ? concatBytes(this.utf8Tail, data) : data;
  var complete = utf8CompleteLength(combined);
  if (complete < combined.length) {
    this.utf8Tail = new Uint8Array(combined.subarray(complete));
    combined = combined.subarray(0, complete);
  } else {
    this.utf8Tail = new Uint8Array(0);
  }
  if (combined.length) this.emitText(bytes.decodeText(combined));
};

EventReader.prototype.push = function (chunk) {
  var extra = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk || []);
  this.raw = concatBytes(this.raw, extra);
  if (this.mode === 'head') this.takeHead();
  if (this.mode === 'chunk') this.takeChunks();
  else if (this.mode === 'raw') this.takeRaw();
  return this.status;
};

EventReader.prototype.takeHead = function () {
  var text = latin1(this.raw);
  var end = text.indexOf('\r\n\r\n');
  if (end < 0) return;
  var head = text.slice(0, end);
  var match = /^HTTP\/\d\.\d (\d+)/.exec(head);
  this.status = match ? Number(match[1]) : 0;
  var chunked = /transfer-encoding:\s*chunked/i.test(head);
  this.raw = this.raw.subarray(end + 4);
  this.mode = this.status === 200 ? (chunked ? 'chunk' : 'raw') : 'fail';
};

EventReader.prototype.emitText = function (text) {
  if (!text) return;
  var taken = takeSse(this.sse + text);
  this.sse = taken.rest;
  for (var i = 0; i < taken.events.length; i++) this.onEvent(taken.events[i]);
};

EventReader.prototype.takeChunks = function () {
  while (this.raw.length && this.mode === 'chunk') {
    if (this.chunkLeft === null) {
      var line = latin1(this.raw);
      var nl = line.indexOf('\r\n');
      if (nl < 0) return;
      var size = parseInt(line.slice(0, nl).split(';')[0], 16);
      if (isNaN(size)) {
        this.mode = 'fail';
        return;
      }
      this.raw = this.raw.subarray(nl + 2);
      if (size === 0) {
        this.mode = 'done';
        return;
      }
      this.chunkLeft = size;
    }
    if (this.raw.length < this.chunkLeft + 2) return;
    var data = this.raw.subarray(0, this.chunkLeft);
    this.raw = this.raw.subarray(this.chunkLeft + 2);
    this.chunkLeft = null;
    this.decodeAndEmit(data);
  }
};

EventReader.prototype.takeRaw = function () {
  if (!this.raw.length) return;
  var data = this.raw;
  this.raw = new Uint8Array(0);
  this.decodeAndEmit(data);
};

/** A light or room patched by one event resource. Fields the event omits stay. */
function mergeLight(current, patch) {
  var base = current || {
    id: patch.id,
    name: 'Hue',
    on: false,
    brightness: null,
    hasColorTemp: false,
    mirek: null,
    mirekValid: false,
    mirekMin: DEFAULT_MIN_MIREK,
    mirekMax: DEFAULT_MAX_MIREK,
    hasColor: false,
    xy: null,
  };
  var ct = patch && patch.color_temperature;
  var schema = ct && ct.mirek_schema;
  var color = patch && patch.color;
  var xy = color && color.xy && typeof color.xy.x === 'number' && typeof color.xy.y === 'number' ? [color.xy.x, color.xy.y] : base.xy;
  return {
    id: patch.id || base.id,
    name: (patch.metadata && patch.metadata.name) || base.name,
    on: patch.on && typeof patch.on.on === 'boolean' ? patch.on.on : base.on,
    brightness: patch.dimming && typeof patch.dimming.brightness === 'number' ? patch.dimming.brightness : base.brightness,
    hasColorTemp: ct ? true : !!base.hasColorTemp,
    mirek: ct && typeof ct.mirek === 'number' && ct.mirek > 0 ? ct.mirek : base.mirek !== undefined ? base.mirek : null,
    mirekValid: ct && typeof ct.mirek_valid === 'boolean' ? ct.mirek_valid : !!base.mirekValid,
    mirekMin: schema && typeof schema.mirek_minimum === 'number' ? schema.mirek_minimum : base.mirekMin || DEFAULT_MIN_MIREK,
    mirekMax: schema && typeof schema.mirek_maximum === 'number' ? schema.mirek_maximum : base.mirekMax || DEFAULT_MAX_MIREK,
    hasColor: color ? true : !!base.hasColor,
    xy: xy !== undefined ? xy : null,
  };
}

function eventRequest(host, key) {
  return bytes.fromText(
    'GET /eventstream/clip/v2 HTTP/1.1\r\n' +
    'Host: ' + host + '\r\n' +
    'hue-application-key: ' + key + '\r\n' +
    'Accept: text/event-stream\r\n' +
    '\r\n'
  );
}

/** The JSON body of a turn_on / turn_off / toggle call (HA service data -> CLIP v2). */
function commandOf(light, service, data) {
  var on = service === 'turn_on' || (service === 'toggle' && !light.on);
  var body = { on: { on: on } };
  if (on && data) {
    if (typeof data.brightness === 'number') {
      body.dimming = { brightness: haBrightnessToHue(data.brightness) };
    } else if (typeof data.brightness_pct === 'number') {
      body.dimming = { brightness: Math.max(0, Math.min(100, data.brightness_pct)) };
    }
    if (typeof data.color_temp_kelvin === 'number' && data.color_temp_kelvin > 0) {
      var minMirek = (light && light.mirekMin) || DEFAULT_MIN_MIREK;
      var maxMirek = (light && light.mirekMax) || DEFAULT_MAX_MIREK;
      var mirek = Math.round(1000000 / data.color_temp_kelvin);
      body.color_temperature = { mirek: Math.max(minMirek, Math.min(maxMirek, mirek)) };
    } else if (Array.isArray(data.xy_color) && data.xy_color.length >= 2) {
      body.color = { xy: { x: data.xy_color[0], y: data.xy_color[1] } };
    } else if (Array.isArray(data.rgb_color) && data.rgb_color.length >= 3) {
      var xyFromRgb = rgbToXy(data.rgb_color);
      body.color = { xy: { x: xyFromRgb[0], y: xyFromRgb[1] } };
    } else if (Array.isArray(data.hs_color) && data.hs_color.length >= 2) {
      var xyFromHs = rgbToXy(hsToRgb(data.hs_color));
      body.color = { xy: { x: xyFromHs[0], y: xyFromHs[1] } };
    }
  }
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

/** Opens the CLIP event stream. Resolves when the request is sent. */
Client.prototype.watch = function (onEvent) {
  var self = this;
  if (!this.link || typeof this.link.supports !== 'function' || this.link.supports('tls') !== true) {
    return Promise.reject(HueError('unsupported', 'this app cannot open the event stream'));
  }
  var connection = this.http.tcp(this.host, 443, { tls: 'insecure', timeout: 8000 });
  this.stream = connection;
  var reader = new EventReader(onEvent);
  var headerTimer = setTimeout(function () {
    if (!reader.status) connection.close();
  }, 8000);
  connection.on('data', function (chunk) {
    var status = reader.push(chunk);
    if (status) clearTimeout(headerTimer);
    if (status && status !== 200) connection.close();
  });
  connection.on('close', function () {
    clearTimeout(headerTimer);
    if (self.stream === connection) self.stream = null;
    if (typeof self.onStreamEnd === 'function') self.onStreamEnd();
  });
  return connection.opened().then(function () {
    connection.write(eventRequest(self.host, self.key || ''));
    return connection;
  });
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

function lightAttributes(light) {
  var modes = [];
  if (light.hasColor) modes.push('xy');
  if (light.hasColorTemp) modes.push('color_temp');
  if (!modes.length) modes.push(typeof light.brightness === 'number' ? 'brightness' : 'onoff');
  var colorMode = modes[0];
  if (light.hasColor && light.hasColorTemp) {
    colorMode = light.mirekValid && light.mirek ? 'color_temp' : 'xy';
  }
  var attributes = {
    supported_color_modes: modes,
    color_mode: colorMode,
  };
  if (typeof light.brightness === 'number') attributes.brightness = hueBrightnessToHa(light.brightness);
  if (light.hasColorTemp) {
    attributes.min_color_temp_kelvin = Math.round(1000000 / (light.mirekMax || DEFAULT_MAX_MIREK));
    attributes.max_color_temp_kelvin = Math.round(1000000 / (light.mirekMin || DEFAULT_MIN_MIREK));
    if (light.mirek) attributes.color_temp_kelvin = Math.round(1000000 / light.mirek);
  }
  if (light.xy) attributes.xy_color = light.xy;
  return attributes;
}

Hub.prototype.show = function (lights) {
  var seen = {};
  for (var i = 0; i < lights.length; i++) {
    var light = lights[i];
    this.lights[light.id] = light;
    seen[light.id] = true;
    var id = entityId(light.id);
    var state = light.on ? 'on' : 'off';
    var attributes = lightAttributes(light);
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
    var attributes = lightAttributes(room);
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

Hub.prototype.applyResource = function (resource) {
  if (!resource || !resource.id) return;
  if (resource.type === 'light') {
    this.show([mergeLight(this.lights[resource.id], resource)]);
  } else if (resource.type === 'grouped_light' && this.rooms[resource.id]) {
    var room = mergeLight(this.rooms[resource.id], resource);
    room.name = this.rooms[resource.id].name;
    this.showRooms([room]);
  } else if (resource.type === 'temperature') {
    var temperature = temperatureOf(resource);
    if (temperature) this.showSensors([temperature], [], []);
  } else if (resource.type === 'motion') {
    var motion = motionOf(resource);
    if (motion) this.showSensors([], [motion], []);
  } else if (resource.type === 'light_level') {
    var level = lightLevelOf(resource);
    if (level) this.showSensors([], [], [level]);
  } else if (resource.type === 'scene') {
    this.showScenes(scenesOf({ data: [resource] }));
  }
};

Hub.prototype.applyMessages = function (value) {
  var list = Array.isArray(value) ? value : [value];
  for (var i = 0; i < list.length; i++) {
    var message = list[i];
    var data = message && message.data;
    if (!Array.isArray(data)) continue;
    for (var j = 0; j < data.length; j++) {
      if (message.type === 'delete') this.drop(data[j]);
      else this.applyResource(data[j]);
    }
  }
};

Hub.prototype.drop = function (resource) {
  if (!resource || !resource.id) return;
  var id = null;
  if (resource.type === 'light') id = entityId(resource.id);
  else if (resource.type === 'grouped_light') id = roomEntityId(resource.id);
  else if (resource.type === 'temperature') id = 'sensor.hue_' + slug(resource.id);
  else if (resource.type === 'motion') id = 'binary_sensor.hue_' + slug(resource.id);
  else if (resource.type === 'light_level') id = 'sensor.hue_l' + slug(resource.id);
  else if (resource.type === 'scene') id = sceneEntityId(resource.id);
  if (id && this.store.get(id)) this.store.update({ entityId: id, available: false });
};

Hub.prototype.startPoll = function () {
  if (!this.poll || this.timer !== null || this.closed) return;
  var self = this;
  this.timer = setInterval(function () {
    self.refresh().catch(function () {});
  }, this.poll);
};

Hub.prototype.listen = function () {
  var self = this;
  this.client.onStreamEnd = function () {
    if (!self.closed) self.startPoll();
  };
  return this.client.watch(function (value) {
    self.applyMessages(value);
  }).then(function () {
    if (self.timer !== null) clearInterval(self.timer);
    self.timer = null;
  });
};

Hub.prototype.start = function () {
  var self = this;
  return this.refresh().then(function (lights) {
    return self.listen().then(function () {
      return lights;
    }, function () {
      self.startPoll();
      return lights;
    });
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
    if (body.color_temperature) {
      light.mirek = body.color_temperature.mirek;
      light.mirekValid = true;
    }
    if (body.color && body.color.xy) {
      light.xy = [body.color.xy.x, body.color.xy.y];
      light.mirekValid = false;
    }
    if (room) self.showRooms([light]);
    else self.show([light]);
  });
};

Hub.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
  if (this.client.stream) this.client.stream.close();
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
  hueBrightnessToHa: hueBrightnessToHa,
  haBrightnessToHue: haBrightnessToHue,
  EventReader: EventReader,
  mergeLight: mergeLight,
  eventRequest: eventRequest,
  HueError: HueError,
};
