'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var hub = require('../utils/hub_client.js');

async function withHub(endpoint, args, fn) {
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
    var target = hub.inferTarget(endpoint, link, hints);
    return await fn(client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withHub(endpoint, a, async function (client, target) {
    if (name === 'get_status') return hub.getStatus(client, target);
    if (name === 'control_device') return hub.controlDevice(client, target, a.action, a.sub_id, a.value);
    if (name === 'set_position') return hub.setPosition(client, target, a.position, a.shade_id);
    if (name === 'tv_remote_key') return hub.sendTvKey(client, target, a.key);
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
