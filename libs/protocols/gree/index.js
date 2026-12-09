// libs/protocols/gree: Gree air conditioners on the local network. README.md
// has the API; the protocol notes are in protocol.js.

'use strict';

var datagram = require('./datagram.js');
var protocol = require('./protocol.js');
var device = require('./device.js');
var climate = require('./climate.js');

module.exports = {
  PORT: protocol.PORT,
  wrap: datagram.wrap,
  protocol: protocol,
  scan: device.scan,
  parseScanReply: protocol.parseScanReply,
  GreeDevice: device.GreeDevice,
  AirConditioner: climate.AirConditioner,
  attach: climate.attach,
  climate: climate
};
