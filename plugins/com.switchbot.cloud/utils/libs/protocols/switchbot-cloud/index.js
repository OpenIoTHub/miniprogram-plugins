// libs/protocols/switchbot-cloud: SwitchBot devices through the SwitchBot
// cloud (Open API v1.1), with the open token and secret of the user's
// SwitchBot app. A hub keeps the devices it is given as entities of a
// libs/entities store, reads their status on a schedule that stays well
// inside the API's 10000 requests a day, and carries out calls as commands.
//
//   var switchbot = require('../../utils/libs/protocols/switchbot-cloud/index.js');
//   var api = switchbot.api(cloud.client(link), { token: token, secret: secret, link: link });
//   api.devices().then(function (list) { … });
//   var hub = switchbot.createHub({ api: api, store: store });
//   hub.add(list[0]);
//   hub.close();                              // in onUnload

'use strict';

var entities = require('../../entities/index.js');
var apiModule = require('./api.js');
var devices = require('./devices.js');

var CloudError = require('../../cloud/index.js').CloudError;

var POLL_MS = 60000;
// Status reads of one page at most about half the daily quota: 86400000 / 5000.
var MS_PER_READ = 17280;
var SETTLE_MS = 3000;

/**
 * `options`: `api` (an Api), `store` (entities store), `poll` (ms between
 * status reads, default 60000 and longer with many devices; 0 never polls),
 * `settle` (ms after a command before its status is read, default 3000),
 * `onError(error, device)`.
 */
function Hub(options) {
  var self = this;
  this.api = options.api;
  this.store = options.store;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.settle = options.settle === undefined ? SETTLE_MS : options.settle;
  this.onError = typeof options.onError === 'function' ? options.onError : function () {};
  this.devices = {};
  this.timer = null;
  this.closed = false;
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw CloudError('not_found', 'no SwitchBot device for ' + call.entityId);
    return device.carryOut(call);
  });
}

/**
 * Adds a device of api.devices() ({ id, name, type, remote, cloud }) and
 * resolves with { id, kind, entities } once its first status is in.
 */
Hub.prototype.add = function (item) {
  var self = this;
  var existing = this.byCloudId(item.id);
  if (existing) return Promise.resolve(existing.info());
  var device = new Device(this, item);
  this.devices[device.id] = device;
  var first = device.reads() ? this.api.status(item.id) : Promise.resolve(null);
  return first
    .then(
      function (status) {
        return status;
      },
      function (error) {
        self.onError(error, item);
        return null;
      }
    )
    .then(function (status) {
      if (self.closed) throw CloudError('closed', 'the hub is closed');
      device.declare(status);
      if (status) device.apply(status);
      else if (device.reads()) self.store.setAvailable(false, device.id);
      self.schedule();
      return device.info();
    });
};

Hub.prototype.byCloudId = function (cloudId) {
  var ids = Object.keys(this.devices);
  for (var i = 0; i < ids.length; i++) if (this.devices[ids[i]].item.id === cloudId) return this.devices[ids[i]];
  return null;
};

Hub.prototype.remove = function (cloudId) {
  var device = this.byCloudId(cloudId);
  if (!device) return;
  clearTimeout(device.settling);
  delete this.devices[device.id];
  this.store.removeDevice(device.id);
  this.reschedule();
};

/** Milliseconds between status reads for the devices kept now. */
Hub.prototype.interval = function () {
  var self = this;
  var reading = Object.keys(this.devices).filter(function (id) {
    return self.devices[id].reads();
  }).length;
  return Math.max(this.poll, reading * MS_PER_READ);
};

/** Reads the status of every device that has one. */
Hub.prototype.refresh = function () {
  var self = this;
  return Promise.all(
    Object.keys(this.devices).map(function (id) {
      return self.devices[id].refresh().catch(function (error) {
        self.onError(error, self.devices[id] ? self.devices[id].item : null);
      });
    })
  );
};

Hub.prototype.schedule = function () {
  var self = this;
  if (this.timer !== null || !this.poll || this.closed) return;
  this.timer = setTimeout(function () {
    self.timer = null;
    self.refresh().then(function () {
      self.schedule();
    });
  }, this.interval());
};

Hub.prototype.reschedule = function () {
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  this.schedule();
};

Hub.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  var ids = Object.keys(this.devices);
  for (var i = 0; i < ids.length; i++) clearTimeout(this.devices[ids[i]].settling);
  this.store.handle(null);
};

function Device(hub, item) {
  this.hub = hub;
  this.item = item;
  this.kind = devices.kindOf(item);
  this.id = 'switchbot_' + entities.slug(item.id);
  this.entities = [];
  this.memory = {};
  this.settling = null;
}

/** Whether the device has a status to read: physical, with cloud service on. */
Device.prototype.reads = function () {
  return !this.item.remote && this.item.cloud !== false;
};

Device.prototype.info = function () {
  return {
    id: this.id,
    cloudId: this.item.id,
    kind: this.kind,
    entities: this.entities.map(function (entity) {
      return entity.entityId;
    }),
  };
};

Device.prototype.declare = function (status) {
  var store = this.hub.store;
  store.setDevice({
    deviceId: this.id,
    name: this.item.name,
    manufacturer: 'SwitchBot',
    model: this.item.type || undefined,
    swVersion: (status && status.version) || undefined,
  });
  this.entities = devices.entitiesOf(this.item, this.id, status);
  for (var i = 0; i < this.entities.length; i++) {
    var entity = this.entities[i];
    store.add({ entityId: entity.entityId, domain: entity.domain, deviceId: this.id, name: entity.name, state: null, attributes: entity.attributes });
  }
};

Device.prototype.apply = function (status) {
  var store = this.hub.store;
  for (var i = 0; i < this.entities.length; i++) {
    var update = devices.stateOf(this.entities[i], status, this.memory);
    if (!update) continue;
    update.entityId = this.entities[i].entityId;
    update.available = true;
    store.update(update);
  }
};

Device.prototype.refresh = function () {
  var self = this;
  if (!this.reads()) return Promise.resolve();
  return this.hub.api.status(this.item.id).then(
    function (status) {
      if (!self.hub.devices[self.id]) return;
      self.apply(status);
    },
    function (error) {
      if (self.hub.devices[self.id]) self.hub.store.setAvailable(false, self.id);
      throw error;
    }
  );
};

Device.prototype.entityOf = function (entityId) {
  for (var i = 0; i < this.entities.length; i++) if (this.entities[i].entityId === entityId) return this.entities[i];
  return null;
};

/** Sends the commands of a call in order, then reads the status after `settle` ms. */
Device.prototype.carryOut = function (call) {
  var self = this;
  var entity = this.entityOf(call.entityId);
  if (!entity) throw CloudError('not_found', 'no such entity: ' + call.entityId);
  // call.entity is the entity before an optimistic store showed the outcome.
  var plan = devices.commandsOf(this.kind, entity, call, call.entity);
  if (plan.commands.length === 0) throw CloudError('unsupported', call.domain + '.' + call.service + ' is not supported by this SwitchBot device');
  var chain = Promise.resolve();
  plan.commands.forEach(function (command) {
    chain = chain.then(function () {
      return self.hub.api.command(self.item.id, command.command, command.parameter, command.commandType);
    });
  });
  return chain.then(function () {
    if (plan.colorMode) self.memory.colorMode = plan.colorMode;
    self.later();
    return null;
  });
};

/** One status read a little after the last command: the cloud learns the outcome from the hub. */
Device.prototype.later = function () {
  var self = this;
  if (!this.reads() || this.hub.closed) return;
  clearTimeout(this.settling);
  this.settling = setTimeout(function () {
    self.settling = null;
    self.refresh().catch(function (error) {
      self.hub.onError(error, self.item);
    });
  }, this.hub.settle);
};

function createHub(options) {
  if (!options || !options.api || !options.store) throw CloudError('bad_request', 'createHub({ api, store })');
  return new Hub(options);
}

module.exports = {
  api: function (client, options) {
    return new apiModule.Api(client, options);
  },
  Api: apiModule.Api,
  signOf: apiModule.signOf,
  createHub: createHub,
  Hub: Hub,
  devices: devices,
};
