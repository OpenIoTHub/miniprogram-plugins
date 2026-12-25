'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var flavor = h.flavor || 'auto';
  var defaultPort = 8096;
  if (mdnsType.indexOf('_plexmediasvr._tcp') >= 0) {
    if (flavor === 'auto') flavor = 'plex';
    defaultPort = 32400;
  } else if (mdnsType.indexOf('_jellyfin._tcp') >= 0 || mdnsType.indexOf('_emby._tcp') >= 0) {
    if (flavor === 'auto') flavor = 'jellyfin';
    defaultPort = 8096;
  } else if (mdnsType.indexOf('_xbmc-jsonrpc._tcp') >= 0) {
    if (flavor === 'auto') flavor = 'kodi_tcp';
    defaultPort = 9090;
  } else if (mdnsType.indexOf('_xbmc-jsonrpc-h._tcp') >= 0) {
    if (flavor === 'auto') flavor = 'kodi';
    defaultPort = 8080;
  } else if (mdnsType.indexOf('_daap._tcp') >= 0 || mdnsType.indexOf('_rsp._tcp') >= 0) {
    if (flavor === 'auto') flavor = 'daap';
    defaultPort = 3689;
  }
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (flavor === 'auto') {
    if (base.port === 32400) flavor = 'plex';
    else if (base.port === 9090) flavor = 'kodi_tcp';
    else if (base.port === 3689) flavor = 'daap';
    else if (base.port === 8096 || base.port === 8920) flavor = 'jellyfin';
  }
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    flavor: flavor,
    token: h.token || '',
    username: h.username || '',
    password: h.password || '',
    name: h.name || base.name || 'Media Server'
  };
}

function parseDmap(u8) {
  var out = {};
  var r = new bytes.Reader(u8, false);
  while (r.remaining() >= 8) {
    var tag = r.text(4);
    var len = r.u32();
    if (len > r.remaining()) break;
    var payload = r.read(len);
    if (tag === 'msrv' || tag === 'mlog' || tag === 'mccr') {
      var nested = parseDmap(payload);
      Object.keys(nested).forEach(function (k) { out[k] = nested[k]; });
    } else if (tag === 'minm') {
      out.serverName = bytes.decodeText(payload);
    } else if (tag === 'msdc' && len === 4) {
      out.databasesCount = bytes.getUint32(payload, 0, false);
    } else if (tag === 'mstt' && len === 4) {
      out.status = bytes.getUint32(payload, 0, false);
    } else if ((tag === 'apro' || tag === 'mpro') && len === 4) {
      out[tag] = ((payload[0] << 8) | payload[1]) + '.' + ((payload[2] << 8) | payload[3]);
    }
  }
  return out;
}

function kodiTcpRpc(link, host, port, method, params, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, host, port, { timeout: timeoutMs || 6000 });
    var id = 1;
    var textBuf = '';
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('Kodi TCP JSON-RPC timed out'));
      }
    }, timeoutMs || 6000);

    conn.on('connect', function () {
      var msg = JSON.stringify({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
      conn.write(bytes.fromText(msg));
    });

    conn.on('data', function (chunk) {
      if (done) return;
      textBuf += bytes.decodeText(chunk);
      // Extract complete brace-balanced JSON objects so notifications are skipped until id===1 arrives
      var depth = 0;
      var inStr = false;
      var esc = false;
      var start = -1;
      for (var i = 0; i < textBuf.length; i++) {
        var ch = textBuf.charAt(i);
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') {
          if (depth === 0) start = i;
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0 && start >= 0) {
            var slice = textBuf.slice(start, i + 1);
            try {
              var obj = JSON.parse(slice);
              if (obj && obj.id === id) {
                done = true;
                clearTimeout(timer);
                conn.close();
                if (obj.error) return reject(new Error(obj.error.message || 'Kodi RPC error'));
                return resolve(obj.result);
              }
            } catch (e) {}
            start = -1;
          }
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject((ev && ev.error) || new Error('Kodi TCP socket closed'));
      }
    });
  });
}

async function kodiRpc(link, client, target, method, params) {
  if (target.flavor === 'kodi_tcp' || Number(target.port) === 9090) {
    return kodiTcpRpc(link, target.host, target.port, method, params);
  }
  var auth = target.username ? { username: target.username, password: target.password, basic: true } : undefined;
  var res = await client.json({
    host: target.host,
    port: target.port,
    method: 'POST',
    path: '/jsonrpc',
    auth: auth,
    json: { jsonrpc: '2.0', id: 1, method: method, params: params || {} }
  });
  if (res && res.error) throw new Error(res.error.message || 'Kodi JSON-RPC error');
  return res ? res.result : null;
}

async function detectFlavor(client, target) {
  if (target.flavor && target.flavor !== 'auto') return target.flavor;
  var jf = await client.request({ host: target.host, port: target.port, path: '/System/Info/Public', timeout: 3500 }).catch(function () { return null; });
  if (jf && jf.ok) return 'jellyfin';
  var px = await client.request({ host: target.host, port: target.port, path: '/identity', headers: { Accept: 'application/json' }, timeout: 3500 }).catch(function () { return null; });
  if (px && px.ok) return 'plex';
  var dp = await client.request({ host: target.host, port: target.port, path: '/server-info', headers: { 'Client-DAAP-Version': '3.12' }, timeout: 3500 }).catch(function () { return null; });
  if (dp && dp.ok && dp.body.length >= 8 && bytes.decodeText(dp.body.subarray(0, 4)) === 'msrv') return 'daap';
  return 'kodi';
}

async function getStatus(link, client, target) {
  var flavor = await detectFlavor(client, target);
  var t = Object.assign({}, target, { flavor: flavor });

  if (flavor === 'kodi' || flavor === 'kodi_tcp') {
    var app = await kodiRpc(link, client, t, 'Application.GetProperties', { properties: ['name', 'version', 'volume', 'muted'] });
    var players = await kodiRpc(link, client, t, 'Player.GetActivePlayers', {}).catch(function () { return []; });
    var nowPlaying = '';
    var playingState = 'idle';
    if (players && players.length > 0) {
      var pid = players[0].playerid;
      var itemRes = await kodiRpc(link, client, t, 'Player.GetItem', { playerid: pid, properties: ['title', 'artist', 'album'] }).catch(function () { return null; });
      var propRes = await kodiRpc(link, client, t, 'Player.GetProperties', { playerid: pid, properties: ['speed', 'percentage'] }).catch(function () { return {}; });
      nowPlaying = (itemRes && itemRes.item && (itemRes.item.title || itemRes.item.label)) || '';
      playingState = propRes && propRes.speed > 0 ? 'playing' : 'paused';
    }
    var ver = app && app.version ? (app.version.major + '.' + app.version.minor) : '';
    return {
      flavor: flavor,
      host: t.realHost || t.host,
      port: t.port,
      name: (app && app.name) || t.name || 'Kodi',
      version: ver,
      state: playingState,
      nowPlaying: nowPlaying,
      volume: app && typeof app.volume === 'number' ? app.volume : 100,
      muted: !!(app && app.muted),
      sessions: players || []
    };
  }

  if (flavor === 'jellyfin') {
    var pub = await client.json({ host: t.host, port: t.port, path: '/System/Info/Public' });
    var sessions = [];
    if (t.token) {
      sessions = await client.json({
        host: t.host,
        port: t.port,
        path: '/Sessions',
        headers: { 'X-Emby-Token': t.token }
      }).catch(function () { return []; });
    }
    var active = (sessions || []).find(function (s) { return s.NowPlayingItem; }) || (sessions && sessions[0]);
    return {
      flavor: 'jellyfin',
      host: t.realHost || t.host,
      port: t.port,
      name: (pub && pub.ServerName) || t.name || 'Jellyfin',
      version: (pub && pub.Version) || '',
      state: active && active.NowPlayingItem ? (active.PlayState && active.PlayState.IsPaused ? 'paused' : 'playing') : 'idle',
      nowPlaying: (active && active.NowPlayingItem && active.NowPlayingItem.Name) || '',
      sessionId: (active && active.Id) || '',
      sessions: (sessions || []).map(function (s) {
        return {
          id: s.Id,
          client: s.Client,
          device: s.DeviceName,
          nowPlaying: (s.NowPlayingItem && s.NowPlayingItem.Name) || ''
        };
      })
    };
  }

  if (flavor === 'plex') {
    var headers = { Accept: 'application/json' };
    if (t.token) headers['X-Plex-Token'] = t.token;
    var ident = await client.request({ host: t.host, port: t.port, path: '/identity', headers: headers });
    var version = '';
    var name = t.name || 'Plex Media Server';
    var identText = ident.text();
    try {
      var ij = JSON.parse(identText);
      version = (ij.MediaContainer && ij.MediaContainer.version) || '';
    } catch (e) {
      var vm = /version="([^"]+)"/.exec(identText);
      if (vm) version = vm[1];
    }
    var sessList = [];
    if (t.token) {
      var sr = await client.json({ host: t.host, port: t.port, path: '/status/sessions', headers: headers }).catch(function () { return null; });
      var meta = (sr && sr.MediaContainer && sr.MediaContainer.Metadata) || [];
      sessList = meta.map(function (m) {
        return { title: m.title, type: m.type, user: (m.User && m.User.title) || '' };
      });
    }
    return {
      flavor: 'plex',
      host: t.realHost || t.host,
      port: t.port,
      name: name,
      version: version,
      state: sessList.length > 0 ? 'playing' : 'idle',
      nowPlaying: sessList[0] ? sessList[0].title : '',
      sessions: sessList
    };
  }

  // DAAP / OwnTone
  var otPlayer = await client.request({ host: t.host, port: t.port, path: '/api/player', timeout: 3000 }).catch(function () { return null; });
  if (otPlayer && otPlayer.ok) {
    var pj = otPlayer.json();
    var cfg = await client.json({ host: t.host, port: t.port, path: '/api/config' }).catch(function () { return {}; });
    var queue = await client.json({ host: t.host, port: t.port, path: '/api/queue' }).catch(function () { return { items: [] }; });
    var cur = (queue.items || []).find(function (it) { return it.id === pj.item_id; }) || (queue.items && queue.items[0]);
    return {
      flavor: 'daap',
      subFlavor: 'owntone',
      host: t.realHost || t.host,
      port: t.port,
      name: cfg.library_name || t.name || 'OwnTone DAAP',
      version: cfg.version || '',
      state: pj.state || 'stopped',
      volume: pj.volume !== undefined ? pj.volume : 100,
      nowPlaying: cur ? ((cur.artist ? cur.artist + ' - ' : '') + cur.title) : '',
      sessions: []
    };
  }

  var daapRes = await client.request({
    host: t.host,
    port: t.port,
    path: '/server-info',
    headers: { 'Client-DAAP-Version': '3.12' }
  });
  if (!daapRes.ok) throw new Error('DAAP server-info HTTP ' + daapRes.status);
  var dmap = parseDmap(daapRes.body);
  return {
    flavor: 'daap',
    subFlavor: 'dmap',
    host: t.realHost || t.host,
    port: t.port,
    name: dmap.serverName || t.name || 'DAAP Music Share',
    version: dmap.apro || dmap.mpro || 'DAAP',
    databasesCount: dmap.databasesCount || 1,
    state: 'idle',
    nowPlaying: '',
    sessions: []
  };
}

async function controlPlayback(link, client, target, action, opts) {
  var o = opts || {};
  var flavor = await detectFlavor(client, target);
  var t = Object.assign({}, target, { flavor: flavor });

  if (flavor === 'kodi' || flavor === 'kodi_tcp') {
    if (typeof o.volume === 'number') {
      await kodiRpc(link, client, t, 'Application.SetVolume', { volume: o.volume });
    }
    if (action === 'mute' || action === 'unmute') {
      await kodiRpc(link, client, t, 'Application.SetMute', { mute: action === 'mute' });
      return { flavor: flavor, action: action, ok: true };
    }
    var players = await kodiRpc(link, client, t, 'Player.GetActivePlayers', {});
    if (!players || players.length === 0) return { flavor: flavor, action: action, ok: false, reason: 'no_active_player' };
    var pid = players[0].playerid;
    if (action === 'play_pause' || action === 'play' || action === 'pause') {
      await kodiRpc(link, client, t, 'Player.PlayPause', { playerid: pid });
    } else if (action === 'stop') {
      await kodiRpc(link, client, t, 'Player.Stop', { playerid: pid });
    } else if (action === 'next' || action === 'previous') {
      await kodiRpc(link, client, t, 'Player.GoTo', { playerid: pid, to: action });
    }
    return { flavor: flavor, action: action, ok: true };
  }

  if (flavor === 'jellyfin') {
    if (!t.token) throw new Error('Jellyfin/Emby playback control requires an API key / token.');
    var headers = { 'X-Emby-Token': t.token };
    var sid = o.sessionId;
    if (!sid) {
      var list = await client.json({ host: t.host, port: t.port, path: '/Sessions', headers: headers });
      var picked = (list || []).find(function (s) { return s.SupportsRemoteControl !== false; }) || (list && list[0]);
      if (!picked) throw new Error('No controllable Jellyfin session');
      sid = picked.Id;
    }
    var cmdMap = {
      play_pause: 'PlayPause',
      play: 'Unpause',
      pause: 'Pause',
      stop: 'Stop',
      next: 'NextTrack',
      previous: 'PreviousTrack'
    };
    if (cmdMap[action]) {
      await client.request({
        host: t.host,
        port: t.port,
        method: 'POST',
        path: '/Sessions/' + encodeURIComponent(sid) + '/Playing/' + cmdMap[action],
        headers: headers
      });
    } else if (action === 'mute' || action === 'unmute') {
      await client.request({
        host: t.host,
        port: t.port,
        method: 'POST',
        path: '/Sessions/' + encodeURIComponent(sid) + '/Command',
        headers: headers,
        json: { Name: action === 'mute' ? 'Mute' : 'Unmute' }
      });
    }
    return { flavor: flavor, sessionId: sid, action: action, ok: true };
  }

  if (flavor === 'daap') {
    if (typeof o.volume === 'number') {
      await client.request({ host: t.host, port: t.port, method: 'PUT', path: '/api/player/volume?volume=' + o.volume });
    }
    var otMap = { play_pause: 'toggle', play: 'play', pause: 'pause', stop: 'stop', next: 'next', previous: 'previous' };
    var ep = otMap[action] || 'toggle';
    var res = await client.request({ host: t.host, port: t.port, method: 'PUT', path: '/api/player/' + ep });
    return { flavor: 'daap', action: action, status: res.status, ok: res.ok };
  }

  throw new Error('Remote playback command not supported without active player endpoint for ' + flavor);
}

async function navigateKodi(link, client, target, key) {
  var map = {
    up: 'Input.Up',
    down: 'Input.Down',
    left: 'Input.Left',
    right: 'Input.Right',
    select: 'Input.Select',
    back: 'Input.Back',
    home: 'Input.Home',
    info: 'Input.Info'
  };
  var method = map[key] || 'Input.Select';
  await kodiRpc(link, client, target, method, {});
  return { key: key, method: method, ok: true };
}

async function searchLibrary(link, client, target, query) {
  var flavor = await detectFlavor(client, target);
  var t = Object.assign({}, target, { flavor: flavor });
  var q = String(query || '').trim().toLowerCase();

  if (flavor === 'kodi' || flavor === 'kodi_tcp') {
    var movies = await kodiRpc(link, client, t, 'VideoLibrary.GetMovies', { limits: { start: 0, end: 25 } }).catch(function () { return {}; });
    var songs = await kodiRpc(link, client, t, 'AudioLibrary.GetSongs', { limits: { start: 0, end: 25 } }).catch(function () { return {}; });
    var items = [].concat(
      ((movies && movies.movies) || []).map(function (m) { return { id: String(m.movieid), title: m.label, type: 'movie' }; }),
      ((songs && songs.songs) || []).map(function (s) { return { id: String(s.songid), title: s.label, type: 'song' }; })
    );
    if (q) items = items.filter(function (it) { return String(it.title || '').toLowerCase().indexOf(q) >= 0; });
    return items;
  }

  if (flavor === 'jellyfin' && t.token) {
    var jfRes = await client.json({
      host: t.host,
      port: t.port,
      path: '/Items',
      query: { Recursive: 'true', Limit: '25', SearchTerm: query || '' },
      headers: { 'X-Emby-Token': t.token }
    });
    return ((jfRes && jfRes.Items) || []).map(function (it) {
      return { id: it.Id, title: it.Name, type: it.Type };
    });
  }

  if (flavor === 'plex' && t.token) {
    var pxRes = await client.json({
      host: t.host,
      port: t.port,
      path: '/library/sections',
      headers: { Accept: 'application/json', 'X-Plex-Token': t.token }
    });
    var dirs = (pxRes && pxRes.MediaContainer && pxRes.MediaContainer.Directory) || [];
    return dirs.map(function (d) { return { id: String(d.key), title: d.title, type: d.type }; });
  }

  return [];
}

module.exports = {
  inferTarget: inferTarget,
  parseDmap: parseDmap,
  kodiRpc: kodiRpc,
  detectFlavor: detectFlavor,
  getStatus: getStatus,
  controlPlayback: controlPlayback,
  navigateKodi: navigateKodi,
  searchLibrary: searchLibrary
};
