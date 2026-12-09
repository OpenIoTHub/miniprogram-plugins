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
  this.timer = null;
  this.closed = false;
  var self = this;
  this.store.handle(function (call) {
    return self.carryOut(call);
  });
}

function entityId(id) {
  return 'light.hue_' + String(id).replace(/[^a-z0-9]/gi, '').slice(0, 24);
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

Hub.prototype.refresh = function () {
  var self = this;
  return this.client.lights().then(function (lights) {
    self.show(lights);
    return lights;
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

Hub.prototype.carryOut = function (call) {
  var found = null;
  var ids = Object.keys(this.lights);
  for (var i = 0; i < ids.length; i++) {
    if (entityId(ids[i]) === call.entityId) found = this.lights[ids[i]];
  }
  if (!found) return Promise.reject(HueError('not_found', 'that light is not on the bridge'));
  var body = commandOf(found, call.service, call.data);
  var self = this;
  return this.client.putLight(found.id, body).then(function () {
    found.on = body.on.on;
    if (body.dimming) found.brightness = body.dimming.brightness;
    self.show([found]);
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
  commandOf: commandOf,
  HueError: HueError,
};
