// libs/protocols/broadlink: Broadlink remotes, plugs and sensors on the local
// network. README.md has the API; the protocol notes are in packet.js.

'use strict';

var datagram = require('./datagram.js');
var packet = require('./packet.js');
var types = require('./types.js');
var device = require('./device.js');
var hub = require('./hub.js');

module.exports = {
  PORT: packet.PORT,
  wrap: datagram.wrap,
  packet: packet,
  types: types,
  lookup: types.lookup,
  hello: packet.hello,
  parseHello: packet.parseHello,
  scan: device.scan,
  BroadlinkDevice: device.BroadlinkDevice,
  createHub: hub.createHub,
  Hub: hub.Hub,
  slug: hub.slug
};
