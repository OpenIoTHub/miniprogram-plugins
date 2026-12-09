// A hub keeps one Modbus device's register table as entities.

'use strict';

var protocol = require('./protocol.js');
var client = require('./client.js');

var POLL_MS = 5000;

function entityId(row) {
  var domain = row.dataType === 'bool' ? (row.writable ? 'switch' : 'binary_sensor') : row.writable ? 'number' : 'sensor';
  return domain + '.mb_' + row.inputType + '_' + row.address;
}

function Hub(options) {
  this.link = options.link;
  this.store = options.store;
  this.poll = options.poll === undefined ? POLL_MS : options.poll;
  this.rows = [];
  this.client = null;
  this.timer = null;
  this.closed = false;
  var self = this;
  this.store.handle(function (call) {
    return self.carryOut(call);
  });
}

/** `settings`: host, port, unit, serial (a port name, for RTU), baudRate, registers or table (text). */
Hub.prototype.configure = function (settings) {
  var rows = settings.registers || protocol.parseTable(settings.table || '');
  this.rows = rows.map(protocol.normalizeRow);
  this.settings = settings;
  this.store.setDevice({
    deviceId: 'modbus',
    name: settings.name || settings.host || settings.serial || 'Modbus',
    manufacturer: 'Modbus',
  });
  for (var i = 0; i < this.rows.length; i++) {
    var row = this.rows[i];
    var attributes = {};
    if (row.unit) attributes.unit_of_measurement = row.unit;
    this.store.add({
      entityId: entityId(row),
      deviceId: 'modbus',
      name: row.name,
      state: null,
      attributes: attributes,
    });
  }
};

Hub.prototype.start = function () {
  var self = this;
  if (this.closed) return Promise.reject(protocol.ModbusError('closed', 'the hub is closed'));
  this.client = new client.Client({
    link: this.link,
    host: this.settings.host,
    port: this.settings.port || 502,
    unit: this.settings.unit === undefined ? 1 : this.settings.unit,
    serial: this.settings.serial || null,
    baudRate: this.settings.baudRate,
  });
  return this.client.open().then(function () {
    self.schedule();
    return self.refresh();
  });
};

Hub.prototype.refresh = function () {
  var self = this;
  var chain = Promise.resolve();
  this.rows.forEach(function (row) {
    chain = chain.then(function () {
      return self.client.read(row).then(
        function (value) {
          var state = row.dataType === 'bool' ? (value ? 'on' : 'off') : value;
          self.store.update({ entityId: entityId(row), state: state, available: true });
        },
        function (error) {
          self.store.update({ entityId: entityId(row), available: false });
          throw error;
        },
      );
    });
  });
  return chain;
};

Hub.prototype.schedule = function () {
  var self = this;
  if (this.timer !== null || !this.poll) return;
  this.timer = setInterval(function () {
    self.refresh().catch(function () {});
  }, this.poll);
};

Hub.prototype.carryOut = function (call) {
  var self = this;
  var row = null;
  for (var i = 0; i < this.rows.length; i++) {
    if (entityId(this.rows[i]) === call.entityId) row = this.rows[i];
  }
  if (!row || !row.writable) return Promise.reject(protocol.ModbusError('unsupported', 'that register is not writable'));
  var value = row.dataType === 'bool' ? call.service === 'turn_on' || (call.service === 'toggle' && call.entity.state !== 'on') : call.data.value;
  return this.client.write(row, value).then(function () {
    var state = row.dataType === 'bool' ? (value ? 'on' : 'off') : value;
    self.store.update({ entityId: call.entityId, state: state, available: true });
  });
};

Hub.prototype.close = function () {
  this.closed = true;
  if (this.timer !== null) clearInterval(this.timer);
  this.timer = null;
  this.store.handle(null);
  if (this.client) this.client.close();
};

function createHub(options) {
  return new Hub(options);
}

module.exports = {
  createHub: createHub,
  protocol: protocol,
  Client: client.Client,
};
