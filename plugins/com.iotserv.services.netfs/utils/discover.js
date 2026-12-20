// Multi-protocol remote & LAN network filesystem discovery over sdk/link.js:
// 1. mDNS / DNS-SD (_smb._tcp, _webdav._tcp, _webdavs._tcp, _ftp._tcp, _sftp-ssh._tcp, _nfs._tcp, _adisk._tcp)
// 2. WS-Discovery (239.255.255.250:3702, wsdp:Device / pub:Computer — Windows/Samba wsdd/NAS)
// 3. NetBIOS Name Service (NBNS, 255.255.255.255:137 wildcard node status — SMB/CIFS file servers)
// 4. ONC-RPC Portmapper v2 broadcast (255.255.255.255:111 PMAPPROC_DUMP — NFSv3/MOUNTd servers)

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var nfs = require('./nfs.js');
var streamUtil = require('./stream.js');

var MDNS_TYPES = [
  { type: '_smb._tcp', protocol: 'smb', defaultPort: 445 },
  { type: '_adisk._tcp', protocol: 'smb', defaultPort: 445 },
  { type: '_webdav._tcp', protocol: 'webdav', defaultPort: 80 },
  { type: '_webdavs._tcp', protocol: 'webdavs', defaultPort: 443 },
  { type: '_ftp._tcp', protocol: 'ftp', defaultPort: 21 },
  { type: '_sftp-ssh._tcp', protocol: 'sftp', defaultPort: 22 },
  { type: '_nfs._tcp', protocol: 'nfs', defaultPort: 2049 },
];

var WSD_MULTICAST = '239.255.255.250';
var WSD_PORT = 3702;

var WSD_PROBE_XML =
  '<Envelope xmlns="http://www.w3.org/2003/05/soap-envelope" ' +
  'xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
  'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
  'xmlns:wsdp="http://schemas.xmlsoap.org/ws/2006/02/devprof">' +
  '<Header>' +
  '<a:MessageID>urn:uuid:oih-netfs-probe-1</a:MessageID>' +
  '<a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>' +
  '<a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action>' +
  '</Header>' +
  '<Body><d:Probe><d:Types>wsdp:Device</d:Types></d:Probe></Body>' +
  '</Envelope>';

// NetBIOS Name Service (RFC 1002) Node Status Request for wildcard "*" (CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA)
var NBNS_PROBE_BYTES = new Uint8Array([
  0x4f, 0x49, // Transaction ID ("OI")
  0x00, 0x00, // Flags (query)
  0x00, 0x01, // Questions: 1
  0x00, 0x00, // Answer RRs
  0x00, 0x00, // Authority RRs
  0x00, 0x00, // Additional RRs
  0x20,       // Name length = 32
  0x43, 0x4b, // '*' (0x2a -> 'C','K')
  0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
  0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
  0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
  0x00,       // Root label
  0x00, 0x21, // Type: NBSTAT (33)
  0x00, 0x01, // Class: IN (1)
]);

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

function parseAdiskShares(txt) {
  var shares = [];
  var keys = Object.keys(txt || {});
  for (var i = 0; i < keys.length; i++) {
    if (/^dk\d+$/.test(keys[i])) {
      var val = txt[keys[i]];
      var m = /adVN=([^,]+)/.exec(val);
      if (m && m[1]) shares.push(m[1]);
    }
  }
  return shares;
}

function browseMdnsType(link, type, timeoutMs) {
  if (!link || !link.available) return Promise.resolve([]);
  if (typeof link.has === 'function' && !link.has('mdns')) return Promise.resolve([]);
  if (typeof link.mdns === 'function') {
    return link.mdns(type, { timeout: timeoutMs }).catch(function () {
      return [];
    });
  }
  if (link.mdns && typeof link.mdns.browse === 'function') {
    return link.mdns.browse(type, timeoutMs).catch(function () {
      return [];
    });
  }
  return Promise.resolve([]);
}

function browseMdnsAll(link, timeoutMs) {
  var timeout = timeoutMs || 2200;
  return Promise.all(
    MDNS_TYPES.map(function (entry) {
      return browseMdnsType(link, entry.type, timeout).then(function (services) {
        var out = [];
        for (var i = 0; i < services.length; i++) {
          var s = services[i];
          var ip = (s.addripv4 && s.addripv4[0]) || (s.addripv6 && s.addripv6[0]) || '';
          if (!ip) continue;
          var txt = parseTxtList(s.text);
          var shares = entry.type === '_adisk._tcp' ? parseAdiskShares(txt) : [];
          out.push({
            host: ip,
            port: s.port || entry.defaultPort,
            protocol: entry.protocol,
            mdnsType: entry.type,
            instance: s.name || '',
            hostname: s.hostname || '',
            name: s.name || s.hostname || ip,
            path: txt.path || txt.p || '',
            username: txt.u || '',
            shares: shares,
            txt: txt,
          });
        }
        return out;
      });
    })
  ).then(function (lists) {
    var flat = [];
    for (var i = 0; i < lists.length; i++) flat = flat.concat(lists[i]);
    return flat;
  });
}

function parseNbnsResponse(data) {
  var buf = bytes.of(data);
  if (buf.length < 57) return null;
  // Find NBSTAT answer: skip 12-byte header, skip name, type(2), class(2), ttl(4), rdlen(2)
  var pos = 12;
  while (pos < buf.length && buf[pos] !== 0) {
    if ((buf[pos] & 0xc0) === 0xc0) {
      pos += 2;
      break;
    }
    pos += 1 + buf[pos];
  }
  if (pos < buf.length && buf[pos] === 0) pos++;
  // Check type == 0x0021 (NBSTAT)
  if (pos + 11 > buf.length) return null;
  var rtype = (buf[pos] << 8) | buf[pos + 1];
  if (rtype !== 0x0021) return null;
  pos += 10; // skip type(2), class(2), ttl(4), rdlen(2)
  var numNames = buf[pos++];
  var computerName = '';
  var workgroup = '';
  var hasFileServer = false;

  for (var i = 0; i < numNames && pos + 18 <= buf.length; i++) {
    var rawName = bytes.decodeText(buf.subarray(pos, pos + 15)).trim();
    var suffix = buf[pos + 15];
    var flags = (buf[pos + 16] << 8) | buf[pos + 17];
    var isGroup = (flags & 0x8000) !== 0;
    pos += 18;
    if (!rawName || rawName.indexOf('__MSBROWSE__') >= 0) continue;
    if (!isGroup && suffix === 0x20) {
      hasFileServer = true;
      if (!computerName) computerName = rawName;
    } else if (!isGroup && suffix === 0x00) {
      if (!computerName) computerName = rawName;
    } else if (isGroup && suffix === 0x00) {
      if (!workgroup) workgroup = rawName;
    }
  }

  var mac = '';
  if (pos + 6 <= buf.length) {
    var parts = [];
    for (var m = 0; m < 6; m++) {
      parts.push(buf[pos + m].toString(16).padStart(2, '0'));
    }
    var joined = parts.join(':');
    if (joined !== '00:00:00:00:00:00') mac = joined;
  }

  if (!computerName && !hasFileServer) return null;
  return {
    name: computerName,
    workgroup: workgroup,
    hasFileServer: hasFileServer,
    mac: mac,
  };
}

function discoverNbns(link, timeoutMs) {
  if (!link || !link.available || (typeof link.has === 'function' && !link.has('datagram'))) {
    return Promise.resolve([]);
  }
  return link
    .datagram()
    .then(function (ch) {
      var found = {};
      return new Promise(function (resolve) {
        ch.onMessage(function (pkt) {
          if (!pkt || !pkt.host || !pkt.data) return;
          var parsed = parseNbnsResponse(pkt.data);
          if (!parsed) return;
          found[pkt.host] = Object.assign({ host: pkt.host, port: 445 }, parsed);
        });
        try {
          ch.send('255.255.255.255', 137, NBNS_PROBE_BYTES);
        } catch (_) {}
        setTimeout(function () {
          try {
            ch.close();
          } catch (_) {}
          resolve(
            Object.keys(found).map(function (h) {
              return found[h];
            })
          );
        }, timeoutMs || 1800);
      });
    })
    .catch(function () {
      return [];
    });
}

function parseWsdReply(xmlText, host) {
  var text = String(xmlText || '');
  if (text.indexOf('ProbeMatch') < 0) return null;
  // Ignore pure printers
  var typesM = /<(?:[A-Za-z0-9_-]+:)?Types>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?Types>/i.exec(text);
  var types = typesM ? typesM[1] : '';
  if (/PrintDeviceType/i.test(types) && !/Computer/i.test(types)) return null;
  var xaddrM = /<(?:[A-Za-z0-9_-]+:)?XAddrs>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?XAddrs>/i.exec(text);
  var xaddr = xaddrM ? xaddrM[1].trim().split(/\s+/)[0] : '';
  var hostMatch = /([A-Za-z0-9_.-]+)\s*$/.exec(types);
  return {
    host: host,
    port: 445,
    xaddr: xaddr,
    types: types,
    name: /Computer/i.test(types) ? 'Windows/SMB ' + host : (hostMatch ? host : ''),
  };
}

function discoverWsd(link, timeoutMs) {
  if (!link || !link.available || (typeof link.has === 'function' && !link.has('datagram'))) {
    return Promise.resolve([]);
  }
  return link
    .datagram()
    .then(function (ch) {
      var found = {};
      return new Promise(function (resolve) {
        ch.onMessage(function (pkt) {
          if (!pkt || !pkt.host || !pkt.data) return;
          var parsed = parseWsdReply(bytes.decodeText(bytes.of(pkt.data)), pkt.host);
          if (parsed) found[pkt.host] = parsed;
        });
        try {
          ch.send(WSD_MULTICAST, WSD_PORT, bytes.fromText(WSD_PROBE_XML));
        } catch (_) {}
        setTimeout(function () {
          try {
            ch.close();
          } catch (_) {}
          resolve(
            Object.keys(found).map(function (h) {
              return found[h];
            })
          );
        }, timeoutMs || 2000);
      });
    })
    .catch(function () {
      return [];
    });
}

function discoverNfsRpc(link, timeoutMs) {
  if (!link || !link.available || (typeof link.has === 'function' && !link.has('datagram'))) {
    return Promise.resolve([]);
  }
  return link
    .datagram()
    .then(function (ch) {
      var found = {};
      return new Promise(function (resolve) {
        ch.onMessage(function (pkt) {
          if (!pkt || !pkt.host || !pkt.data) return;
          try {
            var rep = nfs.parseRpcReply(bytes.of(pkt.data));
            var list = nfs.parsePmapDump(rep.reader);
            var nfsPort = 0;
            var mountPort = 0;
            for (var i = 0; i < list.length; i++) {
              if (list[i].prog === nfs.PROG_NFS && list[i].prot === 6 && list[i].vers >= 3) {
                nfsPort = list[i].port;
              }
              if (list[i].prog === nfs.PROG_MOUNT && list[i].prot === 6 && list[i].vers >= 3) {
                mountPort = list[i].port;
              }
            }
            if (nfsPort > 0) {
              found[pkt.host] = {
                host: pkt.host,
                port: nfsPort,
                mountPort: mountPort || 0,
              };
            }
          } catch (_) {}
        });
        try {
          ch.send('255.255.255.255', 111, nfs.buildPmapDumpPacket(0x4f494801));
        } catch (_) {}
        setTimeout(function () {
          try {
            ch.close();
          } catch (_) {}
          resolve(
            Object.keys(found).map(function (h) {
              return found[h];
            })
          );
        }, timeoutMs || 1800);
      });
    })
    .catch(function () {
      return [];
    });
}

function addProtocol(entry, proto, meta) {
  if (entry.protocols.indexOf(proto) < 0) entry.protocols.push(proto);
  entry.endpoints[proto] = Object.assign(entry.endpoints[proto] || {}, meta);
}

/**
 * Run all open network filesystem discovery protocols in parallel and merge by host IP.
 */
function discoverAll(link, opts) {
  var o = opts || {};
  var timeout = o.timeout || 2400;
  var tasks = [
    browseMdnsAll(link, timeout),
    discoverWsd(link, Math.min(timeout, 2200)),
    discoverNbns(link, Math.min(timeout, 2000)),
    discoverNfsRpc(link, Math.min(timeout, 2000)),
  ];

  return Promise.all(tasks).then(function (results) {
    var mdnsList = results[0] || [];
    var wsdList = results[1] || [];
    var nbnsList = results[2] || [];
    var rpcList = results[3] || [];

    var byHost = {};
    function ensure(host) {
      if (!byHost[host]) {
        byHost[host] = {
          host: host,
          name: '',
          workgroup: '',
          mac: '',
          protocols: [],
          endpoints: {},
          sources: [],
          shares: [],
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
      if (m.shares && m.shares.length) {
        for (var sh = 0; sh < m.shares.length; sh++) {
          if (e.shares.indexOf(m.shares[sh]) < 0) e.shares.push(m.shares[sh]);
        }
      }
      addProtocol(e, m.protocol, {
        port: m.port,
        path: m.path || undefined,
        username: m.username || undefined,
        tls: m.protocol === 'webdavs' || m.protocol === 'ftps',
        mdnsType: m.mdnsType,
        instance: m.instance,
      });
    }

    for (var n = 0; n < nbnsList.length; n++) {
      var nb = nbnsList[n];
      var en = ensure(nb.host);
      addSource(en, 'NetBIOS');
      if (!en.name && nb.name) en.name = nb.name;
      if (nb.workgroup) en.workgroup = nb.workgroup;
      if (nb.mac) en.mac = nb.mac;
      addProtocol(en, 'smb', { port: 445 });
    }

    for (var w = 0; w < wsdList.length; w++) {
      var wd = wsdList[w];
      var ew = ensure(wd.host);
      addSource(ew, 'WS-Discovery');
      if (!ew.name && wd.name) ew.name = wd.name;
      addProtocol(ew, 'smb', { port: 445, xaddr: wd.xaddr });
    }

    for (var r = 0; r < rpcList.length; r++) {
      var rc = rpcList[r];
      var er = ensure(rc.host);
      addSource(er, 'ONC-RPC');
      addProtocol(er, 'nfs', { port: rc.port || 2049, mountPort: rc.mountPort || 0 });
    }

    var priority = ['smb', 'webdavs', 'webdav', 'sftp', 'nfs', 'ftp', 'ftps', 's3'];
    var defaultPorts = {
      smb: 445,
      webdav: 80,
      webdavs: 443,
      ftp: 21,
      ftps: 990,
      sftp: 22,
      nfs: 2049,
      s3: 9000,
    };

    var list = Object.keys(byHost).map(function (h) {
      var item = byHost[h];
      if (!item.name) item.name = 'File Server ' + h;
      var primary = 'smb';
      for (var p = 0; p < priority.length; p++) {
        if (item.protocols.indexOf(priority[p]) >= 0) {
          primary = priority[p];
          break;
        }
      }
      var ep = item.endpoints[primary] || {};
      item.primaryProtocol = primary;
      item.port = ep.port || defaultPorts[primary] || 445;
      item.path = ep.path || '/';
      item.sourcesText = item.sources.join(' · ');
      return item;
    });

    list.sort(function (a, b) {
      return a.name.localeCompare(b.name);
    });
    return list;
  });
}

function tcpProbe(netClient, host, port, timeoutMs) {
  return streamUtil.TcpStream.connect(netClient, host, port, { timeout: timeoutMs || 1800 })
    .then(function (s) {
      s.close();
      return true;
    })
    .catch(function () {
      return false;
    });
}

/**
 * Probe a single host across standard open network filesystem ports.
 */
function probeHost(netClient, host, hint) {
  var h = hint || {};
  var targets = [
    { protocol: 'smb', port: (h.protocol === 'smb' && h.port) || 445 },
    { protocol: 'webdav', port: (h.protocol === 'webdav' && h.port) || 5005 },
    { protocol: 'webdavs', port: (h.protocol === 'webdavs' && h.port) || 5006 },
    { protocol: 'sftp', port: (h.protocol === 'sftp' && h.port) || 22 },
    { protocol: 'ftp', port: (h.protocol === 'ftp' && h.port) || 21 },
    { protocol: 'ftps', port: (h.protocol === 'ftps' && h.port) || 990 },
    { protocol: 'nfs', port: (h.protocol === 'nfs' && h.port) || 2049 },
    { protocol: 's3', port: (h.protocol === 's3' && h.port) || 9000 },
  ];
  return Promise.all(
    targets.map(function (t) {
      return tcpProbe(netClient, host, t.port, 1600).then(function (open) {
        return open ? t : null;
      });
    })
  ).then(function (results) {
    return results.filter(Boolean);
  });
}

module.exports = {
  MDNS_TYPES: MDNS_TYPES,
  WSD_PROBE_XML: WSD_PROBE_XML,
  NBNS_PROBE_BYTES: NBNS_PROBE_BYTES,
  parseNbnsResponse: parseNbnsResponse,
  parseWsdReply: parseWsdReply,
  browseMdnsAll: browseMdnsAll,
  discoverNbns: discoverNbns,
  discoverWsd: discoverWsd,
  discoverNfsRpc: discoverNfsRpc,
  discoverAll: discoverAll,
  probeHost: probeHost,
};
