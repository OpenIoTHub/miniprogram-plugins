// Pure-JS NFSv3 + MOUNTv3 + Portmapper v2 client (RFC 1813 / RFC 5531) over ONC-RPC/XDR TCP & UDP.
// Supports:
// - Portmapper v2 (program 100000): PMAPPROC_GETPORT (3), PMAPPROC_DUMP (4) + UDP broadcast discovery
// - MOUNT v3 (program 100005): MNT (1), UMNT (3), EXPORT (5)
// - NFS v3 (program 100003): GETATTR (1), LOOKUP (3), READ (6), WRITE (7), CREATE (8),
//   MKDIR (9), REMOVE (12), RMDIR (13), RENAME (14), READDIR (16), READDIRPLUS (17), FSSTAT (18)

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var streamUtil = require('./stream.js');

var PROG_PORTMAP = 100000;
var PROG_NFS = 100003;
var PROG_MOUNT = 100005;

var IPPROTO_TCP = 6;

// Portmapper v2 procedures
var PMAPPROC_GETPORT = 3;
var PMAPPROC_DUMP = 4;

// MOUNT v3 procedures
var MOUNTPROC3_MNT = 1;
var MOUNTPROC3_UMNT = 3;
var MOUNTPROC3_EXPORT = 5;

// NFS v3 procedures
var NFSPROC3_GETATTR = 1;
var NFSPROC3_LOOKUP = 3;
var NFSPROC3_READ = 6;
var NFSPROC3_WRITE = 7;
var NFSPROC3_CREATE = 8;
var NFSPROC3_MKDIR = 9;
var NFSPROC3_REMOVE = 12;
var NFSPROC3_RMDIR = 13;
var NFSPROC3_RENAME = 14;
var NFSPROC3_READDIR = 16;
var NFSPROC3_READDIRPLUS = 17;
var NFSPROC3_FSSTAT = 18;

var NFS3_OK = 0;
var NFS3ERR_PERM = 1;
var NFS3ERR_NOENT = 2;
var NFS3ERR_ACCES = 13;

var NF3REG = 1;
var NF3DIR = 2;
var NF3LNK = 5;

// ------------------------------------------------------------------ XDR helpers

function u32be(buf, off) {
  return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
}

function u64be(buf, off) {
  return u32be(buf, off) * 4294967296 + u32be(buf, off + 4);
}

function w32be(buf, off, val) {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function xdrU32(val) {
  var b = new Uint8Array(4);
  w32be(b, 0, val >>> 0);
  return b;
}

function xdrU64(val) {
  var b = new Uint8Array(8);
  var hi = Math.floor(val / 4294967296);
  var lo = val % 4294967296;
  w32be(b, 0, hi >>> 0);
  w32be(b, 4, lo >>> 0);
  return b;
}

function xdrOpaque(data) {
  var raw = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  var pad = (4 - (raw.length % 4)) % 4;
  var out = new Uint8Array(4 + raw.length + pad);
  w32be(out, 0, raw.length);
  out.set(raw, 4);
  return out;
}

function XdrReader(buf, off) {
  this.buf = buf;
  this.off = off || 0;
}

XdrReader.prototype.u32 = function () {
  var v = u32be(this.buf, this.off);
  this.off += 4;
  return v;
};

XdrReader.prototype.u64 = function () {
  var v = u64be(this.buf, this.off);
  this.off += 8;
  return v;
};

XdrReader.prototype.opaque = function () {
  var len = this.u32();
  var out = this.buf.slice(this.off, this.off + len);
  var pad = (4 - (len % 4)) % 4;
  this.off += len + pad;
  return out;
};

XdrReader.prototype.str = function () {
  return bytes.decodeText(this.opaque());
};

XdrReader.prototype.fixed = function (n) {
  var out = this.buf.slice(this.off, this.off + n);
  this.off += n;
  return out;
};

// ------------------------------------------------------------------ ONC-RPC v2 framing

function buildAuthSys(uid, gid) {
  var body = bytes.concat(
    xdrU32(Math.floor(Date.now() / 1000)),
    xdrOpaque('openiothub'),
    xdrU32(uid || 0),
    xdrU32(gid || 0),
    xdrU32(0) // aux gids
  );
  return bytes.concat(xdrU32(1), xdrOpaque(body)); // AUTH_SYS = 1
}

function buildAuthNone() {
  return bytes.concat(xdrU32(0), xdrU32(0));
}

function buildRpcCall(xid, prog, vers, proc, argsBytes, authCred) {
  var cred = authCred || buildAuthNone();
  var verf = buildAuthNone();
  return bytes.concat(
    xdrU32(xid),
    xdrU32(0), // CALL
    xdrU32(2), // RPC version 2
    xdrU32(prog),
    xdrU32(vers),
    xdrU32(proc),
    cred,
    verf,
    argsBytes || new Uint8Array(0)
  );
}

function parseRpcReply(buf) {
  var r = new XdrReader(buf, 0);
  var xid = r.u32();
  var mtype = r.u32();
  if (mtype !== 1) throw streamUtil.makeError('protocol', 'Invalid ONC-RPC reply type');
  var replyStat = r.u32();
  if (replyStat !== 0) throw streamUtil.makeError('auth', 'ONC-RPC call denied (' + replyStat + ')');
  // Verifier
  r.u32(); // flavor
  r.opaque(); // body
  var acceptStat = r.u32();
  if (acceptStat !== 0) {
    throw streamUtil.makeError('protocol', 'ONC-RPC accept error (' + acceptStat + ')');
  }
  return { xid: xid, reader: r };
}

function rpcTcpCall(netClient, host, port, prog, vers, proc, argsBytes, authCred, timeoutMs) {
  var xid = (Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0;
  var msg = buildRpcCall(xid, prog, vers, proc, argsBytes, authCred);
  var rm = new Uint8Array(4 + msg.length);
  w32be(rm, 0, (0x80000000 | msg.length) >>> 0); // last fragment
  rm.set(msg, 4);

  return streamUtil.TcpStream.connect(netClient, host, port, { timeout: timeoutMs || 10000 }).then(function (s) {
    s.write(rm);
    var frags = [];
    function readFrag() {
      return s.readExact(4, timeoutMs || 10000).then(function (hdr) {
        var val = u32be(hdr, 0);
        var isLast = (val & 0x80000000) !== 0;
        var len = val & 0x7fffffff;
        return s.readExact(len, timeoutMs || 10000).then(function (chunk) {
          frags.push(chunk);
          if (isLast) return bytes.concat.apply(null, frags);
          return readFrag();
        });
      });
    }
    return readFrag().then(
      function (full) {
        s.close();
        return parseRpcReply(full);
      },
      function (err) {
        s.close();
        throw err;
      }
    );
  });
}

function parsePmapDump(reader) {
  var list = [];
  while (reader.off + 4 <= reader.buf.length && reader.u32() === 1) {
    list.push({
      prog: reader.u32(),
      vers: reader.u32(),
      prot: reader.u32(),
      port: reader.u32(),
    });
  }
  return list;
}

function buildPmapDumpPacket(xid) {
  return buildRpcCall(xid || 0x4f494801, PROG_PORTMAP, 2, PMAPPROC_DUMP, new Uint8Array(0), buildAuthNone());
}

function parseFattr3(r) {
  var type = r.u32();
  var mode = r.u32();
  r.u32(); // nlink
  r.u32(); // uid
  r.u32(); // gid
  var size = r.u64();
  r.u64(); // used
  r.u32(); r.u32(); // rdev
  r.u64(); // fsid
  r.u64(); // fileid
  r.u32(); r.u32(); // atime
  var mtimeSec = r.u32();
  r.u32(); // mtime nsec
  r.u32(); r.u32(); // ctime
  return {
    type: type,
    mode: mode & 0x0fff,
    size: size,
    mtime: mtimeSec * 1000,
    isDir: type === NF3DIR,
    isSymlink: type === NF3LNK,
  };
}

function readPostOpAttr(r) {
  var present = r.u32();
  return present ? parseFattr3(r) : null;
}

function readPostOpFh(r) {
  var present = r.u32();
  return present ? r.opaque() : null;
}

function readWccData(r) {
  // pre_op_attr
  if (r.u32()) {
    r.u64(); // size
    r.u32(); r.u32(); // mtime
    r.u32(); r.u32(); // ctime
  }
  return readPostOpAttr(r);
}

function encodeSattr3(mode) {
  // set_mode(1)+mode, set_uid(0), set_gid(0), set_size(0), set_atime(0), set_mtime(0)
  return bytes.concat(
    xdrU32(1), xdrU32(mode !== undefined ? mode : 0o644),
    xdrU32(0), xdrU32(0), xdrU32(0), xdrU32(0), xdrU32(0)
  );
}

function checkNfsStatus(status, op) {
  if (status === NFS3_OK) return;
  if (status === NFS3ERR_NOENT) throw streamUtil.makeError('not_found', 'NFS path not found');
  if (status === NFS3ERR_PERM || status === NFS3ERR_ACCES) {
    throw streamUtil.makeError('permission', 'NFS permission denied for ' + op);
  }
  throw streamUtil.makeError('protocol', 'NFS ' + op + ' failed (status ' + status + ')');
}

// ------------------------------------------------------------------ NFSv3 Client

function NfsClient(netClient, opts) {
  var o = opts || {};
  this.net = netClient;
  this.host = o.host;
  this.port = o.port || 2049;
  this.portmapPort = o.portmapPort || 111;
  this.mountPort = o.mountPort || 0;
  this.exportPath = o.exportPath || o.share || '';
  this.uid = typeof o.uid === 'number' ? o.uid : 0;
  this.gid = typeof o.gid === 'number' ? o.gid : 0;
  this.timeout = o.timeout || 15000;

  this.authCred = buildAuthSys(this.uid, this.gid);
  this.rootFh = null;
  this.fhCache = {};
  this.exports = [];
  this.connected = false;
}

NfsClient.prototype._pmapGetPort = function (prog, vers) {
  var args = bytes.concat(xdrU32(prog), xdrU32(vers), xdrU32(IPPROTO_TCP), xdrU32(0));
  return rpcTcpCall(
    this.net,
    this.host,
    this.portmapPort,
    PROG_PORTMAP,
    2,
    PMAPPROC_GETPORT,
    args,
    buildAuthNone(),
    5000
  ).then(function (rep) {
    return rep.reader.u32();
  });
};

NfsClient.prototype.listExports = function () {
  var self = this;
  var ensureMountPort = this.mountPort
    ? Promise.resolve(this.mountPort)
    : this._pmapGetPort(PROG_MOUNT, 3).catch(function () {
        return self.port;
      });
  return ensureMountPort.then(function (mPort) {
    if (!mPort) return [];
    self.mountPort = mPort;
    return rpcTcpCall(
      self.net,
      self.host,
      mPort,
      PROG_MOUNT,
      3,
      MOUNTPROC3_EXPORT,
      new Uint8Array(0),
      self.authCred,
      self.timeout
    ).then(function (rep) {
      var r = rep.reader;
      var out = [];
      while (r.off + 4 <= r.buf.length && r.u32() === 1) {
        var dir = r.str();
        var groups = [];
        while (r.off + 4 <= r.buf.length && r.u32() === 1) {
          groups.push(r.str());
        }
        out.push({ name: dir, type: 'nfs', groups: groups, remark: groups.join(', ') || '*' });
      }
      self.exports = out;
      return out;
    });
  });
};

NfsClient.prototype.connect = function () {
  var self = this;
  // Query portmapper for NFS & MOUNT ports (fall back to configured/default ports)
  return this._pmapGetPort(PROG_NFS, 3)
    .then(function (p) {
      if (p > 0) self.port = p;
    })
    .catch(function () {})
    .then(function () {
      return self._pmapGetPort(PROG_MOUNT, 3)
        .then(function (mp) {
          if (mp > 0) self.mountPort = mp;
        })
        .catch(function () {});
    })
    .then(function () {
      return self.listExports().catch(function () {
        return [];
      });
    })
    .then(function (exports) {
      var target = self.exportPath || (exports[0] && exports[0].name) || '/';
      return self.mount(target).then(function () {
        self.connected = true;
        return {
          nfsPort: self.port,
          mountPort: self.mountPort,
          exportPath: self.exportPath,
          exports: exports,
        };
      });
    });
};

NfsClient.prototype.mount = function (exportPath) {
  var self = this;
  var target = String(exportPath || '/');
  var mPort = this.mountPort || this.port;
  return rpcTcpCall(
    this.net,
    this.host,
    mPort,
    PROG_MOUNT,
    3,
    MOUNTPROC3_MNT,
    xdrOpaque(target),
    this.authCred,
    this.timeout
  ).then(function (rep) {
    var status = rep.reader.u32();
    if (status !== 0) {
      throw streamUtil.makeError(
        status === 13 ? 'permission' : 'protocol',
        'NFS MOUNT(' + target + ') failed (status ' + status + ')'
      );
    }
    self.rootFh = rep.reader.opaque();
    self.exportPath = target;
    self.fhCache = { '/': self.rootFh };
    return { exportPath: target, rootFhLen: self.rootFh.length };
  });
};

NfsClient.prototype._nfsCall = function (proc, argsBytes) {
  return rpcTcpCall(this.net, this.host, this.port, PROG_NFS, 3, proc, argsBytes, this.authCred, this.timeout);
};

NfsClient.prototype._resolveFh = function (relPath) {
  var self = this;
  var p = streamUtil.normalizePath(relPath || '/');
  if (this.fhCache[p]) return Promise.resolve(this.fhCache[p]);
  if (!this.rootFh) return Promise.reject(streamUtil.makeError('network', 'NFS export is not mounted'));

  var parts = p.split('/').filter(Boolean);
  var curFh = this.rootFh;
  var curPath = '';
  var chain = Promise.resolve();

  for (var i = 0; i < parts.length; i++) {
    (function (seg) {
      chain = chain.then(function () {
        curPath += '/' + seg;
        if (self.fhCache[curPath]) {
          curFh = self.fhCache[curPath];
          return;
        }
        return self._nfsCall(NFSPROC3_LOOKUP, bytes.concat(xdrOpaque(curFh), xdrOpaque(seg))).then(function (rep) {
          var status = rep.reader.u32();
          checkNfsStatus(status, 'LOOKUP(' + curPath + ')');
          curFh = rep.reader.opaque();
          self.fhCache[curPath] = curFh;
        });
      });
    })(parts[i]);
  }
  return chain.then(function () {
    return curFh;
  });
};

NfsClient.prototype.listDir = function (relPath) {
  var self = this;
  var dir = streamUtil.normalizePath(relPath || '/');
  return this._resolveFh(dir).then(function (dirFh) {
    var entries = [];
    var cookie = 0;
    var cookieVerf = new Uint8Array(8);

    function nextPlus() {
      var args = bytes.concat(xdrOpaque(dirFh), xdrU64(cookie), cookieVerf, xdrU32(8192), xdrU32(32768));
      return self._nfsCall(NFSPROC3_READDIRPLUS, args).then(function (rep) {
        var r = rep.reader;
        var status = r.u32();
        if (status !== NFS3_OK) {
          // Fall back to plain READDIR
          return nextPlain(0, new Uint8Array(8));
        }
        readPostOpAttr(r);
        cookieVerf = r.fixed(8);
        while (r.off + 4 <= r.buf.length && r.u32() === 1) {
          r.u64(); // fileid
          var name = r.str();
          cookie = r.u64();
          var attr = readPostOpAttr(r);
          var fh = readPostOpFh(r);
          if (name && name !== '.' && name !== '..') {
            var full = streamUtil.joinPath(dir, name);
            if (fh) self.fhCache[full] = fh;
            entries.push(
              streamUtil.toEntry({
                name: name,
                path: full,
                isDir: attr ? attr.isDir : false,
                isSymlink: attr ? attr.isSymlink : false,
                size: attr && !attr.isDir ? attr.size : 0,
                mtime: attr ? attr.mtime : 0,
                mode: attr ? attr.mode : 0,
              })
            );
          }
        }
        var eof = r.off + 4 <= r.buf.length ? r.u32() : 1;
        if (eof) return entries;
        return nextPlus();
      });
    }

    function nextPlain(c, cv) {
      var args = bytes.concat(xdrOpaque(dirFh), xdrU64(c), cv, xdrU32(16384));
      return self._nfsCall(NFSPROC3_READDIR, args).then(function (rep) {
        var r = rep.reader;
        var status = r.u32();
        checkNfsStatus(status, 'READDIR');
        readPostOpAttr(r);
        var nextCv = r.fixed(8);
        var nextC = c;
        while (r.off + 4 <= r.buf.length && r.u32() === 1) {
          r.u64();
          var name = r.str();
          nextC = r.u64();
          if (name && name !== '.' && name !== '..') {
            entries.push(streamUtil.toEntry({ name: name, path: streamUtil.joinPath(dir, name), isDir: false }));
          }
        }
        var eof = r.off + 4 <= r.buf.length ? r.u32() : 1;
        if (eof) return entries;
        return nextPlain(nextC, nextCv);
      });
    }

    return nextPlus();
  });
};

NfsClient.prototype.statFs = function () {
  if (!this.rootFh) return Promise.resolve(null);
  return this._nfsCall(NFSPROC3_FSSTAT, xdrOpaque(this.rootFh))
    .then(function (rep) {
      var r = rep.reader;
      var status = r.u32();
      if (status !== NFS3_OK) return null;
      readPostOpAttr(r);
      var tbytes = r.u64();
      var fbytes = r.u64();
      var abytes = r.u64();
      return {
        total: tbytes,
        free: abytes,
        used: Math.max(0, tbytes - fbytes),
      };
    })
    .catch(function () {
      return null;
    });
};

NfsClient.prototype.readFile = function (relPath, opts) {
  var self = this;
  var o = opts || {};
  var maxBytes = o.maxBytes || 32 * 1024 * 1024;
  return this._resolveFh(relPath).then(function (fh) {
    var chunks = [];
    var offset = 0;
    function nextChunk() {
      if (offset >= maxBytes) return Promise.resolve(chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0));
      var count = Math.min(32768, maxBytes - offset);
      return self._nfsCall(NFSPROC3_READ, bytes.concat(xdrOpaque(fh), xdrU64(offset), xdrU32(count))).then(function (rep) {
        var r = rep.reader;
        var status = r.u32();
        checkNfsStatus(status, 'READ');
        readPostOpAttr(r);
        r.u32(); // count
        var eof = r.u32();
        var data = r.opaque();
        if (data.length > 0) {
          chunks.push(data);
          offset += data.length;
        }
        if (eof || data.length === 0) {
          return chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0);
        }
        return nextChunk();
      });
    }
    return nextChunk();
  });
};

NfsClient.prototype.writeFile = function (relPath, data) {
  var self = this;
  var p = streamUtil.normalizePath(relPath);
  var payload = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  var dir = streamUtil.dirname(p);
  var name = streamUtil.basename(p);

  return this._resolveFh(dir)
    .then(function (dirFh) {
      // CREATE3 (UNCHECKED = 0)
      var args = bytes.concat(xdrOpaque(dirFh), xdrOpaque(name), xdrU32(0), encodeSattr3(0o644));
      return self._nfsCall(NFSPROC3_CREATE, args);
    })
    .then(function (rep) {
      var r = rep.reader;
      var status = r.u32();
      checkNfsStatus(status, 'CREATE');
      var fh = readPostOpFh(r);
      if (!fh) return self._resolveFh(p);
      self.fhCache[p] = fh;
      return fh;
    })
    .then(function (fh) {
      var offset = 0;
      function nextChunk() {
        if (offset >= payload.length) return Promise.resolve({ ok: true, bytes: payload.length });
        var slice = payload.subarray(offset, Math.min(offset + 32768, payload.length));
        var args = bytes.concat(
          xdrOpaque(fh),
          xdrU64(offset),
          xdrU32(slice.length),
          xdrU32(2), // FILE_SYNC
          xdrOpaque(slice)
        );
        return self._nfsCall(NFSPROC3_WRITE, args).then(function (rep) {
          var r = rep.reader;
          var status = r.u32();
          checkNfsStatus(status, 'WRITE');
          readWccData(r);
          var written = r.u32();
          offset += written || slice.length;
          return nextChunk();
        });
      }
      return nextChunk();
    });
};

NfsClient.prototype.mkdir = function (relPath) {
  var self = this;
  var p = streamUtil.normalizePath(relPath);
  var dir = streamUtil.dirname(p);
  var name = streamUtil.basename(p);
  return this._resolveFh(dir)
    .then(function (dirFh) {
      return self._nfsCall(NFSPROC3_MKDIR, bytes.concat(xdrOpaque(dirFh), xdrOpaque(name), encodeSattr3(0o755)));
    })
    .then(function (rep) {
      var status = rep.reader.u32();
      checkNfsStatus(status, 'MKDIR');
      var fh = readPostOpFh(rep.reader);
      if (fh) self.fhCache[p] = fh;
      return { ok: true };
    });
};

NfsClient.prototype.rename = function (oldPath, newPath) {
  var self = this;
  var src = streamUtil.normalizePath(oldPath);
  var dst = streamUtil.normalizePath(newPath);
  return Promise.all([this._resolveFh(streamUtil.dirname(src)), this._resolveFh(streamUtil.dirname(dst))])
    .then(function (fhs) {
      return self._nfsCall(
        NFSPROC3_RENAME,
        bytes.concat(
          xdrOpaque(fhs[0]),
          xdrOpaque(streamUtil.basename(src)),
          xdrOpaque(fhs[1]),
          xdrOpaque(streamUtil.basename(dst))
        )
      );
    })
    .then(function (rep) {
      checkNfsStatus(rep.reader.u32(), 'RENAME');
      delete self.fhCache[src];
      return { ok: true };
    });
};

NfsClient.prototype.remove = function (relPath, isDir) {
  var self = this;
  var p = streamUtil.normalizePath(relPath);
  var dir = streamUtil.dirname(p);
  var name = streamUtil.basename(p);

  function delSingle(asDir) {
    return self._resolveFh(dir).then(function (dirFh) {
      return self
        ._nfsCall(asDir ? NFSPROC3_RMDIR : NFSPROC3_REMOVE, bytes.concat(xdrOpaque(dirFh), xdrOpaque(name)))
        .then(function (rep) {
          checkNfsStatus(rep.reader.u32(), asDir ? 'RMDIR' : 'REMOVE');
          delete self.fhCache[p];
          return { ok: true };
        });
    });
  }

  if (!isDir) return delSingle(false);
  return delSingle(true).catch(function () {
    return self.listDir(p).then(function (children) {
      var chain = Promise.resolve();
      for (var i = 0; i < children.length; i++) {
        (function (child) {
          chain = chain.then(function () {
            return self.remove(child.path, child.isDir);
          });
        })(children[i]);
      }
      return chain.then(function () {
        return delSingle(true);
      });
    });
  });
};

NfsClient.prototype.close = function () {
  this.connected = false;
  if (this.rootFh && this.mountPort && this.exportPath) {
    rpcTcpCall(
      this.net,
      this.host,
      this.mountPort,
      PROG_MOUNT,
      3,
      MOUNTPROC3_UMNT,
      xdrOpaque(this.exportPath),
      this.authCred,
      2000
    ).catch(function () {});
  }
  this.rootFh = null;
};

module.exports = {
  NfsClient: NfsClient,
  PROG_PORTMAP: PROG_PORTMAP,
  PROG_NFS: PROG_NFS,
  PROG_MOUNT: PROG_MOUNT,
  buildPmapDumpPacket: buildPmapDumpPacket,
  parseRpcReply: parseRpcReply,
  parsePmapDump: parsePmapDump,
};
