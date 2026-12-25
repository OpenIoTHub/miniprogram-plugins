'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var rtspClient = require('../utils/rtsp_client.js');

async function withCamera(endpoint, args, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var creds = record && link.available
      ? await link.config.device(record.id).get('creds').catch(function () { return null; })
      : null;
    var hints = Object.assign({}, (record && record.hints) || {}, creds || {});
    if (args && args.path) hints.path = args.path;
    if (args && args.http_port) hints.httpPort = args.http_port;
    if (args && args.username) hints.username = args.username;
    if (args && args.password) hints.password = args.password;
    var target = rtspClient.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withCamera(endpoint, a, async function (link, client, target) {
    if (name === 'describe_rtsp') {
      return rtspClient.describeRtsp(link, target);
    }
    if (name === 'capture_snapshot') {
      var snap = await rtspClient.captureSnapshot(client, target);
      return { path: snap.path, content_type: snap.contentType, size_bytes: snap.size };
    }
    if (name === 'ptz_move') {
      return rtspClient.ptzMove(client, target, a.direction);
    }
    if (name === 'trigger_relay') {
      return rtspClient.triggerDoorBirdRelay(client, target, a.relay || 1);
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
