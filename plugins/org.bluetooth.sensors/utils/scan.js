// Turns advertisements from link.ble() into entities. Bind keys (hex) and
// SwitchBot passwords come from the page, per lower-case address.

'use strict';

var bthome = require('./libs/protocols/bthome/parse.js');
var mibeacon = require('./libs/protocols/mibeacon/parse.js');
var switchbot = require('./libs/protocols/switchbot/parse.js');
var govee = require('./libs/protocols/govee-ble/parse.js');
var inkbird = require('./libs/protocols/inkbird/parse.js');
var miflora = require('./libs/protocols/miflora/reading.js');

function macBytes(address) {
  var parts = String(address).split(':');
  var out = new Uint8Array(parts.length);
  for (var i = 0; i < parts.length; i++) out[i] = parseInt(parts[i], 16) || 0;
  return out;
}

function hexKey(text) {
  if (!text) return null;
  var clean = String(text).replace(/\s+/g, '');
  if (clean.length !== 32) return null;
  var out = new Uint8Array(16);
  for (var i = 0; i < 16; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function idOf(address) {
  return 'ble_' + String(address).toLowerCase().replace(/[^0-9a-f]/g, '');
}

function addSensor(store, deviceId, name, suffix, value, unit, deviceClass) {
  var entityId = 'sensor.' + deviceId + '_' + suffix;
  var attributes = {};
  if (unit) attributes.unit_of_measurement = unit;
  if (deviceClass) attributes.device_class = deviceClass;
  if (!store.get(entityId)) {
    store.add({ entityId: entityId, deviceId: deviceId, name: name, state: value, attributes: attributes });
  } else {
    store.update({ entityId: entityId, state: value, available: true });
  }
}

function Hub(link, store) {
  this.link = link;
  this.store = store;
  this.channel = null;
  this.keys = {};
  this.passwords = {};
  this.seen = {};
  this.onlyAddress = '';
  /** Called once per sensor with `{ address, name }` when it is first heard. */
  this.onSensor = null;
  var self = this;
  store.handle(function (call) {
    return self.press(call);
  });
}

Hub.prototype.setKeys = function (keys) {
  this.keys = keys || {};
};

Hub.prototype.setPasswords = function (passwords) {
  this.passwords = passwords || {};
};

/** Listens to one sensor only (a launch from its device record); '' for all. */
Hub.prototype.only = function (address) {
  this.onlyAddress = String(address || '').toLowerCase();
};

Hub.prototype.start = function () {
  var self = this;
  return this.link.ble().then(function (channel) {
    self.channel = channel;
    channel.onAdvertisement(function (advertisement) {
      self.onAdvertisement(advertisement);
    });
    return channel.scan({ active: true });
  });
};

Hub.prototype.onAdvertisement = function (advertisement) {
  var address = advertisement.address;
  if (!address) return;
  if (this.onlyAddress && String(address).toLowerCase() !== this.onlyAddress) return;
  var deviceId = idOf(address);
  var data = new Uint8Array(advertisement.data || []);
  var mac = macBytes(address);
  var key = hexKey(this.keys[address.toLowerCase()]);
  var home = bthome.parse(data, mac, key);
  var beacon = home ? null : mibeacon.parse(data, mac, key);
  var meter = home || beacon ? null : switchbot.parse(data);
  var climate = home || beacon || meter ? null : govee.parse(data);
  var probe = home || beacon || meter || climate ? null : inkbird.parse(data);
  var flora = miflora.isFlora(data);
  if (!home && !beacon && !meter && !climate && !probe && !flora) return;
  if (!this.seen[deviceId]) {
    this.seen[deviceId] = true;
    var title = home ? 'BTHome' : beacon ? 'Xiaomi' : meter ? 'SwitchBot' : climate ? 'Govee' : probe ? 'Inkbird' : 'Flower Care';
    var name = title + ' ' + address.slice(-8);
    this.store.setDevice({ deviceId: deviceId, name: name, manufacturer: title });
    if (this.onSensor) this.onSensor({ address: String(address).toLowerCase(), name: name });
  }
  if (home) this.measurements(deviceId, home.measurements);
  if (beacon) this.measurements(deviceId, beacon.measurements);
  if (meter && meter.kind === 'meter') {
    addSensor(this.store, deviceId, { en: 'Temperature', zh: '温度' }, 'temperature', meter.temperature, '°C', 'temperature');
    addSensor(this.store, deviceId, { en: 'Humidity', zh: '湿度' }, 'humidity', meter.humidity, '%', 'humidity');
    addSensor(this.store, deviceId, { en: 'Battery', zh: '电量' }, 'battery', meter.battery, '%', 'battery');
  }
  if (meter && meter.kind === 'bot') {
    var button = 'button.' + deviceId + '_press';
    if (!this.store.get(button)) {
      this.store.add({ entityId: button, deviceId: deviceId, name: { en: 'Press', zh: '按下' }, state: null });
    }
    this.seen[deviceId + ':address'] = address;
  }
  if (meter && meter.kind === 'curtain') {
    var positionId = 'number.' + deviceId + '_position';
    var attributes = { min: 0, max: 100, mode: 'slider', unit_of_measurement: '%' };
    if (!this.store.get(positionId)) {
      this.store.add({ entityId: positionId, deviceId: deviceId, name: { en: 'Position', zh: '位置' }, state: meter.position, attributes: attributes });
    } else {
      this.store.update({ entityId: positionId, state: meter.position, available: true });
    }
    addSensor(this.store, deviceId, { en: 'Battery', zh: '电量' }, 'battery', meter.battery, '%', 'battery');
    this.seen[deviceId + ':address'] = address;
    this.seen[deviceId + ':kind'] = 'curtain';
  }
  if (flora) {
    var readId = 'button.' + deviceId + '_read';
    if (!this.store.get(readId)) {
      this.store.add({ entityId: readId, deviceId: deviceId, name: { en: 'Read', zh: '读取' }, state: null });
    }
    this.seen[deviceId + ':address'] = address;
    this.seen[deviceId + ':kind'] = 'flora';
  }
  if (climate) {
    addSensor(this.store, deviceId, { en: 'Temperature', zh: '温度' }, 'temperature', climate.temperature, '°C', 'temperature');
    addSensor(this.store, deviceId, { en: 'Humidity', zh: '湿度' }, 'humidity', climate.humidity, '%', 'humidity');
    if (climate.battery !== null && climate.battery !== undefined) {
      addSensor(this.store, deviceId, { en: 'Battery', zh: '电量' }, 'battery', climate.battery, '%', 'battery');
    }
  }
  if (probe) {
    addSensor(this.store, deviceId, { en: 'Temperature', zh: '温度' }, 'temperature', probe.temperature, '°C', 'temperature');
    if (probe.humidity !== null) {
      addSensor(this.store, deviceId, { en: 'Humidity', zh: '湿度' }, 'humidity', probe.humidity, '%', 'humidity');
    }
    if (probe.battery !== null && probe.battery !== undefined) {
      addSensor(this.store, deviceId, { en: 'Battery', zh: '电量' }, 'battery', probe.battery, '%', 'battery');
    }
  }
};

Hub.prototype.measurements = function (deviceId, list) {
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (item.name === 'packet_id' || item.name === 'button') continue;
    addSensor(this.store, deviceId, item.name, item.name, item.value, item.unit, item.deviceClass);
  }
};

/** Presses a SwitchBot Bot. The characteristic is found by its UUID. */
function characteristic(services, uuid) {
  var want = String(uuid).toLowerCase();
  for (var i = 0; i < services.length; i++) {
    var list = services[i].characteristics || [];
    for (var c = 0; c < list.length; c++) {
      if (String(list[c].uuid).toLowerCase() === want) return list[c].handle;
    }
  }
  return null;
}

Hub.prototype.readFlora = function (call) {
  var address = this.seen[call.entity.deviceId + ':address'];
  var channel = this.channel;
  var deviceId = call.entity.deviceId;
  var store = this.store;
  if (!address || !channel) return Promise.reject(new Error('the device is not in range'));
  return channel.connect(address).then(function (opened) {
    return channel.services(opened.conn).then(function (services) {
      var mode = characteristic(services, miflora.MODE_UUID);
      var data = characteristic(services, miflora.DATA_UUID);
      if (mode === null || data === null) throw new Error('the Flower Care characteristics were not found');
      return channel.write(opened.conn, mode, miflora.MODE).then(function () {
        return channel.read(opened.conn, data);
      }).then(function (buffer) {
        var value = miflora.reading(new Uint8Array(buffer));
        if (!value) throw new Error('the Flower Care reading was short');
        addSensor(store, deviceId, { en: 'Temperature', zh: '温度' }, 'temperature', value.temperature, '°C', 'temperature');
        addSensor(store, deviceId, { en: 'Illuminance', zh: '照度' }, 'illuminance', value.illuminance, 'lx', 'illuminance');
        addSensor(store, deviceId, { en: 'Moisture', zh: '湿度' }, 'moisture', value.moisture, '%', 'moisture');
        addSensor(store, deviceId, { en: 'Conductivity', zh: '电导率' }, 'conductivity', value.conductivity, 'µS/cm', null);
        return channel.disconnect(opened.conn);
      });
    });
  });
};

Hub.prototype.press = function (call) {
  if (this.seen[call.entity.deviceId + ':kind'] === 'flora') return this.readFlora(call);
  var address = this.seen[call.entity.deviceId + ':address'];
  var command;
  if (call.domain === 'number') command = switchbot.positionCommand(call.data.value);
  else if (call.domain === 'button') {
    var password = address ? this.passwords[String(address).toLowerCase()] : '';
    try {
      command = switchbot.command(0, password || '');
    } catch (error) {
      return Promise.reject(error);
    }
  } else return Promise.reject(new Error('unsupported'));
  var channel = this.channel;
  if (!address || !channel) return Promise.reject(new Error('the device is not in range'));
  return channel.connect(address).then(function (opened) {
    return channel.services(opened.conn).then(function (services) {
      var handle = null;
      for (var i = 0; i < services.length && handle === null; i++) {
        var characteristics = services[i].characteristics || [];
        for (var c = 0; c < characteristics.length; c++) {
          if (String(characteristics[c].uuid).toLowerCase() === switchbot.WRITE_UUID) handle = characteristics[c].handle;
        }
      }
      if (handle === null) throw new Error('the SwitchBot command characteristic was not found');
      return channel.write(opened.conn, handle, command).then(function () {
        return channel.disconnect(opened.conn);
      });
    });
  });
};

Hub.prototype.close = function () {
  if (this.channel) this.channel.close();
  this.channel = null;
  this.store.handle(null);
};

module.exports = { Hub: Hub };
