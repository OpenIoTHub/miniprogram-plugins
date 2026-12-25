'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var lighting = require('../utils/lighting_client.js');

async function withLight(endpoint, args, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var savedToken = record && link.available
      ? await link.config.device(record.id).get('token').catch(function () { return ''; })
      : '';
    var hints = Object.assign({}, (record && record.hints) || {});
    if (args && args.token) hints.token = args.token;
    else if (savedToken) hints.token = savedToken;
    var target = lighting.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withLight(endpoint, a, async function (link, client, target) {
    if (name === 'get_status') return lighting.getStatus(link, client, target);
    if (name === 'pair_nanoleaf') return lighting.pairNanoleaf(client, target);
    if (name === 'set_power') return lighting.setLight(link, client, target, { on: a.on === true, subId: a.sub_id });
    if (name === 'set_light') {
      return lighting.setLight(link, client, target, {
        on: a.on,
        brightness: a.brightness,
        kelvin: a.kelvin,
        hue: a.hue,
        saturation: a.saturation
      });
    }
    if (name === 'select_effect') return lighting.selectEffect(client, target, a.effect);
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
