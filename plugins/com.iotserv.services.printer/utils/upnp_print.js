// UPnP PrintBasic:1 / PrintEnhanced:1 (SSDP 239.255.255.250:1900 + SOAP)
// discovery and control client over libs/net + link.datagram().

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var SSDP_ADDR = '239.255.255.250';
var SSDP_PORT = 1900;
var PRINTER_TARGETS = [
  'urn:schemas-upnp-org:device:Printer:1',
  'urn:schemas-upnp-org:service:PrintBasic:1',
  'urn:schemas-upnp-org:service:PrintEnhanced:1',
];

function buildMSearch(st) {
  return (
    'M-SEARCH * HTTP/1.1\r\n' +
    'HOST: ' + SSDP_ADDR + ':' + SSDP_PORT + '\r\n' +
    'MAN: "ssdp:discover"\r\n' +
    'MX: 2\r\n' +
    'ST: ' + st + '\r\n' +
    'USER-AGENT: OpenIoTHub UPnP/1.1\r\n' +
    '\r\n'
  );
}

function parseSsdpPacket(text, sourceHost) {
  var lines = String(text || '').split(/\r?\n/);
  if (!/^HTTP\/1\.[01]\s+200\b/i.test((lines[0] || '').trim())) return null;
  var headers = {};
  for (var i = 1; i < lines.length; i++) {
    var line = lines[i];
    if (!line.trim()) break;
    var c = line.indexOf(':');
    if (c <= 0) continue;
    headers[line.slice(0, c).trim().toLowerCase()] = line.slice(c + 1).trim();
  }
  var st = headers.st || '';
  if (!/printer|printbasic|printenhanced/i.test(st)) return null;
  return {
    host: sourceHost,
    st: st,
    usn: headers.usn || '',
    location: headers.location || '',
    server: headers.server || '',
  };
}

function parseUrl(url) {
  var m = /^(https?):\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?(\/.*)?$/i.exec(String(url || '').trim());
  if (!m) return null;
  var tls = m[1].toLowerCase() === 'https';
  return {
    tls: tls,
    host: m[2].replace(/^\[|\]$/g, ''),
    port: m[3] ? parseInt(m[3], 10) : (tls ? 443 : 80),
    path: m[4] || '/',
  };
}

function tagText(xml, name) {
  var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + name + '\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?' + name + '>', 'i');
  var m = re.exec(xml);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : '';
}

function xmlEscape(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Fetch and parse UPnP printer device description XML from LOCATION URL.
 */
function fetchDescription(netClient, locationUrl, fallbackHost) {
  var u = parseUrl(locationUrl);
  if (!u) return Promise.reject(new Error('Invalid UPnP location URL'));
  var host = fallbackHost || u.host;
  return netClient
    .request({
      method: 'GET',
      host: host,
      port: u.port,
      path: u.path,
      tls: u.tls ? { mode: 'insecure' } : undefined,
      timeout: 4000,
    })
    .then(function (res) {
      if (!res.ok) throw new Error('UPnP description HTTP ' + res.status);
      var xml = res.text();
      var serviceType = '';
      var controlPath = '';
      var svcRe = /<service\b[^>]*>([\s\S]*?)<\/service>/gi;
      var sm;
      while ((sm = svcRe.exec(xml)) !== null) {
        var st = tagText(sm[1], 'serviceType');
        if (/PrintEnhanced|PrintBasic/i.test(st)) {
          serviceType = st;
          controlPath = tagText(sm[1], 'controlURL');
          if (/PrintEnhanced/i.test(st)) break;
        }
      }
      if (controlPath && controlPath.charAt(0) !== '/') {
        if (/^https?:\/\//i.test(controlPath)) {
          var cu = parseUrl(controlPath);
          controlPath = cu ? cu.path : '/' + controlPath;
        } else {
          controlPath = '/' + controlPath;
        }
      }
      return {
        protocol: 'upnp',
        host: host,
        port: u.port,
        location: locationUrl,
        friendlyName: tagText(xml, 'friendlyName'),
        manufacturer: tagText(xml, 'manufacturer'),
        modelName: tagText(xml, 'modelName'),
        modelNumber: tagText(xml, 'modelNumber'),
        serialNumber: tagText(xml, 'serialNumber'),
        udn: tagText(xml, 'UDN'),
        presentationUrl: tagText(xml, 'presentationURL'),
        serviceType: serviceType || 'urn:schemas-upnp-org:service:PrintBasic:1',
        controlPath: controlPath,
      };
    });
}

function soapAction(netClient, desc, action, argsXml) {
  if (!desc.controlPath) return Promise.reject(new Error('UPnP printer has no PrintBasic/PrintEnhanced controlURL'));
  var serviceType = desc.serviceType || 'urn:schemas-upnp-org:service:PrintBasic:1';
  var body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body><u:' + action + ' xmlns:u="' + serviceType + '">' + (argsXml || '') + '</u:' + action + '></s:Body>' +
    '</s:Envelope>';
  return netClient
    .request({
      method: 'POST',
      host: desc.host,
      port: desc.port || 80,
      path: desc.controlPath,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPACTION: '"' + serviceType + '#' + action + '"',
      },
      body: bytes.fromText(body),
      timeout: 6000,
    })
    .then(function (res) {
      if (!res.ok) throw new Error('UPnP ' + action + ' HTTP ' + res.status);
      return res.text();
    });
}

function getPrinterAttributes(netClient, desc) {
  return soapAction(netClient, desc, 'GetPrinterAttributes', '').then(function (xml) {
    var rawState = (tagText(xml, 'PrinterState') || 'idle').toLowerCase();
    var reasons = tagText(xml, 'PrinterStateReasons');
    return {
      protocol: 'upnp',
      host: desc.host,
      port: desc.port,
      name: desc.friendlyName || desc.modelName || desc.host,
      makeAndModel: [desc.manufacturer, desc.modelName].filter(Boolean).join(' '),
      serialNumber: desc.serialNumber || '',
      state: rawState,
      stateReasons: reasons && reasons !== 'none' ? reasons.split(',') : [],
      adminUrl: desc.presentationUrl || '',
      serviceType: desc.serviceType,
      controlPath: desc.controlPath,
    };
  });
}

function cancelJob(netClient, desc, jobId) {
  return soapAction(
    netClient,
    desc,
    'CancelJob',
    '<JobId>' + xmlEscape(jobId) + '</JobId>',
  ).then(function () {
    return { action: 'cancel', jobId: Number(jobId), status: 'canceled' };
  });
}

/**
 * Discover UPnP printers via SSDP M-SEARCH on 239.255.255.250:1900.
 */
function discoverPrinters(link, netClient, opts) {
  var waitMs = (opts && opts.timeout) || 2500;
  return link.datagram().then(function (dg) {
    return new Promise(function (resolve) {
      var byLoc = {};
      dg.onMessage(function (pkt) {
        var text = bytes.decodeText(new Uint8Array(pkt.data));
        var parsed = parseSsdpPacket(text, pkt.host);
        if (parsed && parsed.location) {
          byLoc[parsed.location] = parsed;
        }
      });

      for (var i = 0; i < PRINTER_TARGETS.length; i++) {
        dg.send(SSDP_ADDR, SSDP_PORT, bytes.fromText(buildMSearch(PRINTER_TARGETS[i])));
      }

      setTimeout(function () {
        dg.close();
        var items = Object.keys(byLoc).map(function (k) { return byLoc[k]; });
        if (!netClient || items.length === 0) {
          resolve(items);
          return;
        }
        Promise.all(
          items.map(function (item) {
            return fetchDescription(netClient, item.location, item.host).catch(function () {
              return {
                protocol: 'upnp',
                host: item.host,
                port: 80,
                location: item.location,
                friendlyName: 'UPnP Printer ' + item.host,
              };
            });
          }),
        ).then(resolve);
      }, waitMs);
    });
  }).catch(function () {
    return [];
  });
}

module.exports = {
  SSDP_ADDR: SSDP_ADDR,
  SSDP_PORT: SSDP_PORT,
  PRINTER_TARGETS: PRINTER_TARGETS,
  parseSsdpPacket: parseSsdpPacket,
  fetchDescription: fetchDescription,
  getPrinterAttributes: getPrinterAttributes,
  cancelJob: cancelJob,
  discoverPrinters: discoverPrinters,
};
