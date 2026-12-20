// SNMPv1 / SNMPv2c ASN.1 BER codec and Printer-MIB (RFC 3805) + Host Resources
// MIB (RFC 2790) client over link.datagram() (UDP port 161).

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var DEFAULT_PORT = 161;
var DEFAULT_COMMUNITY = 'public';

// ASN.1 BER tags
var BER = {
  INTEGER: 0x02,
  OCTET_STRING: 0x04,
  NULL: 0x05,
  OID: 0x06,
  SEQUENCE: 0x30,
  IP_ADDRESS: 0x40,
  COUNTER32: 0x41,
  GAUGE32: 0x42,
  TIMETICKS: 0x43,
  NO_SUCH_OBJECT: 0x80,
  NO_SUCH_INSTANCE: 0x81,
  END_OF_MIB_VIEW: 0x82,
  GET_REQUEST: 0xa0,
  GET_NEXT_REQUEST: 0xa1,
  GET_RESPONSE: 0xa2,
};

// Standard Printer-MIB & Host Resources MIB OIDs
var OID = {
  SYS_DESCR: '1.3.6.1.2.1.1.1.0',
  SYS_UPTIME: '1.3.6.1.2.1.1.3.0',
  SYS_NAME: '1.3.6.1.2.1.1.5.0',
  SYS_LOCATION: '1.3.6.1.2.1.1.6.0',
  HR_DEVICE_DESCR: '1.3.6.1.2.1.25.3.2.1.3.1',
  HR_DEVICE_STATUS: '1.3.6.1.2.1.25.3.2.1.5.1',
  HR_PRINTER_STATUS: '1.3.6.1.2.1.25.3.5.1.1.1',
  HR_PRINTER_ERROR_STATE: '1.3.6.1.2.1.25.3.5.1.2.1',
  PRT_GENERAL_PRINTER_NAME: '1.3.6.1.2.1.43.5.1.1.16.1',
  PRT_GENERAL_SERIAL: '1.3.6.1.2.1.43.5.1.1.17.1',
  PRT_MARKER_LIFE_COUNT: '1.3.6.1.2.1.43.10.2.1.4.1.1',
  // Table prefixes for walk
  PRT_SUPPLIES_DESC: '1.3.6.1.2.1.43.11.1.1.6',
  PRT_SUPPLIES_TYPE: '1.3.6.1.2.1.43.11.1.1.5',
  PRT_SUPPLIES_MAX: '1.3.6.1.2.1.43.11.1.1.8',
  PRT_SUPPLIES_LEVEL: '1.3.6.1.2.1.43.11.1.1.9',
  PRT_INPUT_MAX: '1.3.6.1.2.1.43.8.2.1.9',
  PRT_INPUT_LEVEL: '1.3.6.1.2.1.43.8.2.1.10',
  PRT_INPUT_MEDIA: '1.3.6.1.2.1.43.8.2.1.12',
  PRT_INPUT_NAME: '1.3.6.1.2.1.43.8.2.1.13',
  PRT_INPUT_DESC: '1.3.6.1.2.1.43.8.2.1.18',
  PRT_CONSOLE_TEXT: '1.3.6.1.2.1.43.16.5.1.2',
  PRT_ALERT_DESC: '1.3.6.1.2.1.43.18.1.1.8',
};

var HR_PRINTER_STATUS_NAMES = {
  1: 'other',
  2: 'unknown',
  3: 'idle',
  4: 'processing',
  5: 'warmup',
};

var ERROR_STATE_BITS = [
  'low-paper',
  'no-paper',
  'low-toner',
  'no-toner',
  'door-open',
  'jammed',
  'offline',
  'service-requested',
  'input-tray-missing',
  'output-tray-missing',
  'marker-supply-missing',
  'output-near-full',
  'output-full',
  'input-tray-empty',
  'overdue-prevent-maint',
];

var _reqId = 100;
function nextReqId() {
  _reqId = (_reqId % 0x7fff0000) + 1;
  return _reqId;
}

function encodeLength(len) {
  if (len < 0x80) return [len];
  var out = [];
  var n = len;
  while (n > 0) {
    out.unshift(n & 0xff);
    n >>>= 8;
  }
  out.unshift(0x80 | out.length);
  return out;
}

function encodeTlv(tag, body) {
  var len = encodeLength(body.length);
  var out = new Uint8Array(1 + len.length + body.length);
  out[0] = tag;
  for (var i = 0; i < len.length; i++) out[1 + i] = len[i];
  out.set(body, 1 + len.length);
  return out;
}

function encodeInteger(n) {
  var v = n | 0;
  var out = [];
  if (v === 0) {
    out.push(0);
  } else if (v > 0) {
    while (v > 0) {
      out.unshift(v & 0xff);
      v >>>= 8;
    }
    if (out[0] & 0x80) out.unshift(0x00);
  } else {
    var x = v;
    while (true) {
      out.unshift(x & 0xff);
      x >>= 8;
      if ((x === -1 && (out[0] & 0x80) !== 0) || out.length >= 4) break;
    }
  }
  return encodeTlv(BER.INTEGER, new Uint8Array(out));
}

function encodeOctetString(str) {
  var raw = str instanceof Uint8Array ? str : bytes.fromText(String(str));
  return encodeTlv(BER.OCTET_STRING, raw);
}

function encodeOid(oidStr) {
  var parts = String(oidStr).split('.').map(function (s) { return parseInt(s, 10); });
  if (parts.length < 2) throw new Error('Invalid OID: ' + oidStr);
  var out = [parts[0] * 40 + parts[1]];
  for (var i = 2; i < parts.length; i++) {
    var val = parts[i];
    if (val < 128) {
      out.push(val);
    } else {
      var tmp = [val & 0x7f];
      val >>>= 7;
      while (val > 0) {
        tmp.unshift((val & 0x7f) | 0x80);
        val >>>= 7;
      }
      for (var j = 0; j < tmp.length; j++) out.push(tmp[j]);
    }
  }
  return encodeTlv(BER.OID, new Uint8Array(out));
}

function encodeSequence(tag, items) {
  return encodeTlv(tag, bytes.concat(items));
}

/**
 * Build an SNMPv1 (version=0) or SNMPv2c (version=1) GetRequest or GetNextRequest packet.
 */
function encodeRequest(opts) {
  var version = opts.version !== undefined ? opts.version : 1; // 1 = SNMPv2c, 0 = SNMPv1
  var community = opts.community || DEFAULT_COMMUNITY;
  var reqId = opts.requestId || nextReqId();
  var pduTag = opts.pduTag || BER.GET_REQUEST;
  var oids = Array.isArray(opts.oids) ? opts.oids : [opts.oids];

  var varbinds = [];
  for (var i = 0; i < oids.length; i++) {
    varbinds.push(encodeSequence(BER.SEQUENCE, [encodeOid(oids[i]), new Uint8Array([BER.NULL, 0x00])]));
  }
  var pdu = encodeSequence(pduTag, [
    encodeInteger(reqId),
    encodeInteger(0), // error-status
    encodeInteger(0), // error-index
    encodeSequence(BER.SEQUENCE, varbinds),
  ]);
  return encodeSequence(BER.SEQUENCE, [
    encodeInteger(version),
    encodeOctetString(community),
    pdu,
  ]);
}

function decodeTlv(buf, off) {
  if (off >= buf.length) throw new Error('BER truncated');
  var tag = buf[off++];
  if (off >= buf.length) throw new Error('BER truncated length');
  var lenByte = buf[off++];
  var len = 0;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    var numBytes = lenByte & 0x7f;
    if (numBytes === 0 || numBytes > 4 || off + numBytes > buf.length) {
      throw new Error('BER invalid length');
    }
    for (var i = 0; i < numBytes; i++) {
      len = (len << 8) | buf[off++];
    }
  }
  if (off + len > buf.length) throw new Error('BER value exceeds packet');
  return {
    tag: tag,
    value: buf.subarray(off, off + len),
    next: off + len,
  };
}

function decodeInteger(raw, unsigned) {
  if (raw.length === 0) return 0;
  var val = (!unsigned && (raw[0] & 0x80)) ? -1 : 0;
  for (var i = 0; i < raw.length; i++) {
    val = val * 256 + raw[i];
  }
  return val;
}

function decodeOid(raw) {
  if (raw.length === 0) return '';
  var out = [Math.floor(raw[0] / 40), raw[0] % 40];
  var acc = 0;
  for (var i = 1; i < raw.length; i++) {
    acc = acc * 128 + (raw[i] & 0x7f);
    if ((raw[i] & 0x80) === 0) {
      out.push(acc);
      acc = 0;
    }
  }
  return out.join('.');
}

function decodeValue(tlv) {
  if (tlv.tag === BER.INTEGER) return decodeInteger(tlv.value, false);
  if (tlv.tag === BER.COUNTER32 || tlv.tag === BER.GAUGE32 || tlv.tag === BER.TIMETICKS) {
    return decodeInteger(tlv.value, true);
  }
  if (tlv.tag === BER.OCTET_STRING) {
    return { text: bytes.decodeText(tlv.value).replace(/\x00+$/g, ''), raw: tlv.value };
  }
  if (tlv.tag === BER.OID) return decodeOid(tlv.value);
  if (tlv.tag === BER.IP_ADDRESS && tlv.value.length === 4) {
    return tlv.value[0] + '.' + tlv.value[1] + '.' + tlv.value[2] + '.' + tlv.value[3];
  }
  if (tlv.tag === BER.NULL || tlv.tag === BER.NO_SUCH_OBJECT || tlv.tag === BER.NO_SUCH_INSTANCE || tlv.tag === BER.END_OF_MIB_VIEW) {
    return null;
  }
  return null;
}

function decodeResponse(buf) {
  var data = buf instanceof Uint8Array ? buf : bytes.of(buf);
  var msg = decodeTlv(data, 0);
  if (msg.tag !== BER.SEQUENCE) throw new Error('SNMP packet not a SEQUENCE');
  var off = 0;
  var ver = decodeTlv(msg.value, off); off = ver.next;
  var comm = decodeTlv(msg.value, off); off = comm.next;
  var pdu = decodeTlv(msg.value, off);
  if (pdu.tag !== BER.GET_RESPONSE) throw new Error('Not an SNMP GetResponse');

  var poff = 0;
  var reqId = decodeTlv(pdu.value, poff); poff = reqId.next;
  var errStatus = decodeTlv(pdu.value, poff); poff = errStatus.next;
  var errIndex = decodeTlv(pdu.value, poff); poff = errIndex.next;
  var vbl = decodeTlv(pdu.value, poff);

  var varbinds = [];
  var voff = 0;
  while (voff < vbl.value.length) {
    var vb = decodeTlv(vbl.value, voff);
    voff = vb.next;
    if (vb.tag !== BER.SEQUENCE) continue;
    var oidTlv = decodeTlv(vb.value, 0);
    var valTlv = decodeTlv(vb.value, oidTlv.next);
    varbinds.push({
      oid: decodeOid(oidTlv.value),
      tag: valTlv.tag,
      value: decodeValue(valTlv),
    });
  }
  return {
    version: decodeInteger(ver.value, true),
    community: bytes.decodeText(comm.value),
    requestId: decodeInteger(reqId.value, false),
    errorStatus: decodeInteger(errStatus.value, true),
    errorIndex: decodeInteger(errIndex.value, true),
    varbinds: varbinds,
  };
}

function decodeErrorBits(raw) {
  if (!raw || raw.length === 0) return [];
  var out = [];
  for (var byteIdx = 0; byteIdx < raw.length; byteIdx++) {
    var b = raw[byteIdx];
    for (var bit = 0; bit < 8; bit++) {
      if ((b & (0x80 >>> bit)) !== 0) {
        var idx = byteIdx * 8 + bit;
        if (ERROR_STATE_BITS[idx]) out.push(ERROR_STATE_BITS[idx]);
      }
    }
  }
  return out;
}

function snmpExchange(dg, host, port, packet, expectedReqId, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      reject(new Error('SNMP request timed out'));
    }, timeoutMs || 2000);

    dg.onMessage(function (pkt) {
      if (done) return;
      try {
        var resp = decodeResponse(new Uint8Array(pkt.data));
        if (resp.requestId === expectedReqId) {
          done = true;
          clearTimeout(timer);
          resolve(resp);
        }
      } catch (e) {
        // ignore non-matching packets
      }
    });

    dg.send(host, port || DEFAULT_PORT, packet);
  });
}

function getOids(link, host, oids, opts) {
  var o = opts || {};
  var port = o.port || DEFAULT_PORT;
  var community = o.community || DEFAULT_COMMUNITY;
  var timeout = o.timeout || 2000;
  var reqId = nextReqId();
  var pkt = encodeRequest({
    version: o.version !== undefined ? o.version : 1,
    community: community,
    requestId: reqId,
    oids: oids,
  });

  return link.datagram().then(function (dg) {
    return snmpExchange(dg, host, port, pkt, reqId, timeout)
      .then(function (resp) {
        dg.close();
        return resp;
      })
      .catch(function (err) {
        dg.close();
        throw err;
      });
  });
}

function walkPrefix(link, host, prefix, opts, maxItems) {
  var o = opts || {};
  var port = o.port || DEFAULT_PORT;
  var community = o.community || DEFAULT_COMMUNITY;
  var timeout = o.timeout || 1500;
  var limit = maxItems || 16;
  var results = [];
  var current = prefix;
  var dotPrefix = prefix + '.';

  return link.datagram().then(function (dg) {
    function step() {
      if (results.length >= limit) {
        dg.close();
        return Promise.resolve(results);
      }
      var reqId = nextReqId();
      var pkt = encodeRequest({
        version: o.version !== undefined ? o.version : 1,
        community: community,
        requestId: reqId,
        pduTag: BER.GET_NEXT_REQUEST,
        oids: [current],
      });
      return new Promise(function (resolve) {
        var done = false;
        var timer = setTimeout(function () {
          if (done) return;
          done = true;
          resolve(null);
        }, timeout);

        dg.onMessage(function (msg) {
          if (done) return;
          try {
            var resp = decodeResponse(new Uint8Array(msg.data));
            if (resp.requestId === reqId) {
              done = true;
              clearTimeout(timer);
              resolve(resp);
            }
          } catch (e) {
            // ignore
          }
        });
        dg.send(host, port, pkt);
      }).then(function (resp) {
        if (!resp || resp.errorStatus !== 0 || resp.varbinds.length === 0) {
          dg.close();
          return results;
        }
        var vb = resp.varbinds[0];
        if (!vb.oid || vb.oid.indexOf(dotPrefix) !== 0 || vb.tag === BER.END_OF_MIB_VIEW) {
          dg.close();
          return results;
        }
        results.push(vb);
        current = vb.oid;
        return step();
      });
    }
    return step().catch(function () {
      dg.close();
      return results;
    });
  });
}

function strVal(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && v.text !== undefined) return String(v.text).trim();
  return String(v).trim();
}

function guessSupplyColor(name) {
  var n = String(name || '').toLowerCase();
  if (/cyan|青/.test(n)) return '#00a8e8';
  if (/magenta|品红|洋红|红/.test(n)) return '#e6007e';
  if (/yellow|黄/.test(n)) return '#f5c400';
  if (/black|黑|\bk\b/.test(n)) return '#222222';
  if (/drum|感光鼓/.test(n)) return '#6b7280';
  if (/waste|废粉/.test(n)) return '#9ca3af';
  return '';
}

/**
 * Query full Printer-MIB status, toner/ink supplies, paper trays, page count,
 * console display text, and active alerts for a printer host via SNMP.
 */
function queryPrinter(link, host, opts) {
  var o = opts || {};
  var scalarOids = [
    OID.SYS_DESCR,
    OID.SYS_NAME,
    OID.SYS_LOCATION,
    OID.SYS_UPTIME,
    OID.HR_DEVICE_DESCR,
    OID.HR_PRINTER_STATUS,
    OID.HR_PRINTER_ERROR_STATE,
    OID.PRT_GENERAL_PRINTER_NAME,
    OID.PRT_GENERAL_SERIAL,
    OID.PRT_MARKER_LIFE_COUNT,
  ];
  return getOids(link, host, scalarOids, o)
    .catch(function () {
      // Fallback to SNMPv1 if SNMPv2c failed
      return getOids(link, host, scalarOids, Object.assign({}, o, { version: 0 }));
    })
    .then(function (resp) {
      var map = {};
      for (var i = 0; i < resp.varbinds.length; i++) {
        map[resp.varbinds[i].oid] = resp.varbinds[i].value;
      }
      var statusCode = typeof map[OID.HR_PRINTER_STATUS] === 'number' ? map[OID.HR_PRINTER_STATUS] : 0;
      var errObj = map[OID.HR_PRINTER_ERROR_STATE];
      var errors = errObj && errObj.raw ? decodeErrorBits(errObj.raw) : [];
      var base = {
        protocol: 'snmp',
        host: host,
        sysDescr: strVal(map[OID.SYS_DESCR]),
        sysName: strVal(map[OID.SYS_NAME]),
        location: strVal(map[OID.SYS_LOCATION]),
        uptimeSec: typeof map[OID.SYS_UPTIME] === 'number' ? Math.floor(map[OID.SYS_UPTIME] / 100) : null,
        model: strVal(map[OID.HR_DEVICE_DESCR]) || strVal(map[OID.SYS_DESCR]),
        name: strVal(map[OID.PRT_GENERAL_PRINTER_NAME]) || strVal(map[OID.HR_DEVICE_DESCR]) || strVal(map[OID.SYS_NAME]) || host,
        serialNumber: strVal(map[OID.PRT_GENERAL_SERIAL]),
        pageCount: typeof map[OID.PRT_MARKER_LIFE_COUNT] === 'number' ? map[OID.PRT_MARKER_LIFE_COUNT] : null,
        state: HR_PRINTER_STATUS_NAMES[statusCode] || 'unknown',
        errorStates: errors,
        supplies: [],
        trays: [],
        consoleLines: [],
        alerts: [],
      };
      // Walk supplies, trays, console text, and alerts in parallel
      var walkOpts = Object.assign({}, o, { version: resp.version });
      return Promise.all([
        walkPrefix(link, host, OID.PRT_SUPPLIES_DESC, walkOpts, 12),
        walkPrefix(link, host, OID.PRT_SUPPLIES_MAX, walkOpts, 12),
        walkPrefix(link, host, OID.PRT_SUPPLIES_LEVEL, walkOpts, 12),
        walkPrefix(link, host, OID.PRT_INPUT_DESC, walkOpts, 8),
        walkPrefix(link, host, OID.PRT_INPUT_MEDIA, walkOpts, 8),
        walkPrefix(link, host, OID.PRT_INPUT_MAX, walkOpts, 8),
        walkPrefix(link, host, OID.PRT_INPUT_LEVEL, walkOpts, 8),
        walkPrefix(link, host, OID.PRT_CONSOLE_TEXT, walkOpts, 4),
        walkPrefix(link, host, OID.PRT_ALERT_DESC, walkOpts, 8),
      ]).then(function (walks) {
        var supDesc = walks[0], supMax = walks[1], supLvl = walks[2];
        var trayDesc = walks[3], trayMedia = walks[4], trayMax = walks[5], trayLvl = walks[6];
        var cons = walks[7], alerts = walks[8];

        var byIdx = {};
        function keyOf(oid, prefix) { return oid.slice(prefix.length + 1); }
        for (var s = 0; s < supDesc.length; s++) {
          var sk = keyOf(supDesc[s].oid, OID.PRT_SUPPLIES_DESC);
          byIdx[sk] = byIdx[sk] || { name: '', max: 100, level: -1 };
          byIdx[sk].name = strVal(supDesc[s].value);
        }
        for (var sm = 0; sm < supMax.length; sm++) {
          var smk = keyOf(supMax[sm].oid, OID.PRT_SUPPLIES_MAX);
          if (byIdx[smk] && typeof supMax[sm].value === 'number') byIdx[smk].max = supMax[sm].value;
        }
        for (var sl = 0; sl < supLvl.length; sl++) {
          var slk = keyOf(supLvl[sl].oid, OID.PRT_SUPPLIES_LEVEL);
          if (byIdx[slk] && typeof supLvl[sl].value === 'number') byIdx[slk].level = supLvl[sl].value;
        }
        Object.keys(byIdx).forEach(function (k) {
          var item = byIdx[k];
          if (!item.name) return;
          var pct = null;
          if (item.level >= 0 && item.max > 0) {
            pct = Math.min(100, Math.max(0, Math.round((item.level / item.max) * 100)));
          } else if (item.level === -3) {
            pct = 100; // RFC 3805: -3 = someRemaining (OK)
          }
          base.supplies.push({
            name: item.name,
            level: pct,
            rawLevel: item.level,
            maxCapacity: item.max,
            color: guessSupplyColor(item.name),
          });
        });

        var traysByIdx = {};
        for (var td = 0; td < trayDesc.length; td++) {
          var tk = keyOf(trayDesc[td].oid, OID.PRT_INPUT_DESC);
          traysByIdx[tk] = traysByIdx[tk] || { name: '', media: '', max: -1, level: -1 };
          traysByIdx[tk].name = strVal(trayDesc[td].value);
        }
        for (var tm = 0; tm < trayMedia.length; tm++) {
          var tmk = keyOf(trayMedia[tm].oid, OID.PRT_INPUT_MEDIA);
          if (traysByIdx[tmk]) traysByIdx[tmk].media = strVal(trayMedia[tm].value);
        }
        for (var tmax = 0; tmax < trayMax.length; tmax++) {
          var tmaxk = keyOf(trayMax[tmax].oid, OID.PRT_INPUT_MAX);
          if (traysByIdx[tmaxk] && typeof trayMax[tmax].value === 'number') traysByIdx[tmaxk].max = trayMax[tmax].value;
        }
        for (var tl = 0; tl < trayLvl.length; tl++) {
          var tlk = keyOf(trayLvl[tl].oid, OID.PRT_INPUT_LEVEL);
          if (traysByIdx[tlk] && typeof trayLvl[tl].value === 'number') traysByIdx[tlk].level = trayLvl[tl].value;
        }
        Object.keys(traysByIdx).forEach(function (k) {
          var t = traysByIdx[k];
          if (!t.name && !t.media) return;
          var pct = null;
          if (t.level >= 0 && t.max > 0) pct = Math.min(100, Math.max(0, Math.round((t.level / t.max) * 100)));
          base.trays.push({
            name: t.name || 'Tray ' + k,
            media: t.media,
            level: pct,
            rawLevel: t.level,
            maxCapacity: t.max,
          });
        });

        for (var c = 0; c < cons.length; c++) {
          var cl = strVal(cons[c].value);
          if (cl) base.consoleLines.push(cl);
        }
        for (var a = 0; a < alerts.length; a++) {
          var al = strVal(alerts[a].value);
          if (al && base.alerts.indexOf(al) < 0) base.alerts.push(al);
        }
        return base;
      });
    });
}

/**
 * Broadcast SNMPv2c + SNMPv1 GetRequest for Printer-MIB OIDs to 255.255.255.255:161.
 * Strictly filters responses so ONLY real printers with Printer-MIB / hrPrinterStatus match.
 */
function discoverPrinters(link, opts) {
  var o = opts || {};
  var community = o.community || DEFAULT_COMMUNITY;
  var waitMs = o.timeout || 2000;
  var probeOids = [OID.HR_PRINTER_STATUS, OID.PRT_GENERAL_PRINTER_NAME, OID.HR_DEVICE_DESCR, OID.SYS_DESCR];
  var reqIdV2 = nextReqId();
  var reqIdV1 = nextReqId();
  var pktV2 = encodeRequest({ version: 1, community: community, requestId: reqIdV2, oids: probeOids });
  var pktV1 = encodeRequest({ version: 0, community: community, requestId: reqIdV1, oids: [OID.HR_PRINTER_STATUS, OID.SYS_DESCR] });

  return link.datagram().then(function (dg) {
    return new Promise(function (resolve) {
      var found = {};
      dg.onMessage(function (msg) {
        try {
          var resp = decodeResponse(new Uint8Array(msg.data));
          if (resp.requestId !== reqIdV2 && resp.requestId !== reqIdV1) return;
          if (resp.errorStatus !== 0) return;
          var hasPrinterMib = false;
          var name = '';
          var model = '';
          var state = 'unknown';
          for (var i = 0; i < resp.varbinds.length; i++) {
            var vb = resp.varbinds[i];
            if (vb.value === null) continue;
            if (vb.oid === OID.HR_PRINTER_STATUS && typeof vb.value === 'number' && vb.value >= 1 && vb.value <= 5) {
              hasPrinterMib = true;
              state = HR_PRINTER_STATUS_NAMES[vb.value] || 'unknown';
            } else if (vb.oid === OID.PRT_GENERAL_PRINTER_NAME) {
              hasPrinterMib = true;
              name = strVal(vb.value);
            } else if (vb.oid === OID.HR_DEVICE_DESCR) {
              model = strVal(vb.value);
            } else if (vb.oid === OID.SYS_DESCR && !model) {
              model = strVal(vb.value);
            }
          }
          if (!hasPrinterMib) return;
          found[msg.host] = {
            host: msg.host,
            port: DEFAULT_PORT,
            name: name || model || ('Printer ' + msg.host),
            model: model,
            state: state,
            protocol: 'snmp',
          };
        } catch (e) {
          // ignore invalid packet
        }
      });

      dg.send('255.255.255.255', DEFAULT_PORT, pktV2);
      dg.send('255.255.255.255', DEFAULT_PORT, pktV1);

      setTimeout(function () {
        dg.close();
        resolve(Object.keys(found).map(function (h) { return found[h]; }));
      }, waitMs);
    });
  }).catch(function () {
    return [];
  });
}

module.exports = {
  DEFAULT_PORT: DEFAULT_PORT,
  DEFAULT_COMMUNITY: DEFAULT_COMMUNITY,
  BER: BER,
  OID: OID,
  HR_PRINTER_STATUS_NAMES: HR_PRINTER_STATUS_NAMES,
  encodeRequest: encodeRequest,
  decodeResponse: decodeResponse,
  decodeErrorBits: decodeErrorBits,
  getOids: getOids,
  walkPrefix: walkPrefix,
  queryPrinter: queryPrinter,
  discoverPrinters: discoverPrinters,
};
