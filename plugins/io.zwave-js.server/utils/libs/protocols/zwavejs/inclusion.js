// Adding and removing nodes as one state for a page to show. Follows the
// add_node and remove_node commands of Home Assistant's zwave_js websocket
// API (api.py at 64337aea): begin the inclusion, answer `grant security
// classes` with the classes the user keeps, answer `validate dsk and enter
// pin` with the PIN the user reads off the device, then follow the new
// node's interview.

'use strict';

var constants = require('./const.js');

/**
 * `phase`:
 * - `idle`;
 * - `starting` — the command is on its way;
 * - `including` — the controller waits for a device (press its button);
 * - `found` — a device answered; security is negotiated;
 * - `grant` — choose security classes: `requested` is `{ securityClasses,
 *   clientSideAuth }`; answer with `grant(classes)` or `cancel()`;
 * - `dsk` — enter the PIN: `dsk` is the key with its first five digits
 *   missing (`-12345-…`); answer with `enterPin(pin)` or `cancel()`;
 * - `interviewing` — `node` was added (`{ id, name }`, `lowSecurity`,
 *   `lowSecurityReason`); `stage` is the last interview stage;
 * - `done` — the interview completed;
 * - `excluding` — the controller waits for a device to remove;
 * - `removed` — `node` (`{ id, name }`) was removed;
 * - `failed` — `error` says why; `stopped` — ended without a device.
 */
function Inclusion(connection) {
  var self = this;
  this.connection = connection;
  this.state = { phase: 'idle' };
  this.listeners = [];
  this.nodeId = null;
  this.unsubscribe = connection.on('event', function (event) {
    self.receive(event);
  });
  this.unsubscribeState = connection.on('state', function (event) {
    if (event.state !== 'ready' && self.active()) self.set({ phase: 'failed', error: 'not_connected' });
  });
}

/** `listener(state)` on every change; returns the function that removes it. */
Inclusion.prototype.onChange = function (listener) {
  var list = this.listeners;
  list.push(listener);
  return function () {
    var index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };
};

Inclusion.prototype.set = function (patch, replace) {
  var next = {};
  var base = replace ? {} : this.state;
  Object.keys(base).forEach(function (key) {
    next[key] = base[key];
  });
  Object.keys(patch).forEach(function (key) {
    next[key] = patch[key];
  });
  this.state = next;
  var list = this.listeners.slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](next);
    } catch (error) {
      if (typeof console !== 'undefined') console.error(error);
    }
  }
};

Inclusion.prototype.active = function () {
  return ['starting', 'including', 'found', 'grant', 'dsk', 'interviewing', 'excluding'].indexOf(this.state.phase) >= 0;
};

function nodeSummary(node) {
  if (!node) return null;
  var config = node.deviceConfig || {};
  return {
    id: node.nodeId,
    name: node.name || config.description || node.label || config.label || 'Node ' + node.nodeId,
    manufacturer: config.manufacturer || '',
  };
}

/**
 * Starts adding a node. `options` as connection.beginInclusion; the
 * default strategy lets the controller use S2 when the device has it.
 */
Inclusion.prototype.include = function (options) {
  var self = this;
  this.nodeId = null;
  this.set({ phase: 'starting', mode: 'include' }, true);
  return this.connection.beginInclusion(options).then(
    function (started) {
      if (!started) self.set({ phase: 'failed', error: 'busy' });
      else if (self.state.phase === 'starting') self.set({ phase: 'including' });
      return started;
    },
    function (error) {
      self.set({ phase: 'failed', error: error.message });
      throw error;
    }
  );
};

/** Starts removing a node; `options.strategy` as connection.beginExclusion. */
Inclusion.prototype.exclude = function (options) {
  var self = this;
  this.set({ phase: 'starting', mode: 'exclude' }, true);
  return this.connection.beginExclusion(options).then(
    function (started) {
      if (!started) self.set({ phase: 'failed', error: 'busy' });
      else if (self.state.phase === 'starting') self.set({ phase: 'excluding' });
      return started;
    },
    function (error) {
      self.set({ phase: 'failed', error: error.message });
      throw error;
    }
  );
};

/** Grants these security classes (a subset of `requested.securityClasses`). */
Inclusion.prototype.grant = function (securityClasses) {
  var requested = this.state.requested || { securityClasses: [], clientSideAuth: false };
  var self = this;
  this.set({ phase: 'found' });
  return this.connection
    .grantSecurityClasses({ securityClasses: securityClasses, clientSideAuth: requested.clientSideAuth })
    .catch(function (error) {
      self.set({ phase: 'failed', error: error.message });
      throw error;
    });
};

/** Answers the DSK question with the five digits of the device's PIN. */
Inclusion.prototype.enterPin = function (pin) {
  var self = this;
  var text = String(pin === undefined || pin === null ? '' : pin).replace(/\s+/g, '');
  if (!/^\d{5}$/.test(text)) return Promise.reject(new Error('the PIN is five digits'));
  this.set({ phase: 'found' });
  return this.connection.validateDskAndEnterPin(text).catch(function (error) {
    self.set({ phase: 'failed', error: error.message });
    throw error;
  });
};

/** Stops whatever runs: the S2 bootstrapping, the inclusion or the exclusion. */
Inclusion.prototype.cancel = function () {
  var self = this;
  var phase = this.state.phase;
  var step;
  if (phase === 'grant' || phase === 'dsk' || phase === 'found') {
    step = this.connection.cancelSecureBootstrapS2().catch(function () {
      return self.connection.stopInclusion();
    });
  } else if (this.state.mode === 'exclude' && phase === 'excluding') {
    step = this.connection.stopExclusion();
  } else if (phase === 'including' || phase === 'starting') {
    step = this.connection.stopInclusion();
  } else {
    step = Promise.resolve();
  }
  return step.then(function () {
    if (self.active() && self.state.phase !== 'interviewing') self.set({ phase: 'stopped' });
  });
};

/**
 * Back to `idle` once a run ended (`done`, `removed`, `failed`, `stopped`),
 * or while the added node is interviewed (it goes on on the server; a node
 * that sleeps may take until it wakes up). False while a run needs answers.
 */
Inclusion.prototype.reset = function () {
  if (this.active() && this.state.phase !== 'interviewing') return false;
  this.nodeId = null;
  this.set({ phase: 'idle' }, true);
  return true;
};

Inclusion.prototype.receive = function (event) {
  var state = this.state;
  if (event.source === 'node') {
    if (event.nodeId !== this.nodeId) return;
    if (event.event === 'interview stage completed') this.set({ stage: event.stageName });
    else if (event.event === 'interview completed') this.set({ phase: 'done' });
    else if (event.event === 'interview failed') {
      var args = event.args || {};
      if (args.isFinal !== false) this.set({ phase: 'failed', error: args.errorMessage || 'interview failed' });
    }
    return;
  }
  if (event.source !== 'controller') return;
  switch (event.event) {
    case 'inclusion started':
      if (state.mode === 'include') this.set({ phase: 'including', strategy: event.strategy });
      break;
    case 'node found':
      if (state.mode === 'include' && this.active()) this.set({ phase: 'found', node: nodeSummary(event.node) });
      break;
    case 'grant security classes':
      if (state.mode === 'include' && this.active()) {
        this.set({ phase: 'grant', requested: event.requested || { securityClasses: [], clientSideAuth: false } });
      }
      break;
    case 'validate dsk and enter pin':
      if (state.mode === 'include' && this.active()) this.set({ phase: 'dsk', dsk: event.dsk });
      break;
    case 'node added': {
      if (state.mode !== 'include' || !this.active()) break;
      var result = event.result || {};
      this.nodeId = event.node ? event.node.nodeId : null;
      var ready = event.node && event.node.ready;
      this.set({
        phase: ready ? 'done' : 'interviewing',
        node: nodeSummary(event.node),
        lowSecurity: !!result.lowSecurity,
        lowSecurityReason: result.lowSecurityReason === undefined ? null : result.lowSecurityReason,
      });
      break;
    }
    case 'inclusion failed':
      if (state.mode === 'include' && state.phase !== 'interviewing' && state.phase !== 'done') {
        this.set({ phase: 'failed', error: 'inclusion failed' });
      }
      break;
    case 'inclusion aborted':
      if (state.mode === 'include' && state.phase !== 'interviewing' && state.phase !== 'done') {
        this.set({ phase: 'stopped' });
      }
      break;
    case 'inclusion stopped':
      if (state.mode === 'include' && ['starting', 'including', 'found'].indexOf(state.phase) >= 0) this.set({ phase: 'stopped' });
      break;
    case 'exclusion started':
      if (state.mode === 'exclude') this.set({ phase: 'excluding' });
      break;
    case 'node removed':
      if (state.mode === 'exclude' && this.active()) {
        this.set({ phase: 'removed', node: nodeSummary(event.node), reason: event.reason });
      }
      break;
    case 'exclusion failed':
      if (state.mode === 'exclude' && state.phase === 'excluding') this.set({ phase: 'failed', error: 'exclusion failed' });
      break;
    case 'exclusion stopped':
      if (state.mode === 'exclude' && (state.phase === 'excluding' || state.phase === 'starting')) this.set({ phase: 'stopped' });
      break;
    default:
      break;
  }
};

Inclusion.prototype.dispose = function () {
  this.unsubscribe();
  this.unsubscribeState();
  this.listeners = [];
};

/** The security classes of a grant, for showing: `[{ id, name }]`. */
function securityClassNames(classes) {
  var names = {};
  names[constants.SECURITY_CLASS.S2_ACCESS_CONTROL] = 'S2 Access Control';
  names[constants.SECURITY_CLASS.S2_AUTHENTICATED] = 'S2 Authenticated';
  names[constants.SECURITY_CLASS.S2_UNAUTHENTICATED] = 'S2 Unauthenticated';
  names[constants.SECURITY_CLASS.S0_LEGACY] = 'S0 Legacy';
  return (classes || []).map(function (id) {
    return { id: id, name: names[id] || 'Class ' + id };
  });
}

module.exports = {
  Inclusion: Inclusion,
  securityClassNames: securityClassNames,
};
