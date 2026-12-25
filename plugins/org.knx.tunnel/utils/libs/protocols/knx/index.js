// A hub keeps one tunnel and a group-address table as entities.

'use strict';

var protocol = require('./protocol.js');
var client = require('./client.js');

function entityId(row) {
  var domain = row.dpt === '1.001' && row.writable ? 'switch' : row.dpt === '1.001' ? 'binary_sensor' : row.writable ? 'number' : 'sensor';
  return domain + '.knx_' + row.address;
}

function Hub(options) {
  this.link = options.link;
  this.store = options.store;
  this.rows = [];
  this.tunnel = null;
  this.closed = false;
  var self = this;
  this.store.handle(function (call) {
    return self.carryOut(call);
  });
}

/** `settings.table` is `group,name,dpt` lines. `settings.host` is the tunnel gateway. */
Hub.prototype.configure = function (settings) {
  this.settings = settings;
  this.rows = protocol.parseTable(settings.table || '');
  this.byAddress = {};
  this.store.setDevice({ deviceId: 'knx', name: settings.name || settings.host || 'KNX', manufacturer: 'KNX' });
  for (var i = 0; i < this.rows.length; i++) {
    var row = this.rows[i];
    this.byAddress[row.address] = row;
    var attributes = {};
    if (row.dpt === '9.001') attributes.unit_of_measurement = '°C';
    if (row.dpt === '5.001') {
      attributes.unit_of_measurement = '%';
      attributes.min = 0;
      attributes.max = 100;
    }
    this.store.add({ entityId: entityId(row), deviceId: 'knx', name: row.name, state: null, attributes: attributes });
  }
};

Hub.prototype.start = function () {
  var self = this;
  this.tunnel = new client.Tunnel(this.link, this.settings.host, this.settings.port || 3671);
  return this.tunnel.open().then(function (tunnel) {
    tunnel.onTelegram = function (telegram) {
      self.apply(telegram);
    };
    var chain = Promise.resolve();
    self.rows.forEach(function (row) {
      chain = chain.then(function () {
        return tunnel.read(row.address).catch(function () {});
      });
    });
    return chain;
  });
};

Hub.prototype.apply = function (telegram) {
  if (!telegram.write && !telegram.response) return;
  var row = this.byAddress[telegram.group];
  if (!row) return;
  var value = protocol.decodeDpt(row.dpt, telegram.data);
  var state = row.dpt === '1.001' ? (value ? 'on' : 'off') : value;
  this.store.update({ entityId: entityId(row), state: state, available: true });
};

Hub.prototype.carryOut = function (call) {
  var row = null;
  for (var i = 0; i < this.rows.length; i++) {
    if (entityId(this.rows[i]) === call.entityId) row = this.rows[i];
  }
  if (!row || !row.writable) return Promise.reject(protocol.KnxError('unsupported', 'that group address is not writable'));
  var value = row.dpt === '1.001' ? call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on') : call.data.value;
  var self = this;
  return this.tunnel.write(row.address, protocol.encodeDpt(row.dpt, value), row.dpt === '1.001').then(function () {
    var state = row.dpt === '1.001' ? (value ? 'on' : 'off') : value;
    self.store.update({ entityId: call.entityId, state: state, available: true });
  });
};

Hub.prototype.close = function () {
  this.closed = true;
  this.store.handle(null);
  if (this.tunnel) this.tunnel.close();
};

function createHub(options) {
  return new Hub(options);
}

module.exports = { createHub: createHub, protocol: protocol, Tunnel: client.Tunnel };
