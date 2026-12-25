'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

var IAC = 255;
var SE = 240;
var SB = 250;
var WILL = 251;
var WONT = 252;
var DO = 253;
var DONT = 254;

var OPT_ECHO = 1;
var OPT_SGA = 3;
var OPT_TTYPE = 24;
var OPT_NAWS = 31;
var OPT_COM_PORT = 44; // RFC 2217

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var base = endpointHelper.resolveEndpoint(endpoint, link, h, 23);
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    mdnsType: base.mdnsType,
    username: h.username || '',
    password: h.password || '',
    baudRate: Number(h.baudRate) || 0,
    name: h.name || base.name || 'Telnet Console'
  };
}

function stripAnsi(str) {
  return String(str || '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function buildRfc2217BaudRate(baud) {
  var b = Number(baud) || 115200;
  return new Uint8Array([
    IAC, SB, OPT_COM_PORT, 1,
    (b >>> 24) & 0xff, (b >>> 16) & 0xff, (b >>> 8) & 0xff, b & 0xff,
    IAC, SE
  ]);
}

function escapeIacData(u8) {
  var count = 0;
  for (var i = 0; i < u8.length; i++) {
    if (u8[i] === IAC) count++;
  }
  if (count === 0) return u8;
  var out = new Uint8Array(u8.length + count);
  var p = 0;
  for (var j = 0; j < u8.length; j++) {
    out[p++] = u8[j];
    if (u8[j] === IAC) out[p++] = IAC;
  }
  return out;
}

function createParser() {
  var state = 'data';
  var cmd = 0;
  var sbOpt = 0;
  var sbData = [];

  return function push(chunk) {
    var clean = [];
    var replies = [];
    for (var i = 0; i < chunk.length; i++) {
      var b = chunk[i];
      if (state === 'data') {
        if (b === IAC) state = 'iac';
        else clean.push(b);
      } else if (state === 'iac') {
        if (b === IAC) {
          clean.push(IAC);
          state = 'data';
        } else if (b === WILL || b === WONT || b === DO || b === DONT) {
          cmd = b;
          state = 'opt';
        } else if (b === SB) {
          state = 'sb_opt';
        } else {
          state = 'data';
        }
      } else if (state === 'opt') {
        if (cmd === DO) {
          if (b === OPT_TTYPE || b === OPT_SGA || b === OPT_COM_PORT) {
            replies.push(new Uint8Array([IAC, WILL, b]));
          } else if (b === OPT_NAWS) {
            replies.push(new Uint8Array([IAC, WILL, OPT_NAWS, IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]));
          } else {
            replies.push(new Uint8Array([IAC, WONT, b]));
          }
        } else if (cmd === WILL) {
          if (b === OPT_SGA || b === OPT_ECHO || b === OPT_COM_PORT) {
            replies.push(new Uint8Array([IAC, DO, b]));
          } else {
            replies.push(new Uint8Array([IAC, DONT, b]));
          }
        } else if (cmd === DONT) {
          replies.push(new Uint8Array([IAC, WONT, b]));
        } else if (cmd === WONT) {
          replies.push(new Uint8Array([IAC, DONT, b]));
        }
        state = 'data';
      } else if (state === 'sb_opt') {
        sbOpt = b;
        sbData = [];
        state = 'sb_body';
      } else if (state === 'sb_body') {
        if (b === IAC) state = 'sb_iac';
        else sbData.push(b);
      } else if (state === 'sb_iac') {
        if (b === SE) {
          if (sbOpt === OPT_TTYPE && sbData[0] === 1) {
            var term = bytes.fromText('xterm');
            var head = new Uint8Array([IAC, SB, OPT_TTYPE, 0]);
            replies.push(bytes.concat(head, term, new Uint8Array([IAC, SE])));
          }
          state = 'data';
        } else if (b === IAC) {
          sbData.push(IAC);
          state = 'sb_body';
        } else {
          state = 'data';
        }
      }
    }
    return {
      data: new Uint8Array(clean),
      reply: replies.length > 0 ? bytes.concat(replies) : null
    };
  };
}

function runSession(link, target, opts) {
  var o = opts || {};
  var waitMs = o.settleMs || 350;
  var maxMs = o.timeoutMs || 5000;
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 23, { timeout: maxMs });
    var parse = createParser();
    var textOut = '';
    var sentUser = !o.username;
    var sentPass = !o.password;
    var sentCmd = !o.command;
    var settleTimer = null;
    var done = false;

    var hardTimer = setTimeout(function () {
      finish();
    }, maxMs);

    function finish() {
      if (done) return;
      done = true;
      clearTimeout(hardTimer);
      if (settleTimer) clearTimeout(settleTimer);
      conn.close();
      resolve({
        host: target.realHost || target.host,
        port: target.port,
        output: stripAnsi(textOut).trim()
      });
    }

    function scheduleSettle() {
      if (settleTimer) clearTimeout(settleTimer);
      if (sentUser && sentPass && sentCmd) {
        settleTimer = setTimeout(finish, waitMs);
      }
    }

    conn.on('connect', function () {
      if (o.baudRate || target.baudRate) {
        conn.write(buildRfc2217BaudRate(o.baudRate || target.baudRate));
      }
      if (sentUser && sentPass && !sentCmd) {
        sentCmd = true;
        conn.write(escapeIacData(bytes.fromText(o.command + '\r\n')));
      }
      scheduleSettle();
    });

    conn.on('data', function (chunk) {
      if (done) return;
      var parsed = parse(chunk);
      if (parsed.reply) conn.write(parsed.reply);
      if (parsed.data.length > 0) {
        textOut += bytes.decodeText(parsed.data);
        var lower = textOut.toLowerCase();
        if (!sentUser && /(login|username|user)\s*:\s*$/.test(lower)) {
          sentUser = true;
          conn.write(escapeIacData(bytes.fromText(o.username + '\r\n')));
        } else if (sentUser && !sentPass && /password\s*:\s*$/.test(lower)) {
          sentPass = true;
          conn.write(escapeIacData(bytes.fromText(o.password + '\r\n')));
          if (!sentCmd) {
            setTimeout(function () {
              if (!done && !sentCmd) {
                sentCmd = true;
                conn.write(escapeIacData(bytes.fromText(o.command + '\r\n')));
                scheduleSettle();
              }
            }, 120);
          }
        } else if (sentUser && sentPass && !sentCmd && /[>#$%]\s*$/.test(textOut)) {
          sentCmd = true;
          conn.write(escapeIacData(bytes.fromText(o.command + '\r\n')));
        }
      }
      scheduleSettle();
    });

    conn.on('close', function (ev) {
      if (!done) {
        if (textOut.length > 0) finish();
        else {
          done = true;
          clearTimeout(hardTimer);
          reject((ev && ev.error) || new Error('Telnet connection closed'));
        }
      }
    });
  });
}

module.exports = {
  inferTarget: inferTarget,
  stripAnsi: stripAnsi,
  buildRfc2217BaudRate: buildRfc2217BaudRate,
  escapeIacData: escapeIacData,
  createParser: createParser,
  runSession: runSession
};
