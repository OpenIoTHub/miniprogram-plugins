'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function extractMacFromInstance(instance) {
  var m = /\[([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})\]/.exec(String(instance || ''));
  return m ? m[1].toLowerCase() : '';
}

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var service = h.service || 'auto';
  var defaultPort = 80;

  if (mdnsType.indexOf('_docker._tcp') >= 0 || mdnsType.indexOf('_podman._tcp') >= 0) { service = 'docker'; defaultPort = 2375; }
  else if (mdnsType.indexOf('_prometheus-http._tcp') >= 0) { service = 'prometheus'; defaultPort = 9090; }
  else if (mdnsType.indexOf('_node-exporter._tcp') >= 0) { service = 'metrics'; defaultPort = 9100; }
  else if (mdnsType.indexOf('_consul._tcp') >= 0) { service = 'consul'; defaultPort = 8500; }
  else if (mdnsType.indexOf('_etcd-client._tcp') >= 0) { service = 'etcd'; defaultPort = 2379; }
  else if (mdnsType.indexOf('_rsync._tcp') >= 0) { service = 'rsync'; defaultPort = 873; }
  else if (mdnsType.indexOf('_afpovertcp._tcp') >= 0) { service = 'afp'; defaultPort = 548; }
  else if (mdnsType.indexOf('_ntp._udp') >= 0) { service = 'ntp'; defaultPort = 123; }
  else if (mdnsType.indexOf('_domain._udp') >= 0) { service = 'dns'; defaultPort = 53; }
  else if (mdnsType.indexOf('_https._tcp') >= 0) { service = 'https'; defaultPort = 443; }
  else if (mdnsType.indexOf('_workstation._tcp') >= 0 || mdnsType.indexOf('_device-info._tcp') >= 0) { service = 'workstation'; defaultPort = 9; }
  else if (String(txt.vendor || '').toLowerCase().indexOf('synology') >= 0) { service = 'synology'; defaultPort = 5000; }

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.service && h.service !== 'auto') service = h.service;
  else if (service === 'auto') {
    if (base.port === 2375 || base.port === 2376) service = 'docker';
    else if (base.port === 9090) service = 'prometheus';
    else if (base.port === 9100) service = 'metrics';
    else if (base.port === 8500) service = 'consul';
    else if (base.port === 2379) service = 'etcd';
    else if (base.port === 873) service = 'rsync';
    else if (base.port === 548) service = 'afp';
    else if (base.port === 123) service = 'ntp';
    else if (base.port === 53) service = 'dns';
    else if (base.port === 443 || base.port === 8443) service = 'https';
    else if (base.port === 5000 || base.port === 5001) service = 'synology';
    else service = 'https';
  }
  var mac = h.mac || txt.mac || extractMacFromInstance(base.instance);
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    service: service,
    mac: mac,
    instance: base.instance,
    canTls: base.canTls,
    name: h.name || base.name || service.toUpperCase()
  };
}

// ------------------------- RSYNCD (TCP 873) -------------------------

function listRsyncModules(link, target, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 873, { timeout: timeoutMs || 6000 });
    var reader = net.framing.lines();
    var greeted = false;
    var serverVer = '';
    var modules = [];
    var motd = [];
    var done = false;

    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('Rsyncd timed out')); }
    }, timeoutMs || 6000);

    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      resolve({ version: serverVer, modules: modules, motd: motd.join('\n') });
    }

    conn.on('data', function (chunk) {
      if (done) return;
      var lines = reader.push(chunk);
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i];
        if (!greeted) {
          if (l.indexOf('@RSYNCD:') === 0) {
            greeted = true;
            serverVer = l.slice(8).trim();
            conn.write(bytes.fromText('@RSYNCD: ' + serverVer.split(/\s+/)[0] + '\n#list\n'));
          } else {
            motd.push(l);
          }
          continue;
        }
        if (l.indexOf('@RSYNCD: EXIT') === 0 || l.indexOf('@ERROR') === 0) {
          return finish();
        }
        var tab = l.indexOf('\t');
        if (tab > 0) {
          modules.push({ name: l.slice(0, tab).trim(), comment: l.slice(tab + 1).trim() });
        } else if (l.trim()) {
          var sp = /^(\S+)\s+(.*)$/.exec(l.trim());
          if (sp) modules.push({ name: sp[1], comment: sp[2] });
          else modules.push({ name: l.trim(), comment: '' });
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        if (greeted) finish();
        else { done = true; clearTimeout(timer); reject((ev && ev.error) || new Error('Rsyncd socket closed')); }
      }
    });
  });
}

// ------------------------- AFP DSI DSIGetStatus (TCP 548) -------------------------

function readPascalString(u8, offset) {
  if (offset <= 0 || offset >= u8.length) return '';
  var len = u8[offset];
  return bytes.decodeText(u8.subarray(offset + 1, Math.min(u8.length, offset + 1 + len)));
}

function readPascalList(u8, offset) {
  if (offset <= 0 || offset >= u8.length) return [];
  var count = u8[offset];
  var pos = offset + 1;
  var out = [];
  for (var i = 0; i < count && pos < u8.length; i++) {
    var len = u8[pos++];
    out.push(bytes.decodeText(u8.subarray(pos, pos + len)));
    pos += len;
  }
  return out;
}

function probeAfpServer(link, target, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 548, { timeout: timeoutMs || 6000 });
    var dsiReq = new Uint8Array([0x00, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    var buf = new Uint8Array(0);
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('AFP DSI timed out')); }
    }, timeoutMs || 6000);

    conn.on('connect', function () { conn.write(dsiReq); });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      if (buf.length < 16) return;
      var payloadLen = bytes.getUint32(buf, 8, false);
      if (buf.length < 16 + payloadLen) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      var p = buf.subarray(16, 16 + payloadLen);
      if (p.length < 10) return resolve({ serverName: target.name || 'AFP Server', machineType: '', afpVersions: [], uams: [] });
      var machOff = bytes.getUint16(p, 0, false);
      var verOff = bytes.getUint16(p, 2, false);
      var uamOff = bytes.getUint16(p, 4, false);
      var serverName = readPascalString(p, 10);
      resolve({
        serverName: serverName || target.name || 'AFP Server',
        machineType: readPascalString(p, machOff),
        afpVersions: readPascalList(p, verOff),
        uams: readPascalList(p, uamOff)
      });
    });

    conn.on('close', function (ev) {
      if (!done) { done = true; clearTimeout(timer); reject((ev && ev.error) || new Error('AFP socket closed')); }
    });
  });
}

// ------------------------- NTP (SNTPv4 UDP 123) -------------------------

async function checkNtp(link, target, timeoutMs) {
  if (!link || !link.available || !link.has('datagram')) {
    throw new Error('UDP datagram channel required for NTP check');
  }
  var udp = await link.datagram();
  try {
    return await new Promise(function (resolve, reject) {
      var done = false;
      var sentAt = Date.now();
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error('NTP server did not respond')); }
      }, timeoutMs || 4000);

      udp.onMessage(function (pkt) {
        if (done) return;
        var u8 = new Uint8Array(pkt.data);
        if (u8.length < 48) return;
        done = true;
        clearTimeout(timer);
        var recvAt = Date.now();
        var stratum = u8[1];
        var refId = stratum <= 1
          ? bytes.decodeText(u8.subarray(12, 16)).replace(/\0/g, '')
          : (u8[12] + '.' + u8[13] + '.' + u8[14] + '.' + u8[15]);
        var txSec1900 = bytes.getUint32(u8, 40, false);
        var txFrac = bytes.getUint32(u8, 44, false);
        var unixMs = (txSec1900 - 2208988800) * 1000 + Math.round((txFrac / 4294967296) * 1000);
        var midLocal = Math.round((sentAt + recvAt) / 2);
        resolve({
          service: 'ntp',
          host: target.realHost || target.host,
          port: target.port || 123,
          stratum: stratum,
          referenceId: refId,
          serverTimeIso: new Date(unixMs).toISOString(),
          rttMs: recvAt - sentAt,
          offsetMs: unixMs - midLocal
        });
      });

      var req = new Uint8Array(48);
      req[0] = 0x23; // LI=0, VN=4, Mode=3 (Client)
      udp.send(target.realHost || target.host, target.port || 123, bytes.toArrayBuffer(req));
    });
  } finally {
    udp.close();
  }
}

// ------------------------- DNS (RFC 1035 UDP 53) -------------------------

function buildDnsQuery(domain, qtypeStr) {
  var qtypeMap = { A: 1, PTR: 12, TXT: 16, AAAA: 28 };
  var qtype = qtypeMap[qtypeStr || 'A'] || 1;
  var labels = String(domain || 'example.com').replace(/\.$/, '').split('.');
  var w = new bytes.Writer(false)
    .u16(0x4f49) // ID
    .u16(0x0100) // RD=1
    .u16(1).u16(0).u16(0).u16(0);
  labels.forEach(function (lbl) {
    var b = bytes.fromText(lbl);
    w.u8(b.length).write(b);
  });
  w.u8(0).u16(qtype).u16(1);
  return w.finish();
}

function readDnsName(u8, offset) {
  var parts = [];
  var pos = offset;
  var jumped = false;
  var nextAfter = offset;
  var safety = 0;
  while (pos < u8.length && safety++ < 40) {
    var len = u8[pos];
    if (len === 0) {
      if (!jumped) nextAfter = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      var ptr = ((len & 0x3f) << 8) | u8[pos + 1];
      if (!jumped) nextAfter = pos + 2;
      jumped = true;
      pos = ptr;
      continue;
    }
    parts.push(bytes.decodeText(u8.subarray(pos + 1, pos + 1 + len)));
    pos += 1 + len;
    if (!jumped) nextAfter = pos;
  }
  return { name: parts.join('.'), next: nextAfter };
}

function parseDnsResponse(u8) {
  if (u8.length < 12) throw new Error('Short DNS packet');
  var flags = bytes.getUint16(u8, 2, false);
  var rcode = flags & 0x0f;
  var qdCount = bytes.getUint16(u8, 4, false);
  var anCount = bytes.getUint16(u8, 6, false);
  var pos = 12;
  for (var q = 0; q < qdCount; q++) {
    pos = readDnsName(u8, pos).next + 4;
  }
  var answers = [];
  for (var a = 0; a < anCount && pos + 10 <= u8.length; a++) {
    var nm = readDnsName(u8, pos);
    pos = nm.next;
    var rtype = bytes.getUint16(u8, pos, false);
    var ttl = bytes.getUint32(u8, pos + 4, false);
    var rdLen = bytes.getUint16(u8, pos + 8, false);
    pos += 10;
    var rdata = u8.subarray(pos, pos + rdLen);
    var value = bytes.toHex(rdata);
    if (rtype === 1 && rdLen === 4) {
      value = rdata[0] + '.' + rdata[1] + '.' + rdata[2] + '.' + rdata[3];
    } else if (rtype === 28 && rdLen === 16) {
      var groups = [];
      for (var g = 0; g < 16; g += 2) groups.push(((rdata[g] << 8) | rdata[g + 1]).toString(16));
      value = groups.join(':');
    } else if (rtype === 16 && rdLen > 0) {
      var tlen = rdata[0];
      value = bytes.decodeText(rdata.subarray(1, 1 + tlen));
    } else if (rtype === 12 || rtype === 5) {
      value = readDnsName(u8, pos).name;
    }
    pos += rdLen;
    answers.push({ name: nm.name, type: rtype, ttl: ttl, value: value });
  }
  return { rcode: rcode, answers: answers };
}

async function dnsLookup(link, target, domain, qtype, timeoutMs) {
  if (!link || !link.available || !link.has('datagram')) {
    throw new Error('UDP datagram channel required for DNS lookup');
  }
  var queryBytes = buildDnsQuery(domain, qtype);
  var udp = await link.datagram();
  try {
    return await new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error('DNS query timed out')); }
      }, timeoutMs || 4000);

      udp.onMessage(function (pkt) {
        if (done) return;
        var u8 = new Uint8Array(pkt.data);
        if (u8.length < 12 || u8[0] !== 0x4f || u8[1] !== 0x49) return;
        done = true;
        clearTimeout(timer);
        var parsed = parseDnsResponse(u8);
        resolve({
          domain: domain,
          qtype: qtype || 'A',
          rcode: parsed.rcode,
          answers: parsed.answers
        });
      });

      udp.send(target.realHost || target.host, target.port || 53, bytes.toArrayBuffer(queryBytes));
    });
  } finally {
    udp.close();
  }
}

// ------------------------- WAKE-ON-LAN -------------------------

function buildWolPacket(macStr) {
  var clean = String(macStr || '').replace(/[^0-9a-fA-F]/g, '');
  if (clean.length !== 12) throw new Error('Invalid MAC address "' + macStr + '"');
  var macBytes = bytes.fromHex(clean);
  var pkt = new Uint8Array(102);
  for (var i = 0; i < 6; i++) pkt[i] = 0xff;
  for (var r = 0; r < 16; r++) {
    pkt.set(macBytes, 6 + r * 6);
  }
  return pkt;
}

async function wakeOnLan(link, target, macOverride) {
  var mac = macOverride || target.mac;
  var pkt = buildWolPacket(mac);
  if (!link || !link.available || !link.has('datagram')) {
    throw new Error('UDP datagram channel required for Wake-on-LAN');
  }
  var udp = await link.datagram();
  try {
    udp.send('255.255.255.255', 9, bytes.toArrayBuffer(pkt));
    return { mac: mac, bytesSent: pkt.length, ok: true };
  } finally {
    udp.close();
  }
}

// ------------------------- OPENMETRICS PARSER -------------------------

function parseOpenMetrics(text) {
  var lines = String(text || '').split(/\r?\n/);
  var sampleCount = 0;
  var highlights = {};
  var wanted = [
    'node_load1',
    'node_load5',
    'node_memory_MemTotal_bytes',
    'node_memory_MemAvailable_bytes',
    'process_resident_memory_bytes',
    'up'
  ];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].trim();
    if (!l || l.charAt(0) === '#') continue;
    sampleCount++;
    for (var w = 0; w < wanted.length; w++) {
      var name = wanted[w];
      if (l.indexOf(name) === 0 && (l.charAt(name.length) === ' ' || l.charAt(name.length) === '{')) {
        var sp = l.lastIndexOf(' ');
        if (sp > 0 && highlights[name] === undefined) {
          highlights[name] = Number(l.slice(sp + 1));
        }
      }
    }
  }
  return { sampleCount: sampleCount, highlights: highlights };
}

// ------------------------- UNIFIED STATUS & ACTIONS -------------------------

async function getStatus(link, client, target) {
  var s = target.service;
  if (s === 'docker') {
    var ver = await client.json({ host: target.host, port: target.port, path: '/version' });
    var list = await client.json({ host: target.host, port: target.port, path: '/containers/json?all=1' });
    return {
      service: 'docker',
      host: target.realHost || target.host,
      port: target.port,
      version: (ver && ver.Version) || '',
      containers: (list || []).map(function (c) {
        return {
          id: String(c.Id || '').slice(0, 12),
          name: (c.Names && c.Names[0] ? c.Names[0].replace(/^\//, '') : c.Id),
          image: c.Image,
          state: c.State,
          status: c.Status
        };
      })
    };
  }

  if (s === 'prometheus') {
    var bi = await client.json({ host: target.host, port: target.port, path: '/api/v1/status/buildinfo' }).catch(function () { return {}; });
    var tg = await client.json({ host: target.host, port: target.port, path: '/api/v1/targets' }).catch(function () { return {}; });
    var active = (tg && tg.data && tg.data.activeTargets) || [];
    return {
      service: 'prometheus',
      host: target.realHost || target.host,
      port: target.port,
      version: (bi && bi.data && bi.data.version) || 'Prometheus',
      activeTargets: active.length,
      upTargets: active.filter(function (t) { return t.health === 'up'; }).length
    };
  }

  if (s === 'metrics') {
    var mRes = await client.request({ host: target.host, port: target.port, path: '/metrics' });
    var parsed = parseOpenMetrics(mRes.text());
    return {
      service: 'metrics',
      host: target.realHost || target.host,
      port: target.port,
      sampleCount: parsed.sampleCount,
      highlights: parsed.highlights
    };
  }

  if (s === 'consul') {
    var svcs = await client.json({ host: target.host, port: target.port, path: '/v1/catalog/services' });
    return {
      service: 'consul',
      host: target.realHost || target.host,
      port: target.port,
      services: Object.keys(svcs || {})
    };
  }

  if (s === 'etcd') {
    var ev = await client.json({ host: target.host, port: target.port, path: '/version' });
    return {
      service: 'etcd',
      host: target.realHost || target.host,
      port: target.port,
      version: (ev && ev.etcdserver) || 'etcd',
      clusterVersion: (ev && ev.etcdcluster) || ''
    };
  }

  if (s === 'rsync') {
    var rs = await listRsyncModules(link, target);
    return Object.assign({ service: 'rsync', host: target.realHost || target.host, port: target.port }, rs);
  }

  if (s === 'afp') {
    var afp = await probeAfpServer(link, target);
    return Object.assign({ service: 'afp', host: target.realHost || target.host, port: target.port }, afp);
  }

  if (s === 'ntp') return checkNtp(link, target);
  if (s === 'dns') {
    var dl = await dnsLookup(link, target, 'localhost', 'A');
    return Object.assign({ service: 'dns', host: target.realHost || target.host, port: target.port }, dl);
  }

  if (s === 'synology') {
    var sy = await client.json({
      host: target.host,
      port: target.port,
      path: '/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=SYNO.API.Auth,SYNO.DSM.Info'
    });
    return {
      service: 'synology',
      host: target.realHost || target.host,
      port: target.port,
      apis: Object.keys((sy && sy.data) || {})
    };
  }

  if (s === 'workstation') {
    return {
      service: 'workstation',
      host: target.realHost || target.host,
      port: target.port,
      instance: target.instance,
      mac: target.mac || ''
    };
  }

  // HTTPS / System Bridge / generic secure web
  var tlsOpt = (target.port === 443 || target.port === 8443 || s === 'https') && target.canTls ? 'insecure' : undefined;
  var hRes = await client.request({ host: target.host, port: target.port, tls: tlsOpt, path: '/' });
  var html = hRes.text();
  var tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return {
    service: 'https',
    host: target.realHost || target.host,
    port: target.port,
    httpStatus: hRes.status,
    server: hRes.headers['server'] || '',
    title: tm ? tm[1].replace(/\s+/g, ' ').trim() : ''
  };
}

async function dockerAction(client, target, container, action) {
  var res = await client.request({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/containers/' + encodeURIComponent(container) + '/' + action
  });
  if (!res.ok && res.status !== 204 && res.status !== 304) {
    throw new Error('Docker ' + action + ' HTTP ' + res.status);
  }
  return { container: container, action: action, status: res.status, ok: true };
}

async function prometheusQuery(client, target, expr) {
  var res = await client.json({
    host: target.host,
    port: target.port,
    path: '/api/v1/query',
    query: { query: expr }
  });
  return {
    query: expr,
    resultType: (res && res.data && res.data.resultType) || '',
    result: (res && res.data && res.data.result) || []
  };
}

module.exports = {
  extractMacFromInstance: extractMacFromInstance,
  inferTarget: inferTarget,
  listRsyncModules: listRsyncModules,
  probeAfpServer: probeAfpServer,
  checkNtp: checkNtp,
  buildDnsQuery: buildDnsQuery,
  parseDnsResponse: parseDnsResponse,
  dnsLookup: dnsLookup,
  buildWolPacket: buildWolPacket,
  wakeOnLan: wakeOnLan,
  parseOpenMetrics: parseOpenMetrics,
  getStatus: getStatus,
  dockerAction: dockerAction,
  prometheusQuery: prometheusQuery
};
