// Buffered async TCP stream reader and shared file/path helpers for NetFS.

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var IMAGE_EXTS = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

var TEXT_EXTS = {
  txt: true, log: true, md: true, markdown: true, json: true, csv: true, tsv: true,
  ini: true, cfg: true, conf: true, env: true, yaml: true, yml: true, toml: true,
  xml: true, html: true, htm: true, css: true, scss: true, less: true,
  js: true, mjs: true, cjs: true, ts: true, tsx: true, jsx: true, vue: true,
  py: true, rb: true, go: true, rs: true, c: true, h: true, cc: true, cpp: true,
  hpp: true, java: true, kt: true, swift: true, sh: true, bash: true, zsh: true,
  sql: true, dockerfile: true, makefile: true, properties: true, gradle: true,
  php: true, lua: true, dart: true, wxss: true, wxml: true, service: true,
};

var ARCHIVE_EXTS = {
  zip: true, tar: true, gz: true, tgz: true, bz2: true, xz: true, rar: true,
  '7z': true, deb: true, rpm: true, iso: true, dmg: true,
};

var AUDIO_EXTS = {
  mp3: true, wav: true, flac: true, ogg: true, m4a: true, aac: true, opus: true, wma: true,
};

var VIDEO_EXTS = {
  mp4: true, mkv: true, mov: true, webm: true, avi: true, wmv: true, flv: true, m4v: true, ts: true,
};

function extOf(name) {
  var s = String(name || '');
  var lower = s.toLowerCase();
  if (
    lower === 'dockerfile' ||
    lower === 'makefile' ||
    lower === 'readme' ||
    lower === 'license' ||
    lower === '.env' ||
    lower === '.gitignore'
  ) {
    return 'txt';
  }
  var i = s.lastIndexOf('.');
  if (i <= 0 || i === s.length - 1) return '';
  return s.slice(i + 1).toLowerCase();
}

function fileKind(name, isDir, isSymlink) {
  if (isDir) return 'dir';
  if (isSymlink) return 'link';
  var ext = extOf(name);
  if (IMAGE_EXTS[ext]) return 'image';
  if (TEXT_EXTS[ext]) return 'text';
  if (ext === 'pdf') return 'pdf';
  if (AUDIO_EXTS[ext]) return 'audio';
  if (VIDEO_EXTS[ext]) return 'video';
  if (ARCHIVE_EXTS[ext]) return 'archive';
  return 'file';
}

function mimeOf(name) {
  var ext = extOf(name);
  if (IMAGE_EXTS[ext]) return IMAGE_EXTS[ext];
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'json') return 'application/json';
  if (ext === 'xml') return 'application/xml';
  if (ext === 'html' || ext === 'htm') return 'text/html; charset=utf-8';
  if (ext === 'css') return 'text/css; charset=utf-8';
  if (ext === 'js' || ext === 'mjs') return 'text/javascript; charset=utf-8';
  if (TEXT_EXTS[ext]) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function normalizePath(path) {
  var raw = String(path || '/').replace(/\\/g, '/');
  var parts = raw.split('/');
  var stack = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p || p === '.') continue;
    if (p === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(p);
    }
  }
  return '/' + stack.join('/');
}

function joinPath(base, name) {
  var b = normalizePath(base);
  var n = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!n) return b;
  return normalizePath(b === '/' ? '/' + n : b + '/' + n);
}

function dirname(path) {
  var p = normalizePath(path);
  if (p === '/') return '/';
  var idx = p.lastIndexOf('/');
  return idx <= 0 ? '/' : p.slice(0, idx);
}

function basename(path) {
  var p = normalizePath(path);
  if (p === '/') return '';
  var idx = p.lastIndexOf('/');
  return p.slice(idx + 1);
}

function formatBytes(n) {
  if (n === null || n === undefined || isNaN(n) || n < 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n < 1024 * 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  return (n / (1024 * 1024 * 1024 * 1024)).toFixed(2) + ' TB';
}

function toEntry(raw) {
  var name = String(raw.name || '');
  var isDir = !!raw.isDir;
  var isSymlink = !!raw.isSymlink;
  var path = normalizePath(raw.path || ('/' + name));
  var kind = fileKind(name, isDir, isSymlink);
  return {
    name: name,
    path: path,
    isDir: isDir,
    isSymlink: isSymlink,
    size: typeof raw.size === 'number' && !isNaN(raw.size) ? raw.size : 0,
    mtime: typeof raw.mtime === 'number' && !isNaN(raw.mtime) ? raw.mtime : 0,
    mode: typeof raw.mode === 'number' ? raw.mode : 0,
    kind: kind,
    contentType: raw.contentType || (isDir ? '' : mimeOf(name)),
  };
}

function sortEntries(entries, sortBy) {
  var mode = sortBy || 'name';
  return entries.slice().sort(function (a, b) {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (mode === 'size') {
      if (b.size !== a.size) return b.size - a.size;
    } else if (mode === 'mtime') {
      if (b.mtime !== a.mtime) return b.mtime - a.mtime;
    }
    return a.name.localeCompare(b.name);
  });
}

function makeError(code, message) {
  var err = new Error(message || code);
  err.code = code;
  return err;
}

/**
 * Buffered async reader wrapping a libs/net Connection.
 */
function TcpStream(conn) {
  this.conn = conn;
  this.buf = new Uint8Array(0);
  this.closed = false;
  this.error = null;
  this.waiters = [];

  var self = this;
  conn.on('data', function (chunk) {
    var data = bytes.of(chunk);
    if (data.length === 0) return;
    self.buf = self.buf.length === 0 ? data.slice() : bytes.concat(self.buf, data);
    self._notify();
  });
  conn.on('close', function (info) {
    if (info && info.error) {
      self.error = info.error instanceof Error ? info.error : new Error(String((info.error && info.error.message) || info.error));
    }
    self.closed = true;
    self._notify();
  });
}

TcpStream.connect = function (netClient, host, port, opts) {
  var o = opts || {};
  var connectOpts = { timeout: o.timeout || 10000 };
  if (o.tls) connectOpts.tls = o.tls === true ? 'insecure' : o.tls;
  var conn = netClient.tcp(host, port, connectOpts);
  var stream = new TcpStream(conn);
  return conn.opened().then(function () {
    return stream;
  });
};

TcpStream.prototype._notify = function () {
  var list = this.waiters;
  this.waiters = [];
  for (var i = 0; i < list.length; i++) list[i]();
};

TcpStream.prototype._waitMore = function (timeoutMs) {
  var self = this;
  if (this.closed) return Promise.resolve();
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = null;
    function finish(err) {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    }
    if (timeoutMs > 0) {
      timer = setTimeout(function () {
        var idx = self.waiters.indexOf(onData);
        if (idx >= 0) self.waiters.splice(idx, 1);
        finish(makeError('timeout', 'Timed out waiting for remote server response'));
      }, timeoutMs);
    }
    function onData() {
      finish();
    }
    self.waiters.push(onData);
  });
};

TcpStream.prototype.write = function (data) {
  this.conn.write(bytes.of(data));
};

TcpStream.prototype.readExact = function (n, timeoutMs) {
  var self = this;
  var deadline = timeoutMs ? Date.now() + timeoutMs : 0;
  function step() {
    if (self.buf.length >= n) {
      var out = self.buf.slice(0, n);
      self.buf = self.buf.subarray(n);
      return Promise.resolve(out);
    }
    if (self.error) return Promise.reject(self.error);
    if (self.closed) {
      return Promise.reject(makeError('eof', 'Connection closed before receiving ' + n + ' bytes'));
    }
    var rem = deadline ? deadline - Date.now() : 15000;
    if (deadline && rem <= 0) {
      return Promise.reject(makeError('timeout', 'Timed out reading ' + n + ' bytes'));
    }
    return self._waitMore(rem).then(step);
  }
  return step();
};

TcpStream.prototype.readLine = function (timeoutMs) {
  var self = this;
  var deadline = timeoutMs ? Date.now() + timeoutMs : 0;
  function step() {
    for (var i = 0; i < self.buf.length; i++) {
      if (self.buf[i] === 10) {
        var end = i > 0 && self.buf[i - 1] === 13 ? i - 1 : i;
        var line = bytes.decodeText(self.buf.subarray(0, end));
        self.buf = self.buf.subarray(i + 1);
        return Promise.resolve(line);
      }
    }
    if (self.error) return Promise.reject(self.error);
    if (self.closed) {
      if (self.buf.length > 0) {
        var rest = bytes.decodeText(self.buf);
        self.buf = new Uint8Array(0);
        return Promise.resolve(rest);
      }
      return Promise.reject(makeError('eof', 'Connection closed'));
    }
    var rem = deadline ? deadline - Date.now() : 15000;
    if (deadline && rem <= 0) {
      return Promise.reject(makeError('timeout', 'Timed out reading line'));
    }
    return self._waitMore(rem).then(step);
  }
  return step();
};

TcpStream.prototype.readAll = function (maxBytes, timeoutMs) {
  var self = this;
  var limit = maxBytes || 32 * 1024 * 1024;
  var deadline = timeoutMs ? Date.now() + timeoutMs : 0;
  function step() {
    if (self.buf.length > limit) {
      var cut = self.buf.slice(0, limit);
      self.buf = new Uint8Array(0);
      return Promise.resolve(cut);
    }
    if (self.error) return Promise.reject(self.error);
    if (self.closed) {
      var out = self.buf.slice();
      self.buf = new Uint8Array(0);
      return Promise.resolve(out);
    }
    var rem = deadline ? deadline - Date.now() : 20000;
    if (deadline && rem <= 0) {
      return Promise.reject(makeError('timeout', 'Timed out reading data stream'));
    }
    return self._waitMore(rem).then(step);
  }
  return step();
};

TcpStream.prototype.close = function () {
  this.closed = true;
  try {
    this.conn.close();
  } catch (_) {}
  this._notify();
};

module.exports = {
  IMAGE_EXTS: IMAGE_EXTS,
  TEXT_EXTS: TEXT_EXTS,
  extOf: extOf,
  fileKind: fileKind,
  mimeOf: mimeOf,
  normalizePath: normalizePath,
  joinPath: joinPath,
  dirname: dirname,
  basename: basename,
  formatBytes: formatBytes,
  toEntry: toEntry,
  sortEntries: sortEntries,
  makeError: makeError,
  TcpStream: TcpStream,
};
