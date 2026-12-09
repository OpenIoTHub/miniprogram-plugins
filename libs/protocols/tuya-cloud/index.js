// libs/protocols/tuya-cloud: Tuya devices through the Tuya cloud, with the
// Access ID and Access Secret of the user's own cloud project on the Tuya
// Developer Platform and the app accounts linked to it. A hub keeps the
// devices it is given as entities of a libs/entities store, made from each
// device's specification (dp.js), reads their status on a schedule, 20
// devices a request, and sends calls as data points.
//
//   var tuya = require('../../utils/libs/protocols/tuya-cloud/index.js');
//   var api = tuya.api(cloud.client(link), { clientId: id, secret: secret, region: 'eu', link: link });
//   api.devices().then(function (list) { … });
//   var hub = tuya.createHub({ api: api, store: store });
//   hub.add(list[0]);
//   hub.close();                              // in onUnload

'use strict';

var entities = require('../../entities/index.js');
var apiModule = require('./api.js');
var dp = require('./dp.js');

var CloudError = require('../../cloud/index.js').CloudError;

var POLL_MS = 60000;
var SETTLE_MS = 2000;

/**
 * `options`: `api` (an Api), `store` (entities store), `poll` (ms between
 * status reads, default 60000; 0 never polls), `settle` (ms after a command
 * before the status is read, default 2000), `onError(error, item)`.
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
  this.settling = null;
  this.closed = false;
  this.store.handle(function (call) {
    var device = self.devices[call.entity.deviceId];
    if (!device) throw CloudError('not_found', 'no Tuya device for ' + call.entityId);
    return device.carryOut(call);
  });
}

/**
 * Adds a device of api.devices() ({ id, name, category, product, online,
 * status? }) and resolves with { id, cloudId, entities } once its
 * specification and status are in.
 */
Hub.prototype.add = function (item) {
  var self = this;
  var existing = this.byCloudId(item.id);
  if (existing) return Promise.resolve(existing.info());
  var device = new Device(this, item);
  this.devices[device.id] = device;
  return this.api
    .specification(item.id)
    .then(function (spec) {
      if (self.closed) throw CloudError('closed', 'the hub is closed');
      if (!self.devices[device.id]) return null;
      device.declare(spec);
      if (item.status && item.status.length > 0) return dp.valuesOf(item.status);
      return self.api.statuses([item.id]).then(function (found) {
        return dp.valuesOf(found[item.id]);
      });
    })
    .then(function (values) {
      if (values && self.devices[device.id]) {
        device.apply(values);
        if (item.online === false) self.store.setAvailable(false, device.id);
      }
      self.schedule();
      return device.info();
    })
    .catch(function (error) {
      if (self.devices[device.id] === device && device.entities.length === 0) delete self.devices[device.id];
      throw error;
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
  delete this.devices[device.id];
  this.store.removeDevice(device.id);
};

/** Reads the status of every device in as few requests as the API allows. */
Hub.prototype.refresh = function () {
  var self = this;
  var ids = Object.keys(this.devices);
  if (ids.length === 0) return Promise.resolve();
  var cloudIds = ids.map(function (id) {
    return self.devices[id].item.id;
  });
  return this.api.statuses(cloudIds).then(
    function (found) {
      Object.keys(self.devices).forEach(function (id) {
        var device = self.devices[id];
        if (found[device.item.id]) device.apply(dp.valuesOf(found[device.item.id]));
      });
    },
    function (error) {
      self.onError(error, null);
    }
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
  }, this.poll);
};

/** One status read a little after the last command: the cloud learns the outcome from the device. */
Hub.prototype.later = function () {
  var self = this;
  if (this.closed) return;
  clearTimeout(this.settling);
  this.settling = setTimeout(function () {
    self.settling = null;
    self.refresh();
  }, this.settle);
};

Hub.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearTimeout(this.timer);
  this.timer = null;
  clearTimeout(this.settling);
  this.store.handle(null);
};

function Device(hub, item) {
  this.hub = hub;
  this.item = item;
  this.id = 'tuya_' + entities.slug(item.id);
  this.entities = [];
}

Device.prototype.info = function () {
  return {
    id: this.id,
    cloudId: this.item.id,
    entities: this.entities.map(function (entity) {
      return entity.entityId;
    }),
  };
};

Device.prototype.declare = function (spec) {
  var store = this.hub.store;
  store.setDevice({ deviceId: this.id, name: this.item.name, manufacturer: 'Tuya', model: this.item.product || this.item.category || undefined });
  this.entities = dp.entitiesOf({ category: (spec && spec.category) || this.item.category }, this.id, spec);
  for (var i = 0; i < this.entities.length; i++) {
    var entity = this.entities[i];
    store.add({ entityId: entity.entityId, domain: entity.domain, deviceId: this.id, name: entity.name, state: null, attributes: entity.attributes });
  }
};

Device.prototype.apply = function (values) {
  var store = this.hub.store;
  for (var i = 0; i < this.entities.length; i++) {
    var update = dp.stateOf(this.entities[i], values);
    if (!update) continue;
    update.entityId = this.entities[i].entityId;
    update.available = true;
    store.update(update);
  }
};

Device.prototype.entityOf = function (entityId) {
  for (var i = 0; i < this.entities.length; i++) if (this.entities[i].entityId === entityId) return this.entities[i];
  return null;
};

/** Sends the data points of a call in one request, then reads the status after `settle` ms. */
Device.prototype.carryOut = function (call) {
  var self = this;
  var entity = this.entityOf(call.entityId);
  if (!entity) throw CloudError('not_found', 'no such entity: ' + call.entityId);
  // call.entity is the entity before an optimistic store showed the outcome.
  var commands = dp.commandsOf(entity, call, call.entity);
  if (commands.length === 0) throw CloudError('unsupported', call.domain + '.' + call.service + ' is not supported by this Tuya device');
  return this.hub.api.commands(this.item.id, commands).then(
    function () {
      self.hub.later();
      return null;
    },
    function (error) {
      if (error && error.code === 'offline') self.hub.store.setAvailable(false, self.id);
      throw error;
    }
  );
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
  REGIONS: apiModule.REGIONS,
  regionOf: apiModule.regionOf,
  signOf: apiModule.signOf,
  createHub: createHub,
  Hub: Hub,
  dp: dp,
};
