'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var isApc = mdnsType.indexOf('_apcupsd._tcp') >= 0 || Number(h.port) === 3551;
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, isApc ? 3551 : 3493);
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    protocol: h.protocol || (base.port === 3551 || isApc ? 'apcupsd' : 'nut'),
    upsName: h.upsName || '',
    username: h.username || '',
    password: h.password || '',
    name: h.name || base.name || 'Network UPS'
  };
}

function nutExchange(link, target, commands, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 3493, { timeout: timeoutMs || 6000 });
    var reader = net.framing.lines();
    var idx = 0;
    var inList = false;
    var currentLines = [];
    var results = [];
    var done = false;

    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('NUT upsd timed out'));
      }
    }, timeoutMs || 6000);

    function finish(err, val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { conn.write(bytes.fromText('LOGOUT\n')); } catch (e) {}
      conn.close();
      if (err) reject(err);
      else resolve(val);
    }

    function sendNext() {
      if (idx >= commands.length) {
        return finish(null, results);
      }
      currentLines = [];
      inList = false;
      conn.write(bytes.fromText(commands[idx] + '\n'));
    }

    conn.on('connect', sendNext);

    conn.on('data', function (chunk) {
      if (done) return;
      var lines = reader.push(chunk);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line) continue;
        if (line.indexOf('ERR ') === 0) {
          return finish(new Error('NUT ' + line));
        }
        if (line.indexOf('BEGIN LIST ') === 0) {
          inList = true;
          continue;
        }
        if (line.indexOf('END LIST ') === 0) {
          inList = false;
          results.push(currentLines);
          idx++;
          sendNext();
          continue;
        }
        if (inList) {
          currentLines.push(line);
        } else {
          results.push([line]);
          idx++;
          sendNext();
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) finish((ev && ev.error) || new Error('NUT upsd socket closed'));
    });
  });
}

function apcupsdQuery(link, target, command, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 3551, { timeout: timeoutMs || 6000 });
    var buf = new Uint8Array(0);
    var lines = [];
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('apcupsd NIS timed out'));
      }
    }, timeoutMs || 6000);

    conn.on('connect', function () {
      var cmdBytes = bytes.fromText(command || 'status');
      var w = new bytes.Writer(false).u16(cmdBytes.length).write(cmdBytes);
      conn.write(w.finish());
    });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      while (buf.length >= 2) {
        var len = (buf[0] << 8) | buf[1];
        if (len === 0) {
          done = true;
          clearTimeout(timer);
          conn.close();
          return resolve(lines);
        }
        if (buf.length < 2 + len) return;
        lines.push(bytes.decodeText(buf.subarray(2, 2 + len)).replace(/\r?\n$/, ''));
        buf = buf.subarray(2 + len);
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (lines.length > 0) resolve(lines);
        else reject((ev && ev.error) || new Error('apcupsd NIS socket closed'));
      }
    });
  });
}

async function listUps(link, target) {
  if (target.protocol === 'apcupsd' || Number(target.port) === 3551) {
    var lines = await apcupsdQuery(link, target, 'status');
    var name = 'apc';
    var model = 'APC UPS';
    lines.forEach(function (l) {
      var idx = l.indexOf(':');
      if (idx > 0) {
        var k = l.slice(0, idx).trim();
        var v = l.slice(idx + 1).trim();
        if (k === 'UPSNAME' && v) name = v;
        if (k === 'MODEL' && v) model = v;
      }
    });
    return [{ name: name, description: model }];
  }
  var res = await nutExchange(link, target, ['LIST UPS']);
  return (res[0] || []).map(function (line) {
    var m = /^UPS\s+(\S+)\s+"([^"]*)"/.exec(line);
    return m ? { name: m[1], description: m[2] } : { name: line, description: '' };
  });
}

function parseNumberUnit(s) {
  var m = /-?\d+(\.\d+)?/.exec(String(s || ''));
  return m ? Number(m[0]) : null;
}

async function getStatus(link, target) {
  if (target.protocol === 'apcupsd' || Number(target.port) === 3551) {
    var aLines = await apcupsdQuery(link, target, 'status');
    var vars = {};
    aLines.forEach(function (l) {
      var idx = l.indexOf(':');
      if (idx > 0) vars[l.slice(0, idx).trim()] = l.slice(idx + 1).trim();
    });
    var timeLeftMin = parseNumberUnit(vars.TIMELEFT);
    return {
      protocol: 'apcupsd',
      host: target.realHost || target.host,
      port: target.port,
      upsName: vars.UPSNAME || 'apcupsd',
      model: vars.MODEL || 'APC UPS',
      manufacturer: 'APC',
      status: vars.STATUS || 'ONLINE',
      online: String(vars.STATUS || '').indexOf('ONLINE') >= 0,
      batteryCharge: parseNumberUnit(vars.BCHARGE),
      runtimeSec: timeLeftMin !== null ? Math.round(timeLeftMin * 60) : null,
      loadPct: parseNumberUnit(vars.LOADPCT),
      inputVoltage: parseNumberUnit(vars.LINEV),
      outputVoltage: parseNumberUnit(vars.OUTPUTV),
      nominalPowerW: parseNumberUnit(vars.NOMPOWER),
      commands: [],
      variables: vars
    };
  }

  var upsName = target.upsName;
  if (!upsName) {
    var list = await listUps(link, target);
    if (!list[0]) throw new Error('No UPS found on NUT server');
    upsName = list[0].name;
  }
  var res = await nutExchange(link, target, [
    'LIST VAR ' + upsName,
    'LIST CMD ' + upsName
  ]);
  var varsMap = {};
  (res[0] || []).forEach(function (line) {
    var m = /^VAR\s+\S+\s+(\S+)\s+"([^"]*)"/.exec(line);
    if (m) varsMap[m[1]] = m[2];
  });
  var cmds = (res[1] || []).map(function (line) {
    var m = /^CMD\s+\S+\s+(\S+)/.exec(line);
    return m ? m[1] : '';
  }).filter(Boolean);

  var stCode = varsMap['ups.status'] || 'OL';
  return {
    protocol: 'nut',
    host: target.realHost || target.host,
    port: target.port,
    upsName: upsName,
    model: varsMap['ups.model'] || varsMap['device.model'] || upsName,
    manufacturer: varsMap['ups.mfr'] || varsMap['device.mfr'] || '',
    status: stCode,
    online: stCode.indexOf('OL') >= 0,
    batteryCharge: varsMap['battery.charge'] !== undefined ? Number(varsMap['battery.charge']) : null,
    runtimeSec: varsMap['battery.runtime'] !== undefined ? Number(varsMap['battery.runtime']) : null,
    loadPct: varsMap['ups.load'] !== undefined ? Number(varsMap['ups.load']) : null,
    inputVoltage: varsMap['input.voltage'] !== undefined ? Number(varsMap['input.voltage']) : null,
    outputVoltage: varsMap['output.voltage'] !== undefined ? Number(varsMap['output.voltage']) : null,
    nominalPowerW: varsMap['ups.realpower.nominal'] !== undefined ? Number(varsMap['ups.realpower.nominal']) : null,
    commands: cmds,
    variables: varsMap
  };
}

async function resolveUpsName(link, target) {
  if (target.upsName) return target.upsName;
  var list = await listUps(link, target);
  if (!list[0]) throw new Error('No UPS found on NUT server');
  return list[0].name;
}

async function runInstCmd(link, target, command) {
  var upsName = await resolveUpsName(link, target);
  var cmds = [];
  if (target.username) cmds.push('USERNAME ' + target.username);
  if (target.password) cmds.push('PASSWORD ' + target.password);
  cmds.push('INSTCMD ' + upsName + ' ' + command);
  await nutExchange(link, target, cmds);
  return { upsName: upsName, command: command, ok: true };
}

async function setVariable(link, target, variable, value) {
  var upsName = await resolveUpsName(link, target);
  var cmds = [];
  if (target.username) cmds.push('USERNAME ' + target.username);
  if (target.password) cmds.push('PASSWORD ' + target.password);
  cmds.push('SET VAR ' + upsName + ' ' + variable + ' "' + String(value).replace(/"/g, '') + '"');
  await nutExchange(link, target, cmds);
  return { upsName: upsName, variable: variable, value: String(value), ok: true };
}

module.exports = {
  inferTarget: inferTarget,
  nutExchange: nutExchange,
  apcupsdQuery: apcupsdQuery,
  listUps: listUps,
  getStatus: getStatus,
  runInstCmd: runInstCmd,
  setVariable: setVariable
};
