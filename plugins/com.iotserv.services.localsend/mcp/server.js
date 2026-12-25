'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var bridge = require('../utils/localsend_adb.js');

async function withBridge(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var hints = (record && record.hints) || {};
    var target = bridge.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withBridge(endpoint, async function (link, client, target) {
    if (name === 'get_info') return bridge.getInfo(link, client, target);
    if (name === 'localsend_send') {
      return bridge.localSendPush(client, target, {
        content: a.content,
        fileName: a.file_name || 'message.txt',
        pin: a.pin
      });
    }
    if (name === 'adb_shell') {
      return bridge.adbSession(link, Object.assign({}, target, { protocol: 'adb', port: target.port || 5555 }), a.command);
    }
    if (name === 'adb_keyevent') {
      return bridge.adbKeyEvent(link, Object.assign({}, target, { protocol: 'adb', port: target.port || 5555 }), a.key);
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
