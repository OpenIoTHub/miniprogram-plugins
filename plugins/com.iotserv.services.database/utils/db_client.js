'use strict';

var bytes = require('./libs/bytes/bytes.js');
var net = require('./libs/net/index.js');
var endpointHelper = require('./endpoint_helper.js');

function inferTarget(endpoint, link, hints) {
  var h = hints || {};
  var txt = (endpoint && endpoint.txt) || {};
  var mdnsType = String((endpoint && endpoint.mdnsType) || txt['ha.type'] || h.mdnsType || '').toLowerCase();
  var engine = h.engine || 'auto';
  var defaultPort = 6379;
  if (mdnsType.indexOf('_postgresql._tcp') >= 0) { engine = 'postgres'; defaultPort = 5432; }
  else if (mdnsType.indexOf('_mysql._tcp') >= 0) { engine = 'mysql'; defaultPort = 3306; }
  else if (mdnsType.indexOf('_mongodb._tcp') >= 0) { engine = 'mongodb'; defaultPort = 27017; }
  else if (mdnsType.indexOf('_influxdb._tcp') >= 0) { engine = 'influxdb'; defaultPort = 8086; }
  else if (mdnsType.indexOf('_couchdb._tcp') >= 0) { engine = 'couchdb'; defaultPort = 5984; }
  else if (mdnsType.indexOf('_clickhouse._tcp') >= 0) { engine = 'clickhouse'; defaultPort = 8123; }
  else if (mdnsType.indexOf('_redis._tcp') >= 0) { engine = 'redis'; defaultPort = 6379; }

  var base = endpointHelper.resolveEndpoint(endpoint, link, h, defaultPort);
  if (h.engine && h.engine !== 'auto') engine = h.engine;
  else if (engine === 'auto') {
    if (base.port === 5432) engine = 'postgres';
    else if (base.port === 3306) engine = 'mysql';
    else if (base.port === 27017) engine = 'mongodb';
    else if (base.port === 8086) engine = 'influxdb';
    else if (base.port === 5984) engine = 'couchdb';
    else if (base.port === 8123) engine = 'clickhouse';
    else engine = 'redis';
  }
  return {
    host: base.host,
    realHost: base.realHost,
    port: base.port,
    engine: engine,
    username: h.username || (engine === 'postgres' ? 'postgres' : (engine === 'mysql' ? 'root' : '')),
    password: h.password || '',
    database: h.database || (engine === 'postgres' ? 'postgres' : (engine === 'mongodb' ? 'admin' : '')),
    name: h.name || base.name || engine.toUpperCase()
  };
}

function xorBytes(a, b) {
  var out = new Uint8Array(a.length);
  for (var i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

function hmacSha256(keyBytes, msgBytes) {
  var k = bytes.of(keyBytes);
  if (k.length > 64) k = net.hash.sha256(k);
  var ipad = new Uint8Array(64);
  var opad = new Uint8Array(64);
  for (var i = 0; i < 64; i++) {
    var kb = i < k.length ? k[i] : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }
  var inner = net.hash.sha256(bytes.concat(ipad, bytes.of(msgBytes)));
  return net.hash.sha256(bytes.concat(opad, inner));
}

function pbkdf2Sha256(passwordBytes, saltBytes, iterations) {
  var saltPlus1 = bytes.concat(saltBytes, new Uint8Array([0, 0, 0, 1]));
  var u = hmacSha256(passwordBytes, saltPlus1);
  var out = new Uint8Array(u);
  for (var i = 1; i < iterations; i++) {
    u = hmacSha256(passwordBytes, u);
    out = xorBytes(out, u);
  }
  return out;
}

// ------------------------- REDIS (RESP2) -------------------------

function splitCommandArgs(cmdLine) {
  var out = [];
  var cur = '';
  var quote = '';
  var s = String(cmdLine || '').trim();
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (quote) {
      if (c === quote) quote = '';
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (/\s/.test(c)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += c;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function encodeRespCommand(args) {
  var parts = [bytes.fromText('*' + args.length + '\r\n')];
  for (var i = 0; i < args.length; i++) {
    var b = bytes.fromText(String(args[i]));
    parts.push(bytes.fromText('$' + b.length + '\r\n'));
    parts.push(b);
    parts.push(bytes.fromText('\r\n'));
  }
  return bytes.concat(parts);
}

function parseRespValue(buf, offset) {
  if (offset >= buf.length) return null;
  var type = String.fromCharCode(buf[offset]);
  var crlf = -1;
  for (var i = offset + 1; i + 1 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) { crlf = i; break; }
  }
  if (crlf < 0) return null;
  var head = bytes.decodeText(buf.subarray(offset + 1, crlf));
  var next = crlf + 2;
  if (type === '+') return { value: head, next: next };
  if (type === '-') return { error: head, next: next };
  if (type === ':') return { value: Number(head), next: next };
  if (type === '$') {
    var len = Number(head);
    if (len < 0) return { value: null, next: next };
    if (buf.length < next + len + 2) return null;
    var val = bytes.decodeText(buf.subarray(next, next + len));
    return { value: val, next: next + len + 2 };
  }
  if (type === '*') {
    var count = Number(head);
    if (count < 0) return { value: null, next: next };
    var arr = [];
    var cur = next;
    for (var k = 0; k < count; k++) {
      var item = parseRespValue(buf, cur);
      if (!item) return null;
      if (item.error) return { error: item.error, next: item.next };
      arr.push(item.value);
      cur = item.next;
    }
    return { value: arr, next: cur };
  }
  return null;
}

function redisExecute(link, target, commands, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 6379, { timeout: timeoutMs || 6000 });
    var allCmds = [];
    if (target.password) {
      allCmds.push(target.username && target.username !== 'default' ? ['AUTH', target.username, target.password] : ['AUTH', target.password]);
    }
    var authCount = allCmds.length;
    commands.forEach(function (c) { allCmds.push(c); });

    var buf = new Uint8Array(0);
    var replies = [];
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('Redis timed out')); }
    }, timeoutMs || 6000);

    conn.on('connect', function () {
      var payload = bytes.concat(allCmds.map(encodeRespCommand));
      conn.write(payload);
    });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      while (replies.length < allCmds.length) {
        var parsed = parseRespValue(buf, 0);
        if (!parsed) break;
        buf = buf.subarray(parsed.next);
        if (parsed.error) {
          done = true;
          clearTimeout(timer);
          conn.close();
          return reject(new Error('Redis ' + parsed.error));
        }
        replies.push(parsed.value);
      }
      if (replies.length >= allCmds.length) {
        done = true;
        clearTimeout(timer);
        conn.close();
        resolve(replies.slice(authCount));
      }
    });

    conn.on('close', function (ev) {
      if (!done) { done = true; clearTimeout(timer); reject((ev && ev.error) || new Error('Redis socket closed')); }
    });
  });
}

// ------------------------- POSTGRESQL v3 -------------------------

function pgBuildStartup(user, database) {
  var body = bytes.concat(
    new bytes.Writer(false).u32(196608).finish(),
    bytes.fromText('user\0' + (user || 'postgres') + '\0database\0' + (database || user || 'postgres') + '\0\0')
  );
  return bytes.concat(new bytes.Writer(false).u32(body.length + 4).finish(), body);
}

function pgMsg(typeChar, payload) {
  var b = bytes.of(payload);
  return bytes.concat(
    new Uint8Array([typeChar.charCodeAt(0)]),
    new bytes.Writer(false).u32(b.length + 4).finish(),
    b
  );
}

function readCString(u8, offset) {
  var end = offset;
  while (end < u8.length && u8[end] !== 0) end++;
  return { text: bytes.decodeText(u8.subarray(offset, end)), next: end + 1 };
}

function postgresQuery(link, target, sql, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 5432, { timeout: timeoutMs || 7000 });
    var buf = new Uint8Array(0);
    var params = {};
    var columns = [];
    var rows = [];
    var commandTag = '';
    var queried = false;
    var scram = null;
    var done = false;

    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('PostgreSQL timed out')); }
    }, timeoutMs || 7000);

    function fail(msg) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      reject(new Error(msg));
    }

    conn.on('connect', function () {
      conn.write(pgBuildStartup(target.username || 'postgres', target.database || 'postgres'));
    });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      while (buf.length >= 5) {
        var type = String.fromCharCode(buf[0]);
        var len = bytes.getUint32(buf, 1, false);
        if (buf.length < 1 + len) return;
        var body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);

        if (type === 'E') {
          var pos = 0;
          var errMsg = 'PostgreSQL error';
          while (pos < body.length && body[pos] !== 0) {
            var code = String.fromCharCode(body[pos]);
            var cs = readCString(body, pos + 1);
            if (code === 'M') errMsg = cs.text;
            pos = cs.next;
          }
          return fail(errMsg);
        }

        if (type === 'R') {
          var authType = bytes.getUint32(body, 0, false);
          if (authType === 0) {
            // AuthenticationOk
          } else if (authType === 3) {
            conn.write(pgMsg('p', bytes.fromText((target.password || '') + '\0')));
          } else if (authType === 5) {
            var salt = body.subarray(4, 8);
            var innerHex = bytes.toHex(net.hash.md5(bytes.fromText((target.password || '') + (target.username || 'postgres'))));
            var outerHex = bytes.toHex(net.hash.md5(bytes.concat(bytes.fromText(innerHex), salt)));
            conn.write(pgMsg('p', bytes.fromText('md5' + outerHex + '\0')));
          } else if (authType === 10) {
            var clientNonce = bytes.toBase64(bytes.random(18));
            var clientFirstBare = 'n=,r=' + clientNonce;
            var initial = bytes.concat(
              bytes.fromText('SCRAM-SHA-256\0'),
              new bytes.Writer(false).u32(clientFirstBare.length + 3).finish(),
              bytes.fromText('n,,' + clientFirstBare)
            );
            scram = { clientNonce: clientNonce, clientFirstBare: clientFirstBare };
            conn.write(pgMsg('p', initial));
          } else if (authType === 11 && scram) {
            var serverFirst = bytes.decodeText(body.subarray(4));
            var parts = {};
            serverFirst.split(',').forEach(function (kv) { parts[kv.charAt(0)] = kv.slice(2); });
            var saltB = bytes.fromBase64(parts.s || '') || new Uint8Array(0);
            var iters = Number(parts.i) || 4096;
            var saltedPw = pbkdf2Sha256(bytes.fromText(target.password || ''), saltB, iters);
            var clientKey = hmacSha256(saltedPw, bytes.fromText('Client Key'));
            var storedKey = net.hash.sha256(clientKey);
            var finalWithoutProof = 'c=biws,r=' + parts.r;
            var authMessage = scram.clientFirstBare + ',' + serverFirst + ',' + finalWithoutProof;
            var clientSig = hmacSha256(storedKey, bytes.fromText(authMessage));
            var clientProof = xorBytes(clientKey, clientSig);
            var finalMsg = finalWithoutProof + ',p=' + bytes.toBase64(clientProof);
            conn.write(pgMsg('p', bytes.fromText(finalMsg)));
          }
        } else if (type === 'S') {
          var kCs = readCString(body, 0);
          var vCs = readCString(body, kCs.next);
          params[kCs.text] = vCs.text;
        } else if (type === 'Z') {
          if (!queried) {
            queried = true;
            if (!sql) {
              done = true;
              clearTimeout(timer);
              try { conn.write(pgMsg('X', new Uint8Array(0))); } catch (e) {}
              conn.close();
              return resolve({ params: params, columns: [], rows: [] });
            }
            conn.write(pgMsg('Q', bytes.fromText(sql + '\0')));
          } else {
            done = true;
            clearTimeout(timer);
            try { conn.write(pgMsg('X', new Uint8Array(0))); } catch (e) {}
            conn.close();
            return resolve({ params: params, columns: columns, rows: rows, commandTag: commandTag });
          }
        } else if (type === 'T') {
          var fieldCount = bytes.getUint16(body, 0, false);
          columns = [];
          var tp = 2;
          for (var f = 0; f < fieldCount; f++) {
            var fn = readCString(body, tp);
            columns.push(fn.text);
            tp = fn.next + 18;
          }
        } else if (type === 'D') {
          var colCount = bytes.getUint16(body, 0, false);
          var row = {};
          var dp = 2;
          for (var c = 0; c < colCount; c++) {
            var vLen = bytes.getInt32(body, dp, false);
            dp += 4;
            var colName = columns[c] || ('col' + c);
            if (vLen < 0) {
              row[colName] = null;
            } else {
              row[colName] = bytes.decodeText(body.subarray(dp, dp + vLen));
              dp += vLen;
            }
          }
          rows.push(row);
        } else if (type === 'C') {
          commandTag = readCString(body, 0).text;
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) fail((ev && ev.error && ev.error.message) || 'PostgreSQL connection closed');
    });
  });
}

// ------------------------- MYSQL v10 -------------------------

function mysqlPacket(seqId, payload) {
  var b = bytes.of(payload);
  var head = new Uint8Array([b.length & 0xff, (b.length >>> 8) & 0xff, (b.length >>> 16) & 0xff, seqId & 0xff]);
  return bytes.concat(head, b);
}

function mysqlNativeToken(password, scramble20) {
  if (!password) return new Uint8Array(0);
  var pw = bytes.fromText(password);
  var s1 = net.hash.sha1(pw);
  var s2 = net.hash.sha1(s1);
  var s3 = net.hash.sha1(bytes.concat(scramble20, s2));
  return xorBytes(s1, s3);
}

function mysqlCachingSha2Token(password, scramble20) {
  if (!password) return new Uint8Array(0);
  var pw = bytes.fromText(password);
  var s1 = net.hash.sha256(pw);
  var s2 = net.hash.sha256(s1);
  var s3 = net.hash.sha256(bytes.concat(s2, scramble20));
  return xorBytes(s1, s3);
}

function readLenEncInt(u8, offset) {
  var first = u8[offset];
  if (first < 0xfb) return { value: first, next: offset + 1 };
  if (first === 0xfb) return { value: null, next: offset + 1 };
  if (first === 0xfc) return { value: u8[offset + 1] | (u8[offset + 2] << 8), next: offset + 3 };
  if (first === 0xfd) return { value: u8[offset + 1] | (u8[offset + 2] << 8) | (u8[offset + 3] << 16), next: offset + 4 };
  return { value: bytes.getUint32(u8, offset + 1, true), next: offset + 9 };
}

function readLenEncStr(u8, offset) {
  var li = readLenEncInt(u8, offset);
  if (li.value === null) return { value: null, next: li.next };
  return { value: bytes.decodeText(u8.subarray(li.next, li.next + li.value)), next: li.next + li.value };
}

function mysqlQuery(link, target, sql, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 3306, { timeout: timeoutMs || 7000 });
    var buf = new Uint8Array(0);
    var stage = 'handshake';
    var serverVersion = '';
    var scramble = new Uint8Array(20);
    var colCount = 0;
    var columns = [];
    var rows = [];
    var done = false;

    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('MySQL timed out')); }
    }, timeoutMs || 7000);

    function fail(msg) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      reject(new Error(msg));
    }

    function sendSqlOrFinish() {
      if (!sql) {
        done = true;
        clearTimeout(timer);
        conn.close();
        return resolve({ version: serverVersion, columns: [], rows: [] });
      }
      stage = 'query_head';
      var qPayload = bytes.concat(new Uint8Array([0x03]), bytes.fromText(sql));
      conn.write(mysqlPacket(0, qPayload));
    }

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      while (buf.length >= 4) {
        var pktLen = buf[0] | (buf[1] << 8) | (buf[2] << 16);
        var seq = buf[3];
        if (buf.length < 4 + pktLen) return;
        var pkt = buf.subarray(4, 4 + pktLen);
        buf = buf.subarray(4 + pktLen);

        if (pkt[0] === 0xff) {
          var errText = bytes.decodeText(pkt.subarray(pkt[3] === 0x23 ? 9 : 3));
          return fail('MySQL ' + errText);
        }

        if (stage === 'handshake') {
          var verCs = readCString(pkt, 1);
          serverVersion = verCs.text;
          var pos = verCs.next + 4; // threadId
          var part1 = pkt.subarray(pos, pos + 8);
          pos += 9; // 8 + filler
          var capLow = pkt[pos] | (pkt[pos + 1] << 8);
          pos += 2 + 1 + 2; // charset + status
          var capHigh = pkt[pos] | (pkt[pos + 1] << 8);
          var authDataLen = pkt[pos + 2];
          pos += 3 + 10; // reserved 10
          var part2Len = Math.max(12, (authDataLen || 21) - 8) - 1;
          var part2 = pkt.subarray(pos, pos + 12);
          scramble = bytes.concat(part1, part2);
          pos += Math.max(13, part2Len + 1);
          var pluginName = pos < pkt.length ? readCString(pkt, pos).text : 'mysql_native_password';
          var useCaching = pluginName.indexOf('caching_sha2') >= 0;
          var token = useCaching ? mysqlCachingSha2Token(target.password, scramble) : mysqlNativeToken(target.password, scramble);
          var hasDb = !!(target.database && (capLow & 0x0008));
          var flags = 0x00000200 | 0x00008000 | 0x00080000 | 0x01000000 | (hasDb ? 0x00000008 : 0);
          var w = new bytes.Writer(true)
            .u32(flags)
            .u32(16777216)
            .u8(33) // utf8_general_ci
            .write(new Uint8Array(23))
            .text((target.username || 'root') + '\0')
            .u8(token.length)
            .write(token);
          if (hasDb) w.text(target.database + '\0');
          w.text((useCaching ? 'caching_sha2_password' : 'mysql_native_password') + '\0');
          stage = 'auth';
          conn.write(mysqlPacket(seq + 1, w.finish()));
        } else if (stage === 'auth') {
          if (pkt[0] === 0x00) {
            sendSqlOrFinish();
          } else if (pkt[0] === 0x01 && pkt[1] === 0x03) {
            // caching_sha2_password fast auth success, wait for OK packet
          } else if (pkt[0] === 0x01 && pkt[1] === 0x04) {
            conn.write(mysqlPacket(seq + 1, bytes.fromText((target.password || '') + '\0')));
          } else if (pkt[0] === 0xfe) {
            var swCs = readCString(pkt, 1);
            var swScramble = pkt.subarray(swCs.next, swCs.next + 20);
            var swTok = swCs.text.indexOf('caching_sha2') >= 0
              ? mysqlCachingSha2Token(target.password, swScramble)
              : mysqlNativeToken(target.password, swScramble);
            conn.write(mysqlPacket(seq + 1, swTok));
          }
        } else if (stage === 'query_head') {
          if (pkt[0] === 0x00) {
            done = true;
            clearTimeout(timer);
            conn.close();
            return resolve({ version: serverVersion, columns: [], rows: [], ok: true });
          }
          var cc = readLenEncInt(pkt, 0);
          colCount = cc.value || 0;
          columns = [];
          rows = [];
          stage = 'columns';
        } else if (stage === 'columns') {
          var p = 0;
          for (var skip = 0; skip < 4; skip++) p = readLenEncStr(pkt, p).next;
          var colName = readLenEncStr(pkt, p).value;
          columns.push(colName);
          if (columns.length >= colCount) stage = 'rows';
        } else if (stage === 'rows') {
          if (pkt[0] === 0xfe && pkt.length < 9) {
            if (rows.length > 0 || columns.length > 0) {
              // Note: Without DEPRECATE_EOF on older servers an intermediate EOF precedes rows; check if we skipped it
            }
          }
          if ((pkt[0] === 0xfe && pkt.length < 9 && rows.length > 0) || (pkt[0] === 0xfe && pkt.length >= 7 && pkt.length < 9)) {
            if (rows.length === 0 && buf.length > 0) {
              continue; // intermediate column EOF packet
            }
            done = true;
            clearTimeout(timer);
            conn.close();
            return resolve({ version: serverVersion, columns: columns, rows: rows });
          }
          var rp = 0;
          var rowObj = {};
          for (var ci = 0; ci < colCount; ci++) {
            var cell = readLenEncStr(pkt, rp);
            rowObj[columns[ci] || ('col' + ci)] = cell.value;
            rp = cell.next;
          }
          rows.push(rowObj);
        }
      }
    });

    conn.on('close', function (ev) {
      if (!done) fail((ev && ev.error && ev.error.message) || 'MySQL socket closed');
    });
  });
}

// ------------------------- MONGODB (OP_MSG + BSON) -------------------------

function encodeBson(doc) {
  var fields = [];
  Object.keys(doc).forEach(function (k) {
    var v = doc[k];
    if (v === undefined) return;
    var kb = bytes.fromText(k + '\0');
    if (typeof v === 'string') {
      var sb = bytes.fromText(v + '\0');
      fields.push(bytes.concat(new Uint8Array([0x02]), kb, new bytes.Writer(true).i32(sb.length).finish(), sb));
    } else if (typeof v === 'boolean') {
      fields.push(bytes.concat(new Uint8Array([0x08]), kb, new Uint8Array([v ? 1 : 0])));
    } else if (v === null) {
      fields.push(bytes.concat(new Uint8Array([0x0a]), kb));
    } else if (typeof v === 'number') {
      if (v % 1 === 0 && v >= -2147483648 && v <= 2147483647) {
        fields.push(bytes.concat(new Uint8Array([0x10]), kb, new bytes.Writer(true).i32(v).finish()));
      } else {
        fields.push(bytes.concat(new Uint8Array([0x01]), kb, new bytes.Writer(true).f64(v).finish()));
      }
    } else if (Array.isArray(v)) {
      var arrObj = {};
      v.forEach(function (item, idx) { arrObj[String(idx)] = item; });
      fields.push(bytes.concat(new Uint8Array([0x04]), kb, encodeBson(arrObj)));
    } else if (typeof v === 'object') {
      fields.push(bytes.concat(new Uint8Array([0x03]), kb, encodeBson(v)));
    }
  });
  var body = fields.length > 0 ? bytes.concat(fields) : new Uint8Array(0);
  var total = 4 + body.length + 1;
  return bytes.concat(new bytes.Writer(true).i32(total).finish(), body, new Uint8Array([0]));
}

function decodeBson(u8, offset) {
  var start = offset || 0;
  var docLen = bytes.getInt32(u8, start, true);
  var end = start + docLen - 1;
  var pos = start + 4;
  var out = {};
  while (pos < end && u8[pos] !== 0) {
    var tag = u8[pos++];
    var kc = readCString(u8, pos);
    var key = kc.text;
    pos = kc.next;
    if (tag === 0x01) {
      out[key] = bytes.getFloat64(u8, pos, true);
      pos += 8;
    } else if (tag === 0x02 || tag === 0x0d || tag === 0x0e) {
      var slen = bytes.getInt32(u8, pos, true);
      pos += 4;
      out[key] = bytes.decodeText(u8.subarray(pos, pos + slen - 1));
      pos += slen;
    } else if (tag === 0x03 || tag === 0x04) {
      var subLen = bytes.getInt32(u8, pos, true);
      var sub = decodeBson(u8, pos);
      if (tag === 0x04) {
        var arr = [];
        Object.keys(sub).forEach(function ( idx ) { arr.push(sub[idx]); });
        out[key] = arr;
      } else {
        out[key] = sub;
      }
      pos += subLen;
    } else if (tag === 0x07) {
      out[key] = bytes.toHex(u8.subarray(pos, pos + 12));
      pos += 12;
    } else if (tag === 0x08) {
      out[key] = u8[pos++] !== 0;
    } else if (tag === 0x09 || tag === 0x11 || tag === 0x12) {
      var lo = bytes.getUint32(u8, pos, true);
      var hi = bytes.getInt32(u8, pos + 4, true);
      out[key] = hi * 4294967296 + lo;
      pos += 8;
    } else if (tag === 0x0a) {
      out[key] = null;
    } else if (tag === 0x10) {
      out[key] = bytes.getInt32(u8, pos, true);
      pos += 4;
    } else if (tag === 0x05) {
      var blen = bytes.getInt32(u8, pos, true);
      pos += 5 + blen;
      out[key] = '<binary>';
    } else {
      break;
    }
  }
  return out;
}

function mongoCommand(link, target, cmdDoc, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var conn = net.connect(link, target.host, target.port || 27017, { timeout: timeoutMs || 6000 });
    var bson = encodeBson(cmdDoc);
    var msgLen = 16 + 4 + 1 + bson.length;
    var packet = new bytes.Writer(true)
      .i32(msgLen)
      .i32(1)
      .i32(0)
      .i32(2013) // OP_MSG
      .u32(0) // flagBits
      .u8(0) // section kind 0
      .write(bson)
      .finish();

    var buf = new Uint8Array(0);
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; conn.close(); reject(new Error('MongoDB timed out')); }
    }, timeoutMs || 6000);

    conn.on('connect', function () { conn.write(packet); });

    conn.on('data', function (chunk) {
      if (done) return;
      buf = bytes.concat(buf, chunk);
      if (buf.length < 16) return;
      var totalLen = bytes.getInt32(buf, 0, true);
      if (buf.length < totalLen) return;
      done = true;
      clearTimeout(timer);
      conn.close();
      var opCode = bytes.getInt32(buf, 12, true);
      if (opCode === 2013) {
        var doc = decodeBson(buf, 21);
        if (doc.ok === 0) return reject(new Error(doc.errmsg || 'MongoDB command failed'));
        return resolve(doc);
      }
      reject(new Error('Unexpected MongoDB opcode ' + opCode));
    });

    conn.on('close', function (ev) {
      if (!done) { done = true; clearTimeout(timer); reject((ev && ev.error) || new Error('MongoDB socket closed')); }
    });
  });
}

// ------------------------- UNIFIED FACADE -------------------------

async function getInfo(link, client, target) {
  var e = target.engine;
  if (e === 'redis') {
    var replies = await redisExecute(link, target, [['INFO', 'server'], ['DBSIZE']]);
    var infoText = String(replies[0] || '');
    var verM = /redis_version:([^\r\n]+)/.exec(infoText) || /valkey_version:([^\r\n]+)/.exec(infoText);
    return {
      engine: 'redis',
      host: target.realHost || target.host,
      port: target.port,
      version: verM ? verM[1].trim() : 'Redis',
      keysCount: Number(replies[1]) || 0,
      status: 'online'
    };
  }
  if (e === 'postgres') {
    var pg = await postgresQuery(link, target, 'SELECT version() AS version, current_database() AS db');
    return {
      engine: 'postgres',
      host: target.realHost || target.host,
      port: target.port,
      version: pg.params.server_version || (pg.rows[0] && pg.rows[0].version) || 'PostgreSQL',
      database: (pg.rows[0] && pg.rows[0].db) || target.database,
      status: 'online'
    };
  }
  if (e === 'mysql') {
    var my = await mysqlQuery(link, target, 'SELECT VERSION() AS version');
    return {
      engine: 'mysql',
      host: target.realHost || target.host,
      port: target.port,
      version: my.version || (my.rows[0] && my.rows[0].version) || 'MySQL',
      status: 'online'
    };
  }
  if (e === 'mongodb') {
    var hello = await mongoCommand(link, target, { buildInfo: 1, $db: target.database || 'admin' }).catch(function () {
      return mongoCommand(link, target, { hello: 1, $db: 'admin' });
    });
    return {
      engine: 'mongodb',
      host: target.realHost || target.host,
      port: target.port,
      version: hello.version || 'MongoDB ' + (hello.maxWireVersion || ''),
      status: 'online'
    };
  }
  if (e === 'influxdb') {
    var hRes = await client.request({ host: target.host, port: target.port, path: '/health' }).catch(function () {
      return client.request({ host: target.host, port: target.port, path: '/ping' });
    });
    var hj = {};
    try { hj = hRes.json(); } catch (err) {}
    return {
      engine: 'influxdb',
      host: target.realHost || target.host,
      port: target.port,
      version: hj.version || hRes.headers['x-influxdb-version'] || 'InfluxDB',
      status: hj.status || (hRes.ok || hRes.status === 204 ? 'pass' : 'error')
    };
  }
  if (e === 'couchdb') {
    var auth = target.username ? { username: target.username, password: target.password, basic: true } : undefined;
    var cj = await client.json({ host: target.host, port: target.port, path: '/', auth: auth });
    return {
      engine: 'couchdb',
      host: target.realHost || target.host,
      port: target.port,
      version: cj.version || 'CouchDB',
      vendor: (cj.vendor && cj.vendor.name) || '',
      status: 'online'
    };
  }
  var chRes = await client.request({
    host: target.host,
    port: target.port,
    path: '/?query=' + encodeURIComponent('SELECT version() FORMAT JSON'),
    auth: target.username ? { username: target.username, password: target.password, basic: true } : undefined
  });
  var chJson = chRes.json();
  return {
    engine: 'clickhouse',
    host: target.realHost || target.host,
    port: target.port,
    version: (chJson && chJson.data && chJson.data[0] && chJson.data[0]['version()']) || 'ClickHouse',
    status: 'online'
  };
}

async function listDatabases(link, client, target) {
  var e = target.engine;
  if (e === 'redis') {
    var scan = await redisExecute(link, target, [['SCAN', '0', 'COUNT', '50']]);
    var keys = (scan[0] && scan[0][1]) || [];
    return keys.map(function (k) { return { name: k, kind: 'key' }; });
  }
  if (e === 'postgres') {
    var pg = await postgresQuery(link, target, 'SELECT datname FROM pg_database WHERE datistemplate = false');
    return pg.rows.map(function (r) { return { name: r.datname, kind: 'database' }; });
  }
  if (e === 'mysql') {
    var my = await mysqlQuery(link, target, 'SHOW DATABASES');
    return my.rows.map(function (r) {
      var k = Object.keys(r)[0];
      return { name: r[k], kind: 'database' };
    });
  }
  if (e === 'mongodb') {
    var md = await mongoCommand(link, target, { listDatabases: 1, $db: 'admin' });
    return (md.databases || []).map(function (d) { return { name: d.name, sizeOnDisk: d.sizeOnDisk || 0, kind: 'database' }; });
  }
  if (e === 'couchdb') {
    var auth = target.username ? { username: target.username, password: target.password, basic: true } : undefined;
    var dbs = await client.json({ host: target.host, port: target.port, path: '/_all_dbs', auth: auth });
    return (dbs || []).map(function (d) { return { name: d, kind: 'database' }; });
  }
  if (e === 'influxdb') {
    var iq = await client.json({ host: target.host, port: target.port, path: '/query', query: { q: 'SHOW DATABASES' } });
    var series = (iq && iq.results && iq.results[0] && iq.results[0].series && iq.results[0].series[0]) || {};
    return (series.values || []).map(function (v) { return { name: v[0], kind: 'database' }; });
  }
  return [];
}

async function runQuery(link, client, target, statement) {
  var e = target.engine;
  if (e === 'redis') {
    var args = splitCommandArgs(statement);
    if (args.length === 0) throw new Error('Empty Redis command');
    var res = await redisExecute(link, target, [args]);
    return { engine: 'redis', result: res[0] };
  }
  if (e === 'postgres') {
    var pg = await postgresQuery(link, target, statement);
    return { engine: 'postgres', columns: pg.columns, rows: pg.rows, commandTag: pg.commandTag };
  }
  if (e === 'mysql') {
    var my = await mysqlQuery(link, target, statement);
    return { engine: 'mysql', columns: my.columns, rows: my.rows };
  }
  if (e === 'mongodb') {
    var coll = String(statement || '').trim();
    var mr = await mongoCommand(link, target, { find: coll, limit: 20, $db: target.database || 'admin' });
    return { engine: 'mongodb', documents: (mr.cursor && mr.cursor.firstBatch) || [] };
  }
  if (e === 'influxdb') {
    return client.json({ host: target.host, port: target.port, path: '/query', query: { db: target.database || '', q: statement } });
  }
  if (e === 'couchdb') {
    var p = statement.charAt(0) === '/' ? statement : '/' + statement;
    return client.json({
      host: target.host,
      port: target.port,
      path: p,
      auth: target.username ? { username: target.username, password: target.password, basic: true } : undefined
    });
  }
  return client.json({
    host: target.host,
    port: target.port,
    path: '/?query=' + encodeURIComponent(statement + ' FORMAT JSON'),
    auth: target.username ? { username: target.username, password: target.password, basic: true } : undefined
  });
}

module.exports = {
  inferTarget: inferTarget,
  encodeRespCommand: encodeRespCommand,
  parseRespValue: parseRespValue,
  encodeBson: encodeBson,
  decodeBson: decodeBson,
  redisExecute: redisExecute,
  postgresQuery: postgresQuery,
  mysqlQuery: mysqlQuery,
  mongoCommand: mongoCommand,
  getInfo: getInfo,
  listDatabases: listDatabases,
  runQuery: runQuery
};
