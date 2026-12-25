'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var aiClient = require('../utils/ai_client.js');

async function withAi(endpoint, args, fn) {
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
    var target = aiClient.inferTarget(endpoint, link, hints);
    return await fn(link, client, target);
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withAi(endpoint, a, async function (link, client, target) {
    if (name === 'get_status') return aiClient.getStatus(link, client, target);
    if (name === 'chat') {
      return aiClient.chat(client, target, {
        prompt: a.prompt,
        model: a.model,
        system: a.system
      });
    }
    if (name === 'ollama_manage_model') {
      return aiClient.manageOllamaModel(client, target, a.action, a.model);
    }
    if (name === 'wyoming_synthesize') {
      return aiClient.wyomingSynthesize(link, target, a.text, a.voice);
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
