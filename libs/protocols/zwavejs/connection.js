// A lasting connection to Z-Wave JS Server: connects, keeps the network state
// (model.js) up to date from events, reconnects when the connection drops,
// and offers the node and controller commands the mini program needs. The
// commands and the schemas they require follow zwave_js_server/model/node
// and model/controller of zwave-js-server-python 0.75.0.

'use strict';

var clientModule = require('./client.js');
var model = require('./model.js');
var constants = require('./const.js');

var ZwaveError = clientModule.ZwaveError;
var DEFAULT_RECONNECT = 5000;

/**
 * `options`: those of client.js (`link`, `host`, `port`, `path`, `route`,
 * `timeout`, `commandTimeout`, `schemaVersion`, `minSchemaVersion`,
 * `userAgent`, `webSocket`), and `reconnect` (ms before connecting again,
 * 5000; 0 never). A refused schema does not reconnect.
 *
 * Listeners (`on(name, listener)` returns the function that removes it):
 * - `state` `{ state, error }`: `connecting`, `ready`, `waiting` (to
 *   reconnect), `closed`;
 * - `ready` `(network)`: after every (re)connection, with the full state;
 * - `change` `(change)`: what model.js `apply` returned, for every event
 *   that changed the network;
 * - `event` `(event)`: every event message as the server sent it, after
 *   it was applied.
 */
function Connection(options) {
  this.options = options || {};
  this.reconnect = this.options.reconnect === undefined ? DEFAULT_RECONNECT : this.options.reconnect;
  this.state = 'idle';
  this.error = null;
  this.client = null;
  this.network = null;
  this.version = null;
  this.schemaVersion = null;
  this.timer = null;
  this.listeners = { state: [], ready: [], change: [], event: [] };
}

Connection.prototype.on = function (name, listener) {
  var list = this.listeners[name];
  if (!list) throw ZwaveError('bad_request', 'no event ' + name);
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Connection.prototype.emit = function (name, value) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](value);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Connection.prototype.setState = function (state, error) {
  this.state = state;
  this.error = error || null;
  this.emit('state', { state: state, error: this.error });
};

/** Connects (again); resolves with the network once the state arrived, rejects when this attempt fails. */
Connection.prototype.start = function () {
  var self = this;
  if (this.state === 'closed') return Promise.reject(ZwaveError('not_connected', 'the connection was closed'));
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  var client = new clientModule.Client(this.options);
  this.client = client;
  this.setState('connecting');
  client.on('event', function (event) {
    if (self.client !== client || !self.network) return;
    var change = self.network.apply(event);
    if (change) self.emit('change', change);
    self.emit('event', event);
  });
  client.on('close', function (event) {
    if (self.client !== client) return;
    self.client = null;
    if (self.state === 'closed') return;
    self.retry(event.error);
  });
  return client.connect().then(
    function (result) {
      if (self.client !== client) throw ZwaveError('not_connected', 'the connection was replaced');
      self.version = result.version;
      self.schemaVersion = result.schemaVersion;
      self.network = new model.Network(result.state, result.version);
      self.setState('ready');
      self.emit('ready', self.network);
      return self.network;
    },
    function (error) {
      if (self.client === client) {
        self.client = null;
        if (self.state !== 'closed') self.retry(error);
      }
      throw error;
    }
  );
};

Connection.prototype.retry = function (error) {
  var self = this;
  if (this.timer !== null) return;
  if (!this.reconnect || (error && error.code === 'schema')) {
    this.setState('closed', error);
    return;
  }
  this.setState('waiting', error);
  this.timer = setTimeout(function () {
    self.timer = null;
    self.start().catch(function () {
      // retry() already planned the next attempt.
    });
  }, this.reconnect);
};

Connection.prototype.close = function () {
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  var client = this.client;
  this.client = null;
  this.setState('closed');
  if (client) client.close();
};

/** Any command: `command('controller.get_rf_region', {}, { requireSchema: 14 })`. */
Connection.prototype.command = function (name, args, options) {
  if (!this.client || this.state !== 'ready') {
    return Promise.reject(ZwaveError('not_connected', 'not connected to Z-Wave JS Server'));
  }
  return this.client.command(name, args, options);
};

Connection.prototype.node = function (nodeId) {
  var node = this.network ? this.network.node(nodeId) : null;
  if (!node) throw ZwaveError('not_found', 'no node ' + nodeId);
  return node;
};

/**
 * `node.set_value` (schema 29): `value` is a value id string of model.js,
 * a value object of the node or a `{ commandClass, endpoint, property,
 * propertyKey? }`. Resolves with the result (`{ status }`, or `{ status:
 * 'queued' }` for a node that sleeps: the server sends it when the node
 * wakes up). Rejects with `set_value_failed` when the status is not a
 * success (`status`, and the server's `message`).
 */
Connection.prototype.setValue = function (nodeId, value, newValue, options) {
  var node;
  try {
    node = this.node(nodeId);
  } catch (error) {
    return Promise.reject(error);
  }
  var data = typeof value === 'string' ? node.values[value] : value;
  if (!data) return Promise.reject(ZwaveError('not_found', 'node ' + nodeId + ' has no value ' + value));
  if (data.metadata && data.metadata.writeable === false) {
    return Promise.reject(ZwaveError('unsupported', 'the value ' + model.valueIdOf(nodeId, data) + ' cannot be written'));
  }
  var asleep = node.status() === constants.NODE_STATUS.ASLEEP;
  var args = { nodeId: nodeId, valueId: model.valueIdDict(data), value: newValue };
  if (options) args.options = options;
  return this.command('node.set_value', args, { requireSchema: 29, wait: !asleep }).then(function (result) {
    if (result === null) return { status: 'queued' };
    var outcome = result && result.result ? result.result : result || {};
    if (typeof outcome.status === 'number' && constants.SET_VALUE_SUCCESS.indexOf(outcome.status) < 0) {
      throw ZwaveError('set_value_failed', outcome.message || 'the device refused the value (status ' + outcome.status + ')', {
        status: outcome.status,
      });
    }
    return outcome;
  });
};

Connection.prototype.ping = function (nodeId) {
  return this.command('node.ping', { nodeId: nodeId }, { requireSchema: 5 }).then(function (result) {
    return !!(result && result.responded);
  });
};

Connection.prototype.refreshValues = function (nodeId) {
  return this.command('node.refresh_values', { nodeId: nodeId }, { requireSchema: 4, wait: false });
};

Connection.prototype.refreshInfo = function (nodeId) {
  return this.command('node.refresh_info', { nodeId: nodeId }, { wait: false });
};

/** Renames a node on the server (and in the device, `updateCC`, when it supports Node Naming). */
Connection.prototype.setName = function (nodeId, name, updateCC) {
  var self = this;
  return this.command('node.set_name', { nodeId: nodeId, name: name, updateCC: updateCC !== false }).then(function () {
    var node = self.network && self.network.node(nodeId);
    if (node) {
      node.data.name = name;
      self.emit('change', { type: 'node', nodeId: nodeId });
    }
  });
};

Connection.prototype.setLocation = function (nodeId, location, updateCC) {
  var self = this;
  return this.command('node.set_location', { nodeId: nodeId, location: location, updateCC: updateCC !== false }).then(function () {
    var node = self.network && self.network.node(nodeId);
    if (node) {
      node.data.location = location;
      self.emit('change', { type: 'node', nodeId: nodeId });
    }
  });
};

/**
 * `controller.begin_inclusion`. `options`: `strategy` (const.js
 * INCLUSION_STRATEGY, default DEFAULT: S2 when the device supports it),
 * `forceSecurity` (only with DEFAULT: S0 for devices without S2), `dsk`
 * (only with SECURITY_S2: the DSK of the device to expect, schema 25),
 * `provisioning` (only with SECURITY_S2: a QR code string, schema 11).
 * Resolves with whether the controller started.
 */
Connection.prototype.beginInclusion = function (options) {
  var settings = options || {};
  var strategy = settings.strategy === undefined ? constants.INCLUSION_STRATEGY.DEFAULT : settings.strategy;
  var inclusion = { strategy: strategy };
  var schema = 8;
  if (settings.forceSecurity !== undefined) {
    if (strategy !== constants.INCLUSION_STRATEGY.DEFAULT) {
      return Promise.reject(ZwaveError('bad_request', 'forceSecurity goes only with the default strategy'));
    }
    inclusion.forceSecurity = !!settings.forceSecurity;
  }
  if (settings.provisioning !== undefined || settings.dsk !== undefined) {
    if (strategy !== constants.INCLUSION_STRATEGY.SECURITY_S2) {
      return Promise.reject(ZwaveError('bad_request', 'provisioning and dsk go only with the S2 strategy'));
    }
    if (settings.provisioning !== undefined && settings.dsk !== undefined) {
      return Promise.reject(ZwaveError('bad_request', 'give provisioning or dsk, not both'));
    }
    if (settings.provisioning !== undefined) {
      var code = String(settings.provisioning);
      if (code.length < 52 || code.indexOf('90') !== 0) {
        return Promise.reject(ZwaveError('bad_request', 'a QR code has at least 52 digits and starts with 90'));
      }
      inclusion.provisioning = code;
      schema = 11;
    } else {
      inclusion.dsk = String(settings.dsk);
      schema = 25;
    }
  }
  return this.command('controller.begin_inclusion', { options: inclusion }, { requireSchema: schema }).then(successOf);
};

Connection.prototype.stopInclusion = function () {
  return this.command('controller.stop_inclusion', {}).then(successOf);
};

/** `strategy`: const.js EXCLUSION_STRATEGY (schema 22); the server's default without it. */
Connection.prototype.beginExclusion = function (options) {
  var settings = options || {};
  var args = {};
  if (settings.strategy !== undefined) args.options = { strategy: settings.strategy };
  return this.command('controller.begin_exclusion', args, { requireSchema: 22 }).then(successOf);
};

Connection.prototype.stopExclusion = function () {
  return this.command('controller.stop_exclusion', {}).then(successOf);
};

/** The answer to `grant security classes`: `{ securityClasses: [0, 1, 2, 7], clientSideAuth }`. */
Connection.prototype.grantSecurityClasses = function (grant) {
  return this.command('controller.grant_security_classes', {
    inclusionGrant: { securityClasses: grant.securityClasses, clientSideAuth: !!grant.clientSideAuth },
  });
};

/** The answer to `validate dsk and enter pin`: the five digits printed on the device. */
Connection.prototype.validateDskAndEnterPin = function (pin) {
  return this.command('controller.validate_dsk_and_enter_pin', { pin: String(pin) });
};

/** Cancels the S2 bootstrapping of the node being included (schema 40). */
Connection.prototype.cancelSecureBootstrapS2 = function () {
  return this.command('controller.cancel_secure_bootstrap_s2', {}, { requireSchema: 40 });
};

/** Removes a node that the controller considers failed (dead). */
Connection.prototype.removeFailedNode = function (nodeId) {
  return this.command('controller.remove_failed_node', { nodeId: nodeId });
};

function successOf(result) {
  return !!(result && result.success);
}

function connect(options) {
  var connection = new Connection(options);
  connection.start().catch(function () {
    // The state listener reports it; start() plans the next attempt.
  });
  return connection;
}

module.exports = {
  Connection: Connection,
  connect: connect,
};
