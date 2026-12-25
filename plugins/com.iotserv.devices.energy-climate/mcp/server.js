'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var energy = require('../utils/energy_client.js');

async function withEnergy(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var hints = (record && record.hints) || {};
    var target = energy.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withEnergy(endpoint, async function (link, client, target) {
    if (name === 'get_status') return energy.getStatus(link, client, target);
    if (name === 'set_switch') return energy.setSwitch(link, client, target, a.on === true, a.path);
    if (name === 'set_daikin_climate') {
      return energy.setDaikinClimate(client, target, {
        power: a.power === true,
        mode: a.mode,
        targetTemp: a.target_temp,
        fanRate: a.fan_rate
      });
    }
    if (name === 'control_ev_charger') return energy.controlEvCharger(client, target, a.action, a.max_amps);
    if (name === 'coap_request') {
      return energy.coapRequest(link, Object.assign({}, target, { port: target.port || 5683 }), {
        method: a.method,
        path: a.path,
        payload: a.payload
      });
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
