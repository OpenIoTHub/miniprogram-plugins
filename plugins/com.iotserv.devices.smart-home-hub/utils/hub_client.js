'use strict';

var bytes = require('./libs/bytes/bytes.js');
var endpointHelper = require('./endpoint_helper.js');

var PHILIPS_KEYS = {
  power: 'Standby',
  vol_up: 'VolumeUp',
  vol_down: 'VolumeDown',
  mute: 'Mute',
  up: 'CursorUp',
  down: 'CursorDown',
  left: 'CursorLeft',
  right: 'CursorRight',
  ok: 'Confirm',
  back: 'Back',
  home: 'Home',
  input: 'Source'
};

var VIZIO_KEYS = {
  power: { CODESET: 11, CODE: 2 },
  vol_up: { CODESET: 5, CODE: 1 },
  vol_down: { CODESET: 5, CODE: 0 },
  mute: { CODESET: 5, CODE: 4 },
  up: { CODESET: 3, CODE: 8 },
  down: { CODESET: 3, CODE: 0 },
  left: { CODESET: 3, CODE: 1 },
  right: { CODESET: 3, CODE: 7 },
  ok: { CODESET: 3, CODE: 2 },
  back: { CODESET: 4, CODE: 0 },
  home: { CODESET: 4, CODE: 3 },
  input: { CODESET: 7, CODE: 1 }
};

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var inst = String(txt['ha.name'] || txt.instance || (endpoint && endpoint.name) || '').toLowerCase();
  var flavor = h.flavor || 'auto';
  var defaultPort = 80;
  var tls = false;

  if (mdnsType.indexOf('_bond._tcp') >= 0) flavor = 'bond';
  else if (mdnsType.indexOf('_powerview-g3._tcp') >= 0) flavor = 'powerview_g3';
  else if (mdnsType.indexOf('_powerview._tcp') >= 0) flavor = 'powerview';
  else if (mdnsType.indexOf('_philipstv_s_rpc._tcp') >= 0) { flavor = 'philipstv'; defaultPort = 1926; tls = true; }
  else if (mdnsType.indexOf('_philipstv_rpc._tcp') >= 0) { flavor = 'philipstv'; defaultPort = 1925; }
  else if (mdnsType.indexOf('_viziocast._tcp') >= 0) { flavor = 'vizio'; defaultPort = 7345; tls = true; }
  else if (mdnsType.indexOf('_lookin._tcp') >= 0) flavor = 'lookin';
  else if (mdnsType.indexOf('_kiosker._tcp') >= 0) { flavor = 'kiosker'; defaultPort = 8081; }
  else if (mdnsType.indexOf('_systemnexa2._tcp') >= 0) flavor = 'nexa2';
  else if (mdnsType.indexOf('_easylink._tcp') >= 0) flavor = 'modern_forms';
  else if (mdnsType.indexOf('_fbx-api._tcp') >= 0) flavor = 'freebox';
  else if (inst.indexOf('rainmachine') === 0) { flavor = 'rainmachine'; defaultPort = 8080; }
  else if (inst.indexOf('slide') === 0) flavor = 'slide';
  else if (inst.indexOf('busybar-') === 0) flavor = 'busybar';

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.flavor && h.flavor !== 'auto') flavor = h.flavor;
  else if (flavor === 'auto') {
    if (base.port === 1925 || base.port === 1926) flavor = 'philipstv';
    else if (base.port === 7345 || base.port === 9000) flavor = 'vizio';
    else flavor = 'bond';
  }
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    flavor: flavor,
    tls: tls && base.canTls ? 'insecure' : false,
    token: h.token || '',
    username: h.username || '',
    password: h.password || '',
    name: h.name || base.name || flavor
  };
}

function decodeBase64Name(s) {
  var b = bytes.fromBase64(String(s || ''));
  return b ? bytes.decodeText(b) : String(s || '');
}

async function getStatus(client, target) {
  var f = target.flavor;

  if (f === 'bond') {
    var ver = await client.json({ host: target.host, port: target.port, path: '/v2/version' }).catch(function () { return {}; });
    var tok = target.token;
    if (!tok) {
      var tkRes = await client.json({ host: target.host, port: target.port, path: '/v2/token' }).catch(function () { return {}; });
      if (tkRes && tkRes.token) tok = tkRes.token;
    }
    var headers = tok ? { 'BOND-Token': tok } : {};
    var devMap = await client.json({ host: target.host, port: target.port, path: '/v2/devices', headers: headers }).catch(function () { return {}; });
    var ids = Object.keys(devMap || {}).filter(function (k) { return k !== '_' && k !== '__'; });
    var devices = [];
    for (var i = 0; i < Math.min(ids.length, 12); i++) {
      var id = ids[i];
      var dInfo = await client.json({ host: target.host, port: target.port, path: '/v2/devices/' + id, headers: headers }).catch(function () { return {}; });
      var dSt = await client.json({ host: target.host, port: target.port, path: '/v2/devices/' + id + '/state', headers: headers }).catch(function () { return {}; });
      devices.push({
        id: id,
        name: dInfo.name || id,
        type: dInfo.type || 'CF',
        power: dSt.power === 1,
        speed: dSt.speed || 0,
        actions: dInfo.actions || []
      });
    }
    return {
      flavor: 'bond',
      host: target.realHost || target.host,
      port: target.port,
      name: ver.model || target.name || 'Bond Bridge',
      version: ver.fw_ver || '',
      token: tok || '',
      devices: devices
    };
  }

  if (f === 'powerview') {
    var sd = await client.json({ host: target.host, port: target.port, path: '/api/shades' });
    var shades = (sd.shadeData || []).map(function (s) {
      var pos1 = (s.positions && s.positions.position1) || 0;
      return {
        id: String(s.id),
        name: decodeBase64Name(s.name) || ('Shade ' + s.id),
        position: Math.round((pos1 / 65535) * 100)
      };
    });
    return {
      flavor: 'powerview',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'PowerView Hub',
      devices: shades
    };
  }

  if (f === 'powerview_g3') {
    var g3 = await client.json({ host: target.host, port: target.port, path: '/home/shades' });
    var list = (Array.isArray(g3) ? g3 : (g3.shades || [])).map(function (s) {
      var p = (s.positions && s.positions.primary !== undefined) ? s.positions.primary : 0;
      return {
        id: String(s.id),
        name: s.name || ('Shade ' + s.id),
        position: Math.round(Number(p) * 100)
      };
    });
    return {
      flavor: 'powerview_g3',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'PowerView Gen 3',
      devices: list
    };
  }

  if (f === 'philipstv') {
    var auth = target.username ? { username: target.username, password: target.password } : undefined;
    var prefix = '/6';
    var sys = await client.json({ host: target.host, port: target.port, tls: target.tls || undefined, path: '/6/system', auth: auth }).catch(function () { return null; });
    if (!sys) {
      prefix = '/1';
      sys = await client.json({ host: target.host, port: target.port, tls: target.tls || undefined, path: '/1/system', auth: auth }).catch(function () { return {}; });
    }
    var pwr = await client.json({ host: target.host, port: target.port, tls: target.tls || undefined, path: prefix + '/powerstate', auth: auth }).catch(function () { return {}; });
    var vol = await client.json({ host: target.host, port: target.port, tls: target.tls || undefined, path: prefix + '/audio/volume', auth: auth }).catch(function () { return {}; });
    return {
      flavor: 'philipstv',
      apiPrefix: prefix,
      host: target.realHost || target.host,
      port: target.port,
      name: sys.name || sys.model || target.name || 'Philips TV',
      power: pwr.powerstate === 'On',
      volume: vol.current !== undefined ? Number(vol.current) : null,
      muted: !!vol.muted,
      devices: []
    };
  }

  if (f === 'vizio') {
    var headers = target.token ? { AUTH: target.token } : {};
    var vp = await client.json({ host: target.host, port: target.port, tls: target.tls || undefined, path: '/state/device/power_mode', headers: headers }).catch(function () { return {}; });
    var on = !!(vp.ITEMS && vp.ITEMS[0] && vp.ITEMS[0].VALUE === 1);
    return {
      flavor: 'vizio',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'VIZIO SmartCast TV',
      power: on,
      devices: []
    };
  }

  if (f === 'rainmachine') {
    var verRm = await client.json({ host: target.host, port: target.port, path: '/api/4/apiVer' }).catch(function () { return {}; });
    var zRes = await client.json({ host: target.host, port: target.port, path: '/api/4/zone' });
    var zones = (zRes.zones || []).map(function (z) {
      return { id: String(z.uid), name: z.name || ('Zone ' + z.uid), running: z.state === 1, remainingSec: z.remaining || 0 };
    });
    return {
      flavor: 'rainmachine',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'RainMachine',
      version: verRm.swVer || '',
      devices: zones
    };
  }

  if (f === 'modern_forms') {
    var mf = await client.json({ host: target.host, port: target.port, method: 'POST', path: '/mf', json: { queryDynamicShadowData: 1 } });
    return {
      flavor: 'modern_forms',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Modern Forms Fan',
      fanOn: !!mf.fanOn,
      fanSpeed: mf.fanSpeed || 0,
      lightOn: !!mf.lightOn,
      lightBrightness: mf.lightBrightness || 0,
      devices: []
    };
  }

  if (f === 'slide') {
    var sl = await client.json({ host: target.host, port: target.port, method: 'POST', path: '/rpc/Slide.GetInfo', json: {} });
    return {
      flavor: 'slide',
      host: target.realHost || target.host,
      port: target.port,
      name: sl.device_name || target.name || 'Slide Curtain',
      position: sl.pos !== undefined ? Math.round((1 - Number(sl.pos)) * 100) : 0,
      devices: [{ id: 'slide', name: sl.device_name || 'Slide', position: sl.pos !== undefined ? Math.round((1 - Number(sl.pos)) * 100) : 0 }]
    };
  }

  if (f === 'lookin') {
    var lk = await client.json({ host: target.host, port: target.port, path: '/api/device' });
    var met = await client.json({ host: target.host, port: target.port, path: '/api/sensors/meteo' }).catch(function () { return {}; });
    return {
      flavor: 'lookin',
      host: target.realHost || target.host,
      port: target.port,
      name: lk.Name || target.name || 'LOOKin Remote',
      temperature: met.Temperature,
      humidity: met.Humidity,
      devices: []
    };
  }

  var fallbackPath = f === 'freebox' ? '/api_version' : (f === 'kiosker' ? '/api/v1/status' : (f === 'busybar' ? '/api/status' : '/state'));
  var fb = await client.request({
    host: target.host,
    port: target.port,
    path: fallbackPath,
    headers: target.token ? { Authorization: 'Bearer ' + target.token } : {}
  }).catch(function () { return null; });
  var raw = {};
  if (fb && fb.ok) { try { raw = fb.json(); } catch (e) {} }
  return {
    flavor: f,
    host: target.realHost || target.host,
    port: target.port,
    name: raw.box_model_name || target.name,
    raw: raw,
    devices: []
  };
}

async function controlDevice(client, target, action, subId, value) {
  var f = target.flavor;
  if (f === 'bond') {
    var headers = target.token ? { 'BOND-Token': target.token } : {};
    var body = value !== undefined && value !== null ? { argument: Number(value) } : {};
    await client.request({
      host: target.host,
      port: target.port,
      method: 'PUT',
      path: '/v2/devices/' + encodeURIComponent(subId || '1') + '/actions/' + encodeURIComponent(action),
      headers: headers,
      json: body
    });
    return { flavor: 'bond', subId: subId || '1', action: action, ok: true };
  }
  if (f === 'rainmachine') {
    var zId = subId || '1';
    if (action === 'stop') {
      await client.request({ host: target.host, port: target.port, method: 'POST', path: '/api/4/zone/' + zId + '/stop', json: {} });
    } else {
      await client.request({ host: target.host, port: target.port, method: 'POST', path: '/api/4/zone/' + zId + '/start', json: { time: Number(value) || 300 } });
    }
    return { flavor: 'rainmachine', zone: zId, action: action, ok: true };
  }
  if (f === 'modern_forms') {
    var payload = action === 'TurnOff' ? { fanOn: false }
      : action === 'TurnOn' ? { fanOn: true }
        : action === 'SetSpeed' ? { fanOn: true, fanSpeed: Number(value) || 3 }
          : { lightOn: action === 'ToggleLight' };
    await client.json({ host: target.host, port: target.port, method: 'POST', path: '/mf', json: payload });
    return { flavor: 'modern_forms', payload: payload, ok: true };
  }
  if (f === 'nexa2') {
    await client.request({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: '/state',
      json: { state: action === 'TurnOff' ? 0 : 1 }
    });
    return { flavor: 'nexa2', action: action, ok: true };
  }
  throw new Error('Device action not supported for ' + f);
}

async function setPosition(client, target, pct, shadeId) {
  var clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (target.flavor === 'powerview_g3') {
    var ids = shadeId || '1';
    await client.request({
      host: target.host,
      port: target.port,
      method: 'PUT',
      path: '/home/shades/positions?ids=' + encodeURIComponent(ids),
      json: { positions: { primary: clamped / 100 } }
    });
    return { flavor: 'powerview_g3', shadeId: ids, position: clamped, ok: true };
  }
  if (target.flavor === 'slide') {
    await client.json({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: '/rpc/Slide.SetPos',
      json: { pos: Math.round((1 - clamped / 100) * 100) / 100 }
    });
    return { flavor: 'slide', position: clamped, ok: true };
  }
  var id = shadeId || '1';
  await client.request({
    host: target.host,
    port: target.port,
    method: 'PUT',
    path: '/api/shades/' + encodeURIComponent(id),
    json: { shade: { positions: { posKind1: 1, position1: Math.round(clamped * 655.35) } } }
  });
  return { flavor: 'powerview', shadeId: id, position: clamped, ok: true };
}

async function sendTvKey(client, target, keyName) {
  if (target.flavor === 'vizio') {
    var vk = VIZIO_KEYS[keyName] || VIZIO_KEYS.ok;
    var headers = target.token ? { AUTH: target.token } : {};
    await client.request({
      host: target.host,
      port: target.port,
      tls: target.tls || undefined,
      method: 'PUT',
      path: '/key_command/',
      headers: headers,
      json: { KEYLIST: [{ CODESET: vk.CODESET, CODE: vk.CODE, ACTION: 'KEYPRESS' }] }
    });
    return { flavor: 'vizio', key: keyName, ok: true };
  }
  var pk = PHILIPS_KEYS[keyName] || 'Confirm';
  var auth = target.username ? { username: target.username, password: target.password } : undefined;
  var prefix = target.port === 1926 ? '/6' : '/1';
  var res = await client.request({
    host: target.host,
    port: target.port,
    tls: target.tls || undefined,
    method: 'POST',
    path: prefix + '/input/key',
    auth: auth,
    json: { key: pk }
  });
  if (!res.ok && prefix === '/1') {
    await client.request({
      host: target.host,
      port: target.port,
      tls: target.tls || undefined,
      method: 'POST',
      path: '/6/input/key',
      auth: auth,
      json: { key: pk }
    });
  }
  return { flavor: 'philipstv', key: pk, ok: true };
}

module.exports = {
  inferTarget: inferTarget,
  getStatus: getStatus,
  controlDevice: controlDevice,
  setPosition: setPosition,
  sendTvKey: sendTvKey
};
