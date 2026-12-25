'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var mediaClient = require('../utils/media_client.js');

async function withMedia(endpoint, args, fn) {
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
    if (args && args.token) hints.token = args.token;
    var target = mediaClient.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withMedia(endpoint, a, async function (link, client, target) {
    if (name === 'get_status') return mediaClient.getStatus(link, client, target);
    if (name === 'control_playback') {
      return mediaClient.controlPlayback(link, client, target, a.action, {
        sessionId: a.session_id,
        volume: a.volume
      });
    }
    if (name === 'navigate') return mediaClient.navigateKodi(link, client, target, a.key);
    if (name === 'search_library') {
      var items = await mediaClient.searchLibrary(link, client, target, a.query || '');
      return { count: items.length, items: items };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
