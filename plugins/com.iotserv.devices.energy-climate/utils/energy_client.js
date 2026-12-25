'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var inst = String(txt['ha.name'] || txt.instance || (endpoint && endpoint.name) || '').toLowerCase();
  var flavor = h.flavor || 'auto';
  var defaultPort = 80;

  if (mdnsType.indexOf('_homewizard._tcp') >= 0 || mdnsType.indexOf('_hwenergy._tcp') >= 0) flavor = 'homewizard';
  else if (mdnsType.indexOf('_airgradient._tcp') >= 0) flavor = 'airgradient';
  else if (mdnsType.indexOf('_openevse._tcp') >= 0) flavor = 'openevse';
  else if (mdnsType.indexOf('_nrgkick._tcp') >= 0) flavor = 'nrgkick';
  else if (mdnsType.indexOf('_enphase-envoy._tcp') >= 0) flavor = 'enphase';
  else if (mdnsType.indexOf('_mypv._tcp') >= 0) flavor = 'mypv';
  else if (mdnsType.indexOf('_dkapi._tcp') >= 0) flavor = 'daikin';
  else if (mdnsType.indexOf('_owserver._tcp') >= 0) { flavor = 'owserver'; defaultPort = 4304; }
  else if (mdnsType.indexOf('_coap._udp') >= 0) { flavor = 'coap'; defaultPort = 5683; }
  else if (inst.indexOf('awair') === 0) flavor = 'awair';
  else if (inst.indexOf('nam-') === 0 || mdnsType.indexOf('_altruist._tcp') >= 0) flavor = 'nettigo';
  else if (inst.indexOf('lektrico') === 0) flavor = 'lektrico';

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.flavor && h.flavor !== 'auto') flavor = h.flavor;
  else if (flavor === 'auto') {
    if (base.port === 4304) flavor = 'owserver';
    else if (base.port === 5683) flavor = 'coap';
    else flavor = 'homewizard';
  }
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    flavor: flavor,
    name: h.name || base.name || flavor
  };
}

// ------------------------- DAIKIN KV PARSER -------------------------

function parseDaikinKv(text) {
  var map = {};
  String(text || '').split(',').forEach(function (pair) {
    var eq = pair.indexOf('=');
    if (eq > 0) map[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  });
  return map;
}

var DAIKIN_MODE_MAP = { auto: '0', dry: '2', cool: '3', heat: '4', fan: '6' };
var DAIKIN_MODE_REV = { '0': 'auto', '1': 'auto', '2': 'dry', '3': 'cool', '4': 'heat', '6': 'fan', '7': 'auto' };

// ------------------------- 1-WIRE OWSERVER (TCP 4304) -------------------------

function owserverExchange(link, target, msgType, pathStr, writeBytes, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 4304, { timeout: timeoutMs || 6000 });
    var pathBytes = bytes.fromText(String(pathStr || '/') + '\0');
    var extra = writeBytes ? bytes.of(writeBytes) : new Uint8Array(0);
    var payload = bytes.concat(pathBytes, extra);
    var header = new bytes.Writer(false)
      .i32(0) // version
      .i32(payload.length)
      .i32(msgType) // 2=READ, 3=WRITE, 7=DIRALL
      .i32(0x00000120) // persistence/flags
      .i32(extra.length || 65536) // size
      .i32(0) // offset
      .finish();

    var buf = new Uint8Array(0);
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('owserver timed out')); }
    }, timeoutMs || 6000);

    conn.on('connect', function () {
      conn.write(bytes.concat(header, payload));
    });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      while (buf.length >= 24) {
        var payLen = bytes.getInt32(buf, 4, false);
        var retCode = bytes.getInt32(buf, 8, false);
        var dataSize = bytes.getInt32(buf, 16, false);
        if (payLen < 0) {
          // Ping / keepalive frame, skip 24-byte header
          buf = buf.subarray(24);
          continue;
        }
        if (buf.length < 24 + payLen) return;
        var body = buf.subarray(24, 24 + Math.min(payLen, dataSize > 0 ? dataSize : payLen));
        done = true;
        clearTimeout(timer);
        conn.close();
        if (retCode < 0) return reject(new Error('owserver error ' + retCode));
        return resolve(bytes.decodeText(body).replace(/\0+$/, ''));
      }
    });

    conn.on('close', function (ev) {
      if (!done) { done = true; clearTimeout(timer); reject((ev && ev.error) || new Error('owserver closed')); }
    });
  });
}

// ------------------------- RFC 7252 CoAP BINARY UDP -------------------------

var COAP_METHODS = { GET: 1, POST: 2, PUT: 3, DELETE: 4 };

function encodeCoapOption(writer, delta, valBytes) {
  var len = valBytes.length;
  var dNibble = delta < 13 ? delta : (delta < 269 ? 13 : 14);
  var lNibble = len < 13 ? len : (len < 269 ? 13 : 14);
  writer.u8((dNibble << 4) | lNibble);
  if (dNibble === 13) writer.u8(delta - 13);
  else if (dNibble === 14) writer.u16(delta - 269);
  if (lNibble === 13) writer.u8(len - 13);
  else if (lNibble === 14) writer.u16(len - 269);
  if (len > 0) writer.write(valBytes);
}

function encodeCoapPacket(opts) {
  var o = opts || {};
  var code = COAP_METHODS[String(o.method || 'GET').toUpperCase()] || 1;
  var msgId = (o.msgId || 0x4f49) & 0xffff;
  var token = o.token || new Uint8Array([0x01, 0x02]);
  var w = new bytes.Writer(false)
    .u8(0x40 | (token.length & 0x0f)) // Ver=1, CON=0, TKL
    .u8(code)
    .u16(msgId)
    .write(token);

  var rawPath = String(o.path || '/.well-known/core');
  var qIdx = rawPath.indexOf('?');
  var pathPart = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
  var queryPart = qIdx >= 0 ? rawPath.slice(qIdx + 1) : '';
  var segs = pathPart.split('/').filter(Boolean);
  var lastOpt = 0;
  segs.forEach(function (seg) {
    encodeCoapOption(w, 11 - lastOpt, bytes.fromText(seg));
    lastOpt = 11;
  });
  if (queryPart) {
    queryPart.split('&').filter(Boolean).forEach(function (qp) {
      encodeCoapOption(w, 15 - lastOpt, bytes.fromText(qp));
      lastOpt = 15;
    });
  }
  if (o.payload !== undefined && o.payload !== null && String(o.payload).length > 0) {
    w.u8(0xff).write(bytes.fromText(String(o.payload)));
  }
  return w.finish();
}

function decodeCoapPacket(u8) {
  if (u8.length < 4) throw new Error('Short CoAP packet');
  var tkl = u8[0] & 0x0f;
  var code = u8[1];
  var codeClass = (code >>> 5) & 0x07;
  var codeDetail = code & 0x1f;
  var msgId = bytes.getUint16(u8, 2, false);
  var pos = 4 + tkl;
  var payload = new Uint8Array(0);
  while (pos < u8.length) {
    if (u8[pos] === 0xff) {
      payload = u8.subarray(pos + 1);
      break;
    }
    var b = u8[pos++];
    var dN = (b >>> 4) & 0x0f;
    var lN = b & 0x0f;
    if (dN === 13) pos += 1;
    else if (dN === 14) pos += 2;
    var optLen = lN;
    if (lN === 13) optLen = u8[pos++] + 13;
    else if (lN === 14) { optLen = bytes.getUint16(u8, pos, false) + 269; pos += 2; }
    pos += optLen;
  }
  return {
    msgId: msgId,
    code: codeClass + '.' + String(codeDetail).padStart(2, '0'),
    ok: codeClass === 2,
    payloadText: bytes.decodeText(payload)
  };
}

function parseCoreLinkFormat(text) {
  var out = [];
  String(text || '').split(',').forEach(function (entry) {
    var m = /<([^>]+)>/.exec(entry);
    if (!m) return;
    var rt = /rt="([^"]+)"/.exec(entry);
    out.push({ path: m[1], resourceType: rt ? rt[1] : '' });
  });
  return out;
}

async function coapRequest(link, target, opts, timeoutMs) {
  if (!link || !link.available || !link.has('datagram')) {
    throw new Error('UDP datagram channel required for CoAP');
  }
  var pkt = encodeCoapPacket(opts);
  var udp = await link.datagram();
  try {
    return await new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error('CoAP request timed out')); }
      }, timeoutMs || 4000);
      udp.onMessage(function (msg) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          resolve(decodeCoapPacket(new Uint8Array(msg.data)));
        } catch (err) {
          reject(err);
        }
      });
      udp.send(target.realHost || target.host, target.port || 5683, bytes.toArrayBuffer(pkt));
    });
  } finally {
    udp.close();
  }
}

// ------------------------- UNIFIED STATUS & CONTROL -------------------------

async function getStatus(link, client, target) {
  var f = target.flavor;

  if (f === 'homewizard') {
    var api = await client.json({ host: target.host, port: target.port, path: '/api' }).catch(function () { return {}; });
    var data = await client.json({ host: target.host, port: target.port, path: '/api/v1/data' });
    var state = await client.json({ host: target.host, port: target.port, path: '/api/v1/state' }).catch(function () { return null; });
    return {
      flavor: 'homewizard',
      host: target.realHost || target.host,
      port: target.port,
      name: api.product_name || target.name || 'HomeWizard Energy',
      productType: api.product_type || '',
      powerW: data.active_power_w !== undefined ? Number(data.active_power_w) : null,
      importKwh: data.total_power_import_kwh !== undefined ? Number(data.total_power_import_kwh) : null,
      exportKwh: data.total_power_export_kwh !== undefined ? Number(data.total_power_export_kwh) : null,
      voltageV: data.active_voltage_v !== undefined ? Number(data.active_voltage_v) : null,
      switchSupported: !!(state && state.power_on !== undefined),
      powerOn: state ? !!state.power_on : null,
      metrics: [
        { label: 'Power', value: (data.active_power_w !== undefined ? data.active_power_w + ' W' : '—') },
        { label: 'Import', value: (data.total_power_import_kwh !== undefined ? data.total_power_import_kwh + ' kWh' : '—') },
        { label: 'Export', value: (data.total_power_export_kwh !== undefined ? data.total_power_export_kwh + ' kWh' : '—') }
      ]
    };
  }

  if (f === 'airgradient') {
    var ag = await client.json({ host: target.host, port: target.port, path: '/measures/current' });
    return {
      flavor: 'airgradient',
      host: target.realHost || target.host,
      port: target.port,
      name: ag.model || target.name || 'AirGradient',
      co2: ag.rco2,
      pm25: ag.pm02,
      temperature: ag.atmp,
      humidity: ag.rhum,
      tvocIndex: ag.tvocIndex,
      metrics: [
        { label: 'CO2', value: (ag.rco2 !== undefined ? ag.rco2 + ' ppm' : '—') },
        { label: 'PM2.5', value: (ag.pm02 !== undefined ? ag.pm02 + ' µg/m³' : '—') },
        { label: 'Temp', value: (ag.atmp !== undefined ? ag.atmp + ' °C' : '—') },
        { label: 'Humidity', value: (ag.rhum !== undefined ? ag.rhum + ' %' : '—') }
      ]
    };
  }

  if (f === 'awair') {
    var aw = await client.json({ host: target.host, port: target.port, path: '/air-data/latest' });
    return {
      flavor: 'awair',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Awair Element',
      score: aw.score,
      co2: aw.co2,
      pm25: aw.pm25,
      temperature: aw.temp,
      humidity: aw.humid,
      voc: aw.voc,
      metrics: [
        { label: 'Score', value: String(aw.score || '—') },
        { label: 'CO2', value: (aw.co2 !== undefined ? aw.co2 + ' ppm' : '—') },
        { label: 'PM2.5', value: (aw.pm25 !== undefined ? aw.pm25 + ' µg/m³' : '—') },
        { label: 'Temp', value: (aw.temp !== undefined ? aw.temp + ' °C' : '—') }
      ]
    };
  }

  if (f === 'nettigo') {
    var nj = await client.json({ host: target.host, port: target.port, path: '/data.json' });
    var vals = (nj && nj.sensordatavalues) || [];
    return {
      flavor: 'nettigo',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Air Monitor',
      metrics: vals.slice(0, 8).map(function (v) { return { label: v.value_type, value: String(v.value) }; })
    };
  }

  if (f === 'openevse') {
    var ev = await client.json({ host: target.host, port: target.port, path: '/status' });
    return {
      flavor: 'openevse',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'OpenEVSE Charger',
      evState: ev.state,
      vehicleConnected: ev.vehicle === 1,
      pilotAmps: ev.pilot || 0,
      currentMa: ev.amp || 0,
      sessionWh: ev.wattsec ? Math.round(ev.wattsec / 3600) : 0,
      metrics: [
        { label: 'Pilot Limit', value: (ev.pilot || 0) + ' A' },
        { label: 'Current', value: (Math.round((ev.amp || 0) / 100) / 10) + ' A' },
        { label: 'Session', value: (ev.wattsec ? Math.round(ev.wattsec / 3600) : 0) + ' Wh' },
        { label: 'Vehicle', value: ev.vehicle === 1 ? 'Connected' : 'Disconnected' }
      ]
    };
  }

  if (f === 'daikin') {
    var basic = parseDaikinKv((await client.request({ host: target.host, port: target.port, path: '/common/basic_info' }).catch(function () { return { text: function () { return ''; } }; })).text());
    var sensor = parseDaikinKv((await client.request({ host: target.host, port: target.port, path: '/aircon/get_sensor_info' }).catch(function () { return { text: function () { return ''; } }; })).text());
    var ctrl = parseDaikinKv((await client.request({ host: target.host, port: target.port, path: '/aircon/get_control_info' })).text());
    return {
      flavor: 'daikin',
      host: target.realHost || target.host,
      port: target.port,
      name: basic.name ? decodeURIComponent(basic.name) : (target.name || 'Daikin AC'),
      powerOn: ctrl.pow === '1',
      mode: DAIKIN_MODE_REV[ctrl.mode] || 'auto',
      targetTemp: Number(ctrl.stemp) || 24,
      indoorTemp: sensor.htemp !== undefined ? Number(sensor.htemp) : null,
      outdoorTemp: sensor.otemp !== undefined ? Number(sensor.otemp) : null,
      fanRate: ctrl.f_rate || 'A',
      metrics: [
        { label: 'Indoor', value: (sensor.htemp ? sensor.htemp + ' °C' : '—') },
        { label: 'Target', value: (ctrl.stemp ? ctrl.stemp + ' °C' : '—') },
        { label: 'Mode', value: DAIKIN_MODE_REV[ctrl.mode] || 'auto' },
        { label: 'Outdoor', value: (sensor.otemp ? sensor.otemp + ' °C' : '—') }
      ]
    };
  }

  if (f === 'owserver') {
    var dirStr = await owserverExchange(link, target, 7, '/', null);
    var paths = dirStr.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var sensors = [];
    for (var i = 0; i < Math.min(paths.length, 10); i++) {
      var p = paths[i];
      var temp = await owserverExchange(link, target, 2, p + '/temperature', null).catch(function () { return ''; });
      sensors.push({ path: p, value: temp ? (temp.trim() + ' °C') : '1-Wire device' });
    }
    return {
      flavor: 'owserver',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || '1-Wire owserver',
      sensors: sensors,
      metrics: sensors.map(function (s) { return { label: s.path, value: s.value }; })
    };
  }

  if (f === 'coap') {
    var core = await coapRequest(link, target, { method: 'GET', path: '/.well-known/core' });
    var resources = parseCoreLinkFormat(core.payloadText);
    return {
      flavor: 'coap',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'CoAP Device',
      code: core.code,
      resources: resources,
      metrics: resources.slice(0, 8).map(function (r) { return { label: r.path, value: r.resourceType || 'resource' }; })
    };
  }

  // Enphase, Lektrico, NRGkick, my-PV, Powerfox, generic local JSON meters
  var pathsToProbe = f === 'enphase' ? ['/production.json', '/api/v1/production']
    : f === 'mypv' ? ['/data.jsn']
      : f === 'nrgkick' ? ['/values', '/info']
        : ['/status', '/api/v1/data', '/'];
  var dataObj = null;
  for (var k = 0; k < pathsToProbe.length; k++) {
    var r = await client.request({ host: target.host, port: target.port, path: pathsToProbe[k] }).catch(function () { return null; });
    if (r && r.ok) {
      try { dataObj = r.json(); break; } catch (e) {}
    }
  }
  return {
    flavor: f,
    host: target.realHost || target.host,
    port: target.port,
    name: target.name,
    raw: dataObj || {},
    metrics: Object.keys(dataObj || {}).slice(0, 6).map(function (key) {
      var val = dataObj[key];
      return { label: key, value: typeof val === 'object' ? JSON.stringify(val) : String(val) };
    })
  };
}

async function setSwitch(link, client, target, on, pathOverride) {
  if (target.flavor === 'owserver') {
    var p = pathOverride || '/05.000000/PIO';
    await owserverExchange(link, target, 3, p, bytes.fromText(on ? '1' : '0'));
    return { flavor: 'owserver', path: p, on: !!on, ok: true };
  }
  await client.json({
    host: target.host,
    port: target.port,
    method: 'PUT',
    path: '/api/v1/state',
    json: { power_on: !!on }
  });
  return { flavor: 'homewizard', powerOn: !!on, ok: true };
}

async function setDaikinClimate(client, target, opts) {
  var o = opts || {};
  var modeCode = DAIKIN_MODE_MAP[o.mode || 'cool'] || '3';
  var stemp = o.targetTemp !== undefined ? String(Number(o.targetTemp).toFixed(1)) : '24.0';
  var fRate = o.fanRate || 'A';
  var res = await client.request({
    host: target.host,
    port: target.port,
    path: '/aircon/set_control_info',
    query: {
      pow: o.power ? '1' : '0',
      mode: modeCode,
      stemp: stemp,
      shum: '0',
      f_rate: fRate,
      f_dir: '0'
    }
  });
  var kv = parseDaikinKv(res.text());
  if (kv.ret && kv.ret !== 'OK') throw new Error('Daikin error: ' + kv.ret);
  return { flavor: 'daikin', power: !!o.power, mode: o.mode || 'cool', targetTemp: Number(stemp), ok: true };
}

async function controlEvCharger(client, target, action, maxAmps) {
  if (target.flavor === 'lektrico') {
    var method = action === 'pause' ? 'Charging.Stop' : 'Charging.Start';
    await client.json({ host: target.host, port: target.port, method: 'POST', path: '/rpc', json: { id: 1, method: method } });
    return { flavor: 'lektrico', action: action, ok: true };
  }
  if (action === 'auto') {
    await client.request({ host: target.host, port: target.port, method: 'DELETE', path: '/override' });
    return { flavor: 'openevse', action: 'auto', ok: true };
  }
  var body = { state: action === 'pause' ? 'disabled' : 'active' };
  if (maxAmps) body.max_current = Number(maxAmps);
  await client.request({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/override',
    json: body
  });
  return { flavor: 'openevse', action: action, maxAmps: maxAmps || null, ok: true };
}

module.exports = {
  inferTarget: inferTarget,
  parseDaikinKv: parseDaikinKv,
  owserverExchange: owserverExchange,
  encodeCoapPacket: encodeCoapPacket,
  decodeCoapPacket: decodeCoapPacket,
  parseCoreLinkFormat: parseCoreLinkFormat,
  coapRequest: coapRequest,
  getStatus: getStatus,
  setSwitch: setSwitch,
  setDaikinClimate: setDaikinClimate,
  controlEvCharger: controlEvCharger
};
