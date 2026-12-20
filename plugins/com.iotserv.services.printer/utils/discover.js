// Multi-protocol remote & LAN printer discovery over sdk/link.js:
// 1. mDNS / DNS-SD (_ipp._tcp, _ipps._tcp, _pdl-datastream._tcp, _printer._tcp)
// 2. UPnP / SSDP (urn:schemas-upnp-org:device:Printer:1, PrintBasic:1, PrintEnhanced:1)
// 3. WS-Discovery (239.255.255.250:3702, wprt:PrintDeviceType)
// 4. SNMP Printer-MIB broadcast (255.255.255.255:161)

'use strict';

var ipp = require('./ipp.js');
var raw9100 = require('./raw9100.js');
var lpd = require('./lpd.js');
var snmp = require('./snmp.js');
var wsd = require('./wsd.js');
var upnpPrint = require('./upnp_print.js');

var MDNS_TYPES = [
  { type: '_ipp._tcp', protocol: 'ipp', defaultPort: 631 },
  { type: '_ipps._tcp', protocol: 'ipps', defaultPort: 631 },
  { type: '_pdl-datastream._tcp', protocol: 'raw9100', defaultPort: 9100 },
  { type: '_printer._tcp', protocol: 'lpd', defaultPort: 515 },
];

function parseTxtList(list) {
  var map = {};
  if (!Array.isArray(list)) return map;
  for (var i = 0; i < list.length; i++) {
    var item = String(list[i] || '');
    var eq = item.indexOf('=');
    if (eq > 0) map[item.slice(0, eq).toLowerCase()] = item.slice(eq + 1);
  }
  return map;
}

function browseMdnsAll(link, timeoutMs) {
  if (!link || !link.available || !link.has('mdns')) return Promise.resolve([]);
  var timeout = timeoutMs || 2200;
  return Promise.all(
    MDNS_TYPES.map(function (entry) {
      return link.mdns
        .browse(entry.type, timeout)
        .then(function (services) {
          var out = [];
          for (var i = 0; i < services.length; i++) {
            var s = services[i];
            var ip = (s.addripv4 && s.addripv4[0]) || (s.addripv6 && s.addripv6[0]) || '';
            if (!ip) continue;
            var txt = parseTxtList(s.text);
            out.push({
              host: ip,
              port: s.port || entry.defaultPort,
              protocol: entry.protocol,
              mdnsType: entry.type,
              instance: s.name || '',
              hostname: s.hostname || '',
              name: txt.ty || s.name || ip,
              model: txt.ty || txt.product || '',
              location: txt.note || '',
              path: txt.rp ? ipp.normalizePath(txt.rp) : undefined,
              queue: entry.protocol === 'lpd' ? (txt.rp || 'lp') : undefined,
              uuid: txt.uuid || '',
              adminUrl: txt.adminurl || '',
              pdl: txt.pdl || '',
              color: txt.color === 'T' || txt.color === 'true',
              duplex: txt.duplex === 'T' || txt.duplex === 'true',
              txt: txt,
            });
          }
          return out;
        })
        .catch(function () {
          return [];
        });
    }),
  ).then(function (lists) {
    var flat = [];
    for (var i = 0; i < lists.length; i++) flat = flat.concat(lists[i]);
    return flat;
  });
}

function addProtocol(entry, proto, meta) {
  if (entry.protocols.indexOf(proto) < 0) entry.protocols.push(proto);
  entry.endpoints[proto] = Object.assign(entry.endpoints[proto] || {}, meta);
}

/**
 * Run all open discovery protocols in parallel and merge discovered printers by IP address.
 */
function discoverAll(link, netClient, opts) {
  var o = opts || {};
  var timeout = o.timeout || 2500;
  var hasDatagram = !!(link && link.available && link.has('datagram'));
  var tasks = [
    browseMdnsAll(link, timeout),
    hasDatagram ? upnpPrint.discoverPrinters(link, netClient, { timeout: timeout }) : Promise.resolve([]),
    hasDatagram ? wsd.discoverPrinters(link, { timeout: timeout }) : Promise.resolve([]),
    hasDatagram ? snmp.discoverPrinters(link, { timeout: Math.min(timeout, 2200), community: o.community }) : Promise.resolve([]),
  ];

  return Promise.all(tasks).then(function (results) {
    var mdnsList = results[0] || [];
    var upnpList = results[1] || [];
    var wsdList = results[2] || [];
    var snmpList = results[3] || [];

    var byHost = {};
    function ensure(host) {
      if (!byHost[host]) {
        byHost[host] = {
          host: host,
          name: '',
          model: '',
          location: '',
          state: 'unknown',
          adminUrl: '',
          uuid: '',
          protocols: [],
          endpoints: {},
          sources: [],
        };
      }
      return byHost[host];
    }

    function addSource(entry, src) {
      if (entry.sources.indexOf(src) < 0) entry.sources.push(src);
    }

    for (var i = 0; i < mdnsList.length; i++) {
      var m = mdnsList[i];
      var e = ensure(m.host);
      addSource(e, 'mDNS');
      if (!e.name && m.name) e.name = m.name;
      if (!e.model && m.model) e.model = m.model;
      if (!e.location && m.location) e.location = m.location;
      if (!e.adminUrl && m.adminUrl) e.adminUrl = m.adminUrl;
      if (!e.uuid && m.uuid) e.uuid = m.uuid;
      addProtocol(e, m.protocol, {
        port: m.port,
        path: m.path,
        queue: m.queue,
        tls: m.protocol === 'ipps',
        mdnsType: m.mdnsType,
        instance: m.instance,
      });
    }

    for (var u = 0; u < upnpList.length; u++) {
      var d = upnpList[u];
      if (!d || !d.host) continue;
      var eu = ensure(d.host);
      addSource(eu, 'SSDP');
      if (!eu.name && (d.friendlyName || d.modelName)) eu.name = d.friendlyName || d.modelName;
      if (!eu.model && d.modelName) eu.model = [d.manufacturer, d.modelName].filter(Boolean).join(' ');
      if (!eu.adminUrl && d.presentationUrl) eu.adminUrl = d.presentationUrl;
      addProtocol(eu, 'upnp', {
        port: d.port || 80,
        location: d.location || '',
        controlPath: d.controlPath || '',
        serviceType: d.serviceType || '',
      });
    }

    for (var w = 0; w < wsdList.length; w++) {
      var wd = wsdList[w];
      if (!wd || !wd.host) continue;
      var ew = ensure(wd.host);
      addSource(ew, 'WS-Discovery');
      if (!ew.name) ew.name = 'WSD Printer ' + wd.host;
      addProtocol(ew, 'wsd', {
        port: wd.port || 3911,
        path: wd.path || '/',
        tls: !!wd.tls,
        xaddr: wd.xaddr || '',
        epr: wd.epr || '',
      });
    }

    for (var s = 0; s < snmpList.length; s++) {
      var sd = snmpList[s];
      if (!sd || !sd.host) continue;
      var es = ensure(sd.host);
      addSource(es, 'SNMP');
      if (!es.name && sd.name) es.name = sd.name;
      if (!es.model && sd.model) es.model = sd.model;
      if (sd.state && sd.state !== 'unknown') es.state = sd.state;
      addProtocol(es, 'snmp', { port: sd.port || 161 });
    }

    // Choose preferred primary protocol & port for each discovered printer
    var priority = ['ipp', 'ipps', 'wsd', 'raw9100', 'lpd', 'upnp', 'snmp'];
    var list = Object.keys(byHost).map(function (h) {
      var item = byHost[h];
      if (!item.name) item.name = item.model || ('Printer ' + h);
      var primary = 'ipp';
      for (var p = 0; p < priority.length; p++) {
        if (item.protocols.indexOf(priority[p]) >= 0) {
          primary = priority[p];
          break;
        }
      }
      var ep = item.endpoints[primary] || {};
      item.primaryProtocol = primary;
      item.port = ep.port || (primary === 'raw9100' ? 9100 : primary === 'lpd' ? 515 : primary === 'wsd' ? 3911 : 631);
      item.path = ep.path || '/ipp/print';
      item.queue = ep.queue || 'lp';
      return item;
    });

    list.sort(function (a, b) {
      return a.name.localeCompare(b.name);
    });
    return list;
  });
}

/**
 * Probe a single host across IPP, IPPS, Raw 9100/PJL, LPD 515, WSD-Print, and SNMP
 * to detect all available protocols and gather initial metadata.
 */
function probeHost(link, netClient, host, hint) {
  var h = hint || {};
  var hasTls = !!(link && typeof link.supports === 'function' && link.supports('tls'));
  var hasDatagram = !!(link && link.available && link.has('datagram'));
  var auth = (h.username || h.password) ? { username: h.username, password: h.password } : {};

  var ippPort = (h.protocol === 'ipp' && h.port) ? h.port : 631;
  var ippsPort = (h.protocol === 'ipps' && h.port) ? h.port : 631;
  var rawPort = (h.protocol === 'raw9100' && h.port) ? h.port : 9100;
  var lpdPort = (h.protocol === 'lpd' && h.port) ? h.port : 515;

  var tasks = {
    ipp: ipp
      .probePrinter(netClient, Object.assign({ host: host, port: ippPort, path: h.path, tls: false, timeout: 3500 }, auth))
      .catch(function (err) {
        if (err && (err.code === 'auth' || err.code === 'upgrade_tls')) return { _error: err };
        return null;
      }),
    ipps: hasTls
      ? ipp
          .probePrinter(netClient, Object.assign({ host: host, port: ippsPort, path: h.path, tls: true, timeout: 3500 }, auth))
          .catch(function (err) {
            if (err && err.code === 'auth') return { _error: err };
            return null;
          })
      : Promise.resolve(null),
    raw9100: raw9100
      .probe(netClient, { host: host, port: rawPort, timeout: 2500 })
      .catch(function () { return null; }),
    lpd: lpd
      .queryQueue(netClient, { host: host, port: lpdPort, queue: h.queue || 'lp', timeout: 2500 }, false)
      .catch(function () { return null; }),
    wsd: h.xaddr || h.protocol === 'wsd'
      ? wsd
          .getPrinterElements(netClient, {
            host: host,
            port: h.port || 3911,
            path: h.path || '/',
            xaddr: h.xaddr,
            epr: h.epr,
            timeout: 3500,
          })
          .catch(function () { return null; })
      : Promise.resolve(null),
    upnp: h.location
      ? upnpPrint
          .fetchDescription(netClient, h.location, host)
          .then(function (desc) {
            return upnpPrint.getPrinterAttributes(netClient, desc).catch(function () { return desc; });
          })
          .catch(function () { return null; })
      : Promise.resolve(null),
    snmp: hasDatagram
      ? snmp.queryPrinter(link, host, { community: h.community || 'public', timeout: 2000 }).catch(function () { return null; })
      : Promise.resolve(null),
  };

  var keys = Object.keys(tasks);
  return Promise.all(keys.map(function (k) { return tasks[k]; })).then(function (vals) {
    var out = {};
    for (var i = 0; i < keys.length; i++) out[keys[i]] = vals[i];
    return out;
  });
}

module.exports = {
  MDNS_TYPES: MDNS_TYPES,
  browseMdnsAll: browseMdnsAll,
  discoverAll: discoverAll,
  probeHost: probeHost,
};
