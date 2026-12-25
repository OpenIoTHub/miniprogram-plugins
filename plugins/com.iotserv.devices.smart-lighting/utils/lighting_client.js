'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var flavor = h.flavor || 'auto';
  var defaultPort = 9123;

  if (mdnsType.indexOf('_elg._tcp') >= 0) { flavor = 'elgato'; defaultPort = 9123; }
  else if (mdnsType.indexOf('_nanoleaf') >= 0) { flavor = 'nanoleaf'; defaultPort = 16021; }
  else if (mdnsType.indexOf('_bbxsrv._tcp') >= 0) { flavor = 'blebox'; defaultPort = 80; }
  else if (mdnsType.indexOf('_deako._tcp') >= 0) { flavor = 'deako'; defaultPort = 23; }
  else if (mdnsType.indexOf('_tlight._tcp') >= 0) { flavor = 'trimlight'; defaultPort = 80; }
  else if (String(txt.manufacturer || '').toLowerCase().indexOf('lunatone') >= 0) { flavor = 'lunatone'; defaultPort = 80; }

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.flavor && h.flavor !== 'auto') flavor = h.flavor;
  else if (flavor === 'auto') {
    if (base.port === 16021) flavor = 'nanoleaf';
    else if (base.port === 23) flavor = 'deako';
    else if (base.port === 9123) flavor = 'elgato';
    else flavor = 'blebox';
  }
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    flavor: flavor,
    token: h.token || '',
    name: h.name || base.name || flavor
  };
}

function kelvinToElgatoMireds(kelvin) {
  var k = Math.max(2900, Math.min(7000, Number(kelvin) || 4000));
  return Math.max(143, Math.min(344, Math.round(1000000 / k)));
}

function elgatoMiredsToKelvin(mireds) {
  var m = Number(mireds) || 200;
  return Math.round(1000000 / m);
}

function deakoRpc(link, target, requestObj, stopFn, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 23, { timeout: timeoutMs || 5000 });
    var reader = net.framing.lines();
    var msgs = [];
    var done = false;
    var settleTimer = null;
    var hardTimer = setTimeout(function () {
      finish();
    }, timeoutMs || 4000);

    function finish() {
      if (done) return;
      done = true;
      clearTimeout(hardTimer);
      if (settleTimer) clearTimeout(settleTimer);
      conn.close();
      resolve(msgs);
    }

    conn.on('connect', function () {
      conn.write(bytes.fromText(JSON.stringify(requestObj) + '\r\n'));
    });

    conn.on('data', function (chunk) {
      if (done) return;
      var lines = reader.push(chunk);
      for (var i = 0; i < lines.length; i++) {
        try {
          var obj = JSON.parse(lines[i]);
          msgs.push(obj);
          if (stopFn && stopFn(obj, msgs)) return finish();
        } catch (e) {}
      }
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(finish, 300);
    });

    conn.on('close', function (ev) {
      if (!done) {
        if (msgs.length > 0) finish();
        else { done = true; clearTimeout(hardTimer); reject((ev && ev.error) || new Error('Deako socket closed')); }
      }
    });
  });
}

async function pairNanoleaf(client, target) {
  var res = await client.json({
    host: target.host,
    port: target.port || 16021,
    method: 'POST',
    path: '/api/v1/new'
  });
  if (!res || !res.auth_token) {
    throw new Error('Nanoleaf did not return auth_token. Hold the power button for 5-7 seconds and retry.');
  }
  return { authToken: res.auth_token };
}

async function getStatus(link, client, target) {
  var f = target.flavor;

  if (f === 'elgato') {
    var info = await client.json({ host: target.host, port: target.port, path: '/elgato/accessory-info' }).catch(function () { return {}; });
    var data = await client.json({ host: target.host, port: target.port, path: '/elgato/lights' });
    var l0 = (data && data.lights && data.lights[0]) || {};
    return {
      flavor: 'elgato',
      host: target.realHost || target.host,
      port: target.port,
      name: info.displayName || info.productName || target.name || 'Elgato Light',
      model: info.productName || '',
      on: l0.on === 1 || l0.on === true,
      brightness: l0.brightness !== undefined ? Number(l0.brightness) : 50,
      kelvin: l0.temperature !== undefined ? elgatoMiredsToKelvin(l0.temperature) : 4500,
      hue: l0.hue !== undefined ? Number(l0.hue) : null,
      saturation: l0.saturation !== undefined ? Number(l0.saturation) : null,
      effects: [],
      devices: []
    };
  }

  if (f === 'nanoleaf') {
    if (!target.token) {
      return {
        flavor: 'nanoleaf',
        host: target.realHost || target.host,
        port: target.port,
        name: target.name || 'Nanoleaf',
        needsPairing: true,
        on: false,
        brightness: 0,
        kelvin: 4000,
        effects: [],
        devices: []
      };
    }
    var nl = await client.json({ host: target.host, port: target.port, path: '/api/v1/' + encodeURIComponent(target.token) });
    var st = nl.state || {};
    return {
      flavor: 'nanoleaf',
      host: target.realHost || target.host,
      port: target.port,
      name: nl.name || target.name || 'Nanoleaf',
      model: nl.model || '',
      needsPairing: false,
      on: !!(st.on && st.on.value),
      brightness: (st.brightness && st.brightness.value) || 0,
      kelvin: (st.ct && st.ct.value) || 4000,
      hue: (st.hue && st.hue.value) || 0,
      saturation: (st.sat && st.sat.value) || 0,
      currentEffect: (nl.effects && nl.effects.select) || '',
      effects: (nl.effects && nl.effects.effectsList) || [],
      devices: []
    };
  }

  if (f === 'blebox') {
    var bi = await client.json({ host: target.host, port: target.port, path: '/info' });
    var dev = (bi && bi.device) || bi || {};
    var btype = String(dev.type || 'switchBox').toLowerCase();
    var on = false;
    var brightness = 100;
    if (btype.indexOf('dimmer') >= 0) {
      var ds = await client.json({ host: target.host, port: target.port, path: '/api/dimmer/state' }).catch(function () { return {}; });
      var val = (ds.dimmer && ds.dimmer.desiredBrightness) || 0;
      on = val > 0;
      brightness = Math.round((val / 255) * 100);
    } else if (btype.indexOf('wlight') >= 0) {
      var ws = await client.json({ host: target.host, port: target.port, path: '/api/rgbw/state' }).catch(function () { return {}; });
      var hex = (ws.rgbw && ws.rgbw.desiredColor) || '00000000';
      on = !/^0+$/.test(hex);
    } else {
      var ss = await client.json({ host: target.host, port: target.port, path: '/api/relay/state' }).catch(function () {
        return client.json({ host: target.host, port: target.port, path: '/state' }).catch(function () { return {}; });
      });
      var relays = ss.relays || [];
      on = relays[0] ? relays[0].state === 1 : ss.state === 1;
    }
    return {
      flavor: 'blebox',
      bleboxType: dev.type || 'switchBox',
      host: target.realHost || target.host,
      port: target.port,
      name: dev.deviceName || target.name || 'BleBox',
      model: dev.type || 'BleBox',
      on: on,
      brightness: brightness,
      kelvin: 4000,
      effects: [],
      devices: []
    };
  }

  if (f === 'deako') {
    var msgs = await deakoRpc(link, target, {
      transactionId: 'oih-list-1',
      type: 'DEVICE_LIST',
      dst: 'deako',
      src: 'OpenIoTHub'
    }, null, 2500);
    var list = [];
    msgs.forEach(function (m) {
      if (m && m.type === 'DEVICE_FOUND' && m.data) {
        list.push({
          id: m.data.uuid,
          name: m.data.name || m.data.uuid,
          on: !!(m.data.state && m.data.state.power),
          brightness: (m.data.state && m.data.state.dim !== undefined) ? Number(m.data.state.dim) : 100
        });
      }
    });
    return {
      flavor: 'deako',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Deako Lighting',
      on: list[0] ? list[0].on : false,
      brightness: list[0] ? list[0].brightness : 0,
      kelvin: 4000,
      effects: [],
      devices: list
    };
  }

  if (f === 'lunatone') {
    var lInfo = await client.json({ host: target.host, port: target.port, path: '/info' }).catch(function () { return {}; });
    var lDevs = await client.json({ host: target.host, port: target.port, path: '/devices' }).catch(function () { return { devices: [] }; });
    var devs = (lDevs.devices || []).map(function (d) {
      return {
        id: String(d.id),
        name: d.name || ('DALI #' + d.id),
        on: !!(d.features && d.features.switchable && d.features.switchable.status),
        brightness: (d.features && d.features.dimmable && d.features.dimmable.status) || 0
      };
    });
    return {
      flavor: 'lunatone',
      host: target.realHost || target.host,
      port: target.port,
      name: lInfo.name || target.name || 'Lunatone DALI-2',
      on: devs[0] ? devs[0].on : false,
      brightness: devs[0] ? devs[0].brightness : 0,
      kelvin: 4000,
      effects: [],
      devices: devs
    };
  }

  var tl = await client.request({ host: target.host, port: target.port, path: '/' }).catch(function () { return null; });
  return {
    flavor: f,
    host: target.realHost || target.host,
    port: target.port,
    name: target.name,
    on: !!(tl && tl.ok),
    brightness: 100,
    kelvin: 4000,
    effects: [],
    devices: []
  };
}

async function setLight(link, client, target, opts) {
  var o = opts || {};
  var f = target.flavor;

  if (f === 'elgato') {
    var payload = {};
    if (o.on !== undefined) payload.on = o.on ? 1 : 0;
    if (o.brightness !== undefined) payload.brightness = Math.max(0, Math.min(100, Math.round(Number(o.brightness))));
    if (o.kelvin !== undefined) payload.temperature = kelvinToElgatoMireds(o.kelvin);
    if (o.hue !== undefined) payload.hue = Number(o.hue);
    if (o.saturation !== undefined) payload.saturation = Number(o.saturation);
    await client.json({
      host: target.host,
      port: target.port,
      method: 'PUT',
      path: '/elgato/lights',
      json: { numberOfLights: 1, lights: [payload] }
    });
    return { flavor: 'elgato', updated: payload, ok: true };
  }

  if (f === 'nanoleaf') {
    if (!target.token) throw new Error('Nanoleaf auth token required. Run pair_nanoleaf first.');
    var state = {};
    if (o.on !== undefined) state.on = { value: !!o.on };
    if (o.brightness !== undefined) state.brightness = { value: Math.max(0, Math.min(100, Math.round(Number(o.brightness)))) };
    if (o.kelvin !== undefined) state.ct = { value: Math.max(1200, Math.min(6500, Math.round(Number(o.kelvin)))) };
    if (o.hue !== undefined) state.hue = { value: Math.max(0, Math.min(360, Math.round(Number(o.hue)))) };
    if (o.saturation !== undefined) state.sat = { value: Math.max(0, Math.min(100, Math.round(Number(o.saturation)))) };
    await client.request({
      host: target.host,
      port: target.port,
      method: 'PUT',
      path: '/api/v1/' + encodeURIComponent(target.token) + '/state',
      json: state
    });
    return { flavor: 'nanoleaf', updated: state, ok: true };
  }

  if (f === 'blebox') {
    var st = await getStatus(link, client, target);
    var bt = String(st.bleboxType || 'switchBox').toLowerCase();
    if (bt.indexOf('dimmer') >= 0) {
      var dimVal = o.on === false ? 0 : Math.round(((o.brightness !== undefined ? o.brightness : 100) / 100) * 255);
      await client.request({
        host: target.host,
        port: target.port,
        method: 'POST',
        path: '/api/dimmer/set',
        json: { dimmer: { desiredBrightness: dimVal } }
      });
    } else {
      var sVal = o.on ? '1' : '0';
      await client.request({ host: target.host, port: target.port, method: 'GET', path: '/s/' + sVal });
    }
    return { flavor: 'blebox', ok: true };
  }

  if (f === 'deako') {
    var subId = o.subId;
    if (!subId) {
      var dst = await getStatus(link, client, target);
      if (!dst.devices[0]) throw new Error('No Deako device found');
      subId = dst.devices[0].id;
    }
    var ctrlState = {};
    if (o.on !== undefined) ctrlState.power = !!o.on;
    if (o.brightness !== undefined) ctrlState.dim = Math.max(0, Math.min(100, Math.round(Number(o.brightness))));
    await deakoRpc(link, target, {
      transactionId: 'oih-ctrl-1',
      type: 'CONTROL',
      dst: 'deako',
      src: 'OpenIoTHub',
      data: { target: subId, state: ctrlState }
    }, function (m) { return m && m.type === 'CONTROL'; }, 2000);
    return { flavor: 'deako', subId: subId, state: ctrlState, ok: true };
  }

  if (f === 'lunatone') {
    var id = o.subId || '0';
    var body = {};
    if (o.on !== undefined) body.switchable = !!o.on;
    if (o.brightness !== undefined) body.dimmable = Number(o.brightness);
    await client.request({
      host: target.host,
      port: target.port,
      method: 'POST',
      path: '/device/' + encodeURIComponent(id) + '/control',
      json: body
    });
    return { flavor: 'lunatone', id: id, ok: true };
  }

  throw new Error('Light control not supported for ' + f);
}

async function selectEffect(client, target, effectName) {
  if (!target.token) throw new Error('Nanoleaf auth token required.');
  await client.request({
    host: target.host,
    port: target.port || 16021,
    method: 'PUT',
    path: '/api/v1/' + encodeURIComponent(target.token) + '/effects',
    json: { select: String(effectName || '') }
  });
  return { effect: effectName, ok: true };
}

module.exports = {
  inferTarget: inferTarget,
  kelvinToElgatoMireds: kelvinToElgatoMireds,
  elgatoMiredsToKelvin: elgatoMiredsToKelvin,
  pairNanoleaf: pairNanoleaf,
  getStatus: getStatus,
  setLight: setLight,
  selectEffect: selectEffect
};
