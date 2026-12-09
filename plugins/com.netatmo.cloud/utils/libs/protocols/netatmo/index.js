// libs/protocols/netatmo: Netatmo thermostats, valves, weather stations, Home
// Coaches, cameras, doorbells, alarms and Legrand / BTicino modules through
// the Netatmo Connect API, signed in with the user's own Netatmo app
// (api.js). A hub keeps the items it is given as entities of a libs/entities
// store (devices.js), reads each home's status, the stations, the coaches
// and the alarm events on a schedule, and sends calls as setpoints, home
// modes or module changes.
//
//   var netatmo = require('../../utils/libs/protocols/netatmo/index.js');
//   netatmo.login(link, http, { clientId: id, clientSecret: secret, redirect: address })
//     .then(function (login) { show(login.url); return login.wait(); });
//   var api = netatmo.api(http, { clientId: id, clientSecret: secret, token: token, save: write });
//   api.list().then(function (items) { … });
//   var hub = netatmo.createHub({ api: api, store: store });
//   hub.add(items[0]);
//   hub.close();                              // in onUnload

'use strict';

var entities = require('../../entities/index.js');
var apiModule = require('./api.js');
var devices = require('./devices.js');

var CloudError = require('../../cloud/index.js').CloudError;

var POLL_MS = 300000;
var SETTLE_MS = 3000;

/**
 * `options`: `api` (an Api), `store` (entities store), `poll` (ms between
 * reads, default 300000; 0 never polls), `settle` (ms after a command
 * before the status is read, default 3000), `onError(error, item)`.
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
    if (!device) throw CloudError('not_found', 'no Netatmo device for ' + call.entityId);
    return device.carryOut(call);
  });
}

/** Where an item's status comes from: a home, one station, one coach, or a home's events. */
Hub.prototype.read = function (item) {
  if (item.kind === 'station') return this.stationOf(item);
  if (item.kind === 'coach') return this.coachOf(item);
  if (item.kind === 'smoke' || item.kind === 'co') return this.api.events(item.home, item.module);
  return this.api.homeStatus(item.home);
};

/** Adds an item of api.list() and resolves with { id, itemId, entities } once its status is in. */
Hub.prototype.add = function (item) {
  var self = this;
  var existing = this.byItemId(item.id);
  if (existing) return Promise.resolve(existing.info());
  var device = new Device(this, item);
  this.devices[device.id] = device;
  return this.read(item)
    .then(function (status) {
      if (self.closed) throw CloudError('closed', 'the hub is closed');
      if (self.devices[device.id] !== device) return device.info();
      device.declare(status);
      device.apply(status);
      self.schedule();
      return device.info();
    })
    .catch(function (error) {
      if (self.devices[device.id] === device && device.entities.length === 0) delete self.devices[device.id];
      throw error;
    });
};

Hub.prototype.stationOf = function (item) {
  return this.api.stations(item.station).then(function (stations) {
    for (var i = 0; i < stations.length; i++) if (stations[i]._id === item.station) return stations[i];
    throw CloudError('not_found', 'Netatmo no longer lists this station');
  });
};

Hub.prototype.coachOf = function (item) {
  return this.api.homeCoaches(item.coach).then(function (coaches) {
    for (var i = 0; i < coaches.length; i++) if (coaches[i]._id === item.coach) return coaches[i];
    throw CloudError('not_found', 'Netatmo no longer lists this Home Coach');
  });
};

Hub.prototype.byItemId = function (itemId) {
  var ids = Object.keys(this.devices);
  for (var i = 0; i < ids.length; i++) if (this.devices[ids[i]].item.id === itemId) return this.devices[ids[i]];
  return null;
};

Hub.prototype.remove = function (itemId) {
  var device = this.byItemId(itemId);
  if (!device) return;
  delete this.devices[device.id];
  this.store.removeDevice(device.id);
};

/** The kinds whose status is the home of api.homeStatus(). */
var HOME_KINDS = ['room', 'camera', 'door', 'siren', 'light', 'switch', 'cover', 'fan'];

/** Reads each home once, the stations once, the coaches once and each alarmed home's events once. */
Hub.prototype.refresh = function () {
  var self = this;
  var list = Object.keys(this.devices).map(function (id) {
    return self.devices[id];
  });
  if (list.length === 0) return Promise.resolve();
  var homes = [];
  var alarmed = [];
  var stations = false;
  var coaches = false;
  list.forEach(function (device) {
    var item = device.item;
    if (HOME_KINDS.indexOf(item.kind) >= 0 && homes.indexOf(item.home) < 0) homes.push(item.home);
    if ((item.kind === 'smoke' || item.kind === 'co') && alarmed.indexOf(item.home) < 0) alarmed.push(item.home);
    if (item.kind === 'station') stations = true;
    if (item.kind === 'coach') coaches = true;
  });
  function matches(device, kind, key, status) {
    if (device.item.kind !== kind) return false;
    return device.item[key[0]] === key[1];
  }
  function each(kind, key, status) {
    Object.keys(self.devices).forEach(function (id) {
      var device = self.devices[id];
      if (matches(device, kind, key, status)) device.apply(status);
    });
  }
  var reads = homes.map(function (home) {
    return self.api.homeStatus(home).then(function (status) {
      HOME_KINDS.forEach(function (kind) {
        each(kind, ['home', home], status);
      });
    });
  });
  alarmed.forEach(function (home) {
    reads.push(
      self.api.events(home).then(function (events) {
        ['smoke', 'co'].forEach(function (kind) {
          each(kind, ['home', home], events);
        });
      })
    );
  });
  if (stations) {
    reads.push(
      self.api.stations().then(function (found) {
        found.forEach(function (station) {
          each('station', ['station', station._id], station);
        });
      })
    );
  }
  if (coaches) {
    reads.push(
      self.api.homeCoaches().then(function (found) {
        found.forEach(function (coach) {
          each('coach', ['coach', coach._id], coach);
        });
      })
    );
  }
  return Promise.all(
    reads.map(function (read) {
      return read.catch(function (error) {
        self.onError(error, null);
      });
    })
  ).then(function () {});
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

/** One read a little after the last command, for what the home made of it. */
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
  this.id = 'netatmo_' + entities.slug(item.id);
  this.entities = [];
}

Device.prototype.info = function () {
  return {
    id: this.id,
    itemId: this.item.id,
    entities: this.entities.map(function (entity) {
      return entity.entityId;
    }),
  };
};

Device.prototype.declare = function (status) {
  var store = this.hub.store;
  var model = this.item.types && this.item.types.length > 0 ? this.item.types.join(', ') : undefined;
  store.setDevice({ deviceId: this.id, name: this.item.name, manufacturer: 'Netatmo', model: model });
  this.entities = devices.entitiesOf(this.item, this.id, this.item.kind === 'station' ? status : null);
  for (var i = 0; i < this.entities.length; i++) {
    var entity = this.entities[i];
    store.add({ entityId: entity.entityId, domain: entity.domain, deviceId: this.id, name: entity.name, state: null, attributes: entity.attributes });
  }
};

Device.prototype.apply = function (status) {
  var store = this.hub.store;
  for (var i = 0; i < this.entities.length; i++) {
    var update = devices.stateOf(this.item, this.entities[i], status);
    if (!update) continue;
    update.entityId = this.entities[i].entityId;
    store.update(update);
  }
};

/** Sends the setpoint, home mode or module change of a call, then reads again after `settle` ms. */
Device.prototype.carryOut = function (call) {
  var self = this;
  var command = devices.commandOf(this.item, call);
  if (!command) throw CloudError('unsupported', call.domain + '.' + call.service + ' is not supported by Netatmo');
  var api = this.hub.api;
  var sent;
  if (command.home) sent = api.setThermMode(this.item.home, command.home);
  else if (command.module) sent = api.setState(this.item.home, [command.module]);
  else sent = api.setRoomThermpoint(this.item.home, this.item.room, command.room, command.temp);
  return sent.then(function () {
    self.hub.later();
    return null;
  });
};

function createHub(options) {
  if (!options || !options.api || !options.store) throw CloudError('bad_request', 'createHub({ api, store })');
  return new Hub(options);
}

module.exports = {
  api: function (http, options) {
    return new apiModule.Api(http, options);
  },
  Api: apiModule.Api,
  login: apiModule.login,
  AUTHORIZE_URL: apiModule.AUTHORIZE_URL,
  TOKEN_URL: apiModule.TOKEN_URL,
  SCOPES: apiModule.SCOPES,
  createHub: createHub,
  Hub: Hub,
  devices: devices,
};
