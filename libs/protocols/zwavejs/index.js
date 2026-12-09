// Z-Wave JS Server client: its WebSocket API (schema 52, as
// zwave-js-server-python 0.75.0 speaks it), the network state, the entities
// Home Assistant would make of each node, and adding and removing nodes.
// See README.md.

'use strict';

var constants = require('./const.js');
var clientModule = require('./client.js');
var connectionModule = require('./connection.js');
var model = require('./model.js');
var discovery = require('./discovery.js');
var platforms = require('./platforms.js');
var bridge = require('./bridge.js');
var inclusion = require('./inclusion.js');

module.exports = {
  connect: connectionModule.connect,
  Connection: connectionModule.Connection,
  Client: clientModule.Client,
  bind: bridge.bind,
  Bridge: bridge.Bridge,
  inclusion: function (connection) {
    return new inclusion.Inclusion(connection);
  },
  Inclusion: inclusion.Inclusion,
  securityClassNames: inclusion.securityClassNames,
  Network: model.Network,
  Node: model.Node,
  valueIdOf: model.valueIdOf,
  valueIdDict: model.valueIdDict,
  discover: discovery.discover,
  entityIdOf: discovery.entityIdOf,
  render: platforms.render,
  call: platforms.call,
  ZwaveError: clientModule.ZwaveError,
  DEFAULT_PORT: clientModule.DEFAULT_PORT,
  SERVICE_TYPE: '_zwave-js-server._tcp',
  constants: constants,
};
