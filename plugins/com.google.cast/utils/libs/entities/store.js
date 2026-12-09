// The entities of a mini program and their devices. A protocol library adds
// entities and pushes their changes ({ entityId, state, attributes }); the
// page shows them (attach() of page.js) and sends what the user does back as
// service calls, which the store checks and hands to the protocol library.

'use strict';

var domains = require('./domains.js');

var EntityError = domains.EntityError;
var MAX_ID = 255;

function assign(target) {
  for (var s = 1; s < arguments.length; s++) {
    var source = arguments[s];
    if (!source) continue;
    var keys = Object.keys(source);
    for (var i = 0; i < keys.length; i++) target[keys[i]] = source[keys[i]];
  }
  return target;
}

function same(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch (error) {
    return false;
  }
}

function isName(value) {
  if (typeof value === 'string') return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  var keys = Object.keys(value);
  for (var i = 0; i < keys.length; i++) {
    if (typeof value[keys[i]] !== 'string') return false;
  }
  return keys.length > 0;
}

/** An entity as the store keeps it, from what a protocol library gives. */
function normalize(input) {
  if (!input || typeof input !== 'object') throw EntityError('bad_request', 'an entity is an object');
  var entityId = input.entityId;
  if (typeof entityId !== 'string' || entityId === '' || entityId.length > MAX_ID || /[\s]/.test(entityId)) {
    throw EntityError('bad_request', 'entityId is a text of 1 to 255 characters without spaces');
  }
  var domain = input.domain || domains.domainOf(entityId);
  if (!domain || !Object.prototype.hasOwnProperty.call(domains.DOMAINS, domain)) {
    throw EntityError('bad_request', entityId + ': domain is one of ' + Object.keys(domains.DOMAINS).join(', '));
  }
  if (input.name !== undefined && input.name !== null && !isName(input.name)) {
    throw EntityError('bad_request', entityId + ': name is a text or { language: text }');
  }
  var attributes = input.attributes === undefined || input.attributes === null ? {} : input.attributes;
  if (typeof attributes !== 'object' || Array.isArray(attributes)) {
    throw EntityError('bad_request', entityId + ': attributes is an object');
  }
  return {
    entityId: entityId,
    domain: domain,
    name: input.name === undefined ? null : input.name,
    deviceId: typeof input.deviceId === 'string' && input.deviceId !== '' ? input.deviceId : null,
    state: domains.normalizeState(domain, input.state),
    attributes: assign({}, attributes),
    available: input.available !== false,
    updatedAt: Date.now(),
  };
}

/**
 * A store of entities. `options.optimistic`: show the expected result of a
 * call right away and take it back when the call fails (default false: the
 * display follows what the protocol library pushes).
 */
function Store(options) {
  var settings = options || {};
  this.optimistic = !!settings.optimistic;
  this.order = [];
  this.entities = {};
  this.deviceOrder = [];
  this.devices = {};
  this.listeners = [];
  this.handler = null;
  this.versions = {};
}

Store.prototype.emit = function (event) {
  var list = this.listeners.slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](event);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

/** `listener(event)` for every change; returns a function that unsubscribes. */
Store.prototype.subscribe = function (listener) {
  var list = this.listeners;
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

/**
 * Adds or replaces a device: `{ deviceId, name, manufacturer?, model?,
 * swVersion?, room? }`. Entities name their device by `deviceId`.
 */
Store.prototype.setDevice = function (device) {
  if (!device || typeof device.deviceId !== 'string' || device.deviceId === '') {
    throw EntityError('bad_request', 'a device has a deviceId');
  }
  if (device.name !== undefined && device.name !== null && !isName(device.name)) {
    throw EntityError('bad_request', device.deviceId + ': name is a text or { language: text }');
  }
  var known = Object.prototype.hasOwnProperty.call(this.devices, device.deviceId);
  var next = assign({ name: null }, device);
  if (known && same(this.devices[device.deviceId], next)) return this.devices[device.deviceId];
  this.devices[device.deviceId] = next;
  if (!known) this.deviceOrder.push(device.deviceId);
  this.emit({ type: 'device', deviceId: device.deviceId, device: next });
  return next;
};

/** Removes a device and its entities. */
Store.prototype.removeDevice = function (deviceId) {
  if (!Object.prototype.hasOwnProperty.call(this.devices, deviceId)) return false;
  var owned = this.list({ deviceId: deviceId });
  for (var i = 0; i < owned.length; i++) this.remove(owned[i].entityId);
  delete this.devices[deviceId];
  this.deviceOrder.splice(this.deviceOrder.indexOf(deviceId), 1);
  this.emit({ type: 'device_removed', deviceId: deviceId });
  return true;
};

Store.prototype.device = function (deviceId) {
  return Object.prototype.hasOwnProperty.call(this.devices, deviceId) ? this.devices[deviceId] : null;
};

Store.prototype.listDevices = function () {
  var self = this;
  return this.deviceOrder.map(function (id) {
    return self.devices[id];
  });
};

/**
 * Adds an entity (see docs/LIBS.md for the members), or replaces the one with
 * the same entityId. Returns the entity as kept.
 */
Store.prototype.add = function (input) {
  var entity = normalize(input);
  var known = Object.prototype.hasOwnProperty.call(this.entities, entity.entityId);
  this.entities[entity.entityId] = entity;
  this.bump(entity.entityId);
  if (!known) this.order.push(entity.entityId);
  this.emit({ type: known ? 'replace' : 'add', entityId: entity.entityId, entity: entity });
  return entity;
};

Store.prototype.bump = function (entityId) {
  this.versions[entityId] = (this.versions[entityId] || 0) + 1;
  return this.versions[entityId];
};

/**
 * Merges a change pushed by the protocol library: `{ entityId, state?,
 * attributes?, available?, name? }`. `state` replaces the state when the
 * member is there (null: unknown); `attributes` are merged member by member,
 * a member set to undefined is removed. An entity the store does not know is
 * added when the change has a `domain` (or an entityId that starts with
 * one). Returns whether anything changed.
 */
Store.prototype.update = function (change) {
  if (!change || typeof change.entityId !== 'string') throw EntityError('bad_request', 'a change has an entityId');
  var previous = this.entities[change.entityId];
  if (!previous || !Object.prototype.hasOwnProperty.call(this.entities, change.entityId)) {
    if (!change.domain && !domains.domainOf(change.entityId)) return false;
    this.add(change);
    return true;
  }
  this.bump(change.entityId);
  return this.apply(previous, change);
};

/** Applies a change to the kept entity; emits `update` when something changed. */
Store.prototype.apply = function (previous, change) {
  var next = assign({}, previous);
  var changed = false;
  if (Object.prototype.hasOwnProperty.call(change, 'state')) {
    var state = domains.normalizeState(previous.domain, change.state);
    if (state !== previous.state) {
      next.state = state;
      changed = true;
    }
  }
  if (change.attributes && typeof change.attributes === 'object') {
    var attributes = assign({}, previous.attributes);
    var keys = Object.keys(change.attributes);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var value = change.attributes[key];
      if (value === undefined) {
        if (Object.prototype.hasOwnProperty.call(attributes, key)) {
          delete attributes[key];
          changed = true;
        }
      } else if (!same(attributes[key], value)) {
        attributes[key] = value;
        changed = true;
      }
    }
    next.attributes = attributes;
  }
  if (change.available !== undefined && (change.available !== false) !== previous.available) {
    next.available = change.available !== false;
    changed = true;
  }
  if (change.name !== undefined && isName(change.name) && !same(change.name, previous.name)) {
    next.name = change.name;
    changed = true;
  }
  if (!changed) return false;
  next.updatedAt = Date.now();
  this.entities[previous.entityId] = next;
  this.emit({ type: 'update', entityId: next.entityId, entity: next });
  return true;
};

/** Marks every entity of a device (or all, without a deviceId) available or not. */
Store.prototype.setAvailable = function (available, deviceId) {
  var list = this.list(deviceId === undefined ? undefined : { deviceId: deviceId });
  for (var i = 0; i < list.length; i++) this.update({ entityId: list[i].entityId, available: available });
};

Store.prototype.remove = function (entityId) {
  if (!Object.prototype.hasOwnProperty.call(this.entities, entityId)) return false;
  delete this.entities[entityId];
  delete this.versions[entityId];
  this.order.splice(this.order.indexOf(entityId), 1);
  this.emit({ type: 'remove', entityId: entityId });
  return true;
};

/** The entity with this id, or null. Do not change it; push changes with update(). */
Store.prototype.get = function (entityId) {
  return Object.prototype.hasOwnProperty.call(this.entities, entityId) ? this.entities[entityId] : null;
};

/** The entities in the order they were added; `filter`: `{ domain?, deviceId? }`. */
Store.prototype.list = function (filter) {
  var out = [];
  for (var i = 0; i < this.order.length; i++) {
    var entity = this.entities[this.order[i]];
    if (filter && filter.domain !== undefined && entity.domain !== filter.domain) continue;
    if (filter && filter.deviceId !== undefined && entity.deviceId !== filter.deviceId) continue;
    out.push(entity);
  }
  return out;
};

/**
 * The entities by device: `[{ device, entities }]` in the order the devices
 * were set, then the entities without a known device (`device: null`).
 */
Store.prototype.groups = function () {
  var byDevice = {};
  var loose = [];
  for (var i = 0; i < this.order.length; i++) {
    var entity = this.entities[this.order[i]];
    if (entity.deviceId && Object.prototype.hasOwnProperty.call(this.devices, entity.deviceId)) {
      (byDevice[entity.deviceId] = byDevice[entity.deviceId] || []).push(entity);
    } else {
      loose.push(entity);
    }
  }
  var out = [];
  for (var d = 0; d < this.deviceOrder.length; d++) {
    var id = this.deviceOrder[d];
    if (byDevice[id]) out.push({ device: this.devices[id], entities: byDevice[id] });
  }
  if (loose.length > 0) out.push({ device: null, entities: loose });
  return out;
};

/**
 * Sets the function that carries out calls: `handler({ entityId, domain,
 * service, data, entity })`, returning a value or a Promise. One handler per
 * store; a mini program with several protocols dispatches on the domain or
 * the deviceId.
 */
Store.prototype.handle = function (handler) {
  this.handler = typeof handler === 'function' ? handler : null;
};

/**
 * Calls a service of an entity, as the components do: checks it against the
 * platform (domains.js) and hands it to the handler. Resolves with what the
 * handler returns; rejects with `not_found`, `unsupported`, `bad_request` or
 * the handler's error.
 */
Store.prototype.call = function (entityId, service, data, options) {
  var entity = this.get(entityId);
  if (!entity) return Promise.reject(EntityError('not_found', 'no entity ' + entityId));
  if (!entity.available) return Promise.reject(EntityError('unavailable', entityId + ' is not available'));
  var checked;
  try {
    checked = domains.checkCall(entity, service, data);
  } catch (error) {
    return Promise.reject(error);
  }
  if (!this.handler) return Promise.reject(EntityError('unsupported', 'no handler for calls; use store.handle()'));
  var optimistic = options && options.optimistic !== undefined ? options.optimistic : this.optimistic;
  var undo = optimistic ? this.guess(entity, service, checked) : null;
  var result;
  try {
    result = this.handler({ entityId: entityId, domain: entity.domain, service: service, data: checked, entity: entity });
  } catch (error) {
    result = Promise.reject(error);
  }
  return Promise.resolve(result).then(
    function (value) {
      return value;
    },
    function (error) {
      if (undo) undo();
      throw error;
    }
  );
};

/** Shows the predicted outcome of a call; returns a function that takes it back if nothing newer came. */
Store.prototype.guess = function (entity, service, data) {
  var self = this;
  var predicted = domains.predict(entity, service, data);
  if (!predicted) return null;
  var before = { attributes: {} };
  if (predicted.state !== undefined) before.state = entity.state;
  var keys = Object.keys(predicted.attributes || {});
  for (var i = 0; i < keys.length; i++) before.attributes[keys[i]] = entity.attributes[keys[i]];
  var change = assign({ entityId: entity.entityId }, predicted);
  var version = this.bump(entity.entityId);
  this.apply(entity, change);
  return function () {
    if (self.versions[entity.entityId] !== version) return;
    var current = self.get(entity.entityId);
    if (!current) return;
    self.bump(entity.entityId);
    self.apply(current, assign({ entityId: entity.entityId }, before));
  };
};

function createStore(options) {
  return new Store(options);
}

module.exports = {
  Store: Store,
  createStore: createStore,
  normalize: normalize,
};
