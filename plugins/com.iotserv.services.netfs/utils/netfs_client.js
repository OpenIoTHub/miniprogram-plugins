// Unified Remote Network Filesystem facade over:
// - SMB2/3 (CIFS, TCP 445)
// - WebDAV / WebDAVS (RFC 4918, HTTP/HTTPS)
// - FTP / FTPS (RFC 959/3659/4217, TCP 21/990)
// - SFTP v3 (SSH2, TCP 22)
// - NFSv3 (ONC-RPC/MOUNTv3/Portmapper, TCP 2049/111)
// - S3 / MinIO (AWS SigV4, TCP 9000/80/443)

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var streamUtil = require('./stream.js');
var smbMod = require('./smb.js');
var webdavMod = require('./webdav.js');
var ftpMod = require('./ftp.js');
var sftpMod = require('./sftp.js');
var nfsMod = require('./nfs.js');
var s3Mod = require('./s3.js');
var discover = require('./discover.js');

var DEFAULT_PORTS = {
  smb: 445,
  webdav: 80,
  webdavs: 443,
  ftp: 21,
  ftps: 990,
  sftp: 22,
  nfs: 2049,
  s3: 9000,
};

var PROTOCOL_LABELS = {
  auto: 'Auto',
  smb: 'SMB / CIFS',
  webdav: 'WebDAV',
  webdavs: 'WebDAVS (TLS)',
  ftp: 'FTP',
  ftps: 'FTPS (TLS)',
  sftp: 'SFTP (SSH)',
  nfs: 'NFS v3',
  s3: 'S3 / MinIO',
};

function defaultPortFor(protocol) {
  return DEFAULT_PORTS[protocol] || 445;
}

function inferFromEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    return { host: '', port: 445, protocol: 'auto', path: '/', share: '' };
  }
  var txt = endpoint.txt || {};
  var host = endpoint.remoteHost || txt['ha.host'] || endpoint.host || '';
  var port = Number(endpoint.remotePort || txt['ha.port'] || endpoint.port || 0);
  var mdnsType = String(endpoint.mdnsType || txt['ha.type'] || txt.service || '').toLowerCase();
  var source = String(txt['ha.source'] || '').toLowerCase();
  var probePort = Number(txt['ha.probe_port'] || 0);
  var protocol = 'auto';

  if (mdnsType.indexOf('_smb') >= 0 || mdnsType.indexOf('_adisk') >= 0) protocol = 'smb';
  else if (mdnsType.indexOf('_webdavs') >= 0) protocol = 'webdavs';
  else if (mdnsType.indexOf('_webdav') >= 0) protocol = 'webdav';
  else if (mdnsType.indexOf('_ftp') >= 0) protocol = 'ftp';
  else if (mdnsType.indexOf('_sftp') >= 0 || mdnsType.indexOf('_ssh') >= 0) protocol = 'sftp';
  else if (mdnsType.indexOf('_nfs') >= 0) protocol = 'nfs';
  else if (source === 'broadcast') {
    if (probePort === 137 || probePort === 3702) {
      protocol = 'smb';
      port = 445;
    } else if (probePort === 111) {
      protocol = 'nfs';
      port = 2049;
    }
  } else if (port === 445) protocol = 'smb';
  else if (port === 21) protocol = 'ftp';
  else if (port === 990) protocol = 'ftps';
  else if (port === 22) protocol = 'sftp';
  else if (port === 2049) protocol = 'nfs';
  else if (port === 5005) protocol = 'webdav';
  else if (port === 5006) protocol = 'webdavs';
  else if (port === 9000) protocol = 's3';

  if (!port) port = defaultPortFor(protocol === 'auto' ? 'smb' : protocol);
  var path = txt.path || txt.p || '/';
  return {
    name: endpoint.name || host || 'File Server',
    host: host,
    port: port,
    protocol: protocol,
    path: path,
    share: protocol === 'nfs' && path !== '/' ? path : '',
    username: txt.u || '',
  };
}

function NetFsSession(netClient, config) {
  var c = config || {};
  this.net = netClient;
  this.protocol = c.protocol || 'auto';
  this.host = c.host || '';
  this.port = Number(c.port) || defaultPortFor(this.protocol === 'auto' ? 'smb' : this.protocol);
  this.share = c.share || '';
  this.basePath = c.path || '/';
  this.username = c.username || '';
  this.password = c.password || '';
  this.domain = c.domain || '';
  this.tlsVerify = !!c.tlsVerify;
  this.timeout = c.timeout || 15000;

  this.client = null;
  this.shares = [];
  this.serverInfo = '';
  this.capacity = null;
  this.homePath = '/';
  this.detectedProtocols = [];
}

NetFsSession.prototype.connect = function () {
  var self = this;
  if (!this.host) {
    return Promise.reject(streamUtil.makeError('bad_request', 'Host / IP is required'));
  }

  var resolveProto =
    this.protocol && this.protocol !== 'auto'
      ? Promise.resolve(this.protocol)
      : discover.probeHost(this.net, this.host, { port: this.port }).then(function (open) {
          self.detectedProtocols = open.map(function (x) { return x.protocol; });
          if (open.length === 0) {
            throw streamUtil.makeError('network', 'No supported file service responded on ' + self.host);
          }
          self.protocol = open[0].protocol;
          self.port = open[0].port;
          return self.protocol;
        });

  return resolveProto.then(function (proto) {
    if (self.detectedProtocols.indexOf(proto) < 0) self.detectedProtocols.unshift(proto);
    if (proto === 'smb') return self._connectSmb();
    if (proto === 'webdav' || proto === 'webdavs') return self._connectWebDav(proto === 'webdavs');
    if (proto === 'ftp' || proto === 'ftps') return self._connectFtp(proto === 'ftps');
    if (proto === 'sftp') return self._connectSftp();
    if (proto === 'nfs') return self._connectNfs();
    if (proto === 's3') return self._connectS3();
    throw streamUtil.makeError('bad_request', 'Unsupported protocol: ' + proto);
  });
};

NetFsSession.prototype._connectSmb = function () {
  var self = this;
  var cli = new smbMod.SmbClient(this.net, {
    host: this.host,
    port: this.port || 445,
    username: this.username,
    password: this.password,
    domain: this.domain,
    share: this.share,
    timeout: this.timeout,
  });
  this.client = cli;
  return cli.connect().then(function (info) {
    self.serverInfo = 'SMB ' + info.dialect + (info.signingRequired ? ' (Signed)' : '');
    return cli
      .listShares()
      .catch(function () {
        return [];
      })
      .then(function (shares) {
        self.shares = shares.filter(function (s) {
          return s.type === 'disk' && !s.special;
        });
        var targetShare = self.share || (self.shares[0] && self.shares[0].name) || '';
        if (!targetShare) {
          return self._summary();
        }
        return cli.useShare(targetShare).then(function () {
          self.share = targetShare;
          return cli.statFs().then(function (cap) {
            self.capacity = cap;
            return self._summary();
          });
        });
      });
  });
};

NetFsSession.prototype._connectWebDav = function (tls) {
  var self = this;
  var cli = new webdavMod.WebDavClient(this.net, {
    host: this.host,
    port: this.port || (tls ? 443 : 80),
    tls: tls,
    tlsVerify: this.tlsVerify,
    basePath: this.basePath || '/',
    username: this.username,
    password: this.password,
    timeout: this.timeout,
  });
  this.client = cli;
  return cli.probe().then(function (info) {
    self.serverInfo = info.server || (tls ? 'WebDAVS' : 'WebDAV');
    return cli.statFs('/').then(function (cap) {
      self.capacity = cap;
      return self._summary();
    });
  });
};

NetFsSession.prototype._connectFtp = function (tls) {
  var self = this;
  var cli = new ftpMod.FtpClient(this.net, {
    host: this.host,
    port: this.port || (tls ? 990 : 21),
    tls: tls,
    tlsVerify: this.tlsVerify,
    username: this.username,
    password: this.password,
    timeout: this.timeout,
  });
  this.client = cli;
  return cli.connect().then(function (info) {
    self.serverInfo = info.system || (tls ? 'FTPS' : 'FTP');
    return self._summary();
  });
};

NetFsSession.prototype._connectSftp = function () {
  var self = this;
  var cli = new sftpMod.SftpClient(this.net, {
    host: this.host,
    port: this.port || 22,
    username: this.username || 'root',
    password: this.password,
    timeout: this.timeout,
  });
  this.client = cli;
  return cli.connect().then(function (info) {
    self.serverInfo = info.banner || 'SFTP v3';
    self.homePath = info.homeDir || '/';
    return cli.statFs(self.homePath).then(function (cap) {
      self.capacity = cap;
      return self._summary();
    });
  });
};

NetFsSession.prototype._connectNfs = function () {
  var self = this;
  var cli = new nfsMod.NfsClient(this.net, {
    host: this.host,
    port: this.port || 2049,
    exportPath: this.share || (this.basePath !== '/' ? this.basePath : ''),
    timeout: this.timeout,
  });
  this.client = cli;
  return cli.connect().then(function (info) {
    self.serverInfo = 'NFSv3 (port ' + info.nfsPort + ')';
    self.shares = info.exports || [];
    self.share = info.exportPath || '/';
    return cli.statFs().then(function (cap) {
      self.capacity = cap;
      return self._summary();
    });
  });
};

NetFsSession.prototype._connectS3 = function () {
  var self = this;
  var cli = new s3Mod.S3Client(this.net, {
    host: this.host,
    port: this.port || 9000,
    tls: this.port === 443,
    tlsVerify: this.tlsVerify,
    username: this.username,
    password: this.password,
    region: this.domain || 'us-east-1',
    bucket: this.share,
    timeout: this.timeout,
  });
  this.client = cli;
  return cli
    .listBuckets()
    .then(function (buckets) {
      self.shares = buckets;
      self.serverInfo = 'S3 / MinIO (' + buckets.length + ' buckets)';
      if (!self.share && buckets.length > 0) {
        self.share = buckets[0].name;
        cli.bucket = self.share;
      }
      return self._summary();
    })
    .catch(function (err) {
      // If bucket was specified explicitly, allow direct bucket access even if ListBuckets is restricted
      if (self.share) {
        self.serverInfo = 'S3 / MinIO (' + self.share + ')';
        return self._summary();
      }
      throw err;
    });
};

NetFsSession.prototype._summary = function () {
  return {
    protocol: this.protocol,
    protocolLabel: PROTOCOL_LABELS[this.protocol] || this.protocol,
    host: this.host,
    port: this.port,
    share: this.share,
    basePath: this.basePath,
    homePath: this.homePath,
    serverInfo: this.serverInfo,
    shares: this.shares,
    capacity: this.capacity,
    detectedProtocols: this.detectedProtocols,
  };
};

NetFsSession.prototype.listShares = function () {
  var self = this;
  if (this.protocol === 'smb') {
    return this.client.listShares().then(function (shares) {
      self.shares = shares.filter(function (s) { return s.type === 'disk' && !s.special; });
      return self.shares;
    });
  }
  if (this.protocol === 'nfs') {
    return this.client.listExports().then(function (exps) {
      self.shares = exps;
      return exps;
    });
  }
  if (this.protocol === 's3') {
    return this.client.listBuckets().then(function (buckets) {
      self.shares = buckets;
      return buckets;
    });
  }
  return Promise.resolve([]);
};

NetFsSession.prototype.selectShare = function (name) {
  var self = this;
  if (this.protocol === 'smb') {
    return this.client.useShare(name).then(function () {
      self.share = name;
      return self.client.statFs().then(function (cap) {
        self.capacity = cap;
        return self._summary();
      });
    });
  }
  if (this.protocol === 'nfs') {
    return this.client.mount(name).then(function () {
      self.share = name;
      return self.client.statFs().then(function (cap) {
        self.capacity = cap;
        return self._summary();
      });
    });
  }
  if (this.protocol === 's3') {
    this.share = name;
    this.client.bucket = name;
    return Promise.resolve(this._summary());
  }
  return Promise.resolve(this._summary());
};

NetFsSession.prototype.listDir = function (path, sortBy) {
  if (!this.client) return Promise.reject(streamUtil.makeError('network', 'Not connected'));
  if (this.protocol === 'smb' && !this.share) {
    return Promise.resolve(
      this.shares.map(function (s) {
        return streamUtil.toEntry({ name: s.name, path: '/' + s.name, isDir: true });
      })
    );
  }
  return this.client.listDir(path || '/').then(function (list) {
    return streamUtil.sortEntries(list, sortBy || 'name');
  });
};

NetFsSession.prototype.statFs = function (path) {
  if (!this.client || typeof this.client.statFs !== 'function') return Promise.resolve(null);
  return this.client.statFs(path || '/');
};

NetFsSession.prototype.readFile = function (path, opts) {
  if (!this.client) return Promise.reject(streamUtil.makeError('network', 'Not connected'));
  return this.client.readFile(path, opts);
};

NetFsSession.prototype.readText = function (path, opts) {
  return this.readFile(path, opts).then(function (buf) {
    return bytes.decodeText(buf);
  });
};

NetFsSession.prototype.writeFile = function (path, data, contentType) {
  if (!this.client) return Promise.reject(streamUtil.makeError('network', 'Not connected'));
  return this.client.writeFile(path, data, contentType);
};

NetFsSession.prototype.writeText = function (path, text) {
  return this.writeFile(path, bytes.fromText(String(text || '')), 'text/plain; charset=utf-8');
};

NetFsSession.prototype.mkdir = function (path) {
  if (!this.client) return Promise.reject(streamUtil.makeError('network', 'Not connected'));
  return this.client.mkdir(path);
};

NetFsSession.prototype.rename = function (oldPath, newPath) {
  if (!this.client) return Promise.reject(streamUtil.makeError('network', 'Not connected'));
  return this.client.rename(oldPath, newPath);
};

NetFsSession.prototype.remove = function (path, isDir) {
  if (!this.client) return Promise.reject(streamUtil.makeError('network', 'Not connected'));
  return this.client.remove(path, !!isDir);
};

NetFsSession.prototype.close = function () {
  if (this.client && typeof this.client.close === 'function') {
    this.client.close();
  }
  this.client = null;
};

module.exports = {
  DEFAULT_PORTS: DEFAULT_PORTS,
  PROTOCOL_LABELS: PROTOCOL_LABELS,
  defaultPortFor: defaultPortFor,
  inferFromEndpoint: inferFromEndpoint,
  NetFsSession: NetFsSession,
};
