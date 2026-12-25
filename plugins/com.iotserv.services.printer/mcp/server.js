'use strict';

var linkClient = require('../utils/link.js');
var net = require('../utils/libs/net/index.js');
var discover = require('../utils/discover.js');
var printerClient = require('../utils/printer_client.js');

async function withContext(endpoint, fn) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }
  var ctx = { endpoint: endpoint, link: endpoint.link };
  var link = linkClient.of(ctx);
  var client = net.create(link);
  try {
    var record =
      link.available && link.device ? await link.devices.get(link.device).catch(function () { return null; }) : null;
    var hints = (record && record.hints) || {};
    var target = printerClient.inferFromEndpoint(endpoint);
    if ((!target.host || target.host === '127.0.0.1') && typeof hints.host === 'string' && hints.host) {
      target.host = hints.host;
    }
    if (Number(hints.port) > 0 && (!endpoint.remotePort && !endpoint.port)) {
      target.port = Number(hints.port);
    }
    if (typeof hints.protocol === 'string' && hints.protocol && target.protocol === 'auto') {
      target.protocol = hints.protocol;
    }
    if (typeof hints.path === 'string' && hints.path) target.path = hints.path;
    if (typeof hints.queue === 'string' && hints.queue) target.queue = hints.queue;
    if (typeof hints.community === 'string' && hints.community) target.community = hints.community;
    if (typeof hints.xaddr === 'string' && hints.xaddr) target.xaddr = hints.xaddr;
    if (typeof hints.epr === 'string' && hints.epr) target.epr = hints.epr;
    if (typeof hints.location === 'string' && hints.location) target.location = hints.location;
    if (record && record.name && !target.name) target.name = record.name;
    return await fn({ link: link, client: client, target: target });
  } finally {
    client.close();
  }
}

async function resolveTarget(link, client, baseTarget, args) {
  var target = Object.assign({}, baseTarget);
  if (args && args.path) target.path = args.path;
  if (args && args.queue) target.queue = args.queue;
  if (args && args.protocol && args.protocol !== 'auto') {
    target.protocol = args.protocol;
    if (args.protocol === 'raw9100' && target.port === 631) target.port = 9100;
    else if (args.protocol === 'lpd' && target.port === 631) target.port = 515;
    else if (args.protocol === 'wsd' && target.port === 631) target.port = 3911;
    else if (args.protocol === 'ipps') target.tls = true;
    return target;
  }
  var status = await printerClient.getStatus(link, client, target);
  return Object.assign(target, {
    protocol: status.protocol,
    port: status.port,
    path: status.path,
    queue: status.queue,
    tls: status.tls,
    xaddr: status.xaddr,
    formats: status.formats,
    pjlSupported: status.pjlSupported,
    name: status.name,
    makeAndModel: status.makeAndModel,
  });
}

async function call(name, args, endpoint) {
  var a = args || {};
  return withContext(endpoint, async function ({ link, client, target }) {
    if (name === 'discover') {
      var printers = await discover.discoverAll(link, client, {
        timeout: a.timeout_ms || 2500,
      });
      return { count: printers.length, printers: printers };
    }

    if (name === 'get_status') {
      var t = Object.assign({}, target);
      if (a.protocol) t.protocol = a.protocol;
      if (a.path) t.path = a.path;
      if (a.queue) t.queue = a.queue;
      return printerClient.getStatus(link, client, t);
    }

    if (name === 'list_jobs') {
      var resolved = await resolveTarget(link, client, target, a);
      var jobs = await printerClient.listJobs(client, resolved, a.which || 'not-completed');
      return { protocol: resolved.protocol, count: jobs.length, jobs: jobs };
    }

    if (name === 'print_text') {
      var resolvedPrint = await resolveTarget(link, client, target, a);
      var doc = printerClient.prepareDocument(
        'text',
        a.text,
        {
          title: a.title || 'OpenIoTHub Print',
          format: a.format || 'auto',
          media: a.media || 'iso_a4_210x297mm',
          host: resolvedPrint.host,
          printerName: resolvedPrint.name,
        },
        resolvedPrint.formats,
      );
      var res = await printerClient.sendDocument(client, resolvedPrint, doc, {
        title: a.title || 'OpenIoTHub Print',
        format: a.format || 'auto',
        copies: a.copies || 1,
        media: a.media,
        sides: a.sides,
        colorMode: a.color_mode,
      });
      return Object.assign({ protocol: resolvedPrint.protocol, format: doc.mime }, res);
    }

    if (name === 'print_test_page') {
      var resolvedTest = await resolveTarget(link, client, target, a);
      var testDoc = printerClient.prepareDocument(
        'test',
        '',
        {
          format: a.format || 'auto',
          name: resolvedTest.name,
          printerName: resolvedTest.name,
          makeAndModel: resolvedTest.makeAndModel,
          host: resolvedTest.host,
          port: resolvedTest.port,
          protocol: resolvedTest.protocol,
        },
        resolvedTest.formats,
      );
      var testRes = await printerClient.sendDocument(client, resolvedTest, testDoc, {
        title: 'OpenIoTHub Test Page',
        format: a.format || 'auto',
      });
      return Object.assign({ protocol: resolvedTest.protocol, format: testDoc.mime }, testRes);
    }

    if (name === 'manage_job') {
      var resolvedJob = await resolveTarget(link, client, target, a);
      return printerClient.manageJob(client, resolvedJob, a.action, a.job_id);
    }

    if (name === 'control') {
      var resolvedCtrl = await resolveTarget(link, client, target, a);
      return printerClient.controlPrinter(client, resolvedCtrl, a.action, a.message);
    }

    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call: call };
