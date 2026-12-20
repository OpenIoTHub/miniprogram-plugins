// WS-Discovery (OASIS WS-Discovery on 239.255.255.250:3702) and WSD-Print
// (Microsoft Web Services on Devices Print Service) SOAP client over libs/net.

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var MULTICAST_ADDR = '239.255.255.250';
var MULTICAST_PORT = 3702;

// Compact valid OASIS WS-Discovery Probe specifically targeting WSD Print devices
// (500 bytes -> 1000 hex chars, fits within oih.plugin.json match.broadcast hex maxLength 1024).
var PROBE_XML =
  '<Envelope xmlns="http://www.w3.org/2003/05/soap-envelope" ' +
  'xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
  'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
  'xmlns:p="http://schemas.microsoft.com/windows/2006/08/wdp/print">' +
  '<Header>' +
  '<a:MessageID>uuid:1</a:MessageID>' +
  '<a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>' +
  '<a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>' +
  '</Header>' +
  '<Body><d:Probe><d:Types>p:PrintDeviceType</d:Types></d:Probe></Body>' +
  '</Envelope>';

function randomUuid() {
  var hex = '0123456789abcdef';
  var out = '';
  for (var i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
    else if (i === 14) out += '4';
    else out += hex[Math.floor(Math.random() * 16)];
  }
  return 'urn:uuid:' + out;
}

function buildProbeXml(messageId) {
  var id = messageId || randomUuid();
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" ' +
    'xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
    'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
    'xmlns:p="http://schemas.microsoft.com/windows/2006/08/wdp/print">' +
    '<s:Header>' +
    '<a:MessageID>' + id + '</a:MessageID>' +
    '<a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>' +
    '<a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>' +
    '</s:Header>' +
    '<s:Body><d:Probe><d:Types>p:PrintDeviceType</d:Types></d:Probe></s:Body>' +
    '</s:Envelope>'
  );
}

function xmlUnescape(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function xmlEscape(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tagText(xml, localName) {
  var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + localName + '\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?' + localName + '>', 'i');
  var m = re.exec(xml);
  return m ? xmlUnescape(m[1]) : '';
}

function tagAllTexts(xml, localName) {
  var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + localName + '\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?' + localName + '>', 'gi');
  var out = [];
  var m;
  while ((m = re.exec(xml)) !== null) {
    out.push(xmlUnescape(m[1]));
  }
  return out;
}

/**
 * Parse a WS-Discovery ProbeMatches XML packet.
 */
function parseProbeMatch(xml, sourceHost) {
  if (!xml || xml.indexOf('ProbeMatch') < 0) return null;
  var types = tagText(xml, 'Types');
  var xaddrsRaw = tagText(xml, 'XAddrs');
  var epr = tagText(xml, 'Address');
  var scopes = tagText(xml, 'Scopes');
  var xaddrs = xaddrsRaw ? xaddrsRaw.split(/\s+/).filter(Boolean) : [];
  // Prefer IPv4 HTTP XAddr
  var chosen = '';
  for (var i = 0; i < xaddrs.length; i++) {
    if (/^https?:\/\/\d+\.\d+\.\d+\.\d+/i.test(xaddrs[i])) {
      chosen = xaddrs[i];
      break;
    }
  }
  if (!chosen && xaddrs.length > 0) chosen = xaddrs[0];
  var parsedUrl = parseHttpUrl(chosen);
  var host = (parsedUrl && parsedUrl.host) || sourceHost || '';
  if (!host) return null;
  return {
    host: host,
    port: (parsedUrl && parsedUrl.port) || 3911,
    path: (parsedUrl && parsedUrl.path) || '/',
    tls: parsedUrl ? parsedUrl.tls : false,
    xaddr: chosen,
    xaddrs: xaddrs,
    types: types,
    epr: epr,
    scopes: scopes,
    protocol: 'wsd',
  };
}

function parseHttpUrl(url) {
  var m = /^(https?):\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?(\/.*)?$/i.exec(String(url || '').trim());
  if (!m) return null;
  var tls = m[1].toLowerCase() === 'https';
  var host = m[2].replace(/^\[|\]$/g, '');
  var port = m[3] ? parseInt(m[3], 10) : (tls ? 443 : 80);
  var path = m[4] || '/';
  return { tls: tls, host: host, port: port, path: path };
}

/**
 * Discover WSD-Print printers via IPv4 multicast WS-Discovery on 239.255.255.250:3702.
 */
function discoverPrinters(link, opts) {
  var waitMs = (opts && opts.timeout) || 2500;
  var payload = bytes.fromText(buildProbeXml());

  return link.datagram().then(function (dg) {
    return new Promise(function (resolve) {
      var found = {};
      dg.onMessage(function (pkt) {
        try {
          var xml = bytes.decodeText(new Uint8Array(pkt.data));
          var parsed = parseProbeMatch(xml, pkt.host);
          if (parsed && parsed.host) {
            found[parsed.host] = parsed;
          }
        } catch (e) {
          // ignore
        }
      });

      dg.send(MULTICAST_ADDR, MULTICAST_PORT, payload);
      setTimeout(function () {
        try { dg.send(MULTICAST_ADDR, MULTICAST_PORT, payload); } catch (e) {}
      }, 450);

      setTimeout(function () {
        dg.close();
        resolve(Object.keys(found).map(function (k) { return found[k]; }));
      }, waitMs);
    });
  }).catch(function () {
    return [];
  });
}

function soapPost(netClient, opts, action, bodyXml) {
  var urlInfo = opts.xaddr ? parseHttpUrl(opts.xaddr) : null;
  var host = (urlInfo && urlInfo.host) || opts.host;
  var port = (urlInfo && urlInfo.port) || opts.port || 3911;
  var path = (urlInfo && urlInfo.path) || opts.path || '/';
  var tls = urlInfo ? urlInfo.tls : !!opts.tls;
  var toUri = opts.epr || ('http://' + host + ':' + port + path);

  var envelope =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" ' +
    'xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
    'xmlns:wprt="http://schemas.microsoft.com/windows/2006/08/wdp/print">' +
    '<soap:Header>' +
    '<wsa:To>' + xmlEscape(toUri) + '</wsa:To>' +
    '<wsa:Action>' + xmlEscape(action) + '</wsa:Action>' +
    '<wsa:MessageID>' + randomUuid() + '</wsa:MessageID>' +
    '<wsa:ReplyTo><wsa:Address>http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</wsa:Address></wsa:ReplyTo>' +
    '</soap:Header>' +
    '<soap:Body>' + bodyXml + '</soap:Body>' +
    '</soap:Envelope>';

  var reqOpts = {
    method: 'POST',
    host: host,
    port: port,
    path: path,
    headers: {
      'Content-Type': 'application/soap+xml; charset=utf-8',
      Accept: 'application/soap+xml, text/xml',
    },
    body: bytes.fromText(envelope),
    timeout: opts.timeout || 8000,
  };
  if (tls) reqOpts.tls = { mode: 'insecure' };
  return netClient.request(reqOpts).then(function (res) {
    if (!res.ok) throw new Error('WSD-Print HTTP ' + res.status);
    return res.text();
  });
}

function getPrinterElements(netClient, opts) {
  var body =
    '<wprt:GetPrinterElementsRequest>' +
    '<wprt:RequestedElements>' +
    '<wprt:Name>wprt:PrinterDescription</wprt:Name>' +
    '<wprt:Name>wprt:PrinterConfiguration</wprt:Name>' +
    '<wprt:Name>wprt:PrinterStatus</wprt:Name>' +
    '</wprt:RequestedElements>' +
    '</wprt:GetPrinterElementsRequest>';
  return soapPost(
    netClient,
    opts,
    'http://schemas.microsoft.com/windows/2006/08/wdp/print/GetPrinterElements',
    body,
  ).then(function (xml) {
    var rawState = tagText(xml, 'PrinterState').toLowerCase();
    var state = 'unknown';
    if (rawState.indexOf('idle') >= 0) state = 'idle';
    else if (rawState.indexOf('processing') >= 0) state = 'processing';
    else if (rawState.indexOf('stopped') >= 0) state = 'stopped';
    var name = tagText(xml, 'PrinterName') || tagText(xml, 'PrinterInfo') || opts.host;
    var reasons = tagAllTexts(xml, 'PrinterStateReason').filter(function (r) { return r && r.toLowerCase() !== 'none'; });
    var supplies = [];
    var consRe = /<(?:[A-Za-z0-9_-]+:)?ConsumableEntry\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?ConsumableEntry>/gi;
    var cm;
    while ((cm = consRe.exec(xml)) !== null) {
      var entry = cm[1];
      var color = tagText(entry, 'Color');
      var type = tagText(entry, 'Type');
      var lvl = parseInt(tagText(entry, 'Level'), 10);
      supplies.push({
        name: (color ? color + ' ' : '') + (type || 'Consumable'),
        level: isNaN(lvl) || lvl < 0 ? null : Math.min(100, lvl),
        color: color,
        type: type,
      });
    }
    return {
      protocol: 'wsd',
      host: opts.host,
      port: opts.port || 3911,
      path: opts.path || '/',
      xaddr: opts.xaddr || '',
      name: name,
      makeAndModel: tagText(xml, 'PrinterInfo') || tagText(xml, 'DeviceId') || '',
      location: tagText(xml, 'PrinterLocation'),
      state: state,
      stateReasons: reasons,
      colorSupported: tagText(xml, 'ColorSupported').toLowerCase() === 'true',
      supplies: supplies,
    };
  });
}

function getActiveJobs(netClient, opts) {
  return soapPost(
    netClient,
    opts,
    'http://schemas.microsoft.com/windows/2006/08/wdp/print/GetActiveJobs',
    '<wprt:GetActiveJobsRequest/>',
  ).then(function (xml) {
    var jobs = [];
    var jobRe = /<(?:[A-Za-z0-9_-]+:)?JobSummary\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?JobSummary>/gi;
    var jm;
    while ((jm = jobRe.exec(xml)) !== null) {
      var j = jm[1];
      var id = parseInt(tagText(j, 'JobId'), 10);
      jobs.push({
        id: isNaN(id) ? 0 : id,
        name: tagText(j, 'JobName') || ('WSD Job #' + id),
        user: tagText(j, 'JobOriginatingUserName'),
        state: (tagText(j, 'JobState') || 'pending').toLowerCase(),
        pagesCompleted: parseInt(tagText(j, 'MediaSheetsCompleted'), 10) || 0,
      });
    }
    return jobs;
  });
}

function printJob(netClient, opts, documentBytes, jobOpts) {
  var j = jobOpts || {};
  var jobName = xmlEscape(j.jobName || 'OpenIoTHub Print Job');
  var user = xmlEscape(j.user || 'openiothub');
  var copies = Math.max(1, (j.copies | 0) || 1);
  var createBody =
    '<wprt:CreatePrintJobRequest>' +
    '<wprt:PrintTicket>' +
    '<wprt:JobDescription>' +
    '<wprt:JobName>' + jobName + '</wprt:JobName>' +
    '<wprt:JobOriginatingUserName>' + user + '</wprt:JobOriginatingUserName>' +
    '</wprt:JobDescription>' +
    '<wprt:JobProcessing>' +
    '<wprt:Copies>' + copies + '</wprt:Copies>' +
    '</wprt:JobProcessing>' +
    '</wprt:PrintTicket>' +
    '</wprt:CreatePrintJobRequest>';

  return soapPost(
    netClient,
    opts,
    'http://schemas.microsoft.com/windows/2006/08/wdp/print/CreatePrintJob',
    createBody,
  ).then(function (createXml) {
    var jobId = parseInt(tagText(createXml, 'JobId'), 10);
    if (isNaN(jobId)) throw new Error('WSD CreatePrintJob did not return a JobId');

    // SendDocument via MTOM multipart/related
    var urlInfo = opts.xaddr ? parseHttpUrl(opts.xaddr) : null;
    var host = (urlInfo && urlInfo.host) || opts.host;
    var port = (urlInfo && urlInfo.port) || opts.port || 3911;
    var path = (urlInfo && urlInfo.path) || opts.path || '/';
    var tls = urlInfo ? urlInfo.tls : !!opts.tls;
    var toUri = opts.epr || ('http://' + host + ':' + port + path);
    var boundary = '----oih-wsd-boundary-7f3a91';
    var contentId = 'doc@oih.local';
    var docFormat = j.documentFormat || 'application/pdf';
    var docBytes = documentBytes instanceof Uint8Array ? documentBytes : bytes.of(documentBytes);

    var sendEnvelope =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" ' +
      'xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
      'xmlns:wprt="http://schemas.microsoft.com/windows/2006/08/wdp/print" ' +
      'xmlns:xop="http://www.w3.org/2004/08/xop/include">' +
      '<soap:Header>' +
      '<wsa:To>' + xmlEscape(toUri) + '</wsa:To>' +
      '<wsa:Action>http://schemas.microsoft.com/windows/2006/08/wdp/print/SendDocument</wsa:Action>' +
      '<wsa:MessageID>' + randomUuid() + '</wsa:MessageID>' +
      '</soap:Header>' +
      '<soap:Body>' +
      '<wprt:SendDocumentRequest>' +
      '<wprt:JobId>' + jobId + '</wprt:JobId>' +
      '<wprt:DocumentDescription>' +
      '<wprt:DocumentId>1</wprt:DocumentId>' +
      '<wprt:Format>' + xmlEscape(docFormat) + '</wprt:Format>' +
      '<wprt:DocumentName>' + jobName + '</wprt:DocumentName>' +
      '</wprt:DocumentDescription>' +
      '<wprt:LastDocument>true</wprt:LastDocument>' +
      '<wprt:DocumentData><xop:Include href="cid:' + contentId + '"/></wprt:DocumentData>' +
      '</wprt:SendDocumentRequest>' +
      '</soap:Body></soap:Envelope>';

    var part1 =
      '--' + boundary + '\r\n' +
      'Content-Type: application/xop+xml; charset=utf-8; type="application/soap+xml"\r\n' +
      'Content-Transfer-Encoding: 8bit\r\n' +
      'Content-ID: <soap@oih.local>\r\n\r\n' +
      sendEnvelope + '\r\n' +
      '--' + boundary + '\r\n' +
      'Content-Type: ' + docFormat + '\r\n' +
      'Content-Transfer-Encoding: binary\r\n' +
      'Content-ID: <' + contentId + '>\r\n\r\n';
    var partEnd = '\r\n--' + boundary + '--\r\n';
    var multipart = bytes.concat([
      bytes.fromText(part1),
      docBytes,
      bytes.fromText(partEnd),
    ]);

    var reqOpts = {
      method: 'POST',
      host: host,
      port: port,
      path: path,
      headers: {
        'Content-Type':
          'multipart/related; type="application/xop+xml"; start="<soap@oih.local>"; ' +
          'start-info="application/soap+xml"; boundary="' + boundary + '"',
      },
      body: multipart,
      timeout: opts.timeout || 15000,
    };
    if (tls) reqOpts.tls = { mode: 'insecure' };
    return netClient.request(reqOpts).then(function (res) {
      if (!res.ok) throw new Error('WSD SendDocument HTTP ' + res.status);
      return { jobId: jobId, status: 'accepted' };
    });
  });
}

function cancelJob(netClient, opts, jobId) {
  return soapPost(
    netClient,
    opts,
    'http://schemas.microsoft.com/windows/2006/08/wdp/print/CancelJob',
    '<wprt:CancelJobRequest><wprt:JobId>' + (Number(jobId) | 0) + '</wprt:JobId></wprt:CancelJobRequest>',
  ).then(function () {
    return { action: 'cancel', jobId: Number(jobId), status: 'canceled' };
  });
}

module.exports = {
  MULTICAST_ADDR: MULTICAST_ADDR,
  MULTICAST_PORT: MULTICAST_PORT,
  PROBE_XML: PROBE_XML,
  buildProbeXml: buildProbeXml,
  parseProbeMatch: parseProbeMatch,
  discoverPrinters: discoverPrinters,
  getPrinterElements: getPrinterElements,
  getActiveJobs: getActiveJobs,
  printJob: printJob,
  cancelJob: cancelJob,
};
