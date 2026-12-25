'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var printer3d = require('../utils/printer3d_client.js');

async function withPrinter(endpoint, args, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var savedKey = record && link.available
      ? await link.config.device(record.id).get('apiKey').catch(function () { return ''; })
      : '';
    var hints = Object.assign({}, (record && record.hints) || {});
    if (args && args.api_key) hints.apiKey = args.api_key;
    else if (savedKey) hints.apiKey = savedKey;
    var target = printer3d.inferTarget(endpoint, link, hints);
    return await fn(client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withPrinter(endpoint, a, async function (client, target) {
    if (name === 'get_status') return printer3d.getStatus(client, target);
    if (name === 'set_temperature') return printer3d.setTemperature(client, target, a.heater, a.target);
    if (name === 'control_job') return printer3d.controlJob(client, target, a.action);
    if (name === 'home_axes') return printer3d.homeAxes(client, target, a.axes || 'xyz');
    if (name === 'send_gcode') return printer3d.sendGcode(client, target, a.gcode);
    if (name === 'list_files') {
      var files = await printer3d.listFiles(client, target);
      return { count: files.length, files: files };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
