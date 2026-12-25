// Pure-JS S3 / MinIO compatible object storage client over libs/net HTTP(S).
// Implements AWS Signature Version 4 (AWS4-HMAC-SHA256) with path-style URLs
// for MinIO, Garage, SeaweedFS, Ceph RGW, TrueNAS, Synology, and other open S3 servers.

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var cryptoHash = require('./libs/crypto/hash.js');
var streamUtil = require('./stream.js');

function hex(u8) {
  return bytes.toHex(u8);
}

function uriEncode(str, keepSlash) {
  var encoded = encodeURIComponent(String(str || ''))
    .replace(/[!'()*]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });
  return keepSlash ? encoded.replace(/%2F/g, '/') : encoded;
}

function decodeXml(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tagValue(xml, name) {
  var re = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + name + '>', 'i');
  var m = re.exec(xml);
  return m ? decodeXml(m[1]) : '';
}

function formatAmzDate(date) {
  var d = date || new Date();
  function pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }
  var dateStamp =
    '' + d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate());
  var amzDate =
    dateStamp + 'T' + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + 'Z';
  return { dateStamp: dateStamp, amzDate: amzDate };
}

function signV4(opts) {
  var method = opts.method.toUpperCase();
  var canonicalUri = opts.canonicalUri || '/';
  var query = opts.query || {};
  var host = opts.hostHeader;
  var region = opts.region || 'us-east-1';
  var service = 's3';
  var payload = opts.body ? bytes.of(opts.body) : new Uint8Array(0);
  var payloadHash = hex(cryptoHash.sha256(payload));
  var dates = formatAmzDate(opts.now);

  // Build sorted canonical query string
  var qKeys = Object.keys(query).sort();
  var qPairs = [];
  for (var i = 0; i < qKeys.length; i++) {
    var k = qKeys[i];
    if (query[k] === undefined || query[k] === null) continue;
    qPairs.push(uriEncode(k, false) + '=' + uriEncode(String(query[k]), false));
  }
  var canonicalQuery = qPairs.join('&');

  var hdrMap = {
    host: host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': dates.amzDate,
  };
  if (opts.extraHeaders) {
    var eKeys = Object.keys(opts.extraHeaders);
    for (var j = 0; j < eKeys.length; j++) {
      hdrMap[eKeys[j].toLowerCase()] = String(opts.extraHeaders[eKeys[j]]).trim();
    }
  }
  var signedKeys = Object.keys(hdrMap).sort();
  var canonicalHeaders = '';
  for (var h = 0; h < signedKeys.length; h++) {
    canonicalHeaders += signedKeys[h] + ':' + hdrMap[signedKeys[h]] + '\n';
  }
  var signedHeaders = signedKeys.join(';');

  var canonicalReq =
    method + '\n' +
    canonicalUri + '\n' +
    canonicalQuery + '\n' +
    canonicalHeaders + '\n' +
    signedHeaders + '\n' +
    payloadHash;

  var credentialScope = dates.dateStamp + '/' + region + '/' + service + '/aws4_request';
  var stringToSign =
    'AWS4-HMAC-SHA256\n' +
    dates.amzDate + '\n' +
    credentialScope + '\n' +
    hex(cryptoHash.sha256(bytes.fromText(canonicalReq)));

  var kDate = cryptoHash.hmac('sha256', bytes.fromText('AWS4' + opts.secretKey), bytes.fromText(dates.dateStamp));
  var kRegion = cryptoHash.hmac('sha256', kDate, bytes.fromText(region));
  var kService = cryptoHash.hmac('sha256', kRegion, bytes.fromText(service));
  var kSigning = cryptoHash.hmac('sha256', kService, bytes.fromText('aws4_request'));
  var signature = hex(cryptoHash.hmac('sha256', kSigning, bytes.fromText(stringToSign)));

  var authHeader =
    'AWS4-HMAC-SHA256 Credential=' + opts.accessKey + '/' + credentialScope +
    ', SignedHeaders=' + signedHeaders +
    ', Signature=' + signature;

  var outHeaders = Object.assign({}, opts.extraHeaders || {});
  outHeaders['x-amz-date'] = dates.amzDate;
  outHeaders['x-amz-content-sha256'] = payloadHash;
  outHeaders['Authorization'] = authHeader;

  return {
    headers: outHeaders,
    path: canonicalQuery ? canonicalUri + '?' + canonicalQuery : canonicalUri,
  };
}

function S3Client(netClient, opts) {
  var o = opts || {};
  this.net = netClient;
  this.host = o.host;
  this.tls = !!o.tls;
  this.port = o.port || (this.tls ? 443 : 9000);
  this.tlsMode = o.tlsVerify ? 'verify' : 'insecure';
  this.accessKey = o.username || o.accessKey || '';
  this.secretKey = o.password || o.secretKey || '';
  this.region = o.region || o.domain || 'us-east-1';
  this.bucket = String(o.bucket || o.share || '').replace(/^\/+|\/+$/g, '');
  this.timeout = o.timeout || 15000;
}

S3Client.prototype._hostHeader = function () {
  var def = this.tls ? 443 : 80;
  var h = String(this.host || '');
  if (h.indexOf(':') >= 0 && h.charAt(0) !== '[') h = '[' + h + ']';
  return this.port === def ? h : h + ':' + this.port;
};

S3Client.prototype._req = function (method, canonicalUri, query, body, extraHeaders) {
  var payload = body !== undefined && body !== null ? (typeof body === 'string' ? bytes.fromText(body) : bytes.of(body)) : undefined;
  var path = canonicalUri;
  var headers = Object.assign({}, extraHeaders || {});

  if (this.accessKey && this.secretKey) {
    var signed = signV4({
      method: method,
      canonicalUri: canonicalUri,
      query: query,
      hostHeader: this._hostHeader(),
      region: this.region,
      accessKey: this.accessKey,
      secretKey: this.secretKey,
      body: payload,
      extraHeaders: headers,
    });
    path = signed.path;
    headers = signed.headers;
  } else if (query) {
    var qs = Object.keys(query)
      .sort()
      .filter(function (k) { return query[k] !== undefined && query[k] !== null; })
      .map(function (k) { return uriEncode(k, false) + '=' + uriEncode(String(query[k]), false); })
      .join('&');
    if (qs) path = canonicalUri + '?' + qs;
  }

  var reqOpts = {
    host: this.host,
    port: this.port,
    method: method,
    path: path,
    headers: headers,
    body: payload,
    timeout: this.timeout,
    maxBytes: 32 * 1024 * 1024,
  };
  if (this.tls) reqOpts.tls = this.tlsMode;

  return this.net.request(reqOpts).then(function (res) {
    if (res.status === 401 || res.status === 403) {
      throw streamUtil.makeError('auth', 'S3 access denied (HTTP ' + res.status + ')');
    }
    if (res.status === 404) {
      throw streamUtil.makeError('not_found', 'S3 object or bucket not found (HTTP 404)');
    }
    if (res.status < 200 || res.status >= 300) {
      var msg = tagValue(res.text(), 'Message') || ('HTTP ' + res.status);
      throw streamUtil.makeError('protocol', 'S3 ' + method + ' failed: ' + msg);
    }
    return res;
  });
};

S3Client.prototype.listBuckets = function () {
  return this._req('GET', '/', null, null, null).then(function (res) {
    var xml = res.text();
    var buckets = [];
    var re = /<Bucket>([\s\S]*?)<\/Bucket>/gi;
    var m;
    while ((m = re.exec(xml)) !== null) {
      var name = tagValue(m[1], 'Name');
      var created = tagValue(m[1], 'CreationDate');
      if (name) {
        buckets.push({ name: name, type: 'bucket', remark: created });
      }
    }
    return buckets;
  });
};

S3Client.prototype._objectUri = function (relPath) {
  if (!this.bucket) throw streamUtil.makeError('bad_request', 'S3 bucket is required');
  var key = streamUtil.normalizePath(relPath || '/').replace(/^\/+/, '');
  return '/' + uriEncode(this.bucket, false) + (key ? '/' + uriEncode(key, true) : '');
};

S3Client.prototype.listDir = function (relPath) {
  if (!this.bucket) {
    return this.listBuckets().then(function (buckets) {
      return buckets.map(function (b) {
        return streamUtil.toEntry({ name: b.name, path: '/' + b.name, isDir: true });
      });
    });
  }
  var dir = streamUtil.normalizePath(relPath || '/');
  var prefix = dir === '/' ? '' : dir.replace(/^\/+/, '') + '/';
  return this._req('GET', '/' + uriEncode(this.bucket, false), {
    'list-type': '2',
    delimiter: '/',
    prefix: prefix,
    'max-keys': '1000',
  }).then(function (res) {
    var xml = res.text();
    var entries = [];
    var seen = {};

    // Folders from CommonPrefixes
    var pRe = /<CommonPrefixes>([\s\S]*?)<\/CommonPrefixes>/gi;
    var pm;
    while ((pm = pRe.exec(xml)) !== null) {
      var pfx = tagValue(pm[1], 'Prefix');
      if (!pfx || pfx === prefix) continue;
      var trimmed = pfx.replace(/\/+$/, '');
      var name = trimmed.slice(prefix.length);
      if (!name || seen['d:' + name]) continue;
      seen['d:' + name] = true;
      entries.push(
        streamUtil.toEntry({
          name: name,
          path: streamUtil.joinPath(dir, name),
          isDir: true,
        })
      );
    }

    // Files from Contents
    var cRe = /<Contents>([\s\S]*?)<\/Contents>/gi;
    var cm;
    while ((cm = cRe.exec(xml)) !== null) {
      var key = tagValue(cm[1], 'Key');
      if (!key || key === prefix || key.charAt(key.length - 1) === '/') continue;
      var fname = key.slice(prefix.length);
      if (!fname || fname.indexOf('/') >= 0) continue;
      var size = parseInt(tagValue(cm[1], 'Size'), 10) || 0;
      var mod = Date.parse(tagValue(cm[1], 'LastModified'));
      entries.push(
        streamUtil.toEntry({
          name: fname,
          path: streamUtil.joinPath(dir, fname),
          isDir: false,
          size: size,
          mtime: isNaN(mod) ? 0 : mod,
        })
      );
    }
    return entries;
  });
};

S3Client.prototype.readFile = function (relPath) {
  return this._req('GET', this._objectUri(relPath)).then(function (res) {
    return res.body;
  });
};

S3Client.prototype.writeFile = function (relPath, data, contentType) {
  var payload = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  return this._req('PUT', this._objectUri(relPath), null, payload, {
    'Content-Type': contentType || streamUtil.mimeOf(relPath),
  }).then(function () {
    return { ok: true, bytes: payload.length };
  });
};

S3Client.prototype.mkdir = function (relPath) {
  var uri = this._objectUri(relPath);
  if (uri.charAt(uri.length - 1) !== '/') uri += '/';
  return this._req('PUT', uri, null, new Uint8Array(0), {
    'Content-Type': 'application/x-directory',
  }).then(function () {
    return { ok: true };
  });
};

S3Client.prototype.rename = function (oldPath, newPath) {
  var self = this;
  var srcUri = this._objectUri(oldPath);
  var dstUri = this._objectUri(newPath);
  return this._req('PUT', dstUri, null, new Uint8Array(0), {
    'x-amz-copy-source': srcUri,
  }).then(function () {
    return self._req('DELETE', srcUri).then(function () {
      return { ok: true };
    });
  });
};

S3Client.prototype.remove = function (relPath, isDir) {
  var self = this;
  if (!isDir) {
    return this._req('DELETE', this._objectUri(relPath)).then(function () {
      return { ok: true };
    });
  }
  return this.listDir(relPath).then(function (children) {
    var chain = Promise.resolve();
    for (var i = 0; i < children.length; i++) {
      (function (child) {
        chain = chain.then(function () {
          return self.remove(child.path, child.isDir);
        });
      })(children[i]);
    }
    return chain.then(function () {
      var uri = self._objectUri(relPath);
      if (uri.charAt(uri.length - 1) !== '/') uri += '/';
      return self._req('DELETE', uri).catch(function () {}).then(function () {
        return { ok: true };
      });
    });
  });
};

S3Client.prototype.close = function () {};

module.exports = {
  S3Client: S3Client,
  signV4: signV4,
};
