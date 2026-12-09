// Binds controllers (controller.js) to a libs/entities store: the entities of
// every accessory database, their states as values change, availability with
// the connection, and the store's calls written back as characteristics.

'use strict';

var entities = require('./entities.js');
var HapError = require('./errors.js').HapError;

/**
 * One per store; it takes over store.handle(). `add(controller, { id, name
 * })` shows a paired accessory (`id` its pairing id), `remove(id)` takes it
 * away again.
 */
function Bridge(store) {
  var self = this;
  this.store = store;
  this.bound = {};
  store.handle(function (call) {
    return self.call(call);
  });
}

Bridge.prototype.add = function (controller, options) {
  var self = this;
  var settings = options || {};
  var id = String(settings.id);
  if (this.bound[id]) this.remove(id);
  var binding = { id: id, name: settings.name, controller: controller, entries: {}, devices: [], off: [] };
  this.bound[id] = binding;

  function rebuild(db) {
    self.clear(binding);
    var built = entities.build(db, controller.values, { id: id, name: binding.name });
    for (var d = 0; d < built.devices.length; d++) self.store.setDevice(built.devices[d]);
    binding.devices = built.devices.map(function (device) {
      return device.deviceId;
    });
    for (var e = 0; e < built.entities.length; e++) {
      var entry = built.entities[e];
      var now = entities.read(entry);
      binding.entries[entry.entityId] = entry;
      self.store.add({
        entityId: entry.entityId,
        domain: entry.domain,
        deviceId: entry.deviceId,
        name: entry.name,
        state: now.state,
        attributes: now.attributes,
        available: true,
      });
    }
  }

  binding.off.push(controller.on('model', rebuild));
  binding.off.push(
    controller.on('values', function (changed) {
      var ids = Object.keys(binding.entries);
      for (var i = 0; i < ids.length; i++) {
        var entry = binding.entries[ids[i]];
        var touched = false;
        for (var k = 0; k < entry.keys.length && !touched; k++) touched = Object.prototype.hasOwnProperty.call(changed, entry.keys[k]);
        if (!touched) continue;
        var now = entities.read(entry);
        self.store.update({ entityId: entry.entityId, state: now.state, attributes: now.attributes, available: true });
      }
    })
  );
  binding.off.push(
    controller.on('state', function (info) {
      var available = info.state === 'connected';
      for (var d = 0; d < binding.devices.length; d++) self.store.setAvailable(available, binding.devices[d]);
    })
  );
  if (controller.model) rebuild(controller.model);
  return binding;
};

/** Takes the entities and devices of a binding out of the store. */
Bridge.prototype.clear = function (binding) {
  var ids = Object.keys(binding.entries);
  for (var i = 0; i < ids.length; i++) this.store.remove(ids[i]);
  for (var d = 0; d < binding.devices.length; d++) this.store.removeDevice(binding.devices[d]);
  binding.entries = {};
  binding.devices = [];
};

Bridge.prototype.remove = function (id) {
  var binding = this.bound[String(id)];
  if (!binding) return false;
  for (var i = 0; i < binding.off.length; i++) binding.off[i]();
  this.clear(binding);
  delete this.bound[String(id)];
  return true;
};

/** The binding that shows an entity, or null. */
Bridge.prototype.find = function (entityId) {
  var ids = Object.keys(this.bound);
  for (var i = 0; i < ids.length; i++) if (this.bound[ids[i]].entries[entityId]) return this.bound[ids[i]];
  return null;
};

Bridge.prototype.call = function (call) {
  var binding = this.find(call.entityId);
  if (!binding) return Promise.reject(HapError('not_found', 'no HomeKit entity ' + call.entityId));
  var controller = binding.controller;
  if (!controller.model) return Promise.reject(HapError('unavailable', 'the accessory is not connected'));
  var writes;
  try {
    writes = entities.writesFor(binding.entries[call.entityId], controller.model, call.service, call.data, call.entity);
  } catch (error) {
    return Promise.reject(error);
  }
  if (writes.length === 0) return Promise.resolve();
  return controller.write(writes);
};

function create(store) {
  return new Bridge(store);
}

module.exports = {
  Bridge: Bridge,
  create: create,
};
