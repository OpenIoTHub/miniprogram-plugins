'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var audioClient = require('../utils/audio_client.js');

async function withAudio(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var hints = (record && record.hints) || {};
    var target = audioClient.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withAudio(endpoint, async function (link, client, target) {
    if (name === 'get_status') return audioClient.getStatus(link, client, target);
    if (name === 'control_playback') return audioClient.controlPlayback(link, client, target, a.action);
    if (name === 'set_volume') {
      return audioClient.setVolume(link, client, target, a.volume, {
        clientId: a.client_id,
        muted: a.muted
      });
    }
    if (name === 'select_preset') return audioClient.selectPreset(link, client, target, a.preset);
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
