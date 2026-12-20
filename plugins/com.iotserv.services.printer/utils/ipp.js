// IPP / IPPS (Internet Printing Protocol, RFC 8010 & RFC 8011, IPP Everywhere,
// AirPrint, Mopria, CUPS) binary codec and HTTP/HTTPS client over libs/net.

'use strict';

var bytes = require('./libs/bytes/bytes.js');

// Operation IDs (RFC 8011 + CUPS extensions)
var OP = {
  PRINT_JOB: 0x0002,
  VALIDATE_JOB: 0x0004,
  CREATE_JOB: 0x0005,
  SEND_DOCUMENT: 0x0006,
  CANCEL_JOB: 0x0008,
  GET_JOB_ATTRIBUTES: 0x0009,
  GET_JOBS: 0x000a,
  GET_PRINTER_ATTRIBUTES: 0x000b,
  HOLD_JOB: 0x000c,
  RELEASE_JOB: 0x000d,
  RESTART_JOB: 0x000e,
  PAUSE_PRINTER: 0x0010,
  RESUME_PRINTER: 0x0011,
  PURGE_JOBS: 0x0012,
  IDENTIFY_PRINTER: 0x003c,
  CUPS_GET_PRINTERS: 0x4002,
  CUPS_GET_DEFAULT: 0x4001,
};

// Delimiter tags (RFC 8010 §3.5.1)
var TAG = {
  OPERATION_ATTRIBUTES: 0x01,
  JOB_ATTRIBUTES: 0x02,
  END_OF_ATTRIBUTES: 0x03,
  PRINTER_ATTRIBUTES: 0x04,
  UNSUPPORTED_ATTRIBUTES: 0x05,
  // Out-of-band value tags
  UNSUPPORTED: 0x10,
  UNKNOWN: 0x12,
  NO_VALUE: 0x13,
  NOT_SETTABLE: 0x15,
  DELETE_ATTRIBUTE: 0x16,
  ADMIN_DEFINE: 0x17,
  // Integer value tags
  INTEGER: 0x21,
  BOOLEAN: 0x22,
  ENUM: 0x23,
  // Octet-string / structured value tags
  OCTET_STRING: 0x30,
  DATETIME: 0x31,
  RESOLUTION: 0x32,
  RANGE_OF_INTEGER: 0x33,
  BEG_COLLECTION: 0x34,
  TEXT_WITH_LANGUAGE: 0x35,
  NAME_WITH_LANGUAGE: 0x36,
  END_COLLECTION: 0x37,
  // Character-string value tags
  TEXT_WITHOUT_LANGUAGE: 0x41,
  NAME_WITHOUT_LANGUAGE: 0x42,
  KEYWORD: 0x44,
  URI: 0x45,
  URI_SCHEME: 0x46,
  CHARSET: 0x47,
  NATURAL_LANGUAGE: 0x48,
  MIME_MEDIA_TYPE: 0x49,
  MEMBER_ATTR_NAME: 0x4a,
};

var PRINTER_STATES = {
  3: 'idle',
  4: 'processing',
  5: 'stopped',
};

var JOB_STATES = {
  3: 'pending',
  4: 'pending-held',
  5: 'processing',
  6: 'processing-stopped',
  7: 'canceled',
  8: 'aborted',
  9: 'completed',
};

var STATUS_NAMES = {
  0x0000: 'successful-ok',
  0x0001: 'successful-ok-ignored-or-substituted-attributes',
  0x0002: 'successful-ok-conflicting-attributes',
  0x0400: 'client-error-bad-request',
  0x0401: 'client-error-forbidden',
  0x0402: 'client-error-not-authenticated',
  0x0403: 'client-error-not-authorized',
  0x0404: 'client-error-not-possible',
  0x0405: 'client-error-timeout',
  0x0406: 'client-error-not-found',
  0x0407: 'client-error-gone',
  0x0408: 'client-error-request-entity-too-large',
  0x040a: 'client-error-document-format-not-supported',
  0x040b: 'client-error-attributes-or-values-not-supported',
  0x040c: 'client-error-uri-scheme-not-supported',
  0x040d: 'client-error-charset-not-supported',
  0x040e: 'client-error-conflicting-attributes',
  0x0500: 'server-error-internal-error',
  0x0501: 'server-error-operation-not-supported',
  0x0502: 'server-error-service-unavailable',
  0x0503: 'server-error-version-not-supported',
  0x0504: 'server-error-device-error',
  0x0505: 'server-error-temporary-error',
  0x0506: 'server-error-not-accepting-jobs',
  0x0507: 'server-error-busy',
  0x0508: 'server-error-job-canceled',
};

var _reqId = 1;
function nextRequestId() {
  _reqId = (_reqId % 0x7fffffff) + 1;
  return _reqId;
}

function u16be(n) {
  return [(n >>> 8) & 0xff, n & 0xff];
}

function i32be(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function readU16(buf, off) {
  return ((buf[off] << 8) | buf[off + 1]) >>> 0;
}

function readI32(buf, off) {
  return (buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
}

function encodeValueBytes(tag, val) {
  if (tag === TAG.INTEGER || tag === TAG.ENUM) {
    return new Uint8Array(i32be(val | 0));
  }
  if (tag === TAG.BOOLEAN) {
    return new Uint8Array([val ? 1 : 0]);
  }
  if (tag === TAG.RANGE_OF_INTEGER && Array.isArray(val) && val.length === 2) {
    return new Uint8Array(i32be(val[0] | 0).concat(i32be(val[1] | 0)));
  }
  if (val instanceof Uint8Array) {
    return val;
  }
  return bytes.fromText(String(val));
}

function pushAttr(chunks, tag, name, values) {
  var list = Array.isArray(values) ? values : [values];
  var nameBytes = bytes.fromText(name);
  for (var i = 0; i < list.length; i++) {
    var valBytes = encodeValueBytes(tag, list[i]);
    var keyBytes = i === 0 ? nameBytes : new Uint8Array(0);
    var head = new Uint8Array(1 + 2 + keyBytes.length + 2);
    head[0] = tag;
    head[1] = (keyBytes.length >>> 8) & 0xff;
    head[2] = keyBytes.length & 0xff;
    head.set(keyBytes, 3);
    head[3 + keyBytes.length] = (valBytes.length >>> 8) & 0xff;
    head[4 + keyBytes.length] = valBytes.length & 0xff;
    chunks.push(head);
    if (valBytes.length > 0) chunks.push(valBytes);
  }
}

/**
 * Encode an IPP request packet.
 * @param {object} opts { version: [2,0], operation, requestId, operationAttributes, jobAttributes, data }
 * @returns {Uint8Array}
 */
function encodeRequest(opts) {
  var ver = opts.version || [2, 0];
  var reqId = opts.requestId || nextRequestId();
  var chunks = [];
  var header = new Uint8Array([
    ver[0] & 0xff,
    ver[1] & 0xff,
    (opts.operation >>> 8) & 0xff,
    opts.operation & 0xff,
    (reqId >>> 24) & 0xff,
    (reqId >>> 16) & 0xff,
    (reqId >>> 8) & 0xff,
    reqId & 0xff,
  ]);
  chunks.push(header);

  // Operation attributes group (required, charset & natural-language MUST come first)
  chunks.push(new Uint8Array([TAG.OPERATION_ATTRIBUTES]));
  var opAttrs = opts.operationAttributes || [];
  var hasCharset = false;
  var hasLang = false;
  for (var i = 0; i < opAttrs.length; i++) {
    if (opAttrs[i].name === 'attributes-charset') hasCharset = true;
    if (opAttrs[i].name === 'attributes-natural-language') hasLang = true;
  }
  if (!hasCharset) pushAttr(chunks, TAG.CHARSET, 'attributes-charset', 'utf-8');
  if (!hasLang) pushAttr(chunks, TAG.NATURAL_LANGUAGE, 'attributes-natural-language', 'en');
  for (var j = 0; j < opAttrs.length; j++) {
    var a = opAttrs[j];
    if (a.value === undefined || a.value === null) continue;
    pushAttr(chunks, a.tag, a.name, a.value);
  }

  // Optional job attributes group
  if (opts.jobAttributes && opts.jobAttributes.length > 0) {
    chunks.push(new Uint8Array([TAG.JOB_ATTRIBUTES]));
    for (var k = 0; k < opts.jobAttributes.length; k++) {
      var ja = opts.jobAttributes[k];
      if (ja.value === undefined || ja.value === null) continue;
      pushAttr(chunks, ja.tag, ja.name, ja.value);
    }
  }

  // End of attributes tag
  chunks.push(new Uint8Array([TAG.END_OF_ATTRIBUTES]));

  // Optional document data
  if (opts.data) {
    var payload = opts.data instanceof Uint8Array ? opts.data : bytes.of(opts.data);
    if (payload.length > 0) chunks.push(payload);
  }

  return bytes.concat(chunks);
}

function decodeValue(tag, raw) {
  if (tag === TAG.INTEGER || tag === TAG.ENUM) {
    return raw.length >= 4 ? readI32(raw, 0) : 0;
  }
  if (tag === TAG.BOOLEAN) {
    return raw.length >= 1 ? raw[0] !== 0 : false;
  }
  if (tag === TAG.RANGE_OF_INTEGER) {
    if (raw.length >= 8) return [readI32(raw, 0), readI32(raw, 4)];
    return [0, 0];
  }
  if (tag === TAG.RESOLUTION) {
    if (raw.length >= 9) {
      return {
        crossFeed: readI32(raw, 0),
        feed: readI32(raw, 4),
        units: raw[8] === 3 ? 'dpi' : raw[8] === 4 ? 'dpcm' : raw[8],
      };
    }
    return null;
  }
  if (tag === TAG.DATETIME) {
    if (raw.length >= 11) {
      var year = readU16(raw, 0);
      var pad2 = function (n) { return n < 10 ? '0' + n : String(n); };
      var sign = String.fromCharCode(raw[8]);
      return (
        year + '-' + pad2(raw[2]) + '-' + pad2(raw[3]) + 'T' +
        pad2(raw[4]) + ':' + pad2(raw[5]) + ':' + pad2(raw[6]) +
        sign + pad2(raw[9]) + ':' + pad2(raw[10])
      );
    }
    return '';
  }
  if (tag === TAG.TEXT_WITH_LANGUAGE || tag === TAG.NAME_WITH_LANGUAGE) {
    if (raw.length >= 4) {
      var langLen = readU16(raw, 0);
      var textOff = 2 + langLen;
      if (textOff + 2 <= raw.length) {
        var textLen = readU16(raw, textOff);
        return bytes.decodeText(raw.subarray(textOff + 2, textOff + 2 + textLen));
      }
    }
    return bytes.decodeText(raw);
  }
  if (tag >= 0x10 && tag <= 0x1f) {
    return null;
  }
  if (tag === TAG.OCTET_STRING) {
    return bytes.decodeText(raw);
  }
  return bytes.decodeText(raw);
}

function addAttr(target, name, val) {
  if (!name) return;
  if (Object.prototype.hasOwnProperty.call(target, name)) {
    if (Array.isArray(target[name])) {
      target[name].push(val);
    } else {
      target[name] = [target[name], val];
    }
  } else {
    target[name] = val;
  }
}

/**
 * Decode an IPP response packet.
 */
function decodeResponse(buf) {
  var data = buf instanceof Uint8Array ? buf : bytes.of(buf);
  if (data.length < 8) {
    throw new Error('IPP response too short (' + data.length + ' bytes)');
  }
  var version = data[0] + '.' + data[1];
  var statusCode = readU16(data, 2);
  var requestId = readI32(data, 4);
  var off = 8;

  var groups = [];
  var currentGroup = null;
  var lastAttrName = '';
  // Stack for nested collections (begCollection / memberAttrName / endCollection)
  var colStack = [];

  while (off < data.length) {
    var tag = data[off++];
    if (tag === TAG.END_OF_ATTRIBUTES) {
      break;
    }
    // Delimiter tags (0x00..0x0f) start a new attribute group
    if (tag < 0x10) {
      currentGroup = { tag: tag, attributes: {} };
      groups.push(currentGroup);
      lastAttrName = '';
      colStack = [];
      continue;
    }
    if (off + 2 > data.length) break;
    var nameLen = readU16(data, off);
    off += 2;
    if (off + nameLen + 2 > data.length) break;
    var name = nameLen > 0 ? bytes.decodeText(data.subarray(off, off + nameLen)) : '';
    off += nameLen;
    var valLen = readU16(data, off);
    off += 2;
    if (off + valLen > data.length) break;
    var rawVal = data.subarray(off, off + valLen);
    off += valLen;

    if (!currentGroup) {
      currentGroup = { tag: TAG.OPERATION_ATTRIBUTES, attributes: {} };
      groups.push(currentGroup);
    }

    if (tag === TAG.BEG_COLLECTION) {
      var colObj = {};
      if (colStack.length > 0) {
        var top = colStack[colStack.length - 1];
        if (top.memberName) addAttr(top.obj, top.memberName, colObj);
      } else {
        var colAttrName = name || lastAttrName;
        if (name) lastAttrName = name;
        addAttr(currentGroup.attributes, colAttrName, colObj);
      }
      colStack.push({ obj: colObj, memberName: '' });
      continue;
    }
    if (tag === TAG.END_COLLECTION) {
      if (colStack.length > 0) colStack.pop();
      continue;
    }
    if (tag === TAG.MEMBER_ATTR_NAME) {
      if (colStack.length > 0) {
        colStack[colStack.length - 1].memberName = bytes.decodeText(rawVal);
      }
      continue;
    }

    var decoded = decodeValue(tag, rawVal);
    if (colStack.length > 0) {
      var curCol = colStack[colStack.length - 1];
      if (curCol.memberName) {
        addAttr(curCol.obj, curCol.memberName, decoded);
      }
    } else {
      var attrName = name || lastAttrName;
      if (name) lastAttrName = name;
      addAttr(currentGroup.attributes, attrName, decoded);
    }
  }

  var opGroup = {};
  var printerGroups = [];
  var jobGroups = [];
  var unsupportedGroup = {};
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i];
    if (g.tag === TAG.OPERATION_ATTRIBUTES) opGroup = g.attributes;
    else if (g.tag === TAG.PRINTER_ATTRIBUTES) printerGroups.push(g.attributes);
    else if (g.tag === TAG.JOB_ATTRIBUTES) jobGroups.push(g.attributes);
    else if (g.tag === TAG.UNSUPPORTED_ATTRIBUTES) unsupportedGroup = g.attributes;
  }

  return {
    version: version,
    statusCode: statusCode,
    statusName: STATUS_NAMES[statusCode] || ('0x' + statusCode.toString(16)),
    ok: statusCode < 0x0400,
    requestId: requestId,
    operationAttributes: opGroup,
    printerAttributes: printerGroups.length > 0 ? printerGroups[0] : {},
    printers: printerGroups,
    jobs: jobGroups,
    unsupportedAttributes: unsupportedGroup,
    data: off < data.length ? data.subarray(off) : new Uint8Array(0),
  };
}

function toArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function normalizePath(path) {
  var p = String(path || '/ipp/print').trim();
  if (!p) return '/ipp/print';
  if (p.charAt(0) !== '/') p = '/' + p;
  return p;
}

function buildPrinterUri(host, port, path, tls) {
  var scheme = tls ? 'ipps' : 'ipp';
  var cleanPath = normalizePath(path);
  var h = host.indexOf(':') >= 0 && host.charAt(0) !== '[' ? '[' + host + ']' : host;
  return scheme + '://' + h + ':' + port + cleanPath;
}

function sendIpp(netClient, opts, ippBody) {
  var host = opts.host;
  var port = opts.port || 631;
  var path = normalizePath(opts.path);
  var tls = !!opts.tls;
  var headers = {
    'Content-Type': 'application/ipp',
    Accept: 'application/ipp',
  };
  var reqOpts = {
    method: 'POST',
    host: host,
    port: port,
    path: path,
    headers: headers,
    body: ippBody,
    timeout: opts.timeout || 10000,
  };
  if (tls) {
    reqOpts.tls = { mode: 'insecure' };
  }
  if (opts.username || opts.password) {
    reqOpts.auth = {
      username: opts.username || '',
      password: opts.password || '',
    };
  }
  return netClient.request(reqOpts).then(function (res) {
    if (res.status === 401 || res.status === 403) {
      var authErr = new Error('IPP authentication required (HTTP ' + res.status + ')');
      authErr.code = 'auth';
      authErr.status = res.status;
      throw authErr;
    }
    if (res.status === 426) {
      var upgErr = new Error('Printer requires IPPS (TLS upgrade required)');
      upgErr.code = 'upgrade_tls';
      upgErr.status = 426;
      throw upgErr;
    }
    if (!res.ok) {
      var httpErr = new Error('IPP HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : ''));
      httpErr.code = 'http';
      httpErr.status = res.status;
      throw httpErr;
    }
    var decoded = decodeResponse(res.body);
    return decoded;
  });
}

/**
 * Send IPP request with automatic 2.0 -> 1.1 version fallback.
 */
function request(netClient, opts, operation, opAttrs, jobAttrs, data) {
  var body20 = encodeRequest({
    version: [2, 0],
    operation: operation,
    operationAttributes: opAttrs,
    jobAttributes: jobAttrs,
    data: data,
  });
  return sendIpp(netClient, opts, body20).then(function (resp) {
    if (resp.statusCode === 0x0503) {
      // server-error-version-not-supported: retry with IPP/1.1
      var body11 = encodeRequest({
        version: [1, 1],
        operation: operation,
        operationAttributes: opAttrs,
        jobAttributes: jobAttrs,
        data: data,
      });
      return sendIpp(netClient, opts, body11);
    }
    return resp;
  });
}

function parseSupplies(attrs) {
  var names = toArray(attrs['marker-names']);
  var levels = toArray(attrs['marker-levels']);
  var highLevels = toArray(attrs['marker-high-levels']);
  var lowLevels = toArray(attrs['marker-low-levels']);
  var colors = toArray(attrs['marker-colors']);
  var types = toArray(attrs['marker-types']);
  var count = Math.max(names.length, levels.length);
  var out = [];
  for (var i = 0; i < count; i++) {
    var level = typeof levels[i] === 'number' ? levels[i] : -1;
    var max = typeof highLevels[i] === 'number' && highLevels[i] > 0 ? highLevels[i] : 100;
    var pct = level >= 0 ? Math.min(100, Math.max(0, Math.round((level / max) * 100))) : null;
    out.push({
      name: names[i] ? String(names[i]) : 'Supply ' + (i + 1),
      level: pct,
      rawLevel: level,
      lowLevel: typeof lowLevels[i] === 'number' ? lowLevels[i] : 10,
      color: colors[i] ? String(colors[i]) : '',
      type: types[i] ? String(types[i]) : '',
    });
  }
  return out;
}

function normalizePrinterInfo(attrs, opts) {
  var stateCode = typeof attrs['printer-state'] === 'number' ? attrs['printer-state'] : 0;
  var state = PRINTER_STATES[stateCode] || 'unknown';
  var reasons = toArray(attrs['printer-state-reasons']).filter(function (r) {
    return r && r !== 'none';
  });
  var formats = toArray(attrs['document-format-supported']);
  var mediaSupported = toArray(attrs['media-supported']);
  var mediaReady = toArray(attrs['media-ready']);
  var sidesSupported = toArray(attrs['sides-supported']);
  var colorModes = toArray(attrs['print-color-mode-supported']);
  var opsSupported = toArray(attrs['operations-supported']);

  var adminUrl = attrs['printer-more-info'] || '';
  if (Array.isArray(adminUrl)) adminUrl = adminUrl[0] || '';

  return {
    protocol: opts.tls ? 'ipps' : 'ipp',
    host: opts.host,
    port: opts.port || 631,
    path: normalizePath(opts.path),
    tls: !!opts.tls,
    uri: attrs['printer-uri-supported']
      ? (Array.isArray(attrs['printer-uri-supported']) ? attrs['printer-uri-supported'][0] : attrs['printer-uri-supported'])
      : buildPrinterUri(opts.host, opts.port || 631, opts.path, opts.tls),
    name: String(attrs['printer-name'] || attrs['printer-info'] || attrs['printer-make-and-model'] || opts.host),
    makeAndModel: String(attrs['printer-make-and-model'] || ''),
    info: String(attrs['printer-info'] || ''),
    location: String(attrs['printer-location'] || ''),
    uuid: String(attrs['printer-uuid'] || ''),
    state: state,
    stateCode: stateCode,
    stateMessage: String(attrs['printer-state-message'] || ''),
    stateReasons: reasons,
    acceptingJobs: attrs['printer-is-accepting-jobs'] !== false,
    queuedJobCount: typeof attrs['queued-job-count'] === 'number' ? attrs['queued-job-count'] : null,
    uptime: typeof attrs['printer-up-time'] === 'number' ? attrs['printer-up-time'] : null,
    colorSupported: attrs['color-supported'] === true || colorModes.indexOf('color') >= 0,
    duplexSupported: sidesSupported.some(function (s) { return String(s).indexOf('two-sided') === 0; }),
    formats: formats,
    defaultFormat: String(attrs['document-format-default'] || ''),
    mediaDefault: String(attrs['media-default'] || 'iso_a4_210x297mm'),
    mediaSupported: mediaSupported,
    mediaReady: mediaReady,
    sidesSupported: sidesSupported,
    colorModes: colorModes,
    supplies: parseSupplies(attrs),
    operationsSupported: opsSupported,
    canPause: opsSupported.indexOf(OP.PAUSE_PRINTER) >= 0,
    canResume: opsSupported.indexOf(OP.RESUME_PRINTER) >= 0,
    canIdentify: opsSupported.indexOf(OP.IDENTIFY_PRINTER) >= 0,
    canPurge: opsSupported.indexOf(OP.PURGE_JOBS) >= 0,
    adminUrl: String(adminUrl || ''),
    raw: attrs,
  };
}

function getPrinterAttributes(netClient, opts) {
  var uri = buildPrinterUri(opts.host, opts.port || 631, opts.path, opts.tls);
  var requested = [
    'printer-name',
    'printer-info',
    'printer-location',
    'printer-make-and-model',
    'printer-uri-supported',
    'printer-uuid',
    'printer-state',
    'printer-state-reasons',
    'printer-state-message',
    'printer-is-accepting-jobs',
    'queued-job-count',
    'printer-up-time',
    'printer-more-info',
    'color-supported',
    'document-format-supported',
    'document-format-default',
    'media-default',
    'media-supported',
    'media-ready',
    'sides-supported',
    'print-color-mode-supported',
    'operations-supported',
    'marker-names',
    'marker-levels',
    'marker-high-levels',
    'marker-low-levels',
    'marker-colors',
    'marker-types',
  ];
  return request(netClient, opts, OP.GET_PRINTER_ATTRIBUTES, [
    { tag: TAG.URI, name: 'printer-uri', value: uri },
    { tag: TAG.KEYWORD, name: 'requested-attributes', value: requested },
  ]).then(function (resp) {
    if (!resp.ok) {
      throw new Error('IPP Get-Printer-Attributes failed: ' + resp.statusName);
    }
    return normalizePrinterInfo(resp.printerAttributes, opts);
  });
}

/**
 * Probe common IPP paths on host:port when path is unknown.
 */
function probePrinter(netClient, opts) {
  var candidates = [];
  if (opts.path) candidates.push(normalizePath(opts.path));
  var defaults = ['/ipp/print', '/ipp/printer', '/', '/printers', '/ipp'];
  for (var i = 0; i < defaults.length; i++) {
    if (candidates.indexOf(defaults[i]) < 0) candidates.push(defaults[i]);
  }
  var idx = 0;
  function tryNext(lastErr) {
    if (idx >= candidates.length) {
      return Promise.reject(lastErr || new Error('No IPP printer found'));
    }
    var path = candidates[idx++];
    var nextOpts = Object.assign({}, opts, { path: path });
    return getPrinterAttributes(netClient, nextOpts).catch(function (err) {
      if (err && (err.code === 'auth' || err.code === 'upgrade_tls')) throw err;
      return tryNext(err);
    });
  }
  return tryNext(null);
}

/**
 * CUPS-Get-Printers (0x4002) — list all printer queues on a CUPS server.
 */
function cupsGetPrinters(netClient, opts) {
  var reqOpts = Object.assign({}, opts, { path: '/' });
  return request(netClient, reqOpts, OP.CUPS_GET_PRINTERS, [
    {
      tag: TAG.KEYWORD,
      name: 'requested-attributes',
      value: [
        'printer-name',
        'printer-uri-supported',
        'printer-info',
        'printer-location',
        'printer-make-and-model',
        'printer-state',
        'printer-state-reasons',
        'printer-is-accepting-jobs',
      ],
    },
  ]).then(function (resp) {
    if (!resp.ok) return [];
    return resp.printers.map(function (attrs) {
      var uri = Array.isArray(attrs['printer-uri-supported'])
        ? attrs['printer-uri-supported'][0]
        : attrs['printer-uri-supported'] || '';
      var path = '/printers/' + (attrs['printer-name'] || '');
      var m = /^ipps?:\/\/[^/]+(\/.*)$/i.exec(String(uri));
      if (m) path = m[1];
      return {
        name: String(attrs['printer-name'] || ''),
        info: String(attrs['printer-info'] || ''),
        makeAndModel: String(attrs['printer-make-and-model'] || ''),
        location: String(attrs['printer-location'] || ''),
        path: path,
        state: PRINTER_STATES[attrs['printer-state']] || 'unknown',
      };
    });
  }).catch(function () {
    return [];
  });
}

function getJobs(netClient, opts, whichJobs) {
  var uri = buildPrinterUri(opts.host, opts.port || 631, opts.path, opts.tls);
  var which = whichJobs || 'not-completed';
  var opAttrs = [
    { tag: TAG.URI, name: 'printer-uri', value: uri },
    { tag: TAG.KEYWORD, name: 'which-jobs', value: which },
    {
      tag: TAG.KEYWORD,
      name: 'requested-attributes',
      value: [
        'job-id',
        'job-name',
        'job-state',
        'job-state-reasons',
        'job-originating-user-name',
        'job-k-octets',
        'job-impressions-completed',
        'job-media-sheets-completed',
        'time-at-creation',
        'time-at-completed',
      ],
    },
  ];
  return request(netClient, opts, OP.GET_JOBS, opAttrs).then(function (resp) {
    if (!resp.ok) {
      throw new Error('IPP Get-Jobs failed: ' + resp.statusName);
    }
    return resp.jobs.map(function (j) {
      var stateCode = typeof j['job-state'] === 'number' ? j['job-state'] : 0;
      return {
        id: j['job-id'],
        name: String(j['job-name'] || ('Job #' + j['job-id'])),
        state: JOB_STATES[stateCode] || 'unknown',
        stateCode: stateCode,
        reasons: toArray(j['job-state-reasons']).filter(function (r) { return r && r !== 'none'; }),
        user: String(j['job-originating-user-name'] || ''),
        sizeKb: typeof j['job-k-octets'] === 'number' ? j['job-k-octets'] : null,
        pagesCompleted: typeof j['job-impressions-completed'] === 'number'
          ? j['job-impressions-completed']
          : (typeof j['job-media-sheets-completed'] === 'number' ? j['job-media-sheets-completed'] : null),
        createdAt: typeof j['time-at-creation'] === 'number' ? j['time-at-creation'] : null,
      };
    });
  });
}

function printJob(netClient, opts, documentBytes, jobOpts) {
  var j = jobOpts || {};
  var uri = buildPrinterUri(opts.host, opts.port || 631, opts.path, opts.tls);
  var opAttrs = [
    { tag: TAG.URI, name: 'printer-uri', value: uri },
    { tag: TAG.NAME_WITHOUT_LANGUAGE, name: 'requesting-user-name', value: j.user || 'openiothub' },
    { tag: TAG.NAME_WITHOUT_LANGUAGE, name: 'job-name', value: j.jobName || 'OpenIoTHub Print Job' },
    { tag: TAG.MIME_MEDIA_TYPE, name: 'document-format', value: j.documentFormat || 'application/octet-stream' },
  ];
  var jobAttrs = [];
  if (j.copies && j.copies > 1) {
    jobAttrs.push({ tag: TAG.INTEGER, name: 'copies', value: j.copies | 0 });
  }
  if (j.media) {
    jobAttrs.push({ tag: TAG.KEYWORD, name: 'media', value: j.media });
  }
  if (j.sides) {
    jobAttrs.push({ tag: TAG.KEYWORD, name: 'sides', value: j.sides });
  }
  if (j.colorMode && j.colorMode !== 'auto') {
    jobAttrs.push({ tag: TAG.KEYWORD, name: 'print-color-mode', value: j.colorMode });
  }
  if (j.quality) {
    var qMap = { draft: 3, normal: 4, high: 5 };
    var qVal = typeof j.quality === 'number' ? j.quality : qMap[j.quality];
    if (qVal) jobAttrs.push({ tag: TAG.ENUM, name: 'print-quality', value: qVal });
  }
  if (j.orientation) {
    var oMap = { portrait: 3, landscape: 4, 'reverse-landscape': 5, 'reverse-portrait': 6 };
    var oVal = typeof j.orientation === 'number' ? j.orientation : oMap[j.orientation];
    if (oVal) jobAttrs.push({ tag: TAG.ENUM, name: 'orientation-requested', value: oVal });
  }
  return request(netClient, opts, OP.PRINT_JOB, opAttrs, jobAttrs, documentBytes).then(function (resp) {
    if (!resp.ok) {
      var msg = resp.operationAttributes['status-message'] || resp.statusName;
      throw new Error('IPP Print-Job failed: ' + msg);
    }
    var firstJob = resp.jobs[0] || {};
    return {
      jobId: firstJob['job-id'] || null,
      jobUri: firstJob['job-uri'] || '',
      jobState: JOB_STATES[firstJob['job-state']] || 'pending',
      status: resp.statusName,
    };
  });
}

function jobAction(netClient, opts, action, jobId, user) {
  var opMap = {
    cancel: OP.CANCEL_JOB,
    hold: OP.HOLD_JOB,
    release: OP.RELEASE_JOB,
    restart: OP.RESTART_JOB,
  };
  var op = opMap[action];
  if (!op) return Promise.reject(new Error('Unsupported IPP job action: ' + action));
  var uri = buildPrinterUri(opts.host, opts.port || 631, opts.path, opts.tls);
  return request(netClient, opts, op, [
    { tag: TAG.URI, name: 'printer-uri', value: uri },
    { tag: TAG.INTEGER, name: 'job-id', value: Number(jobId) | 0 },
    { tag: TAG.NAME_WITHOUT_LANGUAGE, name: 'requesting-user-name', value: user || 'openiothub' },
  ]).then(function (resp) {
    if (!resp.ok) {
      throw new Error('IPP ' + action + ' job failed: ' + (resp.operationAttributes['status-message'] || resp.statusName));
    }
    return { action: action, jobId: Number(jobId), status: resp.statusName };
  });
}

function printerAction(netClient, opts, action, user) {
  var opMap = {
    pause: OP.PAUSE_PRINTER,
    resume: OP.RESUME_PRINTER,
    purge: OP.PURGE_JOBS,
    identify: OP.IDENTIFY_PRINTER,
  };
  var op = opMap[action];
  if (!op) return Promise.reject(new Error('Unsupported IPP printer action: ' + action));
  var uri = buildPrinterUri(opts.host, opts.port || 631, opts.path, opts.tls);
  var opAttrs = [
    { tag: TAG.URI, name: 'printer-uri', value: uri },
    { tag: TAG.NAME_WITHOUT_LANGUAGE, name: 'requesting-user-name', value: user || 'openiothub' },
  ];
  if (action === 'identify') {
    opAttrs.push({ tag: TAG.KEYWORD, name: 'identify-actions', value: ['flash', 'sound', 'display'] });
    opAttrs.push({ tag: TAG.TEXT_WITHOUT_LANGUAGE, name: 'message', value: 'OpenIoTHub Identify' });
  }
  return request(netClient, opts, op, opAttrs).then(function (resp) {
    if (!resp.ok) {
      throw new Error('IPP ' + action + ' printer failed: ' + (resp.operationAttributes['status-message'] || resp.statusName));
    }
    return { action: action, status: resp.statusName };
  });
}

module.exports = {
  OP: OP,
  TAG: TAG,
  PRINTER_STATES: PRINTER_STATES,
  JOB_STATES: JOB_STATES,
  STATUS_NAMES: STATUS_NAMES,
  encodeRequest: encodeRequest,
  decodeResponse: decodeResponse,
  buildPrinterUri: buildPrinterUri,
  normalizePath: normalizePath,
  getPrinterAttributes: getPrinterAttributes,
  probePrinter: probePrinter,
  cupsGetPrinters: cupsGetPrinters,
  getJobs: getJobs,
  printJob: printJob,
  jobAction: jobAction,
  printerAction: printerAction,
};
