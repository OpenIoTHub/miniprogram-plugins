// Keeps an entities store (libs/entities) in step with a connection: one
// device per node, the entities discovery.js finds, their state rendered by
// platforms.js on every value event, and the store's calls carried out as
// `node.set_value`.

'use strict';

var discovery = require('./discovery.js');
var platforms = require('./platforms.js');

/**
 * `options`: `devicePrefix` ('zwave-node-'; the deviceId is the prefix and
 * the node id), `controller` (true: also the entities of the controller
 * node), `handle` (false: do not set the store's handler; call
 * `bridge.handle(call)` from your own).
 */
function Bridge(connection, store, options) {
  var self = this;
  this.connection = connection;
  this.store = store;
  this.options = options || {};
  this.prefix = this.options.devicePrefix || 'zwave-node-';
  this.infos = {};
  this.byValue = {};
  this.byNode = {};
  this.unsubscribe = [
    connection.on('ready', function () {
      self.rebuild();
    }),
    connection.on('change', function (change) {
      self.receive(change);
    }),
    connection.on('state', function (event) {
      if (event.state !== 'ready') self.markAll(false);
    }),
  ];
  if (this.options.handle !== false) {
    store.handle(function (call) {
      return self.handle(call);
    });
  }
  if (connection.state === 'ready' && connection.network) this.rebuild();
}

Bridge.prototype.deviceIdOf = function (nodeId) {
  return this.prefix + nodeId;
};

/** The node id of a deviceId of this bridge, or null. */
Bridge.prototype.nodeIdOf = function (deviceId) {
  if (typeof deviceId !== 'string' || deviceId.indexOf(this.prefix) !== 0) return null;
  var id = Number(deviceId.slice(this.prefix.length));
  return id > 0 ? id : null;
};

/** The discovery info behind an entity, or null. */
Bridge.prototype.info = function (entityId) {
  return Object.prototype.hasOwnProperty.call(this.infos, entityId) ? this.infos[entityId] : null;
};

Bridge.prototype.rebuild = function () {
  var network = this.connection.network;
  if (!network) return;
  var self = this;
  var present = {};
  network.list().forEach(function (node) {
    present[self.deviceIdOf(node.id)] = true;
    self.rebuildNode(node.id);
  });
  this.store.listDevices().forEach(function (device) {
    if (self.nodeIdOf(device.deviceId) !== null && !present[device.deviceId]) self.removeNode(self.nodeIdOf(device.deviceId));
  });
};

Bridge.prototype.deviceOf = function (node) {
  var config = node.data.deviceConfig || {};
  var device = { deviceId: this.deviceIdOf(node.id), name: node.title() };
  if (config.manufacturer) device.manufacturer = config.manufacturer;
  if (config.label || config.description) device.model = config.label && config.description ? config.label + ' (' + config.description + ')' : config.label || config.description;
  if (node.data.firmwareVersion) device.swVersion = node.data.firmwareVersion;
  if (node.data.location) device.room = node.data.location;
  return device;
};

/** Discovers a node's entities again; drops those that went away. */
Bridge.prototype.rebuildNode = function (nodeId) {
  var node = this.connection.network && this.connection.network.node(nodeId);
  if (!node) return;
  var self = this;
  var store = this.store;
  var deviceId = this.deviceIdOf(nodeId);
  var infos = node.isController() && !this.options.controller ? [] : discovery.discover(node, { controller: !!this.options.controller });
  store.setDevice(this.deviceOf(node));
  var keep = {};
  infos.forEach(function (info) {
    keep[info.entityId] = true;
  });
  (this.byNode[nodeId] || []).forEach(function (entityId) {
    if (!keep[entityId]) {
      self.forget(entityId);
      store.remove(entityId);
    }
  });
  this.byNode[nodeId] = [];
  var available = this.connection.state === 'ready' && node.available();
  infos.forEach(function (info) {
    self.forget(info.entityId);
    self.infos[info.entityId] = info;
    self.byNode[nodeId].push(info.entityId);
    info.watch.forEach(function (valueId) {
      (self.byValue[valueId] = self.byValue[valueId] || []).push(info.entityId);
    });
    var rendered = renderSafely(info, node);
    var previous = store.get(info.entityId);
    store.add({
      entityId: info.entityId,
      domain: info.domain,
      name: info.name,
      deviceId: deviceId,
      state: rendered.state === undefined ? (previous ? previous.state : null) : rendered.state,
      attributes: rendered.attributes,
      available: available,
    });
  });
};

Bridge.prototype.forget = function (entityId) {
  var info = this.infos[entityId];
  if (!info) return;
  var byValue = this.byValue;
  info.watch.forEach(function (valueId) {
    var list = byValue[valueId];
    if (!list) return;
    var index = list.indexOf(entityId);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) delete byValue[valueId];
  });
  delete this.infos[entityId];
};

Bridge.prototype.removeNode = function (nodeId) {
  var self = this;
  (this.byNode[nodeId] || []).forEach(function (entityId) {
    self.forget(entityId);
  });
  delete this.byNode[nodeId];
  this.store.removeDevice(this.deviceIdOf(nodeId));
};

/** Renders an entity again from its node's values. */
Bridge.prototype.refresh = function (entityId) {
  var info = this.infos[entityId];
  var node = info && this.connection.network && this.connection.network.node(info.nodeId);
  if (!node) return;
  var rendered = renderSafely(info, node);
  var change = { entityId: entityId, attributes: rendered.attributes };
  var current = this.store.get(entityId);
  if (current) {
    Object.keys(current.attributes).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(rendered.attributes, key)) change.attributes[key] = undefined;
    });
  }
  if (rendered.state !== undefined) change.state = rendered.state;
  this.store.update(change);
};

Bridge.prototype.markNode = function (nodeId) {
  var node = this.connection.network && this.connection.network.node(nodeId);
  var available = !!node && this.connection.state === 'ready' && node.available();
  var store = this.store;
  (this.byNode[nodeId] || []).forEach(function (entityId) {
    store.update({ entityId: entityId, available: available });
  });
};

Bridge.prototype.markAll = function (available) {
  var self = this;
  Object.keys(this.byNode).forEach(function (nodeId) {
    if (available) self.markNode(Number(nodeId));
    else {
      self.byNode[nodeId].forEach(function (entityId) {
        self.store.update({ entityId: entityId, available: false });
      });
    }
  });
};

Bridge.prototype.receive = function (change) {
  var self = this;
  if (change.type === 'values') {
    var owner = this.connection.network && this.connection.network.node(change.nodeId);
    if (change.rediscover) {
      if (owner && owner.data.ready !== false) this.rebuildNode(change.nodeId);
      return;
    }
    var touched = {};
    change.valueIds.forEach(function (valueId) {
      var list = self.byValue[valueId] || self.byValue[valueId.slice(0, valueId.lastIndexOf('-'))] || [];
      list.forEach(function (entityId) {
        touched[entityId] = true;
      });
    });
    Object.keys(touched).forEach(function (entityId) {
      self.refresh(entityId);
    });
  } else if (change.type === 'node' || change.type === 'node_added') {
    var node = this.connection.network && this.connection.network.node(change.nodeId);
    if (!node) return;
    if (change.type === 'node_added' || change.rediscover) this.rebuildNode(change.nodeId);
    else {
      this.store.setDevice(this.deviceOf(node));
      this.markNode(change.nodeId);
    }
  } else if (change.type === 'node_removed') {
    this.removeNode(change.nodeId);
  }
};

/** Carries out a call of the store: `{ entityId, domain, service, data, entity }`. */
Bridge.prototype.handle = function (call) {
  var info = this.infos[call.entityId];
  var connection = this.connection;
  var node = info && connection.network && connection.network.node(info.nodeId);
  if (!node) {
    var error = new Error('no Z-Wave entity ' + call.entityId);
    error.name = 'OihError';
    error.code = 'not_found';
    return Promise.reject(error);
  }
  var store = this.store;
  return platforms
    .call(info, node, call, function (valueId, value, options) {
      return connection.setValue(node.id, valueId, value, options);
    })
    .then(function (result) {
      if (info.domain === 'button') store.update({ entityId: info.entityId, state: new Date().toISOString() });
      return result;
    });
};

Bridge.prototype.close = function () {
  this.unsubscribe.forEach(function (stop) {
    stop();
  });
  this.unsubscribe = [];
  if (this.options.handle !== false) this.store.handle(null);
};

function renderSafely(info, node) {
  try {
    return platforms.render(info, node);
  } catch (error) {
    if (typeof console !== 'undefined') console.error(error);
    return { state: null, attributes: info.attributes || {} };
  }
}

/** Binds a connection (connection.js) to a store; returns the Bridge. */
function bind(connection, store, options) {
  return new Bridge(connection, store, options);
}

module.exports = {
  Bridge: Bridge,
  bind: bind,
};
