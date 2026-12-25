'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

var COMMON_RTSP_PATHS = [
  '/',
  '/live',
  '/stream1',
  '/axis-media/media.amp',
  '/h264Preview_01_main',
  '/cam/realmonitor?channel=1&subtype=0'
];

var SNAPSHOT_PATHS = [
  '/axis-cgi/jpg/image.cgi',
  '/bha-api/image.cgi',
  '/api/frame.jpeg',
  '/snapshot.jpg',
  '/cgi-bin/snapshot.cgi',
  '/image/jpeg.cgi'
];

function md5Hex(text) {
  return bytes.toHex(net.hash.md5(bytes.fromText(text)));
}

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var isAxis = mdnsType.indexOf('_axis-video._tcp') >= 0;
  var isGo2rtc = mdnsType.indexOf('_go2rtc._tcp') >= 0;
  var isTls = mdnsType.indexOf('_rtsps._tcp') >= 0;
  var defaultPort = isAxis ? 80 : (isGo2rtc ? 1984 : (isTls ? 322 : 554));
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  var rtspPort = Number(h.rtspPort) || (isAxis || isGo2rtc ? 554 : base.port);
  var httpPort = Number(h.httpPort) || (isAxis || isGo2rtc ? base.port : 80);
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    rtspPort: rtspPort,
    httpPort: httpPort,
    tls: isTls && base.canTls ? 'insecure' : false,
    path: h.path || txt.path || (isAxis ? '/axis-media/media.amp' : '/'),
    username: h.username || '',
    password: h.password || '',
    mdnsType: mdnsType,
    name: h.name || base.name || 'RTSP Camera'
  };
}

function parseSdp(sdpText) {
  var lines = String(sdpText || '').split(/\r?\n/);
  var sessionName = '';
  var sessionInfo = '';
  var range = '';
  var tracks = [];
  var current = null;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.charAt(1) !== '=') continue;
    var type = line.charAt(0);
    var val = line.slice(2);
    if (type === 's' && !current) {
      sessionName = val;
    } else if (type === 'i' && !current) {
      sessionInfo = val;
    } else if (type === 'm') {
      var parts = val.split(/\s+/);
      current = {
        media: parts[0] || 'unknown',
        port: Number(parts[1]) || 0,
        proto: parts[2] || '',
        payloadType: parts[3] || '',
        codec: '',
        clockRate: 0,
        channels: 1,
        control: '',
        dimensions: '',
        fmtp: ''
      };
      tracks.push(current);
    } else if (type === 'a') {
      if (!current && val.indexOf('range:') === 0) {
        range = val.slice(6).trim();
      } else if (current) {
        if (val.indexOf('rtpmap:') === 0) {
          var sp = val.indexOf(' ');
          if (sp > 0) {
            var spec = val.slice(sp + 1).split('/');
            current.codec = spec[0] || '';
            current.clockRate = Number(spec[1]) || 0;
            current.channels = Number(spec[2]) || 1;
          }
        } else if (val.indexOf('control:') === 0) {
          current.control = val.slice(8).trim();
        } else if (val.indexOf('framesize:') === 0) {
          var fs = val.split(/\s+/);
          current.dimensions = fs[1] || '';
        } else if (val.indexOf('fmtp:') === 0) {
          current.fmtp = val.slice(5).trim();
        }
      }
    }
  }
  return {
    sessionName: sessionName,
    sessionInfo: sessionInfo,
    range: range,
    tracks: tracks
  };
}

function buildRtspAuthHeader(wwwAuth, method, uri, username, password) {
  if (!username) return '';
  var ch = String(wwwAuth || '');
  if (/^Digest\s/i.test(ch)) {
    var realmM = /realm="([^"]*)"/i.exec(ch);
    var nonceM = /nonce="([^"]*)"/i.exec(ch);
    var qopM = /qop="([^"]*)"/i.exec(ch);
    var opaqueM = /opaque="([^"]*)"/i.exec(ch);
    var realm = realmM ? realmM[1] : '';
    var nonce = nonceM ? nonceM[1] : '';
    var ha1 = md5Hex(username + ':' + realm + ':' + (password || ''));
    var ha2 = md5Hex(method + ':' + uri);
    var qop = qopM ? qopM[1].split(',')[0].trim() : '';
    var nc = '00000001';
    var cnonce = '4f49483132333435';
    var resp = qop
      ? md5Hex(ha1 + ':' + nonce + ':' + nc + ':' + cnonce + ':' + qop + ':' + ha2)
      : md5Hex(ha1 + ':' + nonce + ':' + ha2);
    var hdr = 'Digest username="' + username + '", realm="' + realm + '", nonce="' + nonce + '", uri="' + uri + '", response="' + resp + '"';
    if (qop) hdr += ', qop=' + qop + ', nc=' + nc + ', cnonce="' + cnonce + '"';
    if (opaqueM) hdr += ', opaque="' + opaqueM[1] + '"';
    return hdr;
  }
  var b64 = bytes.toBase64(bytes.fromText(username + ':' + (password || '')));
  return 'Basic ' + b64;
}

function rtspExchange(link, host, port, tls, rawRequest, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, host, port, { tls: tls || undefined, timeout: timeoutMs || 6000 });
    var buf = new Uint8Array(0);
    var done = false;
    var timer = setTimeout(function () {
      if (!done) {
        done = true;
        conn.close();
        reject(new Error('RTSP request timed out'));
      }
    }, timeoutMs || 6000);

    function finish(res) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      resolve(res);
    }

    conn.on('connect', function () {
      conn.write(bytes.fromText(rawRequest));
    });

    conn.on('data', function (chunk) {
      buf = bytes.concat(buf, chunk);
      var sep = bytes.indexOf(buf, bytes.fromText('\r\n\r\n'));
      if (sep < 0) return;
      var headText = bytes.decodeText(buf.subarray(0, sep));
      var lines = headText.split('\r\n');
      var statusM = /^RTSP\/1\.\d\s+(\d+)\s*(.*)$/i.exec(lines[0] || '');
      var status = statusM ? Number(statusM[1]) : 0;
      var headers = {};
      for (var i = 1; i < lines.length; i++) {
        var colon = lines[i].indexOf(':');
        if (colon > 0) {
          var k = lines[i].slice(0, colon).trim().toLowerCase();
          headers[k] = lines[i].slice(colon + 1).trim();
        }
      }
      var contentLen = Number(headers['content-length']) || 0;
      if (buf.length < sep + 4 + contentLen) return;
      var body = bytes.decodeText(buf.subarray(sep + 4, sep + 4 + contentLen));
      finish({ status: status, headers: headers, body: body });
    });

    conn.on('close', function (ev) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject((ev && ev.error) || new Error('RTSP socket closed unexpectedly'));
      }
    });
  });
}

async function rtspRequest(link, target, method, path, cseq, extraHeaders) {
  var p = path && path.charAt(0) === '/' ? path : '/' + (path || '');
  var scheme = target.tls ? 'rtsps' : 'rtsp';
  var uri = scheme + '://' + (target.realHost || target.host) + ':' + target.rtspPort + p;
  function makeMsg(seq, authHdr) {
    var msg = method + ' ' + uri + ' RTSP/1.0\r\n' +
      'CSeq: ' + seq + '\r\n' +
      'User-Agent: OpenIoTHub/2.0\r\n';
    if (extraHeaders) {
      Object.keys(extraHeaders).forEach(function (k) {
        msg += k + ': ' + extraHeaders[k] + '\r\n';
      });
    }
    if (authHdr) msg += 'Authorization: ' + authHdr + '\r\n';
    msg += '\r\n';
    return msg;
  }

  var res = await rtspExchange(link, target.host, target.rtspPort, target.tls, makeMsg(cseq, ''), 6000);
  if (res.status === 401 && target.username && res.headers['www-authenticate']) {
    var auth = buildRtspAuthHeader(res.headers['www-authenticate'], method, uri, target.username, target.password);
    res = await rtspExchange(link, target.host, target.rtspPort, target.tls, makeMsg(cseq + 1, auth), 6000);
  }
  return Object.assign({ uri: uri, path: p }, res);
}

async function describeRtsp(link, target) {
  var optRes = await rtspRequest(link, target, 'OPTIONS', target.path || '/', 1, {});
  var publicMethods = (optRes.headers['public'] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var pathsToTry = [target.path || '/'];
  for (var i = 0; i < COMMON_RTSP_PATHS.length; i++) {
    if (pathsToTry.indexOf(COMMON_RTSP_PATHS[i]) < 0) pathsToTry.push(COMMON_RTSP_PATHS[i]);
  }

  var descRes = null;
  for (var j = 0; j < pathsToTry.length; j++) {
    var candidate = await rtspRequest(link, target, 'DESCRIBE', pathsToTry[j], 10 + j * 2, { Accept: 'application/sdp' });
    descRes = candidate;
    if (candidate.status === 200) break;
    if (candidate.status === 401) break;
  }

  var sdp = descRes && descRes.status === 200 ? parseSdp(descRes.body) : { sessionName: '', sessionInfo: '', range: '', tracks: [] };
  return {
    rtspUrl: descRes ? descRes.uri : ('rtsp://' + (target.realHost || target.host) + ':' + target.rtspPort + (target.path || '/')),
    path: descRes ? descRes.path : (target.path || '/'),
    status: descRes ? descRes.status : optRes.status,
    server: (descRes && descRes.headers['server']) || optRes.headers['server'] || '',
    methods: publicMethods,
    sdp: sdp
  };
}

async function captureSnapshot(client, target) {
  var auth = target.username ? { username: target.username, password: target.password } : undefined;
  if (target.httpPort === 1984 || target.mdnsType.indexOf('_go2rtc._tcp') >= 0) {
    var streams = await client.json({
      host: target.host,
      port: target.httpPort,
      path: '/api/streams',
      auth: auth,
      timeout: 4000
    }).catch(function () { return null; });
    if (streams && typeof streams === 'object') {
      var names = Object.keys(streams);
      if (names.length > 0) {
        var gRes = await client.request({
          host: target.host,
          port: target.httpPort,
          path: '/api/frame.jpeg?src=' + encodeURIComponent(names[0]),
          auth: auth,
          timeout: 6000
        });
        if (gRes.ok && gRes.body.length > 0) {
          var gb64 = bytes.toBase64(gRes.body);
          return {
            path: '/api/frame.jpeg?src=' + names[0],
            contentType: 'image/jpeg',
            size: gRes.body.length,
            dataUri: 'data:image/jpeg;base64,' + gb64,
            streams: names
          };
        }
      }
    }
  }

  for (var i = 0; i < SNAPSHOT_PATHS.length; i++) {
    var p = SNAPSHOT_PATHS[i];
    var res = await client.request({
      host: target.host,
      port: target.httpPort || 80,
      path: p,
      auth: auth,
      timeout: 5000
    }).catch(function () { return null; });
    if (res && res.ok && res.body && res.body.length > 16) {
      var ct = (res.headers['content-type'] || 'image/jpeg').split(';')[0].trim();
      if (ct.indexOf('image/') === 0 || (res.body[0] === 0xff && res.body[1] === 0xd8)) {
        var b64 = bytes.toBase64(res.body);
        return {
          path: p,
          contentType: 'image/jpeg',
          size: res.body.length,
          dataUri: 'data:image/jpeg;base64,' + b64
        };
      }
    }
  }
  throw new Error('No HTTP JPEG snapshot endpoint answered on port ' + (target.httpPort || 80));
}

async function ptzMove(client, target, direction) {
  var auth = target.username ? { username: target.username, password: target.password } : undefined;
  var query = direction === 'zoomin'
    ? { rzoom: '500' }
    : direction === 'zoomout'
      ? { rzoom: '-500' }
      : { move: direction };
  var res = await client.request({
    host: target.host,
    port: target.httpPort || 80,
    path: '/axis-cgi/com/ptz.cgi',
    query: query,
    auth: auth
  });
  if (!res.ok) throw new Error('PTZ HTTP ' + res.status);
  return { direction: direction, status: res.status, ok: true };
}

async function triggerDoorBirdRelay(client, target, relay) {
  var auth = target.username ? { username: target.username, password: target.password } : undefined;
  var r = Number(relay) || 1;
  var res = await client.request({
    host: target.host,
    port: target.httpPort || 80,
    path: '/bha-api/open-door.cgi',
    query: { r: String(r) },
    auth: auth
  });
  if (!res.ok) throw new Error('DoorBird relay HTTP ' + res.status);
  return { relay: r, status: res.status, ok: true };
}

module.exports = {
  inferTarget: inferTarget,
  parseSdp: parseSdp,
  buildRtspAuthHeader: buildRtspAuthHeader,
  describeRtsp: describeRtsp,
  captureSnapshot: captureSnapshot,
  ptzMove: ptzMove,
  triggerDoorBirdRelay: triggerDoorBirdRelay
};
