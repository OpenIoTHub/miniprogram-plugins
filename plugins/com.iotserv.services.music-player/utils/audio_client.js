'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function xmlTag(xml, name) {
  var re = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + name + '>', 'i');
  var m = re.exec(xml || '');
  return m ? m[1].trim() : '';
}

function hexToText(hex) {
  var b = bytes.fromHex(hex);
  return b ? bytes.decodeText(b) : hex;
}

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var protocol = h.protocol || 'auto';
  var defaultPort = 6600;

  if (mdnsType.indexOf('_mpd._tcp') >= 0) { protocol = 'mpd'; defaultPort = 6600; }
  else if (mdnsType.indexOf('_volumio._tcp') >= 0) { protocol = 'volumio'; defaultPort = 3000; }
  else if (mdnsType.indexOf('_snapcast') >= 0) { protocol = mdnsType.indexOf('http') >= 0 ? 'snapcast_http' : 'snapcast'; defaultPort = mdnsType.indexOf('http') >= 0 ? 1780 : 1705; }
  else if (mdnsType.indexOf('_heos-audio._tcp') >= 0) { protocol = 'heos'; defaultPort = 1255; }
  else if (mdnsType.indexOf('_linkplay._tcp') >= 0) { protocol = 'linkplay'; defaultPort = 80; }
  else if (mdnsType.indexOf('_soundtouch._tcp') >= 0) { protocol = 'soundtouch'; defaultPort = 8090; }
  else if (mdnsType.indexOf('_musc._tcp') >= 0) { protocol = 'bluos'; defaultPort = 11000; }
  else if (mdnsType.indexOf('_airplay._tcp') >= 0 || mdnsType.indexOf('_raop._tcp') >= 0) { protocol = 'airplay'; defaultPort = 7000; }
  else if (mdnsType.indexOf('_dacp._tcp') >= 0 || mdnsType.indexOf('_touch-able._tcp') >= 0) { protocol = 'dacp'; defaultPort = 3689; }
  else if (mdnsType.indexOf('_spotify-connect._tcp') >= 0) { protocol = 'spotify'; defaultPort = 80; }
  else if (mdnsType.indexOf('_smoip._tcp') >= 0 || mdnsType.indexOf('_stream-magic._tcp') >= 0) { protocol = 'streammagic'; defaultPort = 80; }
  else if (mdnsType.indexOf('_bangolufsen._tcp') >= 0) { protocol = 'bangolufsen'; defaultPort = 80; }
  else if (mdnsType.indexOf('_devialet-http._tcp') >= 0) { protocol = 'devialet'; defaultPort = 80; }
  else if (mdnsType.indexOf('_rio._tcp') >= 0) { protocol = 'rio'; defaultPort = 9621; }
  else if (mdnsType.indexOf('_mass._tcp') >= 0) { protocol = 'mass'; defaultPort = 8095; }
  else if (mdnsType.indexOf('_pulse-server._tcp') >= 0) { protocol = 'pulse'; defaultPort = 4713; }

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.protocol && h.protocol !== 'auto') protocol = h.protocol;
  else if (protocol === 'auto') {
    if (base.port === 6600) protocol = 'mpd';
    else if (base.port === 1705) protocol = 'snapcast';
    else if (base.port === 1780) protocol = 'snapcast_http';
    else if (base.port === 1255) protocol = 'heos';
    else if (base.port === 8090) protocol = 'soundtouch';
    else if (base.port === 11000) protocol = 'bluos';
    else if (base.port === 9621) protocol = 'rio';
    else if (base.port === 7000) protocol = 'airplay';
    else protocol = 'volumio';
  }

  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    protocol: protocol,
    password: h.password || '',
    cpath: txt.CPath || txt.cpath || '/zc',
    txt: txt,
    name: h.name || base.name || 'Audio Player'
  };
}

function mpdCommand(link, target, commands, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 6600, { timeout: timeoutMs || 6000 });
    var lineReader = net.framing.lines();
    var greeted = false;
    var lines = [];
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('MPD command timed out'));
      }
    }, timeoutMs || 6000);

    function finish(err, val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      if (err) reject(err);
      else resolve(val);
    }

    conn.on('data', function (chunk) {
      var batch = lineReader.push(chunk);
      for (var i = 0; i < batch.length; i++) {
        var line = batch[i];
        if (!greeted) {
          if (line.indexOf('OK MPD') === 0) {
            greeted = true;
            var script = 'command_list_begin\n';
            if (target.password) script += 'password "' + target.password + '"\n';
            commands.forEach(function (c) { script += c + '\n'; });
            script += 'command_list_end\n';
            conn.write(bytes.fromText(script));
          } else if (line.indexOf('ACK ') === 0) {
            return finish(new Error(line));
          }
          continue;
        }
        if (line === 'OK') {
          return finish(null, lines);
        }
        if (line.indexOf('ACK ') === 0) {
          return finish(new Error(line));
        }
        lines.push(line);
      }
    });

    conn.on('close', function (ev) {
      if (!done) finish((ev && ev.error) || new Error('MPD socket closed'));
    });
  });
}

function parseKvLines(lines) {
  var map = {};
  (lines || []).forEach(function (l) {
    var idx = l.indexOf(':');
    if (idx > 0) {
      var k = l.slice(0, idx).trim().toLowerCase();
      var v = l.slice(idx + 1).trim();
      if (map[k] === undefined) map[k] = v;
    }
  });
  return map;
}

function tcpLineRpc(link, host, port, payloadLine, matchFn, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, host, port, { timeout: timeoutMs || 6000 });
    var reader = net.framing.lines();
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('TCP audio RPC timed out'));
      }
    }, timeoutMs || 6000);

    conn.on('connect', function () {
      conn.write(bytes.fromText(payloadLine + '\r\n'));
    });

    conn.on('data', function (chunk) {
      var lines = reader.push(chunk);
      for (var i = 0; i < lines.length; i++) {
        var res = matchFn(lines[i]);
        if (res !== undefined) {
          done = true;
          clearTimeout(timer);
          conn.close();
          return resolve(res);
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject((ev && ev.error) || new Error('TCP audio socket closed'));
      }
    });
  });
}

async function snapcastRpc(link, client, target, method, params) {
  var req = { id: 1, jsonrpc: '2.0', method: method, params: params || {} };
  if (target.protocol === 'snapcast_http' || Number(target.port) === 1780) {
    var res = await client.json({ host: target.host, port: target.port, method: 'POST', path: '/jsonrpc', json: req });
    if (res && res.error) throw new Error(res.error.message || 'Snapcast error');
    return res && res.result;
  }
  var parsed = await tcpLineRpc(link, target.host, target.port || 1705, JSON.stringify(req), function (line) {
    try {
      var obj = JSON.parse(line);
      if (obj && obj.id === 1) return obj;
    } catch (e) {}
    return undefined;
  });
  if (parsed.error) throw new Error(parsed.error.message || 'Snapcast error');
  return parsed.result;
}

async function heosCmd(link, target, cmd) {
  return tcpLineRpc(link, target.host, target.port || 1255, 'heos://' + cmd, function (line) {
    try {
      var obj = JSON.parse(line);
      if (obj && obj.heos && obj.heos.message !== 'under process') return obj;
    } catch (e) {}
    return undefined;
  });
}

async function getStatus(link, client, target) {
  var p = target.protocol;

  if (p === 'mpd') {
    var lines = await mpdCommand(link, target, ['status', 'currentsong']);
    var kv = parseKvLines(lines);
    return {
      protocol: 'mpd',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'MPD Server',
      state: kv.state === 'play' ? 'playing' : (kv.state === 'pause' ? 'paused' : 'stopped'),
      title: kv.title || kv.file || '',
      artist: kv.artist || '',
      album: kv.album || '',
      volume: kv.volume !== undefined ? Math.max(0, Number(kv.volume)) : 100,
      repeat: kv.repeat === '1',
      random: kv.random === '1',
      clients: []
    };
  }

  if (p === 'snapcast' || p === 'snapcast_http') {
    var st = await snapcastRpc(link, client, target, 'Server.GetStatus', {});
    var srv = (st && st.server) || {};
    var groups = srv.groups || [];
    var clients = [];
    groups.forEach(function (g) {
      (g.clients || []).forEach(function (c) {
        clients.push({
          id: c.id,
          name: (c.config && c.config.name) || (c.host && c.host.name) || c.id,
          volume: (c.config && c.config.volume && c.config.volume.percent) || 0,
          muted: !!(c.config && c.config.volume && c.config.volume.muted),
          connected: !!c.connected
        });
      });
    });
    var streams = srv.streams || [];
    var activeStream = streams[0];
    return {
      protocol: p,
      host: target.realHost || target.host,
      port: target.port,
      name: (srv.server && srv.server.host && srv.server.host.name) || target.name || 'Snapcast',
      state: activeStream && activeStream.status === 'playing' ? 'playing' : 'idle',
      title: activeStream ? activeStream.id : '',
      volume: clients[0] ? clients[0].volume : 100,
      clients: clients
    };
  }

  if (p === 'heos') {
    var playersRes = await heosCmd(link, target, 'player/get_players');
    var players = playersRes.payload || [];
    var first = players[0] || {};
    var pid = first.pid;
    var media = pid ? (await heosCmd(link, target, 'player/get_now_playing_media?pid=' + pid).catch(function () { return {}; })).payload || {} : {};
    var volRes = pid ? await heosCmd(link, target, 'player/get_volume?pid=' + pid).catch(function () { return null; }) : null;
    var volM = volRes && volRes.heos && /level=(\d+)/.exec(volRes.heos.message || '');
    return {
      protocol: 'heos',
      host: target.realHost || target.host,
      port: target.port,
      name: first.name || target.name || 'Denon HEOS',
      playerId: pid !== undefined ? String(pid) : '',
      state: 'playing',
      title: media.song || media.station || '',
      artist: media.artist || '',
      album: media.album || '',
      volume: volM ? Number(volM[1]) : 50,
      clients: players.map(function (pl) { return { id: String(pl.pid), name: pl.name, model: pl.model }; })
    };
  }

  if (p === 'soundtouch') {
    var infoRes = await client.request({ host: target.host, port: target.port, path: '/info' });
    var npRes = await client.request({ host: target.host, port: target.port, path: '/now_playing' }).catch(function () { return { text: function () { return ''; } }; });
    var vRes = await client.request({ host: target.host, port: target.port, path: '/volume' }).catch(function () { return { text: function () { return ''; } }; });
    var infoXml = infoRes.text();
    var npXml = npRes.text();
    var vXml = vRes.text();
    var playSt = xmlTag(npXml, 'playStatus');
    return {
      protocol: 'soundtouch',
      host: target.realHost || target.host,
      port: target.port,
      name: xmlTag(infoXml, 'name') || target.name || 'Bose SoundTouch',
      state: playSt === 'PLAY_STATE' ? 'playing' : (playSt === 'PAUSE_STATE' ? 'paused' : 'idle'),
      title: xmlTag(npXml, 'track') || xmlTag(npXml, 'stationName') || '',
      artist: xmlTag(npXml, 'artist') || '',
      album: xmlTag(npXml, 'album') || '',
      volume: Number(xmlTag(vXml, 'actualvolume')) || 0,
      muted: xmlTag(vXml, 'muteenabled') === 'true',
      clients: []
    };
  }

  if (p === 'bluos') {
    var bRes = await client.request({ host: target.host, port: target.port, path: '/Status' });
    var bXml = bRes.text();
    var stRaw = xmlTag(bXml, 'state');
    return {
      protocol: 'bluos',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'BluOS Player',
      state: stRaw === 'play' || stRaw === 'stream' ? 'playing' : (stRaw === 'pause' ? 'paused' : 'idle'),
      title: xmlTag(bXml, 'title1') || xmlTag(bXml, 'name') || '',
      artist: xmlTag(bXml, 'title2') || '',
      album: xmlTag(bXml, 'title3') || '',
      volume: Number(xmlTag(bXml, 'volume')) || 0,
      clients: []
    };
  }

  if (p === 'linkplay') {
    var lpStatus = await client.json({ host: target.host, port: target.port, path: '/httpapi.asp?command=getPlayerStatus' }).catch(function () { return null; });
    var lpDev = await client.json({ host: target.host, port: target.port, path: '/httpapi.asp?command=getStatusEx' }).catch(function () { return {}; });
    var stObj = lpStatus || {};
    return {
      protocol: 'linkplay',
      host: target.realHost || target.host,
      port: target.port,
      name: lpDev.DeviceName || target.name || 'LinkPlay / WiiM',
      state: stObj.status === 'play' ? 'playing' : (stObj.status === 'pause' ? 'paused' : 'idle'),
      title: stObj.Title ? hexToText(stObj.Title) : '',
      artist: stObj.Artist ? hexToText(stObj.Artist) : '',
      album: stObj.Album ? hexToText(stObj.Album) : '',
      volume: Number(stObj.vol) || 50,
      muted: stObj.mute === '1',
      clients: []
    };
  }

  if (p === 'volumio') {
    var vj = await client.json({ host: target.host, port: target.port, path: '/api/v1/getState' });
    return {
      protocol: 'volumio',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Volumio',
      state: vj.status === 'play' ? 'playing' : (vj.status === 'pause' ? 'paused' : 'idle'),
      title: vj.title || '',
      artist: vj.artist || '',
      album: vj.album || '',
      volume: Number(vj.volume) || 0,
      muted: !!vj.mute,
      clients: []
    };
  }

  if (p === 'spotify') {
    var sp = await client.json({ host: target.host, port: target.port, path: target.cpath + '?action=getInfo' });
    return {
      protocol: 'spotify',
      host: target.realHost || target.host,
      port: target.port,
      name: sp.remoteName || target.name || 'Spotify Connect',
      state: sp.activeUser ? 'playing' : 'idle',
      title: sp.deviceType || 'Spotify Connect Receiver',
      artist: sp.brandDisplayName || '',
      volume: 100,
      clients: []
    };
  }

  if (p === 'airplay' || p === 'dacp') {
    var apRes = await client.request({ host: target.host, port: target.port, path: '/info' }).catch(function () { return null; });
    var model = (target.txt && (target.txt.model || target.txt.am)) || 'AirPlay Receiver';
    return {
      protocol: p,
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || model,
      state: apRes && apRes.ok ? 'idle' : 'online',
      title: model,
      artist: (target.txt && target.txt.srcvers) ? ('AirPlay ' + target.txt.srcvers) : '',
      volume: 100,
      clients: []
    };
  }

  if (p === 'rio') {
    var rioLine = await tcpLineRpc(link, target.host, target.port || 9621, 'VERSION', function (l) {
      return l.indexOf('S ') === 0 || l.indexOf('E ') === 0 ? l : undefined;
    });
    return {
      protocol: 'rio',
      host: target.realHost || target.host,
      port: target.port,
      name: target.name || 'Russound RIO',
      state: 'online',
      title: rioLine,
      volume: 50,
      clients: []
    };
  }

  // StreamMagic / Bang & Olufsen / Devialet / Music Assistant / PulseAudio HTTP or TCP check
  var generic = await client.request({ host: target.host, port: target.port, path: '/' }).catch(function () { return null; });
  return {
    protocol: p,
    host: target.realHost || target.host,
    port: target.port,
    name: target.name,
    state: generic ? 'online' : 'idle',
    title: p.toUpperCase(),
    volume: 50,
    clients: []
  };
}

async function controlPlayback(link, client, target, action) {
  var p = target.protocol;
  if (p === 'mpd') {
    var mpdCmd = action === 'play' ? 'play'
      : action === 'pause' ? 'pause 1'
        : action === 'toggle' ? 'pause'
          : action === 'stop' ? 'stop'
            : action === 'next' ? 'next' : 'previous';
    await mpdCommand(link, target, [mpdCmd]);
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'volumio') {
    var vCmd = action === 'previous' ? 'prev' : action;
    await client.request({ host: target.host, port: target.port, path: '/api/v1/commands/?cmd=' + vCmd });
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'linkplay') {
    var lpCmd = action === 'toggle' ? 'onepause' : (action === 'previous' ? 'prev' : action);
    await client.request({ host: target.host, port: target.port, path: '/httpapi.asp?command=setPlayerCmd:' + lpCmd });
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'soundtouch') {
    var keyMap = { play: 'PLAY', pause: 'PAUSE', toggle: 'PLAY_PAUSE', stop: 'STOP', next: 'NEXT_TRACK', previous: 'PREV_TRACK', power: 'POWER' };
    var k = keyMap[action] || 'PLAY_PAUSE';
    await client.request({ host: target.host, port: target.port, method: 'POST', path: '/key', headers: { 'Content-Type': 'text/xml' }, body: '<key state="press" sender="Gabbo">' + k + '</key>' });
    await client.request({ host: target.host, port: target.port, method: 'POST', path: '/key', headers: { 'Content-Type': 'text/xml' }, body: '<key state="release" sender="Gabbo">' + k + '</key>' });
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'bluos') {
    var bMap = { play: '/Play', pause: '/Pause', toggle: '/Pause?toggle=1', stop: '/Stop', next: '/Skip', previous: '/Back' };
    await client.request({ host: target.host, port: target.port, path: bMap[action] || '/Pause?toggle=1' });
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'heos') {
    var st = await getStatus(link, client, target);
    if (!st.playerId) throw new Error('No HEOS player ID');
    if (action === 'next' || action === 'previous') {
      await heosCmd(link, target, 'player/play_' + action + '?pid=' + st.playerId);
    } else {
      var hState = action === 'pause' ? 'pause' : (action === 'stop' ? 'stop' : 'play');
      await heosCmd(link, target, 'player/set_play_state?pid=' + st.playerId + '&state=' + hState);
    }
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'dacp' || p === 'airplay') {
    var dMap = { play: 'play', pause: 'pause', toggle: 'playpause', stop: 'stop', next: 'nextitem', previous: 'previtem' };
    await client.request({ host: target.host, port: target.port, path: '/ctrl-int/1/' + (dMap[action] || 'playpause') });
    return { protocol: p, action: action, ok: true };
  }
  if (p === 'rio') {
    var rCmd = action === 'power' || action === 'stop' ? 'zoneOff' : 'zoneOn';
    await tcpLineRpc(link, target.host, target.port || 9621, 'EVENT C[1].Z[1]!' + rCmd, function () { return true; });
    return { protocol: p, action: action, ok: true };
  }
  throw new Error('Transport action not supported for ' + p);
}

async function setVolume(link, client, target, volume, opts) {
  var o = opts || {};
  var vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
  var p = target.protocol;
  if (p === 'mpd') {
    await mpdCommand(link, target, ['setvol ' + vol]);
    return { protocol: p, volume: vol, ok: true };
  }
  if (p === 'snapcast' || p === 'snapcast_http') {
    var cid = o.clientId;
    if (!cid) {
      var st = await getStatus(link, client, target);
      if (!st.clients || !st.clients[0]) throw new Error('No Snapcast client connected');
      cid = st.clients[0].id;
    }
    await snapcastRpc(link, client, target, 'Client.SetVolume', {
      id: cid,
      volume: { percent: vol, muted: o.muted === true }
    });
    return { protocol: p, clientId: cid, volume: vol, ok: true };
  }
  if (p === 'volumio') {
    await client.request({ host: target.host, port: target.port, path: '/api/v1/commands/?cmd=volume&volume=' + vol });
    return { protocol: p, volume: vol, ok: true };
  }
  if (p === 'linkplay') {
    await client.request({ host: target.host, port: target.port, path: '/httpapi.asp?command=setPlayerCmd:vol:' + vol });
    return { protocol: p, volume: vol, ok: true };
  }
  if (p === 'soundtouch') {
    await client.request({ host: target.host, port: target.port, method: 'POST', path: '/volume', headers: { 'Content-Type': 'text/xml' }, body: '<volume>' + vol + '</volume>' });
    return { protocol: p, volume: vol, ok: true };
  }
  if (p === 'bluos') {
    await client.request({ host: target.host, port: target.port, path: '/Volume?level=' + vol });
    return { protocol: p, volume: vol, ok: true };
  }
  if (p === 'heos') {
    var pid = o.clientId;
    if (!pid) {
      var hst = await getStatus(link, client, target);
      pid = hst.playerId;
    }
    await heosCmd(link, target, 'player/set_volume?pid=' + pid + '&level=' + vol);
    return { protocol: p, playerId: pid, volume: vol, ok: true };
  }
  throw new Error('Volume adjustment not supported for ' + p);
}

async function selectPreset(link, client, target, preset) {
  var n = Number(preset) || 1;
  if (target.protocol === 'soundtouch') {
    var key = 'PRESET_' + Math.max(1, Math.min(6, n));
    await client.request({ host: target.host, port: target.port, method: 'POST', path: '/key', headers: { 'Content-Type': 'text/xml' }, body: '<key state="release" sender="Gabbo">' + key + '</key>' });
    return { protocol: 'soundtouch', preset: n, ok: true };
  }
  if (target.protocol === 'mpd') {
    await mpdCommand(link, target, ['play ' + Math.max(0, n)]);
    return { protocol: 'mpd', queuePos: n, ok: true };
  }
  if (target.protocol === 'volumio') {
    await client.request({ host: target.host, port: target.port, path: '/api/v1/commands/?cmd=play&N=' + Math.max(0, n) });
    return { protocol: 'volumio', queuePos: n, ok: true };
  }
  throw new Error('Preset selection not supported for ' + target.protocol);
}

module.exports = {
  inferTarget: inferTarget,
  mpdCommand: mpdCommand,
  snapcastRpc: snapcastRpc,
  heosCmd: heosCmd,
  getStatus: getStatus,
  controlPlayback: controlPlayback,
  setVolume: setVolume,
  selectPreset: selectPreset
};
