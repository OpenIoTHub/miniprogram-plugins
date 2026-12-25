'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var devopsClient = require('../utils/devops_client.js');

async function withDevops(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var hints = (record && record.hints) || {};
    var target = devopsClient.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withDevops(endpoint, async function (link, client, target) {
    if (name === 'get_status') return devopsClient.getStatus(link, client, target);
    if (name === 'docker_action') return devopsClient.dockerAction(client, target, a.container, a.action);
    if (name === 'prometheus_query') return devopsClient.prometheusQuery(client, target, a.query);
    if (name === 'dns_lookup') return devopsClient.dnsLookup(link, target, a.domain, a.qtype || 'A');
    if (name === 'ntp_check') return devopsClient.checkNtp(link, target);
    if (name === 'wake_on_lan') return devopsClient.wakeOnLan(link, target, a.mac);
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
