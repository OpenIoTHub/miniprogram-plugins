// LPD / LPR (Line Printer Daemon Protocol, RFC 1179, Port 515)
// client over libs/net TCP connections.

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var DEFAULT_PORT = 515;
var DEFAULT_QUEUE = 'lp';

var _jobSeq = 1;
function nextJobNumber() {
  _jobSeq = (_jobSeq % 999) + 1;
  var s = String(_jobSeq);
  while (s.length < 3) s = '0' + s;
  return s;
}

function sanitizeToken(text, fallback) {
  var s = String(text || fallback || 'oih').replace(/[\s\r\n\x00-\x1f]/g, '_');
  return s.slice(0, 31) || (fallback || 'oih');
}

/**
 * Query LPD queue state (RFC 1179 §5.3 / §5.4: command 0x03 short or 0x04 long).
 */
function queryQueue(netClient, opts, isLong) {
  var host = opts.host;
  var port = opts.port || DEFAULT_PORT;
  var queue = sanitizeToken(opts.queue, DEFAULT_QUEUE);
  var cmd = (isLong ? '\x04' : '\x03') + queue + '\n';
  var timeout = opts.timeout || 5000;

  return new Promise(function (resolve, reject) {
    var done = false;
    var connected = false;
    var chunks = [];
    var idleTimer = null;
    var conn = netClient.tcp(host, port, { timeout: timeout });

    var hardTimer = setTimeout(function () {
      if (done) return;
      done = true;
      if (idleTimer) clearTimeout(idleTimer);
      conn.close();
      if (!connected) reject(new Error('LPD port ' + port + ' unreachable'));
      else resolve(parseQueueStatus(bytes.decodeText(bytes.concat(chunks)), queue));
    }, timeout);

    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(hardTimer);
      if (idleTimer) clearTimeout(idleTimer);
      conn.close();
      if (err) reject(err);
      else resolve(parseQueueStatus(bytes.decodeText(bytes.concat(chunks)), queue));
    }

    conn.on('connect', function () {
      connected = true;
      conn.write(bytes.fromText(cmd));
      idleTimer = setTimeout(function () {
        finish(null);
      }, 1200);
    });

    conn.on('data', function (chunk) {
      chunks.push(chunk);
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(function () {
        finish(null);
      }, 400);
    });

    conn.on('close', function (ev) {
      if (done) return;
      if (!connected && ev && ev.error) finish(ev.error);
      else finish(null);
    });
  });
}

function parseQueueStatus(rawText, queue) {
  var text = (rawText || '').trim();
  var lines = text ? text.split(/\r?\n/) : [];
  var jobs = [];
  var state = 'idle';
  if (/no entries|ready|idle|empty/i.test(text)) {
    state = 'idle';
  } else if (/printing|active|sending/i.test(text)) {
    state = 'processing';
  } else if (/error|offline|stopped|jam|out of paper/i.test(text)) {
    state = 'stopped';
  }
  // Parse standard lpq lines: "active  user  123  document.pdf  4096 bytes"
  for (var i = 0; i < lines.length; i++) {
    var m = /^\s*(active|\d+(?:st|nd|rd|th)?)\s+(\S+)\s+(\d+)\s+(.+?)\s+(\d+)\s+bytes/i.exec(lines[i]);
    if (m) {
      jobs.push({
        id: parseInt(m[3], 10),
        rank: m[1],
        user: m[2],
        name: m[4].trim(),
        sizeKb: Math.max(1, Math.round(parseInt(m[5], 10) / 1024)),
        state: m[1].toLowerCase() === 'active' ? 'processing' : 'pending',
      });
    }
  }
  if (jobs.length > 0 && state === 'idle') state = 'processing';
  return {
    protocol: 'lpd',
    queue: queue,
    state: state,
    statusText: text || 'LPD ready',
    jobs: jobs,
  };
}

/**
 * Send a print job over LPD (RFC 1179 §5.2 Receive a printer job).
 */
function printJob(netClient, opts, payload, jobOpts) {
  var host = opts.host;
  var port = opts.port || DEFAULT_PORT;
  var queue = sanitizeToken(opts.queue, DEFAULT_QUEUE);
  var j = jobOpts || {};
  var user = sanitizeToken(j.user, 'openiothub');
  var clientHost = sanitizeToken(j.clientHost, 'openiothub');
  var jobName = String(j.jobName || 'OpenIoTHub Job').replace(/[\r\n]/g, ' ').slice(0, 99);
  var jobNum = nextJobNumber();
  var cfName = 'cfA' + jobNum + clientHost;
  var dfName = 'dfA' + jobNum + clientHost;
  var data = payload instanceof Uint8Array ? payload : bytes.of(payload);
  var modeChar = j.plainText ? 'f' : 'l'; // 'l' = raw/binary, 'f' = formatted text

  var controlLines = [
    'H' + clientHost,
    'P' + user,
    'J' + jobName,
    modeChar + dfName,
    'U' + dfName,
    'N' + jobName,
  ];
  var cfBytes = bytes.fromText(controlLines.join('\n') + '\n');
  var timeout = opts.timeout || 15000;

  return new Promise(function (resolve, reject) {
    var done = false;
    var step = 0; // 0: queue cmd, 1: cf hdr, 2: cf data, 3: df hdr, 4: df data
    var conn = netClient.tcp(host, port, { timeout: timeout });
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      conn.close();
      reject(new Error('LPD print timed out at step ' + step));
    }, timeout);

    function finish(err, res) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      if (err) reject(err);
      else resolve(res);
    }

    function sendNext() {
      if (step === 0) {
        step = 1;
        conn.write(bytes.fromText('\x02' + queue + '\n'));
      } else if (step === 1) {
        step = 2;
        conn.write(bytes.fromText('\x02' + cfBytes.length + ' ' + cfName + '\n'));
      } else if (step === 2) {
        step = 3;
        var cfPkt = bytes.concat([cfBytes, new Uint8Array([0])]);
        conn.write(cfPkt);
      } else if (step === 3) {
        step = 4;
        conn.write(bytes.fromText('\x03' + data.length + ' ' + dfName + '\n'));
      } else if (step === 4) {
        step = 5;
        var chunkSize = 16384;
        for (var i = 0; i < data.length; i += chunkSize) {
          conn.write(data.subarray(i, Math.min(data.length, i + chunkSize)));
        }
        conn.write(new Uint8Array([0]));
      } else if (step === 5) {
        finish(null, {
          jobId: parseInt(jobNum, 10),
          queue: queue,
          bytesSent: data.length,
          status: 'accepted',
        });
      }
    }

    conn.on('connect', function () {
      sendNext();
    });

    conn.on('data', function (chunk) {
      if (done || chunk.length === 0) return;
      var ack = chunk[0];
      if (ack !== 0) {
        finish(new Error('LPD server rejected job at step ' + step + ' (code ' + ack + ')'));
        return;
      }
      sendNext();
    });

    conn.on('close', function (ev) {
      if (done) return;
      if (step >= 5) {
        finish(null, { jobId: parseInt(jobNum, 10), queue: queue, bytesSent: data.length, status: 'accepted' });
      } else {
        finish((ev && ev.error) || new Error('LPD connection closed unexpectedly at step ' + step));
      }
    });
  });
}

/**
 * Remove LPD job(s) (RFC 1179 §5.5: command 0x05).
 */
function removeJobs(netClient, opts, jobIds, user) {
  var host = opts.host;
  var port = opts.port || DEFAULT_PORT;
  var queue = sanitizeToken(opts.queue, DEFAULT_QUEUE);
  var agent = sanitizeToken(user, 'openiothub');
  var ids = Array.isArray(jobIds) ? jobIds.map(String).join(' ') : String(jobIds || '-all');
  var cmd = '\x05' + queue + ' ' + agent + (ids ? ' ' + ids : '') + '\n';
  var timeout = opts.timeout || 5000;

  return new Promise(function (resolve, reject) {
    var done = false;
    var conn = netClient.tcp(host, port, { timeout: timeout });
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      conn.close();
      reject(new Error('LPD remove jobs timed out'));
    }, timeout);

    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      if (err) reject(err);
      else resolve({ queue: queue, removed: ids });
    }

    conn.on('connect', function () {
      conn.write(bytes.fromText(cmd));
      setTimeout(function () { finish(null); }, 400);
    });

    conn.on('data', function (chunk) {
      if (chunk.length > 0 && chunk[0] !== 0) {
        finish(new Error('LPD remove job rejected (code ' + chunk[0] + ')'));
      } else {
        finish(null);
      }
    });

    conn.on('close', function (ev) {
      if (!done) finish(ev && ev.error ? ev.error : null);
    });
  });
}

/**
 * Print any waiting jobs (RFC 1179 §5.1: command 0x01).
 */
function flushQueue(netClient, opts) {
  var host = opts.host;
  var port = opts.port || DEFAULT_PORT;
  var queue = sanitizeToken(opts.queue, DEFAULT_QUEUE);
  var cmd = '\x01' + queue + '\n';
  return new Promise(function (resolve, reject) {
    var done = false;
    var conn = netClient.tcp(host, port, { timeout: opts.timeout || 5000 });
    function finish(err) {
      if (done) return;
      done = true;
      conn.close();
      if (err) reject(err);
      else resolve({ queue: queue, flushed: true });
    }
    conn.on('connect', function () {
      conn.write(bytes.fromText(cmd));
      setTimeout(function () { finish(null); }, 300);
    });
    conn.on('close', function (ev) {
      if (!done) finish(ev && ev.error ? ev.error : null);
    });
  });
}

module.exports = {
  DEFAULT_PORT: DEFAULT_PORT,
  DEFAULT_QUEUE: DEFAULT_QUEUE,
  queryQueue: queryQueue,
  parseQueueStatus: parseQueueStatus,
  printJob: printJob,
  removeJobs: removeJobs,
  flushQueue: flushQueue,
};
