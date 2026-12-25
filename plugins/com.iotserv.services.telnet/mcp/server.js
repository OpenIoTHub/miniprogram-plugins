'use strict';

var linkClient = require('../utils/link.js');
var telnetProto = require('../utils/telnet_proto.js');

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
  var target = telnetProto.inferTarget(endpoint, link, hints);

  if (name === 'get_banner') {
    return telnetProto.runSession(link, target, { settleMs: 250, timeoutMs: 3500 });
  }
  if (name === 'run_command') {
    return telnetProto.runSession(link, target, {
      command: a.command,
      username: a.username || target.username,
      password: a.password || target.password,
      baudRate: a.baud_rate || target.baudRate,
      settleMs: 300,
      timeoutMs: 5500
    });
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call: call };
