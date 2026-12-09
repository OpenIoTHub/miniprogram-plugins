// libs/protocols/hap: HomeKit Accessory Protocol over IP (`_hap._tcp`), after
// aiohomekit 4.0.1 and Home Assistant's homekit_controller (64337aea), on the
// link's TCP. See README.md.

'use strict';

var tlv8 = require('./tlv8.js');
var types = require('./types.js');
var pairing = require('./pairing.js');
var session = require('./session.js');
var client = require('./client.js');
var model = require('./model.js');
var discovery = require('./discovery.js');
var controller = require('./controller.js');
var storage = require('./storage.js');
var entities = require('./entities.js');
var bridge = require('./bridge.js');
var HapError = require('./errors.js').HapError;

/**
 * A controller for a stored accessory: `record` is its device record (hints
 * with id, host, port), `pairingData` its pairing. Before reconnecting it
 * looks the accessory up again by mDNS and remembers a new address.
 * `options`: `route`, `timeout`, `pollInterval`.
 */
function controllerFor(link, record, pairingData, options) {
  var settings = options || {};
  var hints = record.hints || {};
  return controller.create({
    link: link,
    route: settings.route,
    timeout: settings.timeout,
    pollInterval: settings.pollInterval,
    pairing: pairingData,
    host: hints.host,
    port: hints.port,
    locate: function () {
      return discovery.find(link, pairingData.AccessoryPairingID, { timeout: 3000 }).then(
        function (found) {
          if (!found) return null;
          storage.updateAddress(link, record, found).then(
            function (updated) {
              if (updated) record = updated;
            },
            function () {}
          );
          return found;
        },
        function () {
          return null;
        }
      );
    },
  });
}

module.exports = {
  tlv8: tlv8,
  types: types,
  pairing: pairing,
  session: session,
  client: client,
  model: model,
  discovery: discovery,
  controller: controller,
  storage: storage,
  entities: entities,
  bridge: bridge,
  HapError: HapError,
  setupCode: pairing.setupCode,
  createIdentity: pairing.createIdentity,
  pair: client.pair,
  connect: client.connect,
  identify: client.identify,
  browse: discovery.browse,
  controllerFor: controllerFor,
};
