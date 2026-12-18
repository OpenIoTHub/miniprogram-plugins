'use strict';

const wire = require('./wire.js');

const FXP_INIT = 1;
const FXP_VERSION = 2;
const FXP_OPEN = 3;
const FXP_CLOSE = 4;
const FXP_READ = 5;
const FXP_WRITE = 6;
const FXP_LSTAT = 7;
const FXP_SETSTAT = 9;
const FXP_OPENDIR = 11;
const FXP_READDIR = 12;
const FXP_REMOVE = 13;
const FXP_MKDIR = 14;
const FXP_RMDIR = 15;
const FXP_REALPATH = 16;
const FXP_STAT = 17;
const FXP_RENAME = 18;
const FXP_READLINK = 19;
const FXP_STATUS = 101;
const FXP_HANDLE = 102;
const FXP_DATA = 103;
const FXP_NAME = 104;
const FXP_ATTRS = 105;
const FXP_EXTENDED = 200;

const FXF_READ = 0x00000001;
const FXF_WRITE = 0x00000002;
const FXF_CREAT = 0x00000008;
const FXF_TRUNC = 0x00000010;

const ATTR_SIZE = 0x00000001;
const ATTR_UIDGID = 0x00000002;
const ATTR_PERMISSIONS = 0x00000004;
const ATTR_ACMODTIME = 0x00000008;
const ATTR_EXTENDED = 0x80000000;

const FX_OK = 0;
const FX_EOF = 1;
const FX_NO_SUCH_FILE = 2;
const FX_PERMISSION_DENIED = 3;
const FX_FAILURE = 4;
const FX_BAD_MESSAGE = 5;
const FX_NO_CONNECTION = 6;
const FX_CONNECTION_LOST = 7;
const FX_OP_UNSUPPORTED = 8;

const STATUS_NAMES = {
  0: 'OK',
  1: 'End of file',
  2: 'No such file or directory',
  3: 'Permission denied',
  4: 'Operation failed',
  5: 'Bad message',
  6: 'No connection',
  7: 'Connection lost',
  8: 'Operation unsupported',
};

const READ_CHUNK = 32768;
const WRITE_CHUNK = 32768;
const MAX_PACKET_SIZE = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30000;

const S_IFMT = 0xf000;
const S_IFDIR = 0x4000;
const S_IFREG = 0x8000;
const S_IFLNK = 0xa000;

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const IMAGE_EXTS = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};

const TEXT_EXTS = {
  txt: true, log: true, md: true, json: true, csv: true, ini: true, cfg: true,
  conf: true, env: true, yaml: true, yml: true, toml: true, xml: true,
  html: true, htm: true, css: true, scss: true, js: true, mjs: true, cjs: true,
  ts: true, tsx: true, jsx: true, vue: true, py: true, rb: true, go: true,
  rs: true, c: true, h: true, cc: true, cpp: true, hpp: true, java: true,
  kt: true, swift: true, sh: true, bash: true, zsh: true, fish: true,
  sql: true, dockerfile: true, makefile: true, service: true, properties: true,
  gradle: true, php: true, lua: true, dart: true, wxss: true, wxml: true,
};

const ARCHIVE_EXTS = {
  zip: true, tar: true, gz: true, tgz: true, bz2: true, xz: true, rar: true, '7z': true, deb: true, rpm: true,
};

const AUDIO_EXTS = { mp3: true, wav: true, flac: true, ogg: true, m4a: true, aac: true };
const VIDEO_EXTS = { mp4: true, mkv: true, mov: true, webm: true, avi: true };

function extOf(name) {
  const s = String(name || '');
  const lower = s.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile' || lower === '.bashrc' || lower === '.zshrc' || lower === '.profile' || lower === '.env') {
    return 'txt';
  }
  const i = s.lastIndexOf('.');
  if (i <= 0 || i === s.length - 1) return '';
  return s.slice(i + 1).toLowerCase();
}

function fileKind(entry) {
  if (entry && entry.isDir) return 'dir';
  if (entry && entry.isSymlink) return 'link';
  const ext = extOf(entry && entry.name);
  if (IMAGE_EXTS[ext]) return 'image';
  if (TEXT_EXTS[ext]) return 'text';
  if (AUDIO_EXTS[ext]) return 'audio';
  if (VIDEO_EXTS[ext]) return 'video';
  if (ARCHIVE_EXTS[ext]) return 'archive';
  return 'file';
}

function joinPath(dir, name) {
  const cleanDir = String(dir || '/').replace(/\/+$/, '');
  const cleanName = String(name || '').replace(/^\/+/, '');
  if (!cleanName) return cleanDir || '/';
  return (cleanDir || '') + '/' + cleanName;
}

function parentPath(path) {
  const clean = String(path || '/').replace(/\/+$/, '');
  if (!clean || clean === '/') return '/';
  const idx = clean.lastIndexOf('/');
  return idx <= 0 ? '/' : clean.slice(0, idx);
}

function breadcrumbs(path) {
  const clean = String(path || '/').replace(/\/+$/, '');
  const parts = clean ? clean.split('/').filter(Boolean) : [];
  const out = [{ label: '/', path: '/' }];
  let acc = '';
  for (let i = 0; i < parts.length; i++) {
    acc += '/' + parts[i];
    out.push({ label: parts[i], path: acc });
  }
  return out;
}

function isValidSegment(name) {
  const s = String(name || '').trim();
  if (!s || s === '.' || s === '..') return false;
  if (s.indexOf('/') >= 0 || s.indexOf('\0') >= 0) return false;
  return true;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return Math.round(n) + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatDate(sec) {
  const n = Number(sec);
  if (!isFinite(n) || n <= 0) return '';
  const d = new Date(n * 1000);
  const pad = function (v) { return v < 10 ? '0' + v : String(v); };
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

function formatPerm(mode) {
  if (mode == null) return '';
  const m = Number(mode) & 0xfff;
  const bits = ['r', 'w', 'x'];
  let out = '';
  for (let shift = 6; shift >= 0; shift -= 3) {
    const tri = (m >> shift) & 7;
    out += (tri & 4) ? bits[0] : '-';
    out += (tri & 2) ? bits[1] : '-';
    out += (tri & 1) ? bits[2] : '-';
  }
  return out;
}

function permOctal(mode) {
  if (mode == null) return '';
  const v = (Number(mode) & 0xfff).toString(8);
  return v.length < 3 ? ('000' + v).slice(-3) : v;
}

function parseOctalMode(text) {
  const clean = String(text || '').trim();
  if (!/^[0-7]{3,4}$/.test(clean)) return null;
  return parseInt(clean, 8);
}

function bytesToBase64(bytes) {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += has2 ? B64_CHARS[b2 & 63] : '=';
  }
  return out;
}

function toUint8Array(data) {
  if (!data) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === 'string') return wire.utf8(data);
  return new Uint8Array(0);
}

function imageDataUrl(data, filename) {
  const mime = IMAGE_EXTS[extOf(filename)];
  const bytes = toUint8Array(data);
  if (!mime || !bytes.length) return '';
  return 'data:' + mime + ';base64,' + bytesToBase64(bytes);
}

function readAttrs(reader) {
  const flags = reader.u32();
  const attrs = {
    flags: flags,
    size: 0,
    uid: 0,
    gid: 0,
    permissions: null,
    atime: 0,
    mtime: 0,
    isDir: false,
    isFile: false,
    isSymlink: false,
  };
  if (flags & ATTR_SIZE) attrs.size = reader.u64();
  if (flags & ATTR_UIDGID) {
    attrs.uid = reader.u32();
    attrs.gid = reader.u32();
  }
  if (flags & ATTR_PERMISSIONS) {
    attrs.permissions = reader.u32();
    const ftype = attrs.permissions & S_IFMT;
    attrs.isDir = ftype === S_IFDIR;
    attrs.isSymlink = ftype === S_IFLNK;
    attrs.isFile = ftype === S_IFREG;
  }
  if (flags & ATTR_ACMODTIME) {
    attrs.atime = reader.u32();
    attrs.mtime = reader.u32();
  }
  if (flags & ATTR_EXTENDED) {
    const count = reader.u32();
    for (let i = 0; i < count; i++) {
      reader.string();
      reader.string();
    }
  }
  return attrs;
}

function writeAttrs(writer, attrs) {
  const a = attrs || {};
  let flags = 0;
  if (a.size != null) flags |= ATTR_SIZE;
  if (a.uid != null && a.gid != null) flags |= ATTR_UIDGID;
  if (a.permissions != null) flags |= ATTR_PERMISSIONS;
  if (a.atime != null && a.mtime != null) flags |= ATTR_ACMODTIME;
  writer.u32(flags);
  if (flags & ATTR_SIZE) writer.u64(a.size);
  if (flags & ATTR_UIDGID) {
    writer.u32(a.uid);
    writer.u32(a.gid);
  }
  if (flags & ATTR_PERMISSIONS) writer.u32(a.permissions);
  if (flags & ATTR_ACMODTIME) {
    writer.u32(a.atime);
    writer.u32(a.mtime);
  }
}

function statusError(code, message) {
  const msg = message || STATUS_NAMES[code] || ('SFTP error ' + code);
  const err = new Error(msg);
  err.code = code;
  return err;
}

/**
 * Wraps an already-opened SSH `'sftp'` subsystem channel handle
 * (`{ send, close, onData, onClose }`) as a Promise-based SFTP v3 client.
 */
function createSftp(channel) {
  let buffer = new Uint8Array(0);
  let nextId = 1;
  let closed = false;
  let ready = false;
  let version = 3;
  const extensions = {};
  const inflight = {};
  let initResolve = null;
  let initReject = null;

  function rejectAll(reason) {
    const err = new Error(reason || 'SFTP channel closed');
    if (initReject) {
      const rej = initReject;
      initResolve = null;
      initReject = null;
      rej(err);
    }
    const ids = Object.keys(inflight);
    for (let i = 0; i < ids.length; i++) {
      const entry = inflight[ids[i]];
      delete inflight[ids[i]];
      if (entry) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
    }
  }

  function sendPacket(type, bodyBytes) {
    const body = bodyBytes || new Uint8Array(0);
    const frame = new Uint8Array(5 + body.length);
    frame.set(wire.u32bytes(1 + body.length), 0);
    frame[4] = type;
    if (body.length) frame.set(body, 5);
    channel.send(frame);
  }

  function request(type, writerFn) {
    if (closed) return Promise.reject(new Error('SFTP session is closed'));
    const id = nextId++;
    const w = new wire.Writer();
    w.u32(id);
    if (writerFn) writerFn(w);
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        if (inflight[id]) {
          delete inflight[id];
          reject(new Error('SFTP request timed out'));
        }
      }, REQUEST_TIMEOUT_MS);
      inflight[id] = { resolve: resolve, reject: reject, timer: timer };
      try {
        sendPacket(type, w.bytes());
      } catch (error) {
        clearTimeout(timer);
        delete inflight[id];
        reject(error);
      }
    });
  }

  function handlePacket(type, payload) {
    const reader = new wire.Reader(payload);
    if (type === FXP_VERSION) {
      version = reader.u32();
      while (reader.rest() >= 8) {
        const extName = reader.utf8();
        const extData = wire.latin1(reader.string());
        extensions[extName] = extData;
      }
      ready = true;
      if (initResolve) {
        const res = initResolve;
        initResolve = null;
        initReject = null;
        res({ version: version, extensions: extensions });
      }
      return;
    }

    if (reader.rest() < 4) return;
    const id = reader.u32();
    const pending = inflight[id];
    if (!pending) return;
    delete inflight[id];
    clearTimeout(pending.timer);

    if (type === FXP_STATUS) {
      const code = reader.u32();
      const message = reader.rest() >= 4 ? reader.utf8() : '';
      pending.resolve({ type: FXP_STATUS, code: code, message: message });
    } else if (type === FXP_HANDLE) {
      pending.resolve({ type: FXP_HANDLE, handle: reader.string().slice() });
    } else if (type === FXP_DATA) {
      pending.resolve({ type: FXP_DATA, data: reader.string().slice() });
    } else if (type === FXP_NAME) {
      const count = reader.u32();
      const items = [];
      for (let i = 0; i < count; i++) {
        const filename = reader.utf8();
        const longname = reader.utf8();
        const attrs = readAttrs(reader);
        if (attrs.permissions == null && longname) {
          const ch0 = longname.charAt(0);
          if (ch0 === 'd') attrs.isDir = true;
          else if (ch0 === 'l') attrs.isSymlink = true;
          else attrs.isFile = true;
        }
        items.push({ filename: filename, longname: longname, attrs: attrs });
      }
      pending.resolve({ type: FXP_NAME, items: items });
    } else if (type === FXP_ATTRS) {
      pending.resolve({ type: FXP_ATTRS, attrs: readAttrs(reader) });
    } else {
      pending.reject(new Error('Unexpected SFTP packet type ' + type));
    }
  }

  function pump() {
    while (!closed && buffer.length >= 4) {
      const length = wire.readU32(buffer, 0);
      if (length < 1 || length > MAX_PACKET_SIZE) {
        closed = true;
        rejectAll('Invalid SFTP packet length');
        channel.close();
        return;
      }
      if (buffer.length < 4 + length) return;
      const type = buffer[4];
      const payload = buffer.subarray(5, 4 + length);
      buffer = buffer.subarray(4 + length);
      handlePacket(type, payload);
    }
  }

  channel.onData(function (chunk) {
    if (closed) return;
    buffer = wire.concat([buffer, chunk]);
    try {
      pump();
    } catch (error) {
      closed = true;
      rejectAll(error.message || 'SFTP decode error');
      channel.close();
    }
  });

  channel.onClose(function (reason) {
    if (closed) return;
    closed = true;
    rejectAll(reason || 'SFTP channel closed');
  });

  function init() {
    if (ready) return Promise.resolve({ version: version, extensions: extensions });
    if (closed) return Promise.reject(new Error('SFTP session is closed'));
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        if (initReject) {
          initResolve = null;
          initReject = null;
          reject(new Error('SFTP handshake timed out'));
        }
      }, 15000);
      initResolve = function (info) {
        clearTimeout(timer);
        resolve(info);
      };
      initReject = function (err) {
        clearTimeout(timer);
        reject(err);
      };
      const w = new wire.Writer();
      w.u32(3);
      sendPacket(FXP_INIT, w.bytes());
    });
  }

  function expectOk(res) {
    if (res.type === FXP_STATUS) {
      if (res.code === FX_OK) return;
      throw statusError(res.code, res.message);
    }
    throw new Error('Unexpected SFTP response');
  }

  function closeHandle(handle) {
    if (!handle || closed) return Promise.resolve();
    return request(FXP_CLOSE, function (w) {
      w.string(handle);
    }).catch(function () { /* ignore close error */ });
  }

  function realpath(path) {
    return request(FXP_REALPATH, function (w) {
      w.string(path || '.');
    }).then(function (res) {
      if (res.type === FXP_NAME && res.items.length > 0) {
        return res.items[0].filename;
      }
      if (res.type === FXP_STATUS) throw statusError(res.code, res.message);
      throw new Error('realpath failed');
    });
  }

  function statPath(path, follow) {
    return request(follow ? FXP_STAT : FXP_LSTAT, function (w) {
      w.string(path);
    }).then(function (res) {
      if (res.type === FXP_ATTRS) return res.attrs;
      if (res.type === FXP_STATUS) throw statusError(res.code, res.message);
      throw new Error('stat failed');
    });
  }

  function readlink(path) {
    return request(FXP_READLINK, function (w) {
      w.string(path);
    }).then(function (res) {
      if (res.type === FXP_NAME && res.items.length > 0) return res.items[0].filename;
      if (res.type === FXP_STATUS) throw statusError(res.code, res.message);
      throw new Error('readlink failed');
    });
  }

  function list(dirPath) {
    const target = dirPath || '/';
    return request(FXP_OPENDIR, function (w) {
      w.string(target);
    }).then(function (openRes) {
      if (openRes.type === FXP_STATUS) throw statusError(openRes.code, openRes.message);
      if (openRes.type !== FXP_HANDLE) throw new Error('opendir failed');
      const handle = openRes.handle;
      const collected = [];

      function readNext() {
        return request(FXP_READDIR, function (w) {
          w.string(handle);
        }).then(function (res) {
          if (res.type === FXP_STATUS) {
            if (res.code === FX_EOF) return collected;
            throw statusError(res.code, res.message);
          }
          if (res.type === FXP_NAME) {
            for (let i = 0; i < res.items.length; i++) {
              const item = res.items[i];
              if (item.filename === '.' || item.filename === '..') continue;
              const entry = {
                name: item.filename,
                path: joinPath(target, item.filename),
                longname: item.longname,
                isDir: item.attrs.isDir,
                isSymlink: item.attrs.isSymlink,
                isFile: item.attrs.isFile,
                size: item.attrs.size,
                permissions: item.attrs.permissions,
                permText: formatPerm(item.attrs.permissions),
                permOctal: permOctal(item.attrs.permissions),
                mtime: item.attrs.mtime,
                uid: item.attrs.uid,
                gid: item.attrs.gid,
              };
              entry.kind = fileKind(entry);
              collected.push(entry);
            }
            return readNext();
          }
          return collected;
        });
      }

      return readNext().then(
        function (entries) {
          return closeHandle(handle).then(function () {
            entries.sort(function (a, b) {
              if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
              return a.name.localeCompare(b.name);
            });
            return entries;
          });
        },
        function (err) {
          return closeHandle(handle).then(function () { throw err; });
        },
      );
    });
  }

  function readFile(path, options) {
    const opts = options || {};
    const maxBytes = opts.maxBytes || 0;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const totalHint = Number(opts.totalSize) || 0;

    return request(FXP_OPEN, function (w) {
      w.string(path);
      w.u32(FXF_READ);
      writeAttrs(w, null);
    }).then(function (openRes) {
      if (openRes.type === FXP_STATUS) throw statusError(openRes.code, openRes.message);
      if (openRes.type !== FXP_HANDLE) throw new Error('open failed');
      const handle = openRes.handle;
      const chunks = [];
      let offset = 0;

      function readChunk() {
        const want = maxBytes > 0 ? Math.min(READ_CHUNK, maxBytes - offset + 1) : READ_CHUNK;
        return request(FXP_READ, function (w) {
          w.string(handle);
          w.u64(offset);
          w.u32(want);
        }).then(function (res) {
          if (res.type === FXP_STATUS) {
            if (res.code === FX_EOF) return wire.concat(chunks);
            throw statusError(res.code, res.message);
          }
          if (res.type !== FXP_DATA) throw new Error('read failed');
          if (!res.data.length) return wire.concat(chunks);
          offset += res.data.length;
          if (maxBytes > 0 && offset > maxBytes) {
            throw new Error('File exceeds limit (' + formatBytes(maxBytes) + ')');
          }
          chunks.push(res.data);
          if (onProgress) onProgress(offset, totalHint || offset);
          return readChunk();
        });
      }

      return readChunk().then(
        function (bytes) {
          return closeHandle(handle).then(function () { return bytes; });
        },
        function (err) {
          return closeHandle(handle).then(function () { throw err; });
        },
      );
    });
  }

  function writeFile(path, data, options) {
    const opts = options || {};
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const bytes = toUint8Array(data);
    const total = bytes.length;

    return request(FXP_OPEN, function (w) {
      w.string(path);
      w.u32(FXF_WRITE | FXF_CREAT | FXF_TRUNC);
      writeAttrs(w, opts.mode != null ? { permissions: opts.mode } : null);
    }).then(function (openRes) {
      if (openRes.type === FXP_STATUS) throw statusError(openRes.code, openRes.message);
      if (openRes.type !== FXP_HANDLE) throw new Error('open for write failed');
      const handle = openRes.handle;
      let offset = 0;

      function writeChunk() {
        if (offset >= total) return Promise.resolve();
        const end = Math.min(offset + WRITE_CHUNK, total);
        const slice = bytes.subarray(offset, end);
        const curOffset = offset;
        offset = end;
        return request(FXP_WRITE, function (w) {
          w.string(handle);
          w.u64(curOffset);
          w.string(slice);
        }).then(function (res) {
          expectOk(res);
          if (onProgress) onProgress(offset, total);
          return writeChunk();
        });
      }

      return writeChunk().then(
        function () {
          return closeHandle(handle);
        },
        function (err) {
          return closeHandle(handle).then(function () { throw err; });
        },
      );
    });
  }

  function mkdir(path, mode) {
    return request(FXP_MKDIR, function (w) {
      w.string(path);
      writeAttrs(w, mode != null ? { permissions: mode } : null);
    }).then(expectOk);
  }

  function rmdir(path) {
    return request(FXP_RMDIR, function (w) {
      w.string(path);
    }).then(expectOk);
  }

  function remove(path) {
    return request(FXP_REMOVE, function (w) {
      w.string(path);
    }).then(expectOk);
  }

  function removeRecursive(path) {
    return statPath(path, false).then(function (attrs) {
      if (!attrs.isDir) return remove(path);
      return list(path).then(function (entries) {
        let chain = Promise.resolve();
        for (let i = 0; i < entries.length; i++) {
          const child = entries[i];
          chain = chain.then(function () {
            if (child.isDir && !child.isSymlink) return removeRecursive(child.path);
            return remove(child.path);
          });
        }
        return chain.then(function () {
          return rmdir(path);
        });
      });
    });
  }

  function rename(oldPath, newPath) {
    if (extensions['posix-rename@openssh.com']) {
      return request(FXP_EXTENDED, function (w) {
        w.string('posix-rename@openssh.com');
        w.string(oldPath);
        w.string(newPath);
      }).then(expectOk);
    }
    return request(FXP_RENAME, function (w) {
      w.string(oldPath);
      w.string(newPath);
    }).then(expectOk);
  }

  function chmod(path, mode) {
    return request(FXP_SETSTAT, function (w) {
      w.string(path);
      writeAttrs(w, { permissions: mode });
    }).then(expectOk);
  }

  function close() {
    if (closed) return;
    closed = true;
    rejectAll('SFTP closed');
    channel.close();
  }

  return {
    init: init,
    realpath: realpath,
    stat: function (path) { return statPath(path, true); },
    lstat: function (path) { return statPath(path, false); },
    readlink: readlink,
    list: list,
    readFile: readFile,
    writeFile: writeFile,
    mkdir: mkdir,
    rmdir: rmdir,
    remove: remove,
    removeRecursive: removeRecursive,
    rename: rename,
    chmod: chmod,
    close: close,
    isClosed: function () { return closed; },
  };
}

module.exports = {
  createSftp: createSftp,
  extOf: extOf,
  fileKind: fileKind,
  joinPath: joinPath,
  parentPath: parentPath,
  breadcrumbs: breadcrumbs,
  isValidSegment: isValidSegment,
  formatBytes: formatBytes,
  formatDate: formatDate,
  formatPerm: formatPerm,
  permOctal: permOctal,
  parseOctalMode: parseOctalMode,
  bytesToBase64: bytesToBase64,
  toUint8Array: toUint8Array,
  imageDataUrl: imageDataUrl,
  decodeUtf8: wire.decodeUtf8,
  utf8: wire.utf8,
};
