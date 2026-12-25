// Pure-JS FTP & implicit FTPS client (RFC 959 / RFC 3659 / RFC 4217) over libs/net TCP/TLS.
// Supports EPSV & PASV passive mode, MLSD with Unix/DOS LIST fallback, RETR, STOR, MKD, RMD, DELE, RNFR/RNTO.

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var streamUtil = require('./stream.js');

var MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function parseMlsd(text, baseDir) {
  var lines = String(text || '').split(/\r?\n/);
  var entries = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (!line || !line.trim()) continue;
    var sp = line.indexOf(' ');
    if (sp < 0) continue;
    var factsPart = line.slice(0, sp);
    var name = line.slice(sp + 1);
    if (!name || name === '.' || name === '..') continue;
    var facts = {};
    var parts = factsPart.split(';');
    for (var j = 0; j < parts.length; j++) {
      var eq = parts[j].indexOf('=');
      if (eq > 0) {
        facts[parts[j].slice(0, eq).toLowerCase()] = parts[j].slice(eq + 1);
      }
    }
    var type = (facts.type || '').toLowerCase();
    if (type === 'cdir' || type === 'pdir') continue;
    var isDir = type === 'dir' || type.indexOf('dir') === 0;
    var isSymlink = type.indexOf('os.unix=symlink') === 0 || type === 'symlink';
    var size = facts.size ? parseInt(facts.size, 10) : 0;
    if (isNaN(size)) size = 0;
    var mtime = 0;
    if (facts.modify && facts.modify.length >= 14) {
      var m = facts.modify;
      mtime = Date.UTC(
        parseInt(m.slice(0, 4), 10),
        parseInt(m.slice(4, 6), 10) - 1,
        parseInt(m.slice(6, 8), 10),
        parseInt(m.slice(8, 10), 10),
        parseInt(m.slice(10, 12), 10),
        parseInt(m.slice(12, 14), 10)
      );
      if (isNaN(mtime)) mtime = 0;
    }
    entries.push(
      streamUtil.toEntry({
        name: name,
        path: streamUtil.joinPath(baseDir, name),
        isDir: isDir,
        isSymlink: isSymlink,
        size: isDir ? 0 : size,
        mtime: mtime,
      })
    );
  }
  return entries;
}

function parseList(text, baseDir) {
  var lines = String(text || '').split(/\r?\n/);
  var entries = [];
  var nowYear = new Date().getUTCFullYear();
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || /^total\s+\d+/i.test(line)) continue;

    // Unix ls -l format: drwxr-xr-x 2 user group 4096 Jan 15 10:30 name
    var unix = /^([d\-lcbps])([rwxstST\-]{9})\+?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}:\d{2}|\d{4})\s+(.+)$/.exec(line);
    if (unix) {
      var ch = unix[1];
      var name = unix[7];
      if (ch === 'l') {
        var arrow = name.indexOf(' -> ');
        if (arrow > 0) name = name.slice(0, arrow);
      }
      if (name === '.' || name === '..') continue;
      var size = parseInt(unix[3], 10) || 0;
      var mon = MONTHS[unix[4].toLowerCase()];
      var day = parseInt(unix[5], 10);
      var mtime = 0;
      if (mon !== undefined) {
        if (unix[6].indexOf(':') >= 0) {
          var hm = unix[6].split(':');
          mtime = Date.UTC(nowYear, mon, day, parseInt(hm[0], 10), parseInt(hm[1], 10));
        } else {
          mtime = Date.UTC(parseInt(unix[6], 10), mon, day);
        }
      }
      entries.push(
        streamUtil.toEntry({
          name: name,
          path: streamUtil.joinPath(baseDir, name),
          isDir: ch === 'd',
          isSymlink: ch === 'l',
          size: ch === 'd' ? 0 : size,
          mtime: mtime,
        })
      );
      continue;
    }

    // DOS / Windows IIS format: 01-15-26  10:30AM       <DIR>          folder
    var dos = /^(\d{2})-(\d{2})-(\d{2,4})\s+(\d{2}):(\d{2})(AM|PM)\s+(<DIR>|\d+)\s+(.+)$/i.exec(line);
    if (dos) {
      var dName = dos[8].trim();
      if (!dName || dName === '.' || dName === '..') continue;
      var yr = parseInt(dos[3], 10);
      if (yr < 100) yr += yr >= 70 ? 1900 : 2000;
      var hr = parseInt(dos[4], 10);
      var ampm = dos[6].toUpperCase();
      if (ampm === 'PM' && hr < 12) hr += 12;
      if (ampm === 'AM' && hr === 12) hr = 0;
      var dMtime = Date.UTC(yr, parseInt(dos[1], 10) - 1, parseInt(dos[2], 10), hr, parseInt(dos[5], 10));
      var dDir = dos[7].toUpperCase() === '<DIR>';
      entries.push(
        streamUtil.toEntry({
          name: dName,
          path: streamUtil.joinPath(baseDir, dName),
          isDir: dDir,
          size: dDir ? 0 : parseInt(dos[7], 10) || 0,
          mtime: dMtime,
        })
      );
    }
  }
  return entries;
}

function parseEpsvPort(text) {
  // 229 Entering Extended Passive Mode (|||12345|)
  var m = /\((.)\1\1(\d+)\1\)/.exec(String(text || ''));
  return m ? parseInt(m[2], 10) : 0;
}

function parsePasvEndpoint(text, fallbackHost) {
  // 227 Entering Passive Mode (h1,h2,h3,h4,p1,p2)
  var m = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(String(text || ''));
  if (!m) return null;
  var ip = m[1] + '.' + m[2] + '.' + m[3] + '.' + m[4];
  var port = (parseInt(m[5], 10) << 8) + parseInt(m[6], 10);
  // Prefer control host if server reports 0.0.0.0 or unroutable loopback while control is remote
  var host = ip === '0.0.0.0' || (ip === '127.0.0.1' && fallbackHost !== '127.0.0.1') ? fallbackHost : ip;
  return { host: host, port: port };
}

function FtpClient(netClient, opts) {
  var o = opts || {};
  this.net = netClient;
  this.host = o.host;
  this.tls = !!o.tls;
  this.port = o.port || (this.tls ? 990 : 21);
  this.tlsMode = o.tlsVerify ? 'verify' : 'insecure';
  this.username = o.username || 'anonymous';
  this.password = o.password !== undefined && o.password !== '' ? o.password : (o.username ? '' : 'openiothub@local');
  this.timeout = o.timeout || 15000;
  this.stream = null;
  this.banner = '';
  this.system = '';
  this.features = [];
  this.hasMlsd = false;
  this.connected = false;
}

FtpClient.prototype._readReply = function (timeoutMs) {
  var self = this;
  var lines = [];
  var code = 0;
  var t = timeoutMs || this.timeout;

  function nextLine() {
    return self.stream.readLine(t).then(function (line) {
      lines.push(line);
      if (code === 0) {
        var m = /^(\d{3})([ -])/.exec(line);
        if (!m) return nextLine();
        code = parseInt(m[1], 10);
        if (m[2] === ' ') {
          return { code: code, text: lines.join('\n') };
        }
        return nextLine();
      }
      if (line.indexOf(String(code) + ' ') === 0) {
        return { code: code, text: lines.join('\n') };
      }
      return nextLine();
    });
  }
  return nextLine();
};

FtpClient.prototype.command = function (cmd, timeoutMs) {
  if (!this.stream || this.stream.closed) {
    return Promise.reject(streamUtil.makeError('network', 'FTP control connection is closed'));
  }
  this.stream.write(bytes.fromText(cmd + '\r\n'));
  return this._readReply(timeoutMs);
};

FtpClient.prototype.connect = function () {
  var self = this;
  return streamUtil.TcpStream.connect(this.net, this.host, this.port, {
    tls: this.tls ? this.tlsMode : false,
    timeout: this.timeout,
  })
    .then(function (s) {
      self.stream = s;
      return self._readReply(self.timeout);
    })
    .then(function (welcome) {
      if (welcome.code < 200 || welcome.code >= 300) {
        throw streamUtil.makeError('protocol', 'FTP server rejected connection: ' + welcome.text);
      }
      self.banner = welcome.text;
      return self.command('USER ' + self.username);
    })
    .then(function (r) {
      if (r.code === 230) return r;
      if (r.code === 331 || r.code === 332) {
        return self.command('PASS ' + self.password);
      }
      throw streamUtil.makeError('auth', 'FTP USER rejected: ' + r.text);
    })
    .then(function (r) {
      if (r.code !== 230 && r.code !== 202) {
        throw streamUtil.makeError('auth', 'FTP login failed: ' + r.text);
      }
      return self.command('FEAT').catch(function () {
        return { code: 500, text: '' };
      });
    })
    .then(function (feat) {
      if (feat.code === 211) {
        var flines = feat.text.split(/\r?\n/);
        for (var i = 0; i < flines.length; i++) {
          var fl = flines[i].trim().toUpperCase();
          if (fl) self.features.push(fl);
          if (fl === 'MLSD' || fl.indexOf('MLST') === 0) self.hasMlsd = true;
        }
      }
      return self.command('OPTS UTF8 ON').catch(function () {
        return null;
      });
    })
    .then(function () {
      if (!self.tls) return null;
      return self
        .command('PBSZ 0')
        .then(function () {
          return self.command('PROT P');
        })
        .catch(function () {
          return null;
        });
    })
    .then(function () {
      return self.command('TYPE I');
    })
    .then(function () {
      return self.command('SYST').catch(function () {
        return { code: 500, text: '' };
      });
    })
    .then(function (sys) {
      if (sys && sys.code === 215) {
        self.system = sys.text.replace(/^215\s+/, '').trim();
      }
      self.connected = true;
      return {
        banner: self.banner,
        system: self.system,
        features: self.features,
        hasMlsd: self.hasMlsd,
      };
    });
};

FtpClient.prototype._openPassive = function () {
  var self = this;
  return this.command('EPSV').then(function (r) {
    if (r.code === 229) {
      var port = parseEpsvPort(r.text);
      if (port > 0) {
        return streamUtil.TcpStream.connect(self.net, self.host, port, {
          tls: self.tls ? self.tlsMode : false,
          timeout: self.timeout,
        });
      }
    }
    return self.command('PASV').then(function (r2) {
      if (r2.code !== 227) {
        throw streamUtil.makeError('protocol', 'FTP passive mode failed: ' + r2.text);
      }
      var ep = parsePasvEndpoint(r2.text, self.host);
      if (!ep || !ep.port) {
        throw streamUtil.makeError('protocol', 'Invalid FTP PASV reply: ' + r2.text);
      }
      return streamUtil.TcpStream.connect(self.net, ep.host, ep.port, {
        tls: self.tls ? self.tlsMode : false,
        timeout: self.timeout,
      });
    });
  });
};

FtpClient.prototype._transferRead = function (cmd, maxBytes) {
  var self = this;
  return this._openPassive().then(function (dataStream) {
    return self
      .command(cmd)
      .then(function (r) {
        if (r.code !== 125 && r.code !== 150) {
          dataStream.close();
          throw streamUtil.makeError(
            r.code === 550 ? 'not_found' : 'protocol',
            'FTP ' + cmd + ' failed: ' + r.text
          );
        }
        return dataStream.readAll(maxBytes || 32 * 1024 * 1024, self.timeout).then(function (data) {
          dataStream.close();
          return self._readReply(self.timeout).then(function (done) {
            if (done.code < 200 || done.code >= 300) {
              throw streamUtil.makeError('protocol', 'FTP transfer failed: ' + done.text);
            }
            return data;
          });
        });
      })
      .catch(function (err) {
        dataStream.close();
        throw err;
      });
  });
};

FtpClient.prototype.listDir = function (path) {
  var self = this;
  var dir = streamUtil.normalizePath(path || '/');
  function doList() {
    var cmd = dir === '/' ? 'LIST' : 'LIST ' + dir;
    return self._transferRead(cmd, 4 * 1024 * 1024).then(function (raw) {
      return parseList(bytes.decodeText(raw), dir);
    });
  }
  if (!this.hasMlsd) {
    return doList();
  }
  var mlsdCmd = dir === '/' ? 'MLSD' : 'MLSD ' + dir;
  return this._transferRead(mlsdCmd, 4 * 1024 * 1024)
    .then(function (raw) {
      return parseMlsd(bytes.decodeText(raw), dir);
    })
    .catch(function () {
      self.hasMlsd = false;
      return doList();
    });
};

FtpClient.prototype.readFile = function (path, opts) {
  var o = opts || {};
  var p = streamUtil.normalizePath(path);
  return this._transferRead('RETR ' + p, o.maxBytes || 32 * 1024 * 1024);
};

FtpClient.prototype.writeFile = function (path, data) {
  var self = this;
  var p = streamUtil.normalizePath(path);
  var payload = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  return this._openPassive().then(function (dataStream) {
    return self
      .command('STOR ' + p)
      .then(function (r) {
        if (r.code !== 125 && r.code !== 150) {
          dataStream.close();
          throw streamUtil.makeError('protocol', 'FTP STOR failed: ' + r.text);
        }
        var offset = 0;
        var chunk = 32768;
        while (offset < payload.length) {
          dataStream.write(payload.subarray(offset, Math.min(offset + chunk, payload.length)));
          offset += chunk;
        }
        dataStream.close();
        return self._readReply(self.timeout).then(function (done) {
          if (done.code < 200 || done.code >= 300) {
            throw streamUtil.makeError('protocol', 'FTP STOR completion failed: ' + done.text);
          }
          return { ok: true, bytes: payload.length };
        });
      })
      .catch(function (err) {
        dataStream.close();
        throw err;
      });
  });
};

FtpClient.prototype.mkdir = function (path) {
  var p = streamUtil.normalizePath(path);
  return this.command('MKD ' + p).then(function (r) {
    if (r.code !== 257 && (r.code < 200 || r.code >= 300)) {
      throw streamUtil.makeError('protocol', 'FTP MKD failed: ' + r.text);
    }
    return { ok: true };
  });
};

FtpClient.prototype.rename = function (oldPath, newPath) {
  var self = this;
  var from = streamUtil.normalizePath(oldPath);
  var to = streamUtil.normalizePath(newPath);
  return this.command('RNFR ' + from)
    .then(function (r) {
      if (r.code !== 350) {
        throw streamUtil.makeError('protocol', 'FTP RNFR failed: ' + r.text);
      }
      return self.command('RNTO ' + to);
    })
    .then(function (r2) {
      if (r2.code !== 250) {
        throw streamUtil.makeError('protocol', 'FTP RNTO failed: ' + r2.text);
      }
      return { ok: true };
    });
};

FtpClient.prototype.remove = function (path, isDir) {
  var self = this;
  var p = streamUtil.normalizePath(path);
  if (isDir) {
    return this.command('RMD ' + p).then(function (r) {
      if (r.code >= 200 && r.code < 300) return { ok: true };
      // If directory is non-empty, remove children recursively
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
          return self.command('RMD ' + p).then(function (r2) {
            if (r2.code < 200 || r2.code >= 300) {
              throw streamUtil.makeError('protocol', 'FTP RMD failed: ' + r2.text);
            }
            return { ok: true };
          });
        });
      });
    });
  }
  return this.command('DELE ' + p).then(function (r) {
    if (r.code >= 200 && r.code < 300) return { ok: true };
    // Try RMD if caller did not know it was a directory
    return self.command('RMD ' + p).then(function (r2) {
      if (r2.code < 200 || r2.code >= 300) {
        throw streamUtil.makeError('protocol', 'FTP DELE failed: ' + r.text);
      }
      return { ok: true };
    });
  });
};

FtpClient.prototype.close = function () {
  this.connected = false;
  if (this.stream) {
    try {
      this.stream.write(bytes.fromText('QUIT\r\n'));
    } catch (_) {}
    this.stream.close();
    this.stream = null;
  }
};

module.exports = {
  FtpClient: FtpClient,
  parseMlsd: parseMlsd,
  parseList: parseList,
  parseEpsvPort: parseEpsvPort,
  parsePasvEndpoint: parsePasvEndpoint,
};
