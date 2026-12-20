// Raw TCP / HP JetDirect / AppSocket (Port 9100) + PJL (Printer Job Language)
// client over libs/net TCP connections.

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var UEL = '\x1b%-12345X';
var DEFAULT_PORT = 9100;

/**
 * Send raw bytes (PDF, PostScript, PCL, ESC/POS, ZPL, plain text) to port 9100.
 * Optionally wraps with PJL UEL reset sequence.
 */
function sendRaw(netClient, opts, payload, rawOpts) {
  var host = opts.host;
  var port = opts.port || DEFAULT_PORT;
  var r = rawOpts || {};
  var data = payload instanceof Uint8Array ? payload : bytes.of(payload);
  var chunks = [];
  if (r.pjlWrap) {
    var pjlHead = UEL + '@PJL\r\n';
    if (r.jobName) {
      var safeName = String(r.jobName).replace(/["\r\n]/g, ' ').slice(0, 60);
      pjlHead += '@PJL JOB NAME="' + safeName + '"\r\n';
    }
    if (r.copies && r.copies > 1) {
      pjlHead += '@PJL SET COPIES=' + (r.copies | 0) + '\r\n';
    }
    if (r.duplex) {
      pjlHead += '@PJL SET DUPLEX=ON\r\n';
      if (r.duplex === 'short') pjlHead += '@PJL SET BINDING=SHORTEDGE\r\n';
      else pjlHead += '@PJL SET BINDING=LONGEDGE\r\n';
    }
    if (r.language) {
      pjlHead += '@PJL ENTER LANGUAGE=' + String(r.language).toUpperCase() + '\r\n';
    }
    chunks.push(bytes.fromText(pjlHead));
    chunks.push(data);
    var pjlTail = UEL + (r.jobName ? '@PJL EOJ\r\n' + UEL : '');
    chunks.push(bytes.fromText(pjlTail));
  } else {
    chunks.push(data);
  }
  var out = bytes.concat(chunks);

  return new Promise(function (resolve, reject) {
    var done = false;
    var conn = netClient.tcp(host, port, { timeout: opts.timeout || 10000 });
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      conn.close();
      reject(new Error('Raw 9100 connection timed out'));
    }, opts.timeout || 15000);

    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve({ bytesSent: out.length, host: host, port: port });
    }

    conn.on('connect', function () {
      try {
        // Send in 16 KiB chunks to keep container socket buffers happy
        var step = 16384;
        for (var i = 0; i < out.length; i += step) {
          conn.write(out.subarray(i, Math.min(out.length, i + step)));
        }
        setTimeout(function () {
          conn.close();
          finish(null);
        }, 250);
      } catch (e) {
        conn.close();
        finish(e);
      }
    });

    conn.on('close', function (ev) {
      if (!done) {
        if (ev && ev.error) finish(ev.error);
        else finish(null);
      }
    });
  });
}

/**
 * Send a bidirectional PJL query (e.g. @PJL INFO ID, @PJL INFO STATUS, @PJL INFO PAGECOUNT)
 * and collect text response until form-feed (0x0C) or idle timeout.
 */
function pjlQuery(netClient, opts, commands, waitMs) {
  var host = opts.host;
  var port = opts.port || DEFAULT_PORT;
  var cmdList = Array.isArray(commands) ? commands : [commands];
  var script = UEL + '@PJL\r\n' + cmdList.join('\r\n') + '\r\n' + UEL;
  var timeout = opts.timeout || 4000;
  var idleMs = waitMs || 800;

  return new Promise(function (resolve, reject) {
    var done = false;
    var connected = false;
    var received = [];
    var idleTimer = null;
    var conn = netClient.tcp(host, port, { timeout: timeout });

    var hardTimer = setTimeout(function () {
      if (done) return;
      done = true;
      if (idleTimer) clearTimeout(idleTimer);
      conn.close();
      if (!connected) {
        reject(new Error('JetDirect/PJL port ' + port + ' unreachable'));
      } else {
        resolve(bytes.decodeText(bytes.concat(received)));
      }
    }, timeout);

    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      conn.close();
      if (err) reject(err);
      else resolve(bytes.decodeText(bytes.concat(received)));
    }

    conn.on('connect', function () {
      connected = true;
      conn.write(bytes.fromText(script));
      idleTimer = setTimeout(function () {
        finish(null);
      }, idleMs);
    });

    conn.on('data', function (chunk) {
      received.push(chunk);
      if (idleTimer) clearTimeout(idleTimer);
      // Form-feed (0x0C) terminates each PJL response block
      var hasFF = false;
      for (var i = 0; i < chunk.length; i++) {
        if (chunk[i] === 0x0c) { hasFF = true; break; }
      }
      idleTimer = setTimeout(function () {
        finish(null);
      }, hasFF ? 250 : idleMs);
    });

    conn.on('close', function (ev) {
      if (done) return;
      if (!connected && ev && ev.error) finish(ev.error);
      else finish(null);
    });
  });
}

function parsePjlInfo(text) {
  var result = {
    id: '',
    statusCode: null,
    display: '',
    online: null,
    pageCount: null,
    raw: text || '',
  };
  if (!text) return result;
  var blocks = text.split('\x0c');
  for (var i = 0; i < blocks.length; i++) {
    var block = blocks[i].trim();
    if (!block) continue;
    var lines = block.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (lines.length === 0) continue;
    var head = lines[0].toUpperCase();
    if (head.indexOf('@PJL INFO ID') === 0 && lines.length > 1) {
      result.id = lines[1].replace(/^"|"$/g, '').trim();
    } else if (head.indexOf('@PJL INFO STATUS') === 0) {
      for (var j = 1; j < lines.length; j++) {
        var line = lines[j];
        var mCode = /^CODE=(\d+)/i.exec(line);
        if (mCode) result.statusCode = parseInt(mCode[1], 10);
        var mDisp = /^DISPLAY="([^"]*)"/i.exec(line);
        if (mDisp) result.display = mDisp[1];
        var mOnline = /^ONLINE=(TRUE|FALSE)/i.exec(line);
        if (mOnline) result.online = mOnline[1].toUpperCase() === 'TRUE';
      }
    } else if (head.indexOf('@PJL INFO PAGECOUNT') === 0 && lines.length > 1) {
      var mCount = /(\d+)/.exec(lines[1]);
      if (mCount) result.pageCount = parseInt(mCount[1], 10);
    }
  }
  return result;
}

/**
 * Probe port 9100: verify TCP connectivity and try PJL INFO ID / STATUS / PAGECOUNT.
 */
function probe(netClient, opts) {
  var port = opts.port || DEFAULT_PORT;
  return pjlQuery(
    netClient,
    Object.assign({}, opts, { port: port, timeout: opts.timeout || 3000 }),
    ['@PJL INFO ID', '@PJL INFO STATUS', '@PJL INFO PAGECOUNT'],
    700,
  ).then(function (text) {
    var pjl = parsePjlInfo(text);
    var state = 'idle';
    if (pjl.online === false) state = 'stopped';
    else if (pjl.statusCode !== null && pjl.statusCode >= 30000) state = 'stopped';
    else if (pjl.statusCode !== null && pjl.statusCode >= 10023 && pjl.statusCode < 20000) state = 'processing';
    return {
      protocol: 'raw9100',
      host: opts.host,
      port: port,
      name: pjl.id || ('JetDirect ' + opts.host),
      makeAndModel: pjl.id || '',
      state: state,
      display: pjl.display || '',
      online: pjl.online !== false,
      statusCode: pjl.statusCode,
      pageCount: pjl.pageCount,
      pjlSupported: !!(pjl.id || pjl.statusCode !== null || pjl.pageCount !== null),
    };
  });
}

function setReadyMessage(netClient, opts, message) {
  var safe = String(message || '').replace(/["\r\n]/g, ' ').slice(0, 32);
  var cmd = UEL + '@PJL RDYMSG DISPLAY="' + safe + '"\r\n' + UEL;
  return sendRaw(netClient, opts, bytes.fromText(cmd), { pjlWrap: false });
}

module.exports = {
  DEFAULT_PORT: DEFAULT_PORT,
  UEL: UEL,
  sendRaw: sendRaw,
  pjlQuery: pjlQuery,
  parsePjlInfo: parsePjlInfo,
  probe: probe,
  setReadyMessage: setReadyMessage,
};
