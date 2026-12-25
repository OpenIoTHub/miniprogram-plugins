'use strict';

var linkClient = require('../utils/link.js');
var upsClient = require('../utils/ups_client.js');

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var a = args || {};
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var record = link.available && link.device
    ? await link.devices.get(link.device).catch(function () { return null; })
    : null;
  var creds = record && link.available
    ? await link.config.device(record.id).get('creds').catch(function () { return null; })
    : null;
  var hints = Object.assign({}, (record && record.hints) || {}, creds || {});
  if (a.ups_name) hints.upsName = a.ups_name;
  if (a.username) hints.username = a.username;
  if (a.password) hints.password = a.password;
  var target = upsClient.inferTarget(endpoint, link, hints);

  if (name === 'list_ups') {
    var list = await upsClient.listUps(link, target);
    return { count: list.length, devices: list };
  }
  if (name === 'get_status') {
    return upsClient.getStatus(link, target);
  }
  if (name === 'run_command') {
    return upsClient.runInstCmd(link, target, a.command);
  }
  if (name === 'set_variable') {
    return upsClient.setVariable(link, target, a.variable, a.value);
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call: call };
