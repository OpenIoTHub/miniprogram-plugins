// The state of a Z-Wave network as Z-Wave JS Server reports it: the
// controller, the nodes and their values, kept up to date from events.
// After zwave_js_server/model (driver, controller, node, value) of
// zwave-js-server-python 0.75.0; the data stays in the server's JSON shape.

'use strict';

var constants = require('./const.js');

/**
 * The id of a value, as zwave-js-server-python writes it:
 * `<node>-<command class>-<endpoint>-<property>[-<property key>]`.
 */
function valueIdOf(nodeId, value) {
  var id = nodeId + '-' + value.commandClass + '-' + (value.endpoint || 0) + '-' + value.property;
  if (value.propertyKey !== undefined && value.propertyKey !== null) id += '-' + value.propertyKey;
  return id;
}

/** The `valueId` member of a command: `{ commandClass, endpoint, property, propertyKey? }`. */
function valueIdDict(value) {
  var dict = { commandClass: value.commandClass, endpoint: value.endpoint || 0, property: value.property };
  if (value.propertyKey !== undefined && value.propertyKey !== null) dict.propertyKey = value.propertyKey;
  return dict;
}

function copy(object) {
  var out = {};
  var keys = Object.keys(object || {});
  for (var i = 0; i < keys.length; i++) out[keys[i]] = object[keys[i]];
  return out;
}

/**
 * A node: `id`, `data` (the server's node object without `values`),
 * `values` (`{ valueId: value }`, each the server's value object with
 * `value` and `metadata`).
 */
function Node(data) {
  this.id = data.nodeId;
  this.values = {};
  this.data = {};
  this.replace(data);
}

Node.prototype.replace = function (data) {
  var self = this;
  var values = Array.isArray(data.values) ? data.values : [];
  this.data = copy(data);
  delete this.data.values;
  this.values = {};
  values.forEach(function (value) {
    if (value && typeof value === 'object') self.values[valueIdOf(self.id, value)] = copy(value);
  });
};

/** The value with these members (`commandClass`, `property`, `endpoint`, `propertyKey`), or null. */
Node.prototype.find = function (commandClass, property, endpoint, propertyKey) {
  var id = valueIdOf(this.id, {
    commandClass: commandClass,
    property: property,
    endpoint: endpoint || 0,
    propertyKey: propertyKey,
  });
  return this.values[id] || null;
};

/** Every value matching `test(value)`. */
Node.prototype.filter = function (test) {
  var self = this;
  return Object.keys(this.values)
    .map(function (id) {
      return self.values[id];
    })
    .filter(test);
};

/** The device class (`{ basic, generic, specific }` of `{ key, label }`) of an endpoint, or of the node. */
Node.prototype.deviceClass = function (endpoint) {
  var endpoints = Array.isArray(this.data.endpoints) ? this.data.endpoints : [];
  for (var i = 0; i < endpoints.length; i++) {
    if (endpoints[i] && endpoints[i].index === (endpoint || 0) && endpoints[i].deviceClass) return endpoints[i].deviceClass;
  }
  return this.data.deviceClass || null;
};

Node.prototype.endpointCount = function () {
  var indexes = {};
  var endpoints = Array.isArray(this.data.endpoints) ? this.data.endpoints : [];
  endpoints.forEach(function (endpoint) {
    if (endpoint) indexes[endpoint.index || 0] = true;
  });
  return Object.keys(indexes).length;
};

/** What a user calls the node: its name, else the product of its device file, else `Node <id>`. */
Node.prototype.title = function () {
  var config = this.data.deviceConfig || {};
  return this.data.name || config.description || this.data.label || config.label || 'Node ' + this.id;
};

Node.prototype.status = function () {
  return typeof this.data.status === 'number' ? this.data.status : constants.NODE_STATUS.UNKNOWN;
};

/** Whether its entities are usable: interviewed and not dead, as Home Assistant decides. */
Node.prototype.available = function () {
  return this.data.ready !== false && this.status() !== constants.NODE_STATUS.DEAD;
};

Node.prototype.isController = function () {
  return this.data.isControllerNode === true;
};

/**
 * The network: `version` (the server's version message), `driver`,
 * `controller` (the server's objects), `nodes` (`{ id: Node }`).
 */
function Network(state, version) {
  var self = this;
  var data = state || {};
  this.version = version || null;
  this.driver = copy(data.driver);
  this.controller = copy(data.controller);
  this.nodes = {};
  (Array.isArray(data.nodes) ? data.nodes : []).forEach(function (node) {
    if (node && typeof node.nodeId === 'number') self.nodes[node.nodeId] = new Node(node);
  });
}

Network.prototype.homeId = function () {
  if (this.controller.homeId !== undefined) return this.controller.homeId;
  return this.version ? this.version.homeId : null;
};

Network.prototype.node = function (id) {
  return this.nodes[id] || null;
};

Network.prototype.list = function () {
  var self = this;
  return Object.keys(this.nodes)
    .map(function (id) {
      return self.nodes[id];
    })
    .sort(function (a, b) {
      return a.id - b.id;
    });
};

/**
 * Applies an event message (`{ source, event, … }`) and returns what changed:
 *
 * - `{ type: 'values', nodeId, valueIds }` — values added, updated, removed;
 * - `{ type: 'node', nodeId }` — status, readiness or the whole node (`ready`);
 * - `rediscover: true` on either when the set of values or their metadata
 *   changed, so the entities may differ (a value added or removed, metadata
 *   replaced, the node ready or interviewed);
 * - `{ type: 'node_added', nodeId, result }`, `{ type: 'node_removed', nodeId, reason, node }`;
 * - `{ type: 'controller' }` — the inclusion state or the controller's status;
 * - `{ type: 'notification', nodeId, event }` — a `value notification` or
 *   `notification` (stateless: a scene button, an entry control);
 * - `null` for anything else (the event still reaches the raw listeners).
 */
Network.prototype.apply = function (event) {
  if (!event || typeof event !== 'object') return null;
  if (event.source === 'node') return this.applyNode(event);
  if (event.source === 'controller') return this.applyController(event);
  return null;
};

Network.prototype.applyNode = function (event) {
  var node = this.nodes[event.nodeId];
  if (!node) return null;
  var status = constants.NODE_STATUS;
  switch (event.event) {
    case 'value added':
    case 'value updated':
    case 'metadata updated': {
      var args = event.args || {};
      var id = valueIdOf(node.id, args);
      var known = Object.prototype.hasOwnProperty.call(node.values, id);
      var value = known ? copy(node.values[id]) : {};
      var keys = Object.keys(args);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] === 'newValue' || keys[i] === 'prevValue') continue;
        if (keys[i] === 'metadata' && event.event !== 'metadata updated') {
          var merged = copy(value.metadata);
          var metaKeys = Object.keys(args.metadata || {});
          for (var m = 0; m < metaKeys.length; m++) merged[metaKeys[m]] = args.metadata[metaKeys[m]];
          value.metadata = merged;
          continue;
        }
        value[keys[i]] = args[keys[i]];
      }
      if (Object.prototype.hasOwnProperty.call(args, 'newValue')) value.value = args.newValue;
      if (!value.metadata) value.metadata = {};
      node.values[id] = value;
      return { type: 'values', nodeId: node.id, valueIds: [id], rediscover: !known || event.event === 'metadata updated' };
    }
    case 'value removed': {
      var removed = valueIdOf(node.id, event.args || {});
      delete node.values[removed];
      return { type: 'values', nodeId: node.id, valueIds: [removed], rediscover: true };
    }
    case 'value notification':
    case 'notification':
      return { type: 'notification', nodeId: node.id, event: event };
    case 'ready':
      if (event.nodeState) node.replace(event.nodeState);
      node.data.ready = true;
      return { type: 'node', nodeId: node.id, rediscover: true };
    case 'interview started':
      node.data.ready = false;
      node.data.interviewStage = null;
      return { type: 'node', nodeId: node.id };
    case 'interview stage completed':
      node.data.interviewStage = event.stageName;
      return null;
    case 'interview completed':
      node.data.ready = true;
      return { type: 'node', nodeId: node.id, rediscover: true };
    case 'interview failed':
      node.data.interviewStage = 'Failed';
      return { type: 'node', nodeId: node.id };
    case 'dead':
      node.data.status = status.DEAD;
      return { type: 'node', nodeId: node.id };
    case 'alive':
      node.data.status = status.ALIVE;
      return { type: 'node', nodeId: node.id };
    case 'sleep':
      node.data.status = status.ASLEEP;
      return { type: 'node', nodeId: node.id };
    case 'wake up':
      node.data.status = status.AWAKE;
      return { type: 'node', nodeId: node.id };
    case 'statistics updated':
      node.data.statistics = event.statistics;
      return null;
    default:
      return null;
  }
};

Network.prototype.applyController = function (event) {
  switch (event.event) {
    case 'node added':
      if (!event.node || typeof event.node.nodeId !== 'number') return null;
      this.nodes[event.node.nodeId] = new Node(event.node);
      return { type: 'node_added', nodeId: event.node.nodeId, result: event.result || {} };
    case 'node removed': {
      var id = event.node && event.node.nodeId;
      var node = this.nodes[id] || null;
      delete this.nodes[id];
      return { type: 'node_removed', nodeId: id, reason: event.reason, node: node };
    }
    case 'inclusion state changed':
      this.controller.inclusionState = event.state;
      return { type: 'controller' };
    case 'status changed':
      this.controller.status = event.status;
      return { type: 'controller' };
    case 'statistics updated':
      this.controller.statistics = event.statistics;
      return null;
    default:
      return null;
  }
};

module.exports = {
  Network: Network,
  Node: Node,
  valueIdOf: valueIdOf,
  valueIdDict: valueIdDict,
};
