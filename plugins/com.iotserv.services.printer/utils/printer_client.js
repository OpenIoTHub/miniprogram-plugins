// Unified multi-protocol printer facade combining IPP/IPPS, Raw 9100/PJL,
// LPD/LPR, WSD-Print, UPnP Print, and SNMP Printer-MIB. Used by both the
// mini program UI and the MCP AI server.

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var ipp = require('./ipp.js');
var raw9100 = require('./raw9100.js');
var lpd = require('./lpd.js');
var snmp = require('./snmp.js');
var wsd = require('./wsd.js');
var upnpPrint = require('./upnp_print.js');
var docgen = require('./docgen.js');
var discover = require('./discover.js');

/**
 * Infer initial target connection hint from an OpenIoTHub launch endpoint.
 */
function inferFromEndpoint(endpoint) {
  var ep = endpoint || {};
  var txt = ep.txt || {};
  var host = '';
  var port = 0;
  if (ep.origin === 'tunnel' && ep.remoteHost) {
    host = ep.remoteHost;
    port = ep.remotePort || 0;
  } else if (txt['ha.host']) {
    host = txt['ha.host'];
    port = Number(txt['ha.port']) || 0;
  } else if (ep.host) {
    host = ep.host;
    port = ep.port || 0;
  }

  var mdnsType = String(ep.mdnsType || txt['ha.type'] || txt.service || '').toLowerCase();
  var protocol = 'auto';
  var path = txt.rp ? ipp.normalizePath(txt.rp) : '/ipp/print';
  var queue = txt.rp || 'lp';
  var location = txt['ha.location'] || '';
  var xaddr = '';
  var epr = '';

  if (mdnsType.indexOf('_ipps._tcp') >= 0) {
    protocol = 'ipps';
    if (!port) port = 631;
  } else if (mdnsType.indexOf('_ipp._tcp') >= 0) {
    protocol = 'ipp';
    if (!port) port = 631;
  } else if (mdnsType.indexOf('_pdl-datastream._tcp') >= 0) {
    protocol = 'raw9100';
    if (!port) port = 9100;
  } else if (mdnsType.indexOf('_printer._tcp') >= 0) {
    protocol = 'lpd';
    if (!port) port = 515;
  } else if (txt['ha.source'] === 'ssdp') {
    protocol = 'upnp';
  } else if (txt['ha.source'] === 'broadcast' && txt['ha.payload']) {
    try {
      var xml = bytes.decodeText(bytes.fromHex(txt['ha.payload']));
      var parsed = wsd.parseProbeMatch(xml, host);
      if (parsed) {
        protocol = 'wsd';
        host = parsed.host || host;
        port = parsed.port || 3911;
        path = parsed.path || '/';
        xaddr = parsed.xaddr || '';
        epr = parsed.epr || '';
      }
    } catch (e) {
      // ignore non-WSD payload
    }
  } else if (port === 9100) {
    protocol = 'raw9100';
  } else if (port === 515) {
    protocol = 'lpd';
  } else if (port === 631) {
    protocol = 'ipp';
  } else if (port === 3911 || port === 5357) {
    protocol = 'wsd';
  }

  return {
    host: host,
    port: port || (protocol === 'raw9100' ? 9100 : protocol === 'lpd' ? 515 : protocol === 'wsd' ? 3911 : 631),
    protocol: protocol,
    path: path,
    queue: queue,
    location: location,
    xaddr: xaddr,
    epr: epr,
    community: 'public',
    name: txt.ty || ep.name || '',
    adminUrl: txt.adminurl || txt['ha.presentationurl'] || '',
  };
}

function mergeSupplies(primary, snmpSupplies) {
  if (primary && primary.length > 0) return primary;
  return snmpSupplies || [];
}

function mergeAlerts(reasons, snmpErrors, snmpAlerts) {
  var out = [];
  var all = [].concat(reasons || [], snmpErrors || [], snmpAlerts || []);
  for (var i = 0; i < all.length; i++) {
    var s = String(all[i] || '').trim();
    if (s && s !== 'none' && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

/**
 * Query full unified printer status, capabilities, supplies, trays, and CUPS queues.
 */
function getStatus(link, netClient, target) {
  var host = target.host;
  if (!host) return Promise.reject(new Error('Printer host address is required'));

  return discover.probeHost(link, netClient, host, target).then(function (probed) {
    var detected = [];
    var authRequired = false;
    var upgradeTls = false;

    function ok(val) { return val && !val._error; }
    if (probed.ipp && probed.ipp._error) {
      if (probed.ipp._error.code === 'auth') authRequired = true;
      if (probed.ipp._error.code === 'upgrade_tls') upgradeTls = true;
    }
    if (probed.ipps && probed.ipps._error && probed.ipps._error.code === 'auth') authRequired = true;

    if (ok(probed.ipp)) detected.push('ipp');
    if (ok(probed.ipps)) detected.push('ipps');
    if (ok(probed.wsd)) detected.push('wsd');
    if (ok(probed.raw9100)) detected.push('raw9100');
    if (ok(probed.lpd)) detected.push('lpd');
    if (ok(probed.upnp)) detected.push('upnp');
    if (ok(probed.snmp)) detected.push('snmp');

    // Pick active protocol: honor user's explicit choice if reachable, else best available
    var active = target.protocol && target.protocol !== 'auto' ? target.protocol : '';
    if (!active || detected.indexOf(active) < 0) {
      var order = ['ipp', 'ipps', 'wsd', 'raw9100', 'lpd', 'upnp', 'snmp'];
      for (var i = 0; i < order.length; i++) {
        if (detected.indexOf(order[i]) >= 0) {
          active = order[i];
          break;
        }
      }
    }

    if (!active) {
      if (authRequired) {
        var eAuth = new Error('Printer requires authentication (username & password)');
        eAuth.code = 'auth';
        throw eAuth;
      }
      if (upgradeTls) {
        var eTls = new Error('Printer requires IPPS (TLS)');
        eTls.code = 'upgrade_tls';
        throw eTls;
      }
      throw new Error('Could not reach any printer service on ' + host);
    }

    var snmpInfo = ok(probed.snmp) ? probed.snmp : null;
    var primary = ok(probed[active]) ? probed[active] : null;
    var ippInfo = active === 'ipp' ? probed.ipp : (active === 'ipps' ? probed.ipps : (ok(probed.ipp) ? probed.ipp : (ok(probed.ipps) ? probed.ipps : null)));

    var state = (primary && primary.state && primary.state !== 'unknown')
      ? primary.state
      : (snmpInfo && snmpInfo.state) || 'idle';

    var snapshot = {
      host: host,
      port: (primary && primary.port) || target.port || (active === 'raw9100' ? 9100 : active === 'lpd' ? 515 : active === 'wsd' ? 3911 : 631),
      protocol: active,
      protocols: detected,
      path: (primary && primary.path) || target.path || '/ipp/print',
      queue: (primary && primary.queue) || target.queue || 'lp',
      tls: active === 'ipps' || !!(primary && primary.tls),
      xaddr: (primary && primary.xaddr) || target.xaddr || '',
      epr: target.epr || '',
      locationUrl: (probed.upnp && probed.upnp.location) || target.location || '',
      name: (primary && primary.name) || (snmpInfo && snmpInfo.name) || target.name || host,
      makeAndModel: (primary && primary.makeAndModel) || (snmpInfo && snmpInfo.model) || '',
      location: (primary && primary.location) || (snmpInfo && snmpInfo.location) || '',
      serialNumber: (snmpInfo && snmpInfo.serialNumber) || (probed.upnp && probed.upnp.serialNumber) || '',
      uuid: (ippInfo && ippInfo.uuid) || '',
      state: state,
      stateMessage: (primary && primary.stateMessage) || (primary && primary.display) || (snmpInfo && snmpInfo.consoleLines && snmpInfo.consoleLines[0]) || '',
      alerts: mergeAlerts(
        primary && primary.stateReasons,
        snmpInfo && snmpInfo.errorStates,
        snmpInfo && snmpInfo.alerts,
      ),
      acceptingJobs: ippInfo ? ippInfo.acceptingJobs : true,
      queuedJobCount: ippInfo ? ippInfo.queuedJobCount : null,
      pageCount: (snmpInfo && snmpInfo.pageCount !== null)
        ? snmpInfo.pageCount
        : (ok(probed.raw9100) ? probed.raw9100.pageCount : null),
      colorSupported: !!(ippInfo && ippInfo.colorSupported) || !!(ok(probed.wsd) && probed.wsd.colorSupported),
      duplexSupported: !!(ippInfo && ippInfo.duplexSupported),
      formats: (ippInfo && ippInfo.formats) || [],
      mediaDefault: (ippInfo && ippInfo.mediaDefault) || 'iso_a4_210x297mm',
      mediaSupported: (ippInfo && ippInfo.mediaSupported) || [],
      mediaReady: (ippInfo && ippInfo.mediaReady) || [],
      sidesSupported: (ippInfo && ippInfo.sidesSupported) || [],
      colorModes: (ippInfo && ippInfo.colorModes) || [],
      supplies: mergeSupplies(primary && primary.supplies, snmpInfo && snmpInfo.supplies),
      trays: (snmpInfo && snmpInfo.trays) || [],
      consoleLines: (snmpInfo && snmpInfo.consoleLines) || (ok(probed.raw9100) && probed.raw9100.display ? [probed.raw9100.display] : []),
      canPause: !!(ippInfo && ippInfo.canPause),
      canResume: !!(ippInfo && ippInfo.canResume),
      canIdentify: !!(ippInfo && ippInfo.canIdentify),
      canPurge: !!(ippInfo && ippInfo.canPurge),
      pjlSupported: !!(ok(probed.raw9100) && probed.raw9100.pjlSupported),
      adminUrl: (ippInfo && ippInfo.adminUrl) || (probed.upnp && probed.upnp.presentationUrl) || target.adminUrl || '',
      cupsPrinters: [],
    };

    // If IPP/IPPS is active, also check if it's a CUPS server with multiple queues
    if (active === 'ipp' || active === 'ipps') {
      return ipp
        .cupsGetPrinters(netClient, {
          host: snapshot.host,
          port: snapshot.port,
          tls: snapshot.tls,
          username: target.username,
          password: target.password,
          timeout: 3000,
        })
        .then(function (queues) {
          snapshot.cupsPrinters = queues || [];
          return snapshot;
        });
    }
    return snapshot;
  });
}

function listJobs(netClient, target, which) {
  var proto = target.protocol || 'ipp';
  if (proto === 'ipp' || proto === 'ipps') {
    return ipp.getJobs(
      netClient,
      {
        host: target.host,
        port: target.port || 631,
        path: target.path || '/ipp/print',
        tls: proto === 'ipps' || !!target.tls,
        username: target.username,
        password: target.password,
      },
      which || 'not-completed',
    );
  }
  if (proto === 'lpd') {
    return lpd.queryQueue(netClient, { host: target.host, port: target.port || 515, queue: target.queue || 'lp' }, true).then(function (q) {
      return q.jobs || [];
    });
  }
  if (proto === 'wsd') {
    return wsd.getActiveJobs(netClient, target);
  }
  return Promise.resolve([]);
}

function chooseFormat(format, supportedFormats) {
  var f = String(format || 'auto').toLowerCase();
  if (f !== 'auto') return f;
  var list = Array.isArray(supportedFormats) ? supportedFormats : [];
  if (list.indexOf('application/pdf') >= 0) return 'pdf';
  if (list.indexOf('application/postscript') >= 0) return 'postscript';
  if (list.indexOf('text/plain') >= 0) return 'text';
  // Modern IPP / Raw 9100 / WSD printers accept PDF by default
  return 'pdf';
}

function prepareDocument(kind, content, opts, supportedFormats) {
  var fmt = chooseFormat(opts && opts.format, supportedFormats);
  if (kind === 'test') {
    if (fmt === 'postscript') {
      return {
        bytes: docgen.buildPostScript(
          'OpenIoTHub Printer Test Page\nPrinter: ' + (opts.printerName || '') + '\nHost: ' + (opts.host || '') + '\nTime: ' + new Date().toISOString(),
          { title: 'OpenIoTHub Test Page' },
        ),
        mime: 'application/postscript',
        pjlLang: 'POSTSCRIPT',
        plainText: false,
      };
    }
    if (fmt === 'text') {
      return {
        bytes: docgen.buildPlainText(
          '=== OpenIoTHub Printer Test Page ===\nPrinter: ' + (opts.printerName || '') + '\nHost: ' + (opts.host || '') + '\nTime: ' + new Date().toISOString() + '\nStatus: OK',
        ),
        mime: 'text/plain',
        pjlLang: 'TEXT',
        plainText: true,
      };
    }
    if (fmt === 'escpos') {
      return {
        bytes: docgen.buildEscPos('Test Page OK\nHost: ' + (opts.host || '') + '\n' + new Date().toISOString(), { title: 'OpenIoTHub Print Test' }),
        mime: 'application/octet-stream',
        pjlLang: null,
        plainText: false,
      };
    }
    if (fmt === 'zpl') {
      return {
        bytes: docgen.buildZpl('OpenIoTHub Test\n' + (opts.host || '') + '\nOK', { title: 'Test' }),
        mime: 'application/octet-stream',
        pjlLang: null,
        plainText: false,
      };
    }
    return {
      bytes: docgen.buildTestPagePdf(opts),
      mime: 'application/pdf',
      pjlLang: 'PDF',
      plainText: false,
    };
  }

  if (kind === 'jpeg') {
    var jpegData = content instanceof Uint8Array ? content : bytes.of(content);
    if (Array.isArray(supportedFormats) && supportedFormats.indexOf('image/jpeg') >= 0 && (!opts || opts.format !== 'pdf')) {
      return { bytes: jpegData, mime: 'image/jpeg', pjlLang: null, plainText: false };
    }
    return { bytes: docgen.buildJpegPdf(jpegData, opts), mime: 'application/pdf', pjlLang: 'PDF', plainText: false };
  }

  if (kind === 'raw') {
    var rawData = content instanceof Uint8Array ? content : bytes.of(content);
    return {
      bytes: rawData,
      mime: (opts && opts.mime) || 'application/octet-stream',
      pjlLang: null,
      plainText: false,
    };
  }

  // kind === 'text'
  var text = String(content || '');
  if (fmt === 'text') {
    return { bytes: docgen.buildPlainText(text), mime: 'text/plain', pjlLang: 'TEXT', plainText: true };
  }
  if (fmt === 'postscript') {
    return { bytes: docgen.buildPostScript(text, opts), mime: 'application/postscript', pjlLang: 'POSTSCRIPT', plainText: false };
  }
  if (fmt === 'escpos') {
    return { bytes: docgen.buildEscPos(text, opts), mime: 'application/octet-stream', pjlLang: null, plainText: false };
  }
  if (fmt === 'zpl') {
    return { bytes: docgen.buildZpl(text, opts), mime: 'application/octet-stream', pjlLang: null, plainText: false };
  }
  if (fmt === 'raw') {
    return { bytes: bytes.fromText(text), mime: 'application/octet-stream', pjlLang: null, plainText: false };
  }
  return { bytes: docgen.buildTextPdf(text, opts), mime: 'application/pdf', pjlLang: 'PDF', plainText: false };
}

function sendDocument(netClient, target, doc, jobOpts) {
  var proto = target.protocol || 'ipp';
  var j = jobOpts || {};

  if (proto === 'ipp' || proto === 'ipps') {
    var mime = doc.mime;
    if (
      Array.isArray(target.formats) &&
      target.formats.length > 0 &&
      target.formats.indexOf(mime) < 0 &&
      target.formats.indexOf('application/octet-stream') >= 0
    ) {
      mime = 'application/octet-stream';
    }
    return ipp.printJob(
      netClient,
      {
        host: target.host,
        port: target.port || 631,
        path: target.path || '/ipp/print',
        tls: proto === 'ipps' || !!target.tls,
        username: target.username,
        password: target.password,
      },
      doc.bytes,
      {
        jobName: j.title || j.jobName || 'OpenIoTHub Print',
        documentFormat: mime,
        copies: j.copies,
        media: j.media,
        sides: j.sides,
        colorMode: j.colorMode,
        quality: j.quality,
        orientation: j.orientation,
        user: j.user,
      },
    );
  }

  if (proto === 'raw9100') {
    var usePjl = !!doc.pjlLang && target.pjlSupported !== false && j.format !== 'escpos' && j.format !== 'zpl' && j.format !== 'raw';
    var duplex = null;
    if (j.sides === 'two-sided-long-edge') duplex = 'long';
    else if (j.sides === 'two-sided-short-edge') duplex = 'short';
    return raw9100.sendRaw(
      netClient,
      { host: target.host, port: target.port || 9100 },
      doc.bytes,
      {
        pjlWrap: usePjl,
        jobName: j.title || j.jobName,
        copies: j.copies,
        duplex: duplex,
        language: doc.pjlLang,
      },
    );
  }

  if (proto === 'lpd') {
    return lpd.printJob(
      netClient,
      { host: target.host, port: target.port || 515, queue: target.queue || 'lp' },
      doc.bytes,
      {
        jobName: j.title || j.jobName || 'OpenIoTHub Print',
        user: j.user,
        plainText: doc.plainText,
      },
    );
  }

  if (proto === 'wsd') {
    return wsd.printJob(netClient, target, doc.bytes, {
      jobName: j.title || j.jobName || 'OpenIoTHub Print',
      copies: j.copies,
      documentFormat: doc.mime,
      user: j.user,
    });
  }

  return Promise.reject(new Error('Printing is not supported over protocol "' + proto + '". Switch to IPP, Raw 9100, LPD, or WSD-Print.'));
}

function manageJob(netClient, target, action, jobId) {
  var proto = target.protocol || 'ipp';
  if (proto === 'ipp' || proto === 'ipps') {
    return ipp.jobAction(
      netClient,
      {
        host: target.host,
        port: target.port || 631,
        path: target.path || '/ipp/print',
        tls: proto === 'ipps' || !!target.tls,
        username: target.username,
        password: target.password,
      },
      action,
      jobId,
    );
  }
  if (proto === 'lpd' && action === 'cancel') {
    return lpd.removeJobs(netClient, { host: target.host, port: target.port || 515, queue: target.queue || 'lp' }, [jobId]);
  }
  if (proto === 'wsd' && action === 'cancel') {
    return wsd.cancelJob(netClient, target, jobId);
  }
  if (proto === 'upnp' && action === 'cancel') {
    return upnpPrint.cancelJob(netClient, target, jobId);
  }
  return Promise.reject(new Error('Action "' + action + '" is not supported for protocol "' + proto + '"'));
}

function controlPrinter(netClient, target, action, value) {
  var proto = target.protocol || 'ipp';
  if (action === 'set_display') {
    return raw9100.setReadyMessage(netClient, { host: target.host, port: proto === 'raw9100' ? (target.port || 9100) : 9100 }, value || 'Ready');
  }
  if (action === 'flush_queue' && proto === 'lpd') {
    return lpd.flushQueue(netClient, { host: target.host, port: target.port || 515, queue: target.queue || 'lp' });
  }
  if (proto === 'ipp' || proto === 'ipps') {
    var map = { pause: 'pause', resume: 'resume', identify: 'identify', purge_jobs: 'purge', purge: 'purge' };
    var ippAction = map[action];
    if (!ippAction) return Promise.reject(new Error('Unsupported control action "' + action + '"'));
    return ipp.printerAction(
      netClient,
      {
        host: target.host,
        port: target.port || 631,
        path: target.path || '/ipp/print',
        tls: proto === 'ipps' || !!target.tls,
        username: target.username,
        password: target.password,
      },
      ippAction,
    );
  }
  return Promise.reject(new Error('Control action "' + action + '" is not supported over protocol "' + proto + '"'));
}

module.exports = {
  inferFromEndpoint: inferFromEndpoint,
  getStatus: getStatus,
  listJobs: listJobs,
  prepareDocument: prepareDocument,
  sendDocument: sendDocument,
  manageJob: manageJob,
  controlPrinter: controlPrinter,
};
