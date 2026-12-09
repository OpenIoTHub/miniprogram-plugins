// libs/protocols/miio: the Xiaomi miIO local protocol (UDP 54321) for mini
// programs. README.md has the API.

'use strict';

var packet = require('./packet.js');
var transport = require('./transport.js');
var device = require('./device.js');
var discovery = require('./discovery.js');
var models = require('./models.js');
var driver = require('./driver.js');
var errors = require('./errors.js');

module.exports = {
  PORT: packet.PORT,
  packet: packet,
  open: transport.open,
  Device: device.Device,
  discover: discovery.discover,
  parseInstance: discovery.parseInstance,
  parseHello: packet.parseHello,
  isToken: packet.isToken,
  models: models,
  specOf: models.specOf,
  attach: driver.attach,
  MiioError: errors.MiioError,
};
