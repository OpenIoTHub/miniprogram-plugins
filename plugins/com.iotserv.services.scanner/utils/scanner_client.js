'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

var MDNS_TYPES = ['_uscan._tcp', '_uscans._tcp', '_scanner._tcp', '_sane-port._tcp'];

function xmlTag(xml, localName) {
  var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + localName + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?' + localName + '>', 'i');
  var m = re.exec(xml || '');
  return m ? m[1].trim() : '';
}

function xmlTags(xml, localName) {
  var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + localName + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?' + localName + '>', 'gi');
  var out = [];
  var m;
  while ((m = re.exec(xml || '')) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

function normalizeRoot(rs) {
  var p = String(rs || '/eSCL').trim();
  if (!p) return '/eSCL';
  if (p.charAt(0) !== '/') p = '/' + p;
  if (p.length > 1 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1);
  return p;
}

function extractPathFromLocation(loc, defaultRoot) {
  var s = String(loc || '').trim();
  if (!s) return '';
  var schemeIdx = s.indexOf('://');
  if (schemeIdx >= 0) {
    var slash = s.indexOf('/', schemeIdx + 3);
    return slash >= 0 ? s.slice(slash) : defaultRoot;
  }
  return s.charAt(0) === '/' ? s : '/' + s;
}

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var isSane = mdnsType.indexOf('_sane-port._tcp') >= 0 || Number(h.port) === 6566;
  var isTls = mdnsType.indexOf('_uscans._tcp') >= 0 || Number(h.port) === 443 || h.tls === true;
  var defaultPort = isSane ? 6566 : (isTls ? 443 : 80);
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  return {
    host: base.host,
    port: base.port,
    realHost: base.realHost,
    realPort: base.realPort,
    protocol: h.protocol || (isSane ? 'sane' : (isTls ? 'escls' : 'escl')),
    tls: isTls && base.canTls ? 'insecure' : false,
    root: normalizeRoot(h.root || txt.rs || '/eSCL'),
    name: h.name || txt.ty || base.name || 'Scanner'
  };
}

function parseCapabilitiesXml(xml) {
  var makeAndModel = xmlTag(xml, 'MakeAndModel') || 'eSCL Scanner';
  var serialNumber = xmlTag(xml, 'SerialNumber');
  var uuid = xmlTag(xml, 'UUID');
  var adminUri = xmlTag(xml, 'AdminURI');
  var platenXml = xmlTag(xml, 'Platen');
  var adfXml = xmlTag(xml, 'Adf');
  var resList = xmlTags(xml, 'XResolution').map(function (v) { return Number(v); }).filter(function (n) { return n > 0; });
  var uniqueRes = [];
  for (var i = 0; i < resList.length; i++) {
    if (uniqueRes.indexOf(resList[i]) < 0) uniqueRes.push(resList[i]);
  }
  uniqueRes.sort(function (a, b) { return a - b; });
  var colors = [];
  xmlTags(xml, 'ColorMode').forEach(function (c) {
    if (c && colors.indexOf(c) < 0) colors.push(c);
  });
  var formats = [];
  xmlTags(xml, 'DocumentFormat').concat(xmlTags(xml, 'DocumentFormatExt')).forEach(function (f) {
    if (f && formats.indexOf(f) < 0) formats.push(f);
  });
  return {
    makeAndModel: makeAndModel,
    serialNumber: serialNumber,
    uuid: uuid,
    adminUri: adminUri,
    hasPlaten: !!platenXml || !adfXml,
    hasAdf: !!adfXml,
    duplex: !!xmlTag(adfXml, 'AdfDuplexInputCaps'),
    maxWidth: Number(xmlTag(xml, 'MaxWidth')) || 2550,
    maxHeight: Number(xmlTag(xml, 'MaxHeight')) || 3508,
    resolutions: uniqueRes.length > 0 ? uniqueRes : [150, 300, 600],
    colorModes: colors.length > 0 ? colors : ['RGB24', 'Grayscale8'],
    formats: formats.length > 0 ? formats : ['image/jpeg', 'application/pdf']
  };
}

function parseStatusXml(xml) {
  var state = xmlTag(xml, 'State') || 'Idle';
  var adfState = xmlTag(xml, 'AdfState') || '';
  var jobs = xmlTags(xml, 'JobInfo').map(function (j) {
    return {
      uri: xmlTag(j, 'JobUri'),
      uuid: xmlTag(j, 'JobUuid'),
      state: xmlTag(j, 'JobState') || 'Unknown'
    };
  });
  return { state: state, adfState: adfState, jobs: jobs };
}

function buildScanSettingsXml(opts) {
  var o = opts || {};
  var source = o.source === 'Feeder' ? 'Feeder' : 'Platen';
  var dpi = Number(o.dpi) || 300;
  var colorMode = o.colorMode || 'RGB24';
  var format = o.format || 'image/jpeg';
  var width = Number(o.width) || 2480;
  var height = Number(o.height) || 3508;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<scan:ScanSettings xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm" xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03">' +
    '<pwg:Version>2.0</pwg:Version>' +
    '<pwg:ScanRegions><pwg:ScanRegion>' +
    '<pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>' +
    '<pwg:XOffset>0</pwg:XOffset><pwg:YOffset>0</pwg:YOffset>' +
    '<pwg:Width>' + width + '</pwg:Width><pwg:Height>' + height + '</pwg:Height>' +
    '</pwg:ScanRegion></pwg:ScanRegions>' +
    '<pwg:InputSource>' + source + '</pwg:InputSource>' +
    '<scan:ColorMode>' + colorMode + '</scan:ColorMode>' +
    '<scan:XResolution>' + dpi + '</scan:XResolution>' +
    '<scan:YResolution>' + dpi + '</scan:YResolution>' +
    '<pwg:DocumentFormat>' + format + '</pwg:DocumentFormat>' +
    '<scan:DocumentFormatExt>' + format + '</scan:DocumentFormatExt>' +
    '</scan:ScanSettings>'
  );
}

function readSaneString(reader) {
  if (reader.remaining() < 4) return '';
  var len = reader.u32();
  if (len === 0) return '';
  if (len > reader.remaining()) len = reader.remaining();
  var raw = reader.read(len);
  var end = raw.length;
  while (end > 0 && raw[end - 1] === 0) end--;
  return bytes.decodeText(raw.subarray(0, end));
}

function listSaneDevices(link, target, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 6566, { timeout: timeoutMs || 6000 });
    var buf = new Uint8Array(0);
    var stage = 0;
    var versionCode = 0;
    var timer = setTimeout(function () {
      conn.close();
      reject(new Error('SANE daemon connection timed out'));
    }, timeoutMs || 6000);

    function fail(err) {
      clearTimeout(timer);
      conn.close();
      reject(err);
    }

    conn.on('connect', function () {
      var userBytes = bytes.fromText('oih\0');
      var w = new bytes.Writer(false)
        .u32(0) // SANE_NET_INIT
        .u32(0x01000003) // SANE v1.0.3
        .u32(userBytes.length)
        .write(userBytes);
      conn.write(w.finish());
    });

    conn.on('data', function (chunk) {
      buf = bytes.concat(buf, chunk);
      if (stage === 0 && buf.length >= 8) {
        var r0 = new bytes.Reader(buf, false);
        var initStatus = r0.u32();
        versionCode = r0.u32();
        buf = r0.rest();
        if (initStatus !== 0) {
          return fail(new Error('SANE_NET_INIT rejected with status ' + initStatus));
        }
        stage = 1;
        conn.write(new bytes.Writer(false).u32(1).finish()); // SANE_NET_GET_DEVICES
      }
      if (stage === 1 && buf.length >= 8) {
        try {
          var r = new bytes.Reader(buf, false);
          var status = r.u32();
          if (status !== 0) return fail(new Error('SANE_NET_GET_DEVICES status ' + status));
          var devices = [];
          while (r.remaining() >= 4) {
            var isNull = r.u32();
            if (isNull !== 0) {
              stage = 2;
              clearTimeout(timer);
              try {
                conn.write(new bytes.Writer(false).u32(10).finish()); // SANE_NET_EXIT
              } catch (e) {}
              conn.close();
              var major = (versionCode >>> 24) & 0xff;
              var minor = (versionCode >>> 16) & 0xff;
              var build = versionCode & 0xffff;
              return resolve({
                protocol: 'sane',
                version: major + '.' + minor + '.' + build,
                devices: devices
              });
            }
            if (r.remaining() < 16) return; // wait for more bytes
            var name = readSaneString(r);
            var vendor = readSaneString(r);
            var model = readSaneString(r);
            var type = readSaneString(r);
            devices.push({ name: name, vendor: vendor, model: model, type: type });
          }
        } catch (e) {
          // Wait for remaining packet chunks if short
        }
      }
    });

    conn.on('close', function (ev) {
      if (stage < 2) {
        clearTimeout(timer);
        reject((ev && ev.error) || new Error('SANE connection closed before device list completed'));
      }
    });
  }).then(function (res) {
    return res;
  });
}

async function getStatus(link, client, target) {
  if (target.protocol === 'sane' || Number(target.port) === 6566) {
    var sane = await listSaneDevices(link, target);
    var first = sane.devices[0];
    return {
      protocol: 'sane',
      host: target.realHost || target.host,
      port: target.port,
      name: first ? (first.vendor + ' ' + first.model).trim() : (target.name || 'SANE Daemon'),
      makeAndModel: first ? (first.vendor + ' ' + first.model).trim() : ('saned ' + sane.version),
      state: 'Idle',
      adfState: '',
      saneVersion: sane.version,
      saneDevices: sane.devices,
      jobs: [],
      capabilities: null
    };
  }

  var reqOpts = { host: target.host, port: target.port, tls: target.tls || undefined };
  var capRes = await client.request(Object.assign({}, reqOpts, {
    method: 'GET',
    path: target.root + '/ScannerCapabilities'
  }));
  if (!capRes.ok && target.root !== '/eSCL') {
    target.root = '/eSCL';
    capRes = await client.request(Object.assign({}, reqOpts, {
      method: 'GET',
      path: '/eSCL/ScannerCapabilities'
    }));
  }
  if (!capRes.ok) {
    throw new Error('ScannerCapabilities HTTP ' + capRes.status);
  }
  var caps = parseCapabilitiesXml(capRes.text());

  var statusRes = await client.request(Object.assign({}, reqOpts, {
    method: 'GET',
    path: target.root + '/ScannerStatus'
  }));
  var status = statusRes.ok ? parseStatusXml(statusRes.text()) : { state: 'Idle', adfState: '', jobs: [] };

  return {
    protocol: target.tls ? 'escls' : 'escl',
    host: target.realHost || target.host,
    port: target.port,
    root: target.root,
    name: caps.makeAndModel || target.name,
    makeAndModel: caps.makeAndModel,
    serialNumber: caps.serialNumber,
    uuid: caps.uuid,
    adminUri: caps.adminUri,
    state: status.state,
    adfState: status.adfState,
    jobs: status.jobs,
    capabilities: caps,
    saneDevices: []
  };
}

async function startScan(client, target, options) {
  var xml = buildScanSettingsXml(options);
  var createRes = await client.request({
    host: target.host,
    port: target.port,
    tls: target.tls || undefined,
    method: 'POST',
    path: target.root + '/ScanJobs',
    headers: { 'Content-Type': 'text/xml; charset=utf-8' },
    body: xml,
    timeout: 15000
  });
  if (createRes.status !== 201 && !createRes.ok) {
    throw new Error('ScanJobs rejected with HTTP ' + createRes.status);
  }
  var location = createRes.headers['location'] || '';
  var jobPath = extractPathFromLocation(location, target.root + '/ScanJobs/1');
  if (!jobPath) throw new Error('Scanner did not return a job Location header');

  var docRes = await client.request({
    host: target.host,
    port: target.port,
    tls: target.tls || undefined,
    method: 'GET',
    path: jobPath + '/NextDocument',
    timeout: 25000
  });
  if (!docRes.ok) {
    throw new Error('NextDocument HTTP ' + docRes.status);
  }
  var contentType = (docRes.headers['content-type'] || (options && options.format) || 'image/jpeg').split(';')[0].trim();
  var b64 = bytes.toBase64(docRes.body);
  return {
    jobUri: jobPath,
    contentType: contentType,
    size: docRes.body.length,
    base64: b64,
    previewDataUri: contentType === 'image/jpeg' || contentType === 'image/png'
      ? ('data:' + contentType + ';base64,' + b64)
      : ''
  };
}

async function cancelJob(client, target, jobUri) {
  var path = extractPathFromLocation(jobUri, target.root + '/ScanJobs/1');
  var res = await client.request({
    host: target.host,
    port: target.port,
    tls: target.tls || undefined,
    method: 'DELETE',
    path: path
  });
  return { jobUri: path, cancelled: res.ok || res.status === 200 || res.status === 204, status: res.status };
}

async function discoverScanners(link, timeoutMs) {
  if (!link || !link.available || !link.has('mdns')) return [];
  var seen = {};
  var out = [];
  for (var i = 0; i < MDNS_TYPES.length; i++) {
    var mdnsType = MDNS_TYPES[i];
    var list = await link.mdns(mdnsType, { timeout: timeoutMs || 2000 }).catch(function () { return []; });
    for (var j = 0; j < list.length; j++) {
      var svc = list[j];
      var host = (svc.addripv4 && svc.addripv4[0]) || svc.hostname || '';
      if (!host) continue;
      var key = host + ':' + svc.port + ':' + mdnsType;
      if (seen[key]) continue;
      seen[key] = true;
      var txt = {};
      (svc.text || []).forEach(function (line) {
        var eq = String(line).indexOf('=');
        if (eq > 0) txt[line.slice(0, eq)] = line.slice(eq + 1);
      });
      out.push({
        name: txt.ty || svc.name || host,
        host: host,
        port: svc.port || (mdnsType === '_sane-port._tcp' ? 6566 : (mdnsType === '_uscans._tcp' ? 443 : 80)),
        mdnsType: mdnsType,
        protocol: mdnsType === '_sane-port._tcp' ? 'sane' : (mdnsType === '_uscans._tcp' ? 'escls' : 'escl'),
        root: normalizeRoot(txt.rs || '/eSCL')
      });
    }
  }
  return out;
}

module.exports = {
  MDNS_TYPES: MDNS_TYPES,
  inferTarget: inferTarget,
  parseCapabilitiesXml: parseCapabilitiesXml,
  parseStatusXml: parseStatusXml,
  buildScanSettingsXml: buildScanSettingsXml,
  listSaneDevices: listSaneDevices,
  getStatus: getStatus,
  startScan: startScan,
  cancelJob: cancelJob,
  discoverScanners: discoverScanners
};
