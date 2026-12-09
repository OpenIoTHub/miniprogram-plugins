// libs/protocols/midea: Midea air conditioners and dehumidifiers on the local
// network. README.md has the API; the protocol notes are in protocol.js.

'use strict';

var datagram = require('./datagram.js');
var protocol = require('./protocol.js');
var device = require('./device.js');
var ac = require('./ac.js');
var dehumidifier = require('./dehumidifier.js');
var hub = require('./hub.js');

module.exports = {
  DISCOVERY_PORTS: protocol.DISCOVERY_PORTS,
  TCP_PORT: protocol.TCP_PORT,
  wrap: datagram.wrap,
  protocol: protocol,
  parseDiscovery: protocol.parseDiscovery,
  scan: device.scan,
  MideaDevice: device.MideaDevice,
  ac: ac,
  dehumidifier: dehumidifier,
  supported: hub.supported,
  createHub: hub.createHub,
  Hub: hub.Hub
};
