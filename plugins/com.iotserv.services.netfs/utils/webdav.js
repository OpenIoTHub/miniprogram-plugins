// Pure-JS WebDAV / WebDAVS (RFC 4918) client over libs/net HTTP(S).
// Supports OPTIONS, PROPFIND (Depth 0/1 + quota), GET, PUT, MKCOL, MOVE, COPY, DELETE,
// with automatic Basic and Digest authentication (RFC 7616/7617).

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var streamUtil = require('./stream.js');

var PROPFIND_LIST_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:">' +
  '<d:prop>' +
  '<d:displayname/>' +
  '<d:resourcetype/>' +
  '<d:getcontentlength/>' +
  '<d:getlastmodified/>' +
  '<d:getcontenttype/>' +
  '<d:getetag/>' +
  '</d:prop>' +
  '</d:propfind>';

var PROPFIND_QUOTA_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:">' +
  '<d:prop>' +
  '<d:quota-available-bytes/>' +
  '<d:quota-used-bytes/>' +
  '<d:resourcetype/>' +
  '</d:prop>' +
  '</d:propfind>';

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (_, n) {
      return String.fromCharCode(parseInt(n, 10));
    })
    .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) {
      return String.fromCharCode(parseInt(h, 16));
    })
    .replace(/&amp;/g, '&');
}

function encodeDavPath(basePath, relPath) {
  var base = streamUtil.normalizePath(basePath || '/');
  var rel = streamUtil.normalizePath(relPath || '/');
  var full = base === '/' ? rel : rel === '/' ? base : streamUtil.normalizePath(base + rel);
  var parts = full.split('/');
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    out.push(encodeURIComponent(parts[i]));
  }
  return '/' + out.join('/');
}

function decodeHrefPath(href) {
  var raw = String(href || '').trim();
  // Strip scheme + host if server returned absolute URL
  var schemeIdx = raw.indexOf('://');
  if (schemeIdx > 0) {
    var slashIdx = raw.indexOf('/', schemeIdx + 3);
    raw = slashIdx >= 0 ? raw.slice(slashIdx) : '/';
  }
  var qIdx = raw.indexOf('?');
  if (qIdx >= 0) raw = raw.slice(0, qIdx);
  var parts = raw.split('/');
  var decoded = [];
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    try {
      decoded.push(decodeURIComponent(parts[i]));
    } catch (_) {
      decoded.push(parts[i]);
    }
  }
  return '/' + decoded.join('/');
}

function extractTag(xml, localName) {
  var re = new RegExp(
    '<(?:[A-Za-z0-9_-]+:)?' + localName + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?' + localName + '>',
    'i'
  );
  var m = re.exec(xml);
  return m ? m[1] : null;
}

function hasEmptyOrOpenTag(xml, localName) {
  var re = new RegExp('<(?:[A-Za-z0-9_-]+:)?' + localName + '(?:\\s[^>]*)?(?:\\/>|>)', 'i');
  return re.test(xml);
}

function parseMultistatus(xmlText, basePath, requestedRelPath) {
  var text = String(xmlText || '');
  var respRe = /<(?:[A-Za-z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi;
  var baseNorm = streamUtil.normalizePath(basePath || '/');
  var reqFull =
    baseNorm === '/'
      ? streamUtil.normalizePath(requestedRelPath || '/')
      : streamUtil.normalizePath(baseNorm + (requestedRelPath === '/' ? '' : streamUtil.normalizePath(requestedRelPath)));

  var items = [];
  var m;
  while ((m = respRe.exec(text)) !== null) {
    var block = m[1];
    var hrefRaw = extractTag(block, 'href');
    if (hrefRaw === null) continue;
    var decodedFull = decodeHrefPath(decodeXmlEntities(hrefRaw));

    // Skip the directory itself
    if (decodedFull === reqFull) continue;

    // Strip basePath prefix to get relative logical path
    var relPath = decodedFull;
    if (baseNorm !== '/' && (decodedFull === baseNorm || decodedFull.indexOf(baseNorm + '/') === 0)) {
      relPath = decodedFull.slice(baseNorm.length) || '/';
    }

    // Choose the 200 OK propstat if multiple propstats are present
    var propBlock = block;
    var psRe = /<(?:[A-Za-z0-9_-]+:)?propstat(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?propstat>/gi;
    var pm;
    while ((pm = psRe.exec(block)) !== null) {
      var st = extractTag(pm[1], 'status') || '';
      if (st.indexOf(' 200 ') >= 0 || st.indexOf('200 OK') >= 0) {
        propBlock = pm[1];
        break;
      }
    }

    var resType = extractTag(propBlock, 'resourcetype') || '';
    var isDir = hasEmptyOrOpenTag(resType, 'collection') || /\/\s*$/.test(hrefRaw.trim());
    var displayName = extractTag(propBlock, 'displayname');
    var name = streamUtil.basename(relPath) || (displayName ? decodeXmlEntities(displayName.trim()) : '');
    if (!name) continue;

    var lenStr = extractTag(propBlock, 'getcontentlength');
    var size = lenStr !== null ? parseInt(lenStr.trim(), 10) : 0;
    if (isNaN(size) || size < 0) size = 0;

    var modStr = extractTag(propBlock, 'getlastmodified');
    var mtime = 0;
    if (modStr) {
      var parsed = Date.parse(decodeXmlEntities(modStr.trim()));
      if (!isNaN(parsed)) mtime = parsed;
    }

    var ct = extractTag(propBlock, 'getcontenttype');
    items.push(
      streamUtil.toEntry({
        name: name,
        path: relPath,
        isDir: isDir,
        size: isDir ? 0 : size,
        mtime: mtime,
        contentType: ct ? decodeXmlEntities(ct.trim()) : undefined,
      })
    );
  }
  return items;
}

function parseQuota(xmlText) {
  var availStr = extractTag(xmlText, 'quota-available-bytes');
  var usedStr = extractTag(xmlText, 'quota-used-bytes');
  var avail = availStr !== null ? parseInt(availStr.trim(), 10) : NaN;
  var used = usedStr !== null ? parseInt(usedStr.trim(), 10) : NaN;
  if (isNaN(avail) && isNaN(used)) return null;
  var free = isNaN(avail) ? 0 : Math.max(0, avail);
  var usedVal = isNaN(used) ? 0 : Math.max(0, used);
  return {
    total: free + usedVal,
    used: usedVal,
    free: free,
  };
}

function WebDavClient(netClient, opts) {
  var o = opts || {};
  this.net = netClient;
  this.host = o.host;
  this.tls = !!o.tls;
  this.port = o.port || (this.tls ? 443 : 80);
  this.basePath = streamUtil.normalizePath(o.basePath || o.path || '/');
  this.timeout = o.timeout || 15000;
  this.tlsMode = o.tlsVerify ? 'verify' : 'insecure';
  this.auth =
    o.username || o.password
      ? { username: String(o.username || ''), password: String(o.password || '') }
      : undefined;
  this.serverInfo = '';
  this.davClasses = '';
}

WebDavClient.prototype._req = function (method, relPath, extra) {
  var e = extra || {};
  var path = encodeDavPath(this.basePath, relPath);
  if (e.trailingSlash && path !== '/') path += '/';
  var opts = {
    host: this.host,
    port: this.port,
    method: method,
    path: path,
    headers: e.headers || {},
    body: e.body,
    timeout: e.timeout || this.timeout,
    maxBytes: e.maxBytes || 32 * 1024 * 1024,
  };
  if (this.tls) opts.tls = this.tlsMode;
  if (this.auth) opts.auth = this.auth;
  return this.net.request(opts).then(function (res) {
    if (res.status === 401 || res.status === 403) {
      throw streamUtil.makeError('auth', 'WebDAV authentication failed (HTTP ' + res.status + ')');
    }
    if (res.status === 404) {
      throw streamUtil.makeError('not_found', 'Path not found (HTTP 404)');
    }
    return res;
  });
};

WebDavClient.prototype.probe = function () {
  var self = this;
  return this._req('OPTIONS', '/', { timeout: 6000 })
    .then(function (res) {
      var dav = res.headers['dav'] || '';
      var allow = res.headers['allow'] || '';
      var server = res.headers['server'] || '';
      self.davClasses = dav;
      self.serverInfo = server || (dav ? 'WebDAV ' + dav : 'WebDAV');
      if (dav || /PROPFIND/i.test(allow)) {
        return { ok: true, dav: dav, allow: allow, server: server };
      }
      // Fallback: try PROPFIND Depth 0
      return self._req('PROPFIND', '/', {
        headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
        body: PROPFIND_QUOTA_BODY,
        timeout: 6000,
      }).then(function (r2) {
        if (r2.status === 207 || r2.status === 200) {
          return { ok: true, dav: r2.headers['dav'] || '1', allow: allow, server: r2.headers['server'] || server };
        }
        throw streamUtil.makeError('protocol', 'Server does not support WebDAV (HTTP ' + r2.status + ')');
      });
    });
};

WebDavClient.prototype.listDir = function (relPath) {
  var self = this;
  var p = streamUtil.normalizePath(relPath || '/');
  return this._req('PROPFIND', p, {
    trailingSlash: true,
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: PROPFIND_LIST_BODY,
  }).then(function (res) {
    if (res.status !== 207 && res.status !== 200) {
      throw streamUtil.makeError('protocol', 'WebDAV PROPFIND failed (HTTP ' + res.status + ')');
    }
    return parseMultistatus(res.text(), self.basePath, p);
  });
};

WebDavClient.prototype.statFs = function (relPath) {
  return this._req('PROPFIND', relPath || '/', {
    trailingSlash: true,
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: PROPFIND_QUOTA_BODY,
  })
    .then(function (res) {
      if (res.status !== 207 && res.status !== 200) return null;
      return parseQuota(res.text());
    })
    .catch(function () {
      return null;
    });
};

WebDavClient.prototype.readFile = function (relPath, opts) {
  var self = this;
  var o = opts || {};
  var headers = {};
  if (o.maxBytes && o.maxBytes > 0) {
    headers.Range = 'bytes=0-' + (o.maxBytes - 1);
  }
  return this._req('GET', relPath, { headers: headers, maxBytes: o.maxBytes || 32 * 1024 * 1024 }).then(function (res) {
    if (res.status === 416 && headers.Range) {
      var cr = res.headers && res.headers['content-range'];
      if (cr && /\/0\s*$/.test(cr)) return new Uint8Array(0);
      return self._req('GET', relPath, { maxBytes: o.maxBytes || 32 * 1024 * 1024 }).then(function (r2) {
        if (r2.status !== 200) throw streamUtil.makeError('protocol', 'WebDAV GET failed (HTTP ' + r2.status + ')');
        return r2.body;
      });
    }
    if (res.status !== 200 && res.status !== 206) {
      throw streamUtil.makeError('protocol', 'WebDAV GET failed (HTTP ' + res.status + ')');
    }
    return res.body;
  });
};

WebDavClient.prototype.writeFile = function (relPath, data, contentType) {
  var payload = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  var ct = contentType || streamUtil.mimeOf(relPath);
  return this._req('PUT', relPath, {
    headers: { 'Content-Type': ct },
    body: payload,
  }).then(function (res) {
    if (res.status < 200 || res.status >= 300) {
      throw streamUtil.makeError('protocol', 'WebDAV PUT failed (HTTP ' + res.status + ')');
    }
    return { ok: true, bytes: payload.length };
  });
};

WebDavClient.prototype.mkdir = function (relPath) {
  return this._req('MKCOL', relPath, { trailingSlash: true }).then(function (res) {
    if (res.status < 200 || res.status >= 300) {
      throw streamUtil.makeError('protocol', 'WebDAV MKCOL failed (HTTP ' + res.status + ')');
    }
    return { ok: true };
  });
};

function formatHostHeader(host, port, defaultPort) {
  var h = String(host || '');
  if (h.indexOf(':') >= 0 && h.charAt(0) !== '[') h = '[' + h + ']';
  return port === defaultPort ? h : h + ':' + port;
}

WebDavClient.prototype.rename = function (oldPath, newPath) {
  var scheme = this.tls ? 'https' : 'http';
  var defaultPort = this.tls ? 443 : 80;
  var hostPart = formatHostHeader(this.host, this.port, defaultPort);
  var destUrl = scheme + '://' + hostPart + encodeDavPath(this.basePath, newPath);
  return this._req('MOVE', oldPath, {
    headers: {
      Destination: destUrl,
      Overwrite: 'T',
    },
  }).then(function (res) {
    if (res.status < 200 || res.status >= 300) {
      throw streamUtil.makeError('protocol', 'WebDAV MOVE failed (HTTP ' + res.status + ')');
    }
    return { ok: true };
  });
};

WebDavClient.prototype.copy = function (srcPath, dstPath) {
  var scheme = this.tls ? 'https' : 'http';
  var defaultPort = this.tls ? 443 : 80;
  var hostPart = formatHostHeader(this.host, this.port, defaultPort);
  var destUrl = scheme + '://' + hostPart + encodeDavPath(this.basePath, dstPath);
  return this._req('COPY', srcPath, {
    headers: {
      Destination: destUrl,
      Overwrite: 'T',
    },
  }).then(function (res) {
    if (res.status < 200 || res.status >= 300) {
      throw streamUtil.makeError('protocol', 'WebDAV COPY failed (HTTP ' + res.status + ')');
    }
    return { ok: true };
  });
};

WebDavClient.prototype.remove = function (relPath) {
  return this._req('DELETE', relPath).then(function (res) {
    if (res.status < 200 || res.status >= 300) {
      throw streamUtil.makeError('protocol', 'WebDAV DELETE failed (HTTP ' + res.status + ')');
    }
    return { ok: true };
  });
};

WebDavClient.prototype.close = function () {};

module.exports = {
  WebDavClient: WebDavClient,
  parseMultistatus: parseMultistatus,
  parseQuota: parseQuota,
  encodeDavPath: encodeDavPath,
};
