// Home Assistant MQTT discovery: reads `<prefix>/<component>/[<node_id>/]
// <object_id>/config` (and device discovery, `<prefix>/device/…/config` with
// `components`), expands the abbreviations and the `~` topic base, groups
// entities by `device`, follows `availability`, and turns every supported
// component into an entity of a libs/entities store whose services publish
// to the component's command topics. After HA's components/mqtt (discovery.py,
// entity.py and the platforms) at 64337aea; no code of HA is copied.

'use strict';

var abbreviations = require('./abbreviations.js');
var template = require('./template.js');
var platforms = require('./platforms.js');
var light = require('./light.js');
var MqttError = require('./errors.js').MqttError;
var util = require('./util.js');

var own = util.own;
var isObject = util.isObject;
var asList = util.asList;
var str = util.str;
var slug = util.slug;
var humanize = util.humanize;

var TOPIC = /^(\w+)\/(?:([a-zA-Z0-9_-]+)\/)?([a-zA-Z0-9_-]+)\/config$/;
/** Options a device discovery payload shares with its components unless they set them (HA's SHARED_OPTIONS). */
var SHARED = [
  'availability',
  'availability_mode',
  'availability_template',
  'availability_topic',
  'command_topic',
  'encoding',
  'payload_available',
  'payload_not_available',
  'state_topic',
  'qos',
];

var PLATFORMS = {
  'switch': platforms['switch'],
  binary_sensor: platforms.binary_sensor,
  sensor: platforms.sensor,
  button: platforms.button,
  select: platforms.select,
  number: platforms.number,
  lock: platforms.lock,
  cover: platforms.cover,
  valve: platforms.valve,
  fan: platforms.fan,
  climate: platforms.climate,
  light: light.platform,
};

function expand(object, table) {
  if (!isObject(object)) return object;
  var keys = Object.keys(object);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (own(table, key) && table[key] !== key) {
      object[table[key]] = object[key];
      delete object[key];
    }
  }
  return object;
}

/** The abbreviations of a payload, expanded in place (HA's _replace_all_abbreviations). */
function expandAll(payload, componentOnly) {
  expand(payload, abbreviations.KEYS);
  var availability = asList(payload.availability);
  for (var i = 0; i < availability.length; i++) expand(availability[i], abbreviations.KEYS);
  if (componentOnly) return payload;
  if (isObject(payload.origin)) expand(payload.origin, abbreviations.ORIGIN);
  if (isObject(payload.device)) {
    expand(payload.device, abbreviations.DEVICE);
    if (isObject(payload.device.child_device)) expand(payload.device.child_device, abbreviations.DEVICE);
  }
  var children = asList(payload.child_devices);
  for (var c = 0; c < children.length; c++) {
    if (!isObject(children[c])) continue;
    expand(children[c], abbreviations.DEVICE);
    expand(children[c], abbreviations.KEYS);
    expandComponents(children[c]);
  }
  expandComponents(payload);
  return payload;
}

function expandComponents(payload) {
  if (!isObject(payload.components)) return;
  var ids = Object.keys(payload.components);
  for (var i = 0; i < ids.length; i++) {
    if (isObject(payload.components[ids[i]])) expandAll(payload.components[ids[i]], true);
  }
}

/** `~` at the start or end of a `…topic` value stands for the base (HA's _replace_topic_base). */
function replaceBase(payload) {
  if (!own(payload, '~')) return;
  var base = String(payload['~']);
  delete payload['~'];
  function apply(value) {
    if (typeof value !== 'string' || value === '') return value;
    if (value.charAt(0) === '~') value = base + value.slice(1);
    if (value.charAt(value.length - 1) === '~') value = value.slice(0, -1) + base;
    return value;
  }
  var keys = Object.keys(payload);
  for (var i = 0; i < keys.length; i++) {
    if (/topic$/.test(keys[i])) payload[keys[i]] = apply(payload[keys[i]]);
  }
  var availability = asList(payload.availability);
  for (var j = 0; j < availability.length; j++) {
    if (isObject(availability[j])) availability[j].topic = apply(availability[j].topic);
  }
}

/** The store's device id for an HA `device`: its first identifier, else its first connection. */
function deviceKey(device) {
  if (!isObject(device)) return null;
  var ids = asList(device.identifiers);
  if (ids.length > 0 && ids[0] !== '' && ids[0] !== null) return 'mqtt:' + String(ids[0]);
  var connections = asList(device.connections);
  if (connections.length > 0 && Array.isArray(connections[0]) && connections[0].length >= 2) {
    return 'mqtt:' + String(connections[0][0]) + ':' + String(connections[0][1]).toLowerCase();
  }
  return null;
}

// ------------------------------------------------------------------- entity

/**
 * One discovered component. Platforms (platforms.js, light.js) see this
 * object: `config`, `domain`, `entityId`, `watch(key, handler)`,
 * `render(key, payload, extra)`, `command(key, value, extra)`,
 * `publish(topic, payload)`, `set(change)`, `current()`, `optimistic(key)`,
 * `expire(seconds)`, `later(name, ms, fn)`.
 */
function Entity(owner, hash, domain, config, entityId, deviceId) {
  this.owner = owner;
  this.client = owner.client;
  this.store = owner.store;
  this.hash = hash;
  this.domain = domain;
  this.config = config;
  this.entityId = entityId;
  this.deviceId = deviceId;
  this.platform = PLATFORMS[domain];
  this.unwatch = [];
  this.templates = {};
  this.unsupported = [];
  this.timers = {};
  this.availability = [];
  this.availableTopics = {};
  this.availableLatest = false;
  this.expired = false;
  this.connected = owner.client.connected;
  this.removed = false;
}

Entity.prototype.qos = function () {
  var qos = Number(this.config.qos);
  return qos === 1 || qos === 2 ? qos : 0;
};

/** Subscribes to `config[key]` when the configuration has it; handler(text, message). */
Entity.prototype.watch = function (key, handler) {
  var topic = this.config[key];
  if (typeof topic !== 'string' || topic === '') return false;
  var self = this;
  try {
    this.unwatch.push(
      this.client.watch(
        topic,
        function (message) {
          if (self.removed) return;
          try {
            handler(message.text(), message);
          } catch (error) {
            if (typeof console !== 'undefined') console.warn('mqtt ' + self.entityId + ': ' + error.message);
          }
        },
        { qos: this.qos() }
      )
    );
  } catch (error) {
    this.mark(key, error.message);
    return false;
  }
  return true;
};

Entity.prototype.mark = function (key, reason) {
  if (this.unsupported.indexOf(key) < 0) this.unsupported.push(key);
  if (typeof console !== 'undefined' && reason) console.warn('mqtt ' + this.entityId + ' ' + key + ': ' + reason);
};

Entity.prototype.compiled = function (key) {
  if (own(this.templates, key)) return this.templates[key];
  var source = this.config[key];
  var result = null;
  if (typeof source === 'string' && source !== '') {
    result = template.compile(source);
    if (!result.ok) {
      this.mark(key, result.error.message);
      result = false;
    }
  }
  this.templates[key] = result;
  return result;
};

/**
 * A received payload through the value template `key`: the payload itself
 * when there is no template, undefined when the template is unsupported or
 * fails (the message is then ignored, as HA does).
 */
Entity.prototype.render = function (key, payload, extra) {
  var compiled = this.compiled(key);
  if (compiled === null) return payload;
  if (compiled === false) return undefined;
  try {
    return compiled.render(template.payloadVariables(payload, extra));
  } catch (error) {
    if (typeof console !== 'undefined') console.warn('mqtt ' + this.entityId + ' ' + key + ': ' + error.message);
    return undefined;
  }
};

/** A command payload through the command template `key` (variables: value and `extra`). */
Entity.prototype.command = function (key, value, extra) {
  var compiled = this.compiled(key);
  if (compiled === null) return value === null || value === undefined ? '' : template.text(value);
  if (compiled === false) throw MqttError('unsupported', key + ' uses a template this mini program does not understand');
  var variables = { value: value };
  var keys = Object.keys(extra || {});
  for (var i = 0; i < keys.length; i++) variables[keys[i]] = extra[keys[i]];
  try {
    return compiled.render(variables);
  } catch (error) {
    throw MqttError('bad_request', key + ': ' + error.message);
  }
};

/** Publishes to `config[topicKey]` (or a topic) with the component's qos and retain. */
Entity.prototype.publish = function (topicKey, payload) {
  var topic = own(this.config, topicKey) ? this.config[topicKey] : topicKey;
  if (typeof topic !== 'string' || topic === '') return Promise.reject(MqttError('unsupported', this.entityId + ' has no ' + topicKey));
  return this.client.publish(topic, payload, { qos: this.qos() === 2 ? 1 : this.qos(), retain: this.config.retain === true });
};

Entity.prototype.current = function () {
  return this.store.get(this.entityId);
};

Entity.prototype.set = function (change) {
  if (this.removed) return;
  var update = { entityId: this.entityId };
  if (own(change, 'state')) update.state = change.state;
  if (change.attributes) update.attributes = change.attributes;
  this.store.update(update);
};

/** Whether the part `stateKey` of this entity has no state topic, or `optimistic` is set. */
Entity.prototype.optimistic = function (stateKey) {
  if (this.config.optimistic === true) return true;
  var topic = this.config[stateKey || 'state_topic'];
  return typeof topic !== 'string' || topic === '';
};

/** `expire_after`: the entity becomes unavailable `seconds` after the last message. */
Entity.prototype.expire = function (seconds) {
  if (!(seconds > 0)) return;
  var self = this;
  if (this.expired) {
    this.expired = false;
    this.refreshAvailable();
  }
  this.later('expire', seconds * 1000, function () {
    self.expired = true;
    self.refreshAvailable();
  });
};

Entity.prototype.later = function (name, ms, fn) {
  if (this.timers[name]) clearTimeout(this.timers[name]);
  var self = this;
  this.timers[name] = setTimeout(function () {
    self.timers[name] = null;
    if (!self.removed) fn();
  }, ms);
};

Entity.prototype.cancel = function (name) {
  if (this.timers[name]) clearTimeout(this.timers[name]);
  this.timers[name] = null;
};

Entity.prototype.isAvailable = function () {
  if (!this.connected || this.expired) return false;
  if (this.availability.length === 0) return true;
  var mode = this.config.availability_mode || 'latest';
  var self = this;
  if (mode === 'all') return this.availability.every(function (a) { return self.availableTopics[a.topic] === true; });
  if (mode === 'any') return this.availability.some(function (a) { return self.availableTopics[a.topic] === true; });
  return this.availableLatest;
};

Entity.prototype.refreshAvailable = function () {
  if (this.removed) return;
  this.store.update({ entityId: this.entityId, available: this.isAvailable() });
};

Entity.prototype.setupAvailability = function () {
  var c = this.config;
  var list = [];
  if (typeof c.availability_topic === 'string' && c.availability_topic !== '') {
    list.push({
      topic: c.availability_topic,
      on: str(c.payload_available, 'online'),
      off: str(c.payload_not_available, 'offline'),
      template: 'availability_template',
      config: c,
    });
  }
  var entries = asList(c.availability);
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (!isObject(entry) || typeof entry.topic !== 'string' || entry.topic === '') continue;
    list.push({
      topic: entry.topic,
      on: str(entry.payload_available, 'online'),
      off: str(entry.payload_not_available, 'offline'),
      template: 'value_template',
      config: entry,
    });
  }
  this.availability = list;
  var self = this;
  list.forEach(function (item) {
    self.availableTopics[item.topic] = false;
    var compiled = null;
    if (typeof item.config[item.template] === 'string' && item.config[item.template] !== '') {
      compiled = template.compile(item.config[item.template]);
      if (!compiled.ok) {
        self.mark('availability', compiled.error.message);
        compiled = null;
      }
    }
    self.unwatch.push(
      self.client.watch(
        item.topic,
        function (message) {
          var payload = message.text();
          if (compiled) {
            try {
              payload = compiled.render(template.payloadVariables(payload));
            } catch (error) {
              return;
            }
          }
          if (payload === item.on) {
            self.availableTopics[item.topic] = true;
            self.availableLatest = true;
          } else if (payload === item.off) {
            self.availableTopics[item.topic] = false;
            self.availableLatest = false;
          } else {
            return;
          }
          self.refreshAvailable();
        },
        { qos: self.qos() }
      )
    );
  });
};

Entity.prototype.setupAttributes = function () {
  var self = this;
  this.watch('json_attributes_topic', function (payload) {
    var rendered = self.render('json_attributes_template', payload);
    if (rendered === undefined) return;
    var value;
    try {
      value = JSON.parse(rendered);
    } catch (error) {
      return;
    }
    if (isObject(value)) self.set({ attributes: { mqtt_attributes: value } });
  });
};

/** Adds the entity to the store and subscribes to its topics. */
Entity.prototype.start = function (previous, name) {
  var initial = this.platform.setup(this) || {};
  var attributes = initial.attributes || {};
  var keys = Object.keys(this.config);
  for (var i = 0; i < keys.length; i++) {
    if (/_template$/.test(keys[i])) this.compiled(keys[i]);
  }
  if (this.config.device_class !== undefined && this.config.device_class !== null && attributes.device_class === undefined) {
    attributes.device_class = this.config.device_class;
  }
  if (this.config.entity_category) attributes.entity_category = this.config.entity_category;
  if (this.config.icon) attributes.icon = this.config.icon;
  if (this.unsupported.length > 0) attributes.unsupported_templates = this.unsupported.slice();
  var state = own(initial, 'state') ? initial.state : null;
  if (previous && previous.domain === this.domain) {
    state = previous.state;
    if (previous.attributes && previous.attributes.mqtt_attributes) attributes.mqtt_attributes = previous.attributes.mqtt_attributes;
  }
  this.setupAvailability();
  this.store.add({
    entityId: this.entityId,
    domain: this.domain,
    deviceId: this.deviceId,
    name: name,
    state: state,
    attributes: attributes,
    available: this.isAvailable(),
  });
  this.setupAttributes();
  if (this.platform.subscribe) this.platform.subscribe(this);
  if (this.unsupported.length > 0) this.set({ attributes: { unsupported_templates: this.unsupported.slice() } });
};

Entity.prototype.stop = function () {
  this.removed = true;
  for (var i = 0; i < this.unwatch.length; i++) {
    try {
      this.unwatch[i]();
    } catch (error) {
      // The client is gone.
    }
  }
  this.unwatch = [];
  var names = Object.keys(this.timers);
  for (var j = 0; j < names.length; j++) if (this.timers[names[j]]) clearTimeout(this.timers[names[j]]);
  this.timers = {};
};

Entity.prototype.call = function (call) {
  var self = this;
  return Promise.resolve()
    .then(function () {
      return self.platform.call(self, call.service, call.data || {}, call.entity);
    })
    .then(function (result) {
      return result === undefined ? null : result;
    });
};

// ---------------------------------------------------------------- discovery

/**
 * Follows HA MQTT discovery under `options.prefix` (default
 * `homeassistant`) with `client` (client.js) and keeps the entities in
 * `store` (libs/entities). Options: `prefix`, `qos` (of the discovery
 * subscription, default 0), `includeDisabled` (default false: components with
 * `enabled_by_default: false` are left out, as HA leaves them disabled),
 * `onChange()` (called after devices or entities came or went). Call
 * `start()`; the store's call handler is set by attach() of index.js, or by
 * you with `call(call)` for the entities `owns(entityId)`.
 */
function Discovery(client, store, options) {
  var settings = options || {};
  this.client = client;
  this.store = store;
  this.prefix = String(settings.prefix || 'homeassistant').replace(/\/+$/, '');
  this.qos = settings.qos === 1 ? 1 : 0;
  this.includeDisabled = settings.includeDisabled === true;
  this.onChange = typeof settings.onChange === 'function' ? settings.onChange : null;
  this.entities = {};
  this.byEntityId = {};
  this.payloads = {};
  this.deviceTopics = {};
  this.deviceInfo = {};
  this.skipped = {};
  this.offs = [];
  this.started = false;
}

Discovery.prototype.start = function () {
  if (this.started) return this;
  this.started = true;
  var self = this;
  this.offs.push(
    this.client.watch(
      this.prefix + '/#',
      function (message) {
        self.received(message);
      },
      { qos: this.qos }
    )
  );
  this.offs.push(
    this.client.on('connect', function () {
      self.connection(true);
    })
  );
  this.offs.push(
    this.client.on('close', function () {
      self.connection(false);
    })
  );
  return this;
};

/** Stops following discovery and removes its entities and devices from the store. */
Discovery.prototype.stop = function () {
  for (var i = 0; i < this.offs.length; i++) this.offs[i]();
  this.offs = [];
  var hashes = Object.keys(this.entities);
  for (var j = 0; j < hashes.length; j++) this.remove(hashes[j], true);
  this.started = false;
  this.changed();
};

Discovery.prototype.connection = function (connected) {
  var hashes = Object.keys(this.entities);
  for (var i = 0; i < hashes.length; i++) {
    var entity = this.entities[hashes[i]];
    entity.connected = connected;
    entity.refreshAvailable();
  }
};

Discovery.prototype.changed = function () {
  if (this.onChange) {
    try {
      this.onChange();
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Discovery.prototype.received = function (message) {
  if (message.topic.indexOf(this.prefix + '/') !== 0) return;
  var match = TOPIC.exec(message.topic.slice(this.prefix.length + 1));
  if (!match) return;
  var component = match[1];
  var nodeId = match[2] || null;
  var objectId = match[3];
  var payload = message.text();
  if (component === 'device') {
    this.deviceMessage(message.topic, nodeId, objectId, payload);
  } else {
    this.componentMessage(message.topic, component, nodeId, objectId, payload);
  }
  this.changed();
};

Discovery.prototype.componentMessage = function (topic, component, nodeId, objectId, text) {
  var hash = component + ' ' + (nodeId ? nodeId + ' ' : '') + objectId;
  if (text === '') {
    this.remove(hash);
    return;
  }
  var payload;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    return;
  }
  if (!isObject(payload)) return;
  if (payload.migrate_discovery === true) return;
  expandAll(payload, false);
  this.apply(hash, component, nodeId, objectId, payload, topic);
};

Discovery.prototype.deviceMessage = function (topic, nodeId, objectId, text) {
  var key = topic;
  var known = this.deviceTopics[key] || [];
  if (text === '') {
    for (var r = 0; r < known.length; r++) this.remove(known[r]);
    delete this.deviceTopics[key];
    return;
  }
  var payload;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    return;
  }
  if (!isObject(payload) || payload.migrate_discovery === true) return;
  expandAll(payload, false);
  if (!isObject(payload.device) || !isObject(payload.components)) return;
  var parts = [];
  var ids = Object.keys(payload.components);
  for (var i = 0; i < ids.length; i++) parts.push({ id: ids[i], config: payload.components[ids[i]], child: null });
  var children = asList(payload.child_devices);
  for (var c = 0; c < children.length; c++) {
    var child = children[c];
    if (!isObject(child) || !isObject(child.components)) continue;
    var childIds = Object.keys(child.components);
    for (var k = 0; k < childIds.length; k++) parts.push({ id: childIds[k], config: child.components[childIds[k]], child: child });
  }
  var seen = [];
  for (var p = 0; p < parts.length; p++) {
    var part = parts[p];
    if (!isObject(part.config) || typeof part.config.platform !== 'string') continue;
    var config = {};
    var keys = Object.keys(part.config);
    for (var j = 0; j < keys.length; j++) if (keys[j] !== 'platform') config[keys[j]] = part.config[keys[j]];
    var componentObject = nodeId ? nodeId + ' ' + part.id : part.id;
    var hash = part.config.platform + ' ' + objectId + ' ' + componentObject;
    if (Object.keys(config).length === 0) {
      this.remove(hash);
      continue;
    }
    if (part.child) {
      config.device = {
        identifiers: part.child.identifiers,
        name: part.child.name,
        manufacturer: part.child.manufacturer || payload.device.manufacturer,
        model: part.child.model,
        sw_version: part.child.sw_version,
        via_device: asList(payload.device.identifiers)[0],
      };
    } else {
      config.device = payload.device;
    }
    if (payload.origin) config.origin = payload.origin;
    if (own(payload, '~') && !own(config, '~')) config['~'] = payload['~'];
    for (var s = 0; s < SHARED.length; s++) {
      if (own(payload, SHARED[s]) && !own(config, SHARED[s])) config[SHARED[s]] = payload[SHARED[s]];
    }
    seen.push(hash);
    this.apply(hash, part.config.platform, objectId, componentObject.replace(/ /g, '_'), config, topic);
  }
  for (var o = 0; o < known.length; o++) {
    if (seen.indexOf(known[o]) < 0) this.remove(known[o]);
  }
  this.deviceTopics[key] = seen;
};

/** Adds, replaces or keeps the component `hash` for an expanded payload. */
Discovery.prototype.apply = function (hash, component, nodeId, objectId, payload, topic) {
  replaceBase(payload);
  var fingerprint;
  try {
    fingerprint = JSON.stringify(payload);
  } catch (error) {
    return;
  }
  if (this.payloads[hash] === fingerprint && (this.entities[hash] || this.skipped[hash])) return;
  this.payloads[hash] = fingerprint;
  var domain = component;
  if (!own(PLATFORMS, domain)) {
    this.remove(hash, true);
    this.skipped[hash] = { topic: topic, component: component, reason: 'unsupported component' };
    return;
  }
  if (domain === 'light') {
    var schema = payload.schema || 'default';
    if (schema !== 'default' && schema !== 'basic' && schema !== 'json') {
      this.remove(hash, true);
      this.skipped[hash] = { topic: topic, component: component, reason: 'light schema "' + schema + '" is not supported' };
      return;
    }
  }
  if (payload.enabled_by_default === false && !this.includeDisabled) {
    this.remove(hash, true);
    this.skipped[hash] = { topic: topic, component: component, reason: 'disabled by default' };
    return;
  }
  delete this.skipped[hash];

  var previous = this.entities[hash] ? this.store.get(this.entities[hash].entityId) : null;
  var previousDevice = this.entities[hash] ? this.entities[hash].deviceId : null;
  var deviceId = this.registerDevice(payload.device);
  var entityId = this.entities[hash] ? this.entities[hash].entityId : this.entityIdFor(domain, nodeId, objectId, payload, deviceId);
  if (this.entities[hash]) this.remove(hash, true, true);

  var name = this.nameOf(payload, deviceId, objectId);
  var entity = new Entity(this, hash, domain, payload, entityId, deviceId);
  entity.topic = topic;
  this.entities[hash] = entity;
  this.byEntityId[entityId] = entity;
  if (previousDevice && previousDevice !== deviceId && !this.hasDeviceEntities(previousDevice)) {
    this.store.removeDevice(previousDevice);
    delete this.deviceInfo[previousDevice];
  }
  try {
    entity.start(previous, name);
  } catch (error) {
    if (typeof console !== 'undefined') console.warn('mqtt discovery ' + topic + ': ' + error.message);
    this.remove(hash, true);
    this.skipped[hash] = { topic: topic, component: component, reason: error.message };
  }
};

/**
 * HA's entity ids: `default_entity_id` or `object_id` when given, else the
 * device's name and the entity's name (the device's name alone for `name:
 * null`), else the node and object ids of the topic.
 */
Discovery.prototype.entityIdFor = function (domain, nodeId, objectId, payload, deviceId) {
  var base = payload.default_entity_id || payload.object_id;
  var object;
  if (typeof base === 'string' && base !== '') {
    object = slug(base.replace(/^[a-z_]+\./, ''));
  } else {
    var device = deviceId ? this.deviceInfo[deviceId] : null;
    var deviceName = device && typeof device.name === 'string' ? device.name : '';
    var name = typeof payload.name === 'string' ? payload.name : '';
    var words = payload.name === null ? deviceName : deviceName && name ? deviceName + ' ' + name : name;
    object = slug(words || (nodeId ? nodeId + '_' : '') + objectId);
  }
  var id = domain + '.' + object;
  var n = 2;
  while (this.byEntityId[id] || this.store.get(id)) id = domain + '.' + object + '_' + n++;
  return id;
};

/** HA's names: `name: null` names the entity after its device; no name at all uses the object id. */
Discovery.prototype.nameOf = function (payload, deviceId, objectId) {
  if (typeof payload.name === 'string' && payload.name !== '') return payload.name;
  var device = deviceId ? this.deviceInfo[deviceId] : null;
  if (payload.name === null && device && device.name) return device.name;
  return humanize(objectId);
};

Discovery.prototype.registerDevice = function (device) {
  var deviceId = deviceKey(device);
  if (!deviceId) return null;
  var info = this.deviceInfo[deviceId] || { deviceId: deviceId, identifiers: [], connections: [] };
  var fields = ['name', 'manufacturer', 'model', 'model_id', 'sw_version', 'hw_version', 'serial_number', 'suggested_area', 'configuration_url', 'via_device'];
  for (var i = 0; i < fields.length; i++) {
    if (device[fields[i]] !== undefined && device[fields[i]] !== null) info[fields[i]] = device[fields[i]];
  }
  var ids = asList(device.identifiers).map(String);
  for (var j = 0; j < ids.length; j++) if (info.identifiers.indexOf(ids[j]) < 0) info.identifiers.push(ids[j]);
  var connections = asList(device.connections);
  for (var k = 0; k < connections.length; k++) {
    if (!Array.isArray(connections[k]) || connections[k].length < 2) continue;
    var pair = [String(connections[k][0]), String(connections[k][1])];
    var known = info.connections.some(function (c) { return c[0] === pair[0] && c[1].toLowerCase() === pair[1].toLowerCase(); });
    if (!known) info.connections.push(pair);
  }
  this.deviceInfo[deviceId] = info;
  this.store.setDevice({
    deviceId: deviceId,
    name: info.name || (info.model ? info.model : ids[0] || deviceId),
    manufacturer: info.manufacturer,
    model: info.model,
    swVersion: info.sw_version,
    room: info.suggested_area,
  });
  return deviceId;
};

/** Removes a component; its device goes when it was the last entity of it. */
Discovery.prototype.remove = function (hash, quiet, keepDevice) {
  var entity = this.entities[hash];
  if (!quiet) {
    delete this.payloads[hash];
    delete this.skipped[hash];
  }
  if (!entity) return;
  entity.stop();
  delete this.entities[hash];
  delete this.byEntityId[entity.entityId];
  this.store.remove(entity.entityId);
  if (!keepDevice && entity.deviceId && !this.hasDeviceEntities(entity.deviceId)) {
    this.store.removeDevice(entity.deviceId);
    delete this.deviceInfo[entity.deviceId];
  }
};

Discovery.prototype.hasDeviceEntities = function (deviceId) {
  var hashes = Object.keys(this.entities);
  for (var i = 0; i < hashes.length; i++) if (this.entities[hashes[i]].deviceId === deviceId) return true;
  return false;
};

/** Whether this discovery made the entity. */
Discovery.prototype.owns = function (entityId) {
  return own(this.byEntityId, entityId);
};

/** Carries out a call of the store (`{ entityId, service, data, entity }`) on an entity it owns. */
Discovery.prototype.call = function (call) {
  var entity = this.byEntityId[call.entityId];
  if (!entity) return Promise.reject(MqttError('not_found', 'no MQTT entity ' + call.entityId));
  return entity.call(call);
};

/**
 * The devices found: `[{ deviceId, source: 'mqtt', name, manufacturer, model,
 * sw_version, identifiers, connections, suggested_area, via_device, entities }]`.
 */
Discovery.prototype.devices = function () {
  var self = this;
  return Object.keys(this.deviceInfo).map(function (id) {
    var info = self.deviceInfo[id];
    var out = { source: 'mqtt' };
    var keys = Object.keys(info);
    for (var i = 0; i < keys.length; i++) out[keys[i]] = info[keys[i]];
    out.entities = Object.keys(self.entities)
      .filter(function (hash) { return self.entities[hash].deviceId === id; })
      .map(function (hash) { return self.entities[hash].entityId; });
    return out;
  });
};

/** Components seen but not shown: `[{ topic, component, reason }]`. */
Discovery.prototype.skippedComponents = function () {
  var self = this;
  return Object.keys(this.skipped).map(function (hash) { return self.skipped[hash]; });
};

module.exports = {
  Discovery: Discovery,
  Entity: Entity,
  expandAll: expandAll,
  replaceBase: replaceBase,
  deviceKey: deviceKey,
  PLATFORMS: Object.keys(PLATFORMS),
  TOPIC: TOPIC,
};
