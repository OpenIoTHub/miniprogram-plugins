'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var scannerClient = require('../utils/scanner_client.js');

async function withScanner(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }
  var link = linkClient.of({ endpoint: endpoint, link: endpoint.link });
  var client = net.create(link);
  try {
    var record = link.available && link.device
      ? await link.devices.get(link.device).catch(function () { return null; })
      : null;
    var hints = (record && record.hints) || {};
    var target = scannerClient.inferTarget(endpoint, link, hints);
    return await fn({ link: link, client: client, target: target });
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withScanner(endpoint, async function (ctx) {
    if (name === 'discover') {
      var list = await scannerClient.discoverScanners(ctx.link, a.timeout_ms || 2000);
      return { count: list.length, scanners: list };
    }
    if (name === 'get_status') {
      return scannerClient.getStatus(ctx.link, ctx.client, ctx.target);
    }
    if (name === 'list_sane_devices') {
      var saneTarget = Object.assign({}, ctx.target, { port: ctx.target.port || 6566, protocol: 'sane' });
      return scannerClient.listSaneDevices(ctx.link, saneTarget);
    }
    if (name === 'start_scan') {
      var doc = await scannerClient.startScan(ctx.client, ctx.target, {
        source: a.source || 'Platen',
        dpi: a.dpi || 300,
        colorMode: a.color_mode || 'RGB24',
        format: a.format || 'image/jpeg'
      });
      return {
        job_uri: doc.jobUri,
        content_type: doc.contentType,
        size_bytes: doc.size,
        base64_preview: doc.base64.slice(0, 256)
      };
    }
    if (name === 'cancel_job') {
      return scannerClient.cancelJob(ctx.client, ctx.target, a.job_uri);
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
