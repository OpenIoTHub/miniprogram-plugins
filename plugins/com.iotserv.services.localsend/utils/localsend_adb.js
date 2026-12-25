'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

var ADB_CNXN = 0x4e584e43;
var ADB_AUTH = 0x48545541;
var ADB_OPEN = 0x4e45504f;
var ADB_OKAY = 0x59414b4f;
var ADB_WRTE = 0x45545257;
var ADB_CLSE = 0x45534c43;

var KEY_CODES = {
  home: 3,
  back: 4,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  center: 23,
  volume_up: 24,
  volume_down: 25,
  power: 26
};

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var protocol = h.protocol || 'auto';
  var defaultPort = 53317;
  if (mdnsType.indexOf('_adb') >= 0) { protocol = 'adb'; defaultPort = 5555; }
  else if (mdnsType.indexOf('_kdeconnect._udp') >= 0) { protocol = 'kdeconnect'; defaultPort = 1716; }
  else if (mdnsType.indexOf('_localsend._tcp') >= 0) { protocol = 'localsend'; defaultPort = 53317; }

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.protocol && h.protocol !== 'auto') protocol = h.protocol;
  else if (protocol === 'auto') {
    if (base.port === 5555) protocol = 'adb';
    else if (base.port === 1716) protocol = 'kdeconnect';
    else protocol = 'localsend';
  }
  var useHttps = String(txt.protocol || h.scheme || '').toLowerCase() === 'https';
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    protocol: protocol,
    tls: useHttps && base.canTls ? 'insecure' : false,
    mdnsType: mdnsType,
    name: h.name || txt.alias || base.name || protocol.toUpperCase()
  };
}

// ------------------------- LOCALSEND v2 -------------------------

async function localSendRequest(client, target, opts) {
  var first = await client.request(Object.assign({
    host: target.host,
    port: target.port || 53317,
    tls: target.tls || undefined
  }, opts)).catch(function (err) {
    if (!target.tls && target.canTls !== false) return null;
    throw err;
  });
  if (first) return first;
  return client.request(Object.assign({
    host: target.host,
    port: target.port || 53317,
    tls: 'insecure'
  }, opts));
}

async function getLocalSendInfo(client, target) {
  var res = await localSendRequest(client, target, { method: 'GET', path: '/api/localsend/v2/info' });
  if (!res.ok) throw new Error('LocalSend info HTTP ' + res.status);
  var info = res.json();
  return {
    protocol: 'localsend',
    host: target.realHost || target.host,
    port: target.port,
    alias: info.alias || target.name,
    version: info.version || '2.0',
    deviceModel: info.deviceModel || '',
    deviceType: info.deviceType || ''
  };
}

async function localSendPush(client, target, opts) {
  var o = opts || {};
  var text = String(o.content || '');
  var payloadBytes = o.bytes || bytes.fromText(text);
  var fileName = o.fileName || 'message.txt';
  var fileType = o.fileType || 'text/plain';
  var query = o.pin ? { pin: o.pin } : undefined;

  var prepRes = await localSendRequest(client, target, {
    method: 'POST',
    path: '/api/localsend/v2/prepare-upload',
    query: query,
    json: {
      info: {
        alias: 'OpenIoTHub',
        version: '2.0',
        deviceModel: 'OpenIoTHub',
        deviceType: 'mobile',
        fingerprint: 'openiothub-localsend',
        port: 53317,
        protocol: 'http',
        download: false
      },
      files: {
        f1: {
          id: 'f1',
          fileName: fileName,
          size: payloadBytes.length,
          fileType: fileType,
          preview: text.length <= 512 ? text : undefined
        }
      }
    }
  });

  if (prepRes.status === 204) {
    return { sent: true, mode: 'instant_preview', size: payloadBytes.length };
  }
  if (!prepRes.ok) {
    throw new Error('LocalSend prepare-upload rejected with HTTP ' + prepRes.status);
  }
  var prep = prepRes.json();
  var sessionId = prep.sessionId;
  var token = prep.files && prep.files.f1;
  if (!sessionId || !token) {
    return { sent: true, mode: 'accepted_no_body', size: payloadBytes.length };
  }
  var upRes = await localSendRequest(client, target, {
    method: 'POST',
    path: '/api/localsend/v2/upload',
    query: { sessionId: sessionId, fileId: 'f1', token: token },
    headers: { 'Content-Type': 'application/octet-stream' },
    body: payloadBytes
  });
  if (!upRes.ok) throw new Error('LocalSend upload HTTP ' + upRes.status);
  return { sent: true, mode: 'upload', sessionId: sessionId, size: payloadBytes.length };
}

// ------------------------- ANDROID ADB TCP WIRE PROTOCOL -------------------------

function encodeAdbMessage(command, arg0, arg1, payloadBytes) {
  var data = payloadBytes ? bytes.of(payloadBytes) : new Uint8Array(0);
  var sum = 0;
  for (var i = 0; i < data.length; i++) sum = (sum + data[i]) >>> 0;
  var magic = (command ^ 0xffffffff) >>> 0;
  return new bytes.Writer(true)
    .u32(command)
    .u32(arg0 >>> 0)
    .u32(arg1 >>> 0)
    .u32(data.length)
    .u32(sum)
    .u32(magic)
    .write(data)
    .finish();
}

function parseAdbMessages(buf) {
  var msgs = [];
  var pos = 0;
  while (pos + 24 <= buf.length) {
    var cmd = bytes.getUint32(buf, pos, true);
    var arg0 = bytes.getUint32(buf, pos + 4, true);
    var arg1 = bytes.getUint32(buf, pos + 8, true);
    var dlen = bytes.getUint32(buf, pos + 12, true);
    if (pos + 24 + dlen > buf.length) break;
    var data = buf.subarray(pos + 24, pos + 24 + dlen);
    msgs.push({ command: cmd, arg0: arg0, arg1: arg1, data: data });
    pos += 24 + dlen;
  }
  return { messages: msgs, rest: buf.subarray(pos) };
}

function adbSession(link, target, shellCommand, timeoutMs) {
  var tlsOpt = target.mdnsType && target.mdnsType.indexOf('tls') >= 0 && link && link.supports && link.supports('tls')
    ? 'insecure'
    : undefined;
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 5555, { tls: tlsOpt, timeout: timeoutMs || 7000 });
    var buf = new Uint8Array(0);
    var banner = '';
    var localId = 1;
    var remoteId = 0;
    var outputChunks = [];
    var done = false;

    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('ADB TCP session timed out')); }
    }, timeoutMs || 7000);

    function finish(err, val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      if (err) reject(err);
      else resolve(val);
    }

    conn.on('connect', function () {
      conn.write(encodeAdbMessage(ADB_CNXN, 0x01000000, 262144, bytes.fromText('host::features=shell_v2,cmd\0')));
    });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      var parsed = parseAdbMessages(buf);
      buf = parsed.rest;
      for (var i = 0; i < parsed.messages.length; i++) {
        var m = parsed.messages[i];
        if (m.command === ADB_AUTH) {
          return finish(new Error('ADB device requires RSA key authorization / Wireless Debugging pairing'));
        }
        if (m.command === ADB_CNXN) {
          banner = bytes.decodeText(m.data).replace(/\0/g, '');
          if (!shellCommand) {
            return finish(null, { protocol: 'adb', banner: banner, output: '' });
          }
          conn.write(encodeAdbMessage(ADB_OPEN, localId, 0, bytes.fromText('shell:' + shellCommand + '\0')));
        } else if (m.command === ADB_OKAY) {
          remoteId = m.arg0;
        } else if (m.command === ADB_WRTE) {
          remoteId = m.arg0;
          outputChunks.push(m.data);
          conn.write(encodeAdbMessage(ADB_OKAY, localId, remoteId, null));
        } else if (m.command === ADB_CLSE) {
          var outText = outputChunks.length > 0 ? bytes.decodeText(bytes.concat(outputChunks)) : '';
          return finish(null, { protocol: 'adb', banner: banner, output: outText.trim() });
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        if (banner) {
          var outText = outputChunks.length > 0 ? bytes.decodeText(bytes.concat(outputChunks)).trim() : '';
          finish(null, { protocol: 'adb', banner: banner, output: outText });
        } else {
          finish((ev && ev.error) || new Error('ADB socket closed'));
        }
      }
    });
  });
}

// ------------------------- KDE CONNECT -------------------------

function probeKdeConnect(link, target, timeoutMs) {
  var identityLine = JSON.stringify({
    id: Date.now(),
    type: 'kdeconnect.identity',
    body: {
      deviceId: 'openiothub_client',
      deviceName: 'OpenIoTHub',
      deviceType: 'phone',
      protocolVersion: 7,
      incomingCapabilities: [],
      outgoingCapabilities: []
    }
  }) + '\n';

  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 1716, { timeout: timeoutMs || 5000 });
    var reader = net.framing.lines();
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('KDE Connect probe timed out')); }
    }, timeoutMs || 5000);

    conn.on('connect', function () { conn.write(bytes.fromText(identityLine)); });

    conn.on('data', function (chunk) {
      if (done) return;
      var lines = reader.push(chunk);
      for (var i = 0; i < lines.length; i++) {
        try {
          var pkt = JSON.parse(lines[i]);
          if (pkt && pkt.body && pkt.body.deviceName) {
            done = true;
            clearTimeout(timer);
            conn.close();
            return resolve({
              protocol: 'kdeconnect',
              host: target.realHost || target.host,
              port: target.port,
              deviceName: pkt.body.deviceName,
              deviceType: pkt.body.deviceType || '',
              protocolVersion: pkt.body.protocolVersion || 7
            });
          }
        } catch (e) {}
      }
    });

    conn.on('close', function (ev) {
      if (!done) { done = true; clearTimeout(timer); reject((ev && ev.error) || new Error('KDE Connect closed')); }
    });
  });
}

async function getInfo(link, client, target) {
  if (target.protocol === 'adb') {
    var adb = await adbSession(link, target, '');
    return {
      protocol: 'adb',
      host: target.realHost || target.host,
      port: target.port,
      alias: adb.banner || 'Android ADB',
      banner: adb.banner
    };
  }
  if (target.protocol === 'kdeconnect') {
    return probeKdeConnect(link, target);
  }
  return getLocalSendInfo(client, target);
}

async function adbKeyEvent(link, target, keyName) {
  var code = KEY_CODES[keyName] || 3;
  var res = await adbSession(link, target, 'input keyevent ' + code);
  return { key: keyName, keyCode: code, ok: true, output: res.output };
}

module.exports = {
  ADB_CNXN: ADB_CNXN,
  ADB_AUTH: ADB_AUTH,
  ADB_OPEN: ADB_OPEN,
  ADB_OKAY: ADB_OKAY,
  ADB_WRTE: ADB_WRTE,
  ADB_CLSE: ADB_CLSE,
  inferTarget: inferTarget,
  encodeAdbMessage: encodeAdbMessage,
  parseAdbMessages: parseAdbMessages,
  getLocalSendInfo: getLocalSendInfo,
  localSendPush: localSendPush,
  adbSession: adbSession,
  adbKeyEvent: adbKeyEvent,
  probeKdeConnect: probeKdeConnect,
  getInfo: getInfo
};
