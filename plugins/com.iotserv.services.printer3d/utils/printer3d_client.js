'use strict';

var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var inst = String(txt['ha.name'] || txt.instance || (endpoint && endpoint.name) || '').toLowerCase();
  var flavor = h.flavor || 'auto';
  var defaultPort = 80;
  if (mdnsType.indexOf('_moonraker._tcp') >= 0 || inst.indexOf('mainsail') >= 0 || inst.indexOf('fluidd') >= 0) {
    if (flavor === 'auto') flavor = 'moonraker';
    defaultPort = 7125;
  } else if (mdnsType.indexOf('_prusalink._tcp') >= 0 || inst.indexOf('prusa') >= 0) {
    if (flavor === 'auto') flavor = 'prusalink';
  } else if (mdnsType.indexOf('_octoprint._tcp') >= 0 || inst.indexOf('octo') >= 0) {
    if (flavor === 'auto') flavor = 'octoprint';
  }
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  return {
    host: base.host,
    port: base.port,
    realHost: base.realHost,
    flavor: flavor,
    apiKey: h.apiKey || '',
    username: h.username || 'maker',
    name: h.name || base.name || '3D Printer'
  };
}

function authHeaders(target) {
  var headers = {};
  if (target.apiKey) headers['X-Api-Key'] = target.apiKey;
  return headers;
}

function authOption(target) {
  if (target.apiKey && target.username) {
    return { username: target.username, password: target.apiKey };
  }
  return undefined;
}

async function detectFlavor(client, target) {
  if (target.flavor && target.flavor !== 'auto') return target.flavor;
  if (Number(target.port) === 7125) return 'moonraker';
  var mr = await client.request({
    host: target.host,
    port: target.port,
    path: '/server/info',
    headers: authHeaders(target),
    timeout: 4000
  }).catch(function () { return null; });
  if (mr && mr.ok) {
    try {
      var mrData = mr.json();
      if (mrData && mrData.result && mrData.result.klippy_state !== undefined) return 'moonraker';
    } catch (e) {}
  }
  var pl = await client.request({
    host: target.host,
    port: target.port,
    path: '/api/v1/status',
    headers: authHeaders(target),
    auth: authOption(target),
    timeout: 4000
  }).catch(function () { return null; });
  if (pl && pl.ok) {
    try {
      var plData = pl.json();
      if (plData && plData.printer) return 'prusalink';
    } catch (e) {}
  }
  return 'octoprint';
}

async function getStatus(client, target) {
  var flavor = await detectFlavor(client, target);
  var headers = authHeaders(target);

  if (flavor === 'moonraker') {
    var infoRes = await client.json({
      host: target.host,
      port: target.port,
      path: '/server/info',
      headers: headers
    });
    var qRes = await client.json({
      host: target.host,
      port: target.port,
      path: '/printer/objects/query?extruder&heater_bed&print_stats&virtual_sdcard&fan',
      headers: headers
    });
    var st = (qRes && qRes.result && qRes.result.status) || {};
    var ext = st.extruder || {};
    var bed = st.heater_bed || {};
    var ps = st.print_stats || {};
    var vsd = st.virtual_sdcard || {};
    return {
      flavor: 'moonraker',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Klipper / Moonraker',
      version: (infoRes && infoRes.result && infoRes.result.moonraker_version) || '',
      state: ps.state || (infoRes && infoRes.result && infoRes.result.klippy_state) || 'standby',
      nozzleActual: Math.round((Number(ext.temperature) || 0) * 10) / 10,
      nozzleTarget: Math.round((Number(ext.target) || 0) * 10) / 10,
      bedActual: Math.round((Number(bed.temperature) || 0) * 10) / 10,
      bedTarget: Math.round((Number(bed.target) || 0) * 10) / 10,
      jobFile: ps.filename || '',
      progress: Math.round((Number(vsd.progress) || 0) * 1000) / 10,
      printDurationSec: Math.round(Number(ps.print_duration) || 0)
    };
  }

  if (flavor === 'prusalink') {
    var pInfo = await client.json({
      host: target.host,
      port: target.port,
      path: '/api/v1/info',
      headers: headers,
      auth: authOption(target)
    }).catch(function () { return {}; });
    var pStat = await client.json({
      host: target.host,
      port: target.port,
      path: '/api/v1/status',
      headers: headers,
      auth: authOption(target)
    });
    var pJob = await client.json({
      host: target.host,
      port: target.port,
      path: '/api/v1/job',
      headers: headers,
      auth: authOption(target)
    }).catch(function () { return {}; });
    var pr = (pStat && pStat.printer) || {};
    var jb = (pStat && pStat.job) || pJob || {};
    return {
      flavor: 'prusalink',
      host: target.realHost || target.host,
      port: target.port,
      name: (pInfo && (pInfo.name || pInfo.hostname)) || target.name || 'PrusaLink',
      version: (pInfo && pInfo.mmu !== undefined ? 'PrusaLink v1' : ''),
      state: pr.state || 'IDLE',
      nozzleActual: Number(pr.temp_nozzle) || 0,
      nozzleTarget: Number(pr.target_nozzle) || 0,
      bedActual: Number(pr.temp_bed) || 0,
      bedTarget: Number(pr.target_bed) || 0,
      jobId: jb.id || null,
      jobFile: (pJob && pJob.file && (pJob.file.display_name || pJob.file.name)) || '',
      progress: Number(jb.progress) || 0,
      timeRemainingSec: Number(jb.time_remaining) || 0
    };
  }

  var ver = await client.json({
    host: target.host,
    port: target.port,
    path: '/api/version',
    headers: headers
  }).catch(function () { return {}; });
  var printer = await client.json({
    host: target.host,
    port: target.port,
    path: '/api/printer',
    headers: headers
  });
  var job = await client.json({
    host: target.host,
    port: target.port,
    path: '/api/job',
    headers: headers
  }).catch(function () { return {}; });
  var temp = (printer && printer.temperature) || {};
  var tool0 = temp.tool0 || {};
  var hbed = temp.bed || {};
  return {
    flavor: 'octoprint',
    host: target.realHost || target.host,
    port: target.port,
    name: target.name || (ver && ver.text) || 'OctoPrint',
    version: (ver && ver.server) || '',
    state: (printer && printer.state && printer.state.text) || (job && job.state) || 'Operational',
    nozzleActual: Math.round((Number(tool0.actual) || 0) * 10) / 10,
    nozzleTarget: Math.round((Number(tool0.target) || 0) * 10) / 10,
    bedActual: Math.round((Number(hbed.actual) || 0) * 10) / 10,
    bedTarget: Math.round((Number(hbed.target) || 0) * 10) / 10,
    jobFile: (job && job.job && job.job.file && job.job.file.name) || '',
    progress: Math.round((Number(job && job.progress && job.progress.completion) || 0) * 10) / 10,
    timeRemainingSec: Number(job && job.progress && job.progress.printTimeLeft) || 0
  };
}

async function setTemperature(client, target, heater, celsius) {
  var flavor = await detectFlavor(client, target);
  var temp = Math.max(0, Number(celsius) || 0);
  var headers = authHeaders(target);
  if (flavor === 'moonraker') {
    var cmd = heater === 'bed' ? ('M140 S' + temp) : ('M104 S' + temp);
    await client.request({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: '/printer/gcode/script',
      headers: headers,
      json: { script: cmd }
    });
    return { flavor: flavor, heater: heater, target: temp, ok: true };
  }
  if (flavor === 'octoprint') {
    if (heater === 'bed') {
      await client.request({
        host: target.host,
        port: target.port,
        method: 'POST',
        path: '/api/printer/bed',
        headers: headers,
        json: { command: 'target', target: temp }
      });
    } else {
      await client.request({
        host: target.host,
        port: target.port,
        method: 'POST',
        path: '/api/printer/tool',
        headers: headers,
        json: { command: 'target', targets: { tool0: temp } }
      });
    }
    return { flavor: flavor, heater: heater, target: temp, ok: true };
  }
  throw new Error('Direct heater control is not exposed by PrusaLink v1 REST API.');
}

async function sendGcode(client, target, gcode) {
  var flavor = await detectFlavor(client, target);
  var line = String(gcode || '').trim();
  if (!line) throw new Error('Empty G-code command');
  var headers = authHeaders(target);
  if (flavor === 'moonraker') {
    var res = await client.request({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: '/printer/gcode/script',
      headers: headers,
      json: { script: line }
    });
    if (!res.ok) throw new Error('Moonraker script HTTP ' + res.status);
    return { flavor: flavor, gcode: line, ok: true };
  }
  var oRes = await client.request({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/api/printer/command',
    headers: headers,
    json: { commands: [line] }
  });
  if (!oRes.ok) throw new Error('OctoPrint command HTTP ' + oRes.status);
  return { flavor: flavor, gcode: line, ok: true };
}

async function homeAxes(client, target, axesStr) {
  var flavor = await detectFlavor(client, target);
  var raw = String(axesStr || 'xyz').toLowerCase();
  var axes = [];
  if (raw.indexOf('x') >= 0) axes.push('x');
  if (raw.indexOf('y') >= 0) axes.push('y');
  if (raw.indexOf('z') >= 0) axes.push('z');
  if (axes.length === 0) axes = ['x', 'y', 'z'];
  if (flavor === 'moonraker') {
    var g = 'G28 ' + axes.map(function (a) { return a.toUpperCase(); }).join(' ');
    return sendGcode(client, Object.assign({}, target, { flavor: 'moonraker' }), g);
  }
  var res = await client.request({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/api/printer/printhead',
    headers: authHeaders(target),
    json: { command: 'home', axes: axes }
  });
  if (!res.ok) throw new Error('Home HTTP ' + res.status);
  return { flavor: flavor, axes: axes, ok: true };
}

async function controlJob(client, target, action) {
  var flavor = await detectFlavor(client, target);
  var headers = authHeaders(target);
  if (flavor === 'moonraker') {
    var ep = action === 'pause'
      ? '/printer/print/pause'
      : action === 'resume'
        ? '/printer/print/resume'
        : action === 'emergency_stop'
          ? '/printer/emergency_stop'
          : '/printer/print/cancel';
    var mRes = await client.request({ host: target.host, port: target.port, method: 'POST', path: ep, headers: headers });
    if (!mRes.ok) throw new Error('Moonraker ' + action + ' HTTP ' + mRes.status);
    return { flavor: flavor, action: action, ok: true };
  }
  if (flavor === 'prusalink') {
    var st = await getStatus(client, Object.assign({}, target, { flavor: 'prusalink' }));
    if (!st.jobId) throw new Error('No active PrusaLink job');
    var method = action === 'cancel' ? 'DELETE' : 'PUT';
    var pPath = action === 'cancel'
      ? ('/api/v1/job/' + st.jobId)
      : ('/api/v1/job/' + st.jobId + '/' + (action === 'resume' ? 'resume' : 'pause'));
    var pRes = await client.request({
      host: target.host,
      port: target.port,
      method: method,
      path: pPath,
      headers: headers,
      auth: authOption(target)
    });
    if (!pRes.ok) throw new Error('PrusaLink ' + action + ' HTTP ' + pRes.status);
    return { flavor: flavor, action: action, ok: true };
  }
  if (action === 'emergency_stop') {
    return sendGcode(client, Object.assign({}, target, { flavor: 'octoprint' }), 'M112');
  }
  var body = action === 'pause'
    ? { command: 'pause', action: 'pause' }
    : action === 'resume'
      ? { command: 'pause', action: 'resume' }
      : { command: 'cancel' };
  var oRes = await client.request({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/api/job',
    headers: headers,
    json: body
  });
  if (!oRes.ok) throw new Error('OctoPrint job HTTP ' + oRes.status);
  return { flavor: flavor, action: action, ok: true };
}

async function listFiles(client, target) {
  var flavor = await detectFlavor(client, target);
  var headers = authHeaders(target);
  if (flavor === 'moonraker') {
    var mRes = await client.json({
      host: target.host,
      port: target.port,
      path: '/server/files/list?root=gcodes',
      headers: headers
    });
    var arr = (mRes && mRes.result) || [];
    return arr.slice(0, 50).map(function (f) {
      return { name: f.path, size: f.size || 0 };
    });
  }
  var oRes = await client.json({
    host: target.host,
    port: target.port,
    path: '/api/files',
    headers: headers
  });
  var files = (oRes && oRes.files) || [];
  return files.slice(0, 50).map(function (f) {
    return { name: f.path || f.name, size: f.size || 0 };
  });
}

module.exports = {
  inferTarget: inferTarget,
  detectFlavor: detectFlavor,
  getStatus: getStatus,
  setTemperature: setTemperature,
  sendGcode: sendGcode,
  homeAxes: homeAxes,
  controlJob: controlJob,
  listFiles: listFiles
};
