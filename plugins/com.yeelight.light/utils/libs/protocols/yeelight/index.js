// libs/protocols/yeelight: Yeelight LAN control for mini programs.
// README.md has the API.

'use strict';

var discovery = require('./discovery.js');
var transport = require('./transport.js');
var client = require('./client.js');
var light = require('./light.js');
var errors = require('./errors.js');

module.exports = {
  GROUP: discovery.GROUP,
  SEARCH_PORT: discovery.SEARCH_PORT,
  CONTROL_PORT: discovery.CONTROL_PORT,
  searchMessage: discovery.searchMessage,
  parseAnswer: discovery.parseAnswer,
  search: discovery.search,
  open: transport.open,
  Client: client.Client,
  attach: light.attach,
  capabilities: light.capabilities,
  effectsOf: light.effectsOf,
  PROPERTIES: light.PROPERTIES,
  YeelightError: errors.YeelightError,
};
