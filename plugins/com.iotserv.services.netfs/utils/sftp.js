// Pure-JS SSH2 + SFTP v3 client over libs/net TCP and libs/crypto.
// Supports curve25519-sha256 / curve25519-sha256@libssh.org key exchange,
// aes256-ctr / aes128-ctr encryption, hmac-sha2-256 / hmac-sha2-512 / hmac-sha1 MAC,
// password and keyboard-interactive authentication, and full SFTP v3 file operations
// plus OpenSSH statvfs@openssh.com filesystem capacity query.

'use strict';

var bytes = require('./libs/bytes/bytes.js');
var cryptoHash = require('./libs/crypto/hash.js');
var cryptoAes = require('./libs/crypto/aes.js');
var cryptoCurve = require('./libs/crypto/curve25519.js');
var cryptoRand = require('./libs/crypto/random.js');
var streamUtil = require('./stream.js');

var CLIENT_BANNER = 'SSH-2.0-OpenIoTHubNetFS_1.0';

// SSH message numbers
var SSH_MSG_DISCONNECT = 1;
var SSH_MSG_IGNORE = 2;
var SSH_MSG_UNIMPLEMENTED = 3;
var SSH_MSG_DEBUG = 4;
var SSH_MSG_SERVICE_REQUEST = 5;
var SSH_MSG_SERVICE_ACCEPT = 6;
var SSH_MSG_EXT_INFO = 7;
var SSH_MSG_KEXINIT = 20;
var SSH_MSG_NEWKEYS = 21;
var SSH_MSG_KEX_ECDH_INIT = 30;
var SSH_MSG_KEX_ECDH_REPLY = 31;
var SSH_MSG_USERAUTH_REQUEST = 50;
var SSH_MSG_USERAUTH_FAILURE = 51;
var SSH_MSG_USERAUTH_SUCCESS = 52;
var SSH_MSG_USERAUTH_BANNER = 53;
var SSH_MSG_USERAUTH_INFO_REQUEST = 60;
var SSH_MSG_USERAUTH_INFO_RESPONSE = 61;
var SSH_MSG_GLOBAL_REQUEST = 80;
var SSH_MSG_REQUEST_FAILURE = 82;
var SSH_MSG_CHANNEL_OPEN = 90;
var SSH_MSG_CHANNEL_OPEN_CONFIRMATION = 91;
var SSH_MSG_CHANNEL_OPEN_FAILURE = 92;
var SSH_MSG_CHANNEL_WINDOW_ADJUST = 93;
var SSH_MSG_CHANNEL_DATA = 94;
var SSH_MSG_CHANNEL_EXTENDED_DATA = 95;
var SSH_MSG_CHANNEL_EOF = 96;
var SSH_MSG_CHANNEL_CLOSE = 97;
var SSH_MSG_CHANNEL_REQUEST = 98;
var SSH_MSG_CHANNEL_SUCCESS = 99;
var SSH_MSG_CHANNEL_FAILURE = 100;

// SFTP v3 packet types
var FXP_INIT = 1;
var FXP_VERSION = 2;
var FXP_OPEN = 3;
var FXP_CLOSE = 4;
var FXP_READ = 5;
var FXP_WRITE = 6;
var FXP_LSTAT = 7;
var FXP_SETSTAT = 9;
var FXP_OPENDIR = 11;
var FXP_READDIR = 12;
var FXP_REMOVE = 13;
var FXP_MKDIR = 14;
var FXP_RMDIR = 15;
var FXP_REALPATH = 16;
var FXP_STAT = 17;
var FXP_RENAME = 18;
var FXP_STATUS = 101;
var FXP_HANDLE = 102;
var FXP_DATA = 103;
var FXP_NAME = 104;
var FXP_ATTRS = 105;
var FXP_EXTENDED = 200;
var FXP_EXTENDED_REPLY = 201;

var FXF_READ = 0x01;
var FXF_WRITE = 0x02;
var FXF_CREAT = 0x08;
var FXF_TRUNC = 0x10;

var ATTR_SIZE = 0x01;
var ATTR_UIDGID = 0x02;
var ATTR_PERMISSIONS = 0x04;
var ATTR_ACMODTIME = 0x08;
var ATTR_EXTENDED = 0x80000000;

var FX_OK = 0;
var FX_EOF = 1;
var FX_NO_SUCH_FILE = 2;
var FX_PERMISSION_DENIED = 3;

// ------------------------------------------------------------------ SSH wire helpers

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

function w64be(buf, off, val) {
  var hi = Math.floor(val / 4294967296);
  var lo = val % 4294967296;
  w32be(buf, off, hi >>> 0);
  w32be(buf, off + 4, lo >>> 0);
}

function sshU32(val) {
  var b = new Uint8Array(4);
  w32be(b, 0, val >>> 0);
  return b;
}

function sshU64(val) {
  var b = new Uint8Array(8);
  w64be(b, 0, val);
  return b;
}

function sshStr(data) {
  var raw = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  var out = new Uint8Array(4 + raw.length);
  w32be(out, 0, raw.length);
  out.set(raw, 4);
  return out;
}

function sshMpint(rawBytes) {
  var i = 0;
  while (i < rawBytes.length && rawBytes[i] === 0) i++;
  if (i === rawBytes.length) return sshU32(0);
  var needZero = (rawBytes[i] & 0x80) !== 0;
  var slice = rawBytes.subarray(i);
  if (!needZero) return sshStr(slice);
  var padded = new Uint8Array(slice.length + 1);
  padded[0] = 0;
  padded.set(slice, 1);
  return sshStr(padded);
}

function Reader(buf, off) {
  this.buf = buf;
  this.off = off || 0;
}

Reader.prototype.u8 = function () {
  return this.buf[this.off++];
};

Reader.prototype.u32 = function () {
  var v = u32be(this.buf, this.off);
  this.off += 4;
  return v;
};

Reader.prototype.u64 = function () {
  var v = u64be(this.buf, this.off);
  this.off += 8;
  return v;
};

Reader.prototype.bytes = function () {
  var len = this.u32();
  var out = this.buf.slice(this.off, this.off + len);
  this.off += len;
  return out;
};

Reader.prototype.str = function () {
  return bytes.decodeText(this.bytes());
};

// Stateful AES-CTR stream for SSH2 (big-endian 128-bit counter incremented per block)
function AesCtrState(key, iv) {
  this.aes = cryptoAes.create(key);
  this.counter = new Uint8Array(iv.subarray(0, 16));
  this.ks = new Uint8Array(16);
  this.ksPos = 16;
}

AesCtrState.prototype._nextBlock = function () {
  this.aes.encryptBlock(this.counter, 0, this.ks, 0);
  this.ksPos = 0;
  for (var i = 15; i >= 0; i--) {
    this.counter[i] = (this.counter[i] + 1) & 0xff;
    if (this.counter[i] !== 0) break;
  }
};

AesCtrState.prototype.process = function (input) {
  var out = new Uint8Array(input.length);
  for (var i = 0; i < input.length; i++) {
    if (this.ksPos >= 16) this._nextBlock();
    out[i] = input[i] ^ this.ks[this.ksPos++];
  }
  return out;
};

function negotiateAlgo(clientList, serverList) {
  var serverSet = {};
  for (var i = 0; i < serverList.length; i++) serverSet[serverList[i]] = true;
  for (var j = 0; j < clientList.length; j++) {
    if (serverSet[clientList[j]]) return clientList[j];
  }
  return null;
}

var CLIENT_KEX = ['curve25519-sha256', 'curve25519-sha256@libssh.org'];
var CLIENT_HOSTKEY = ['ssh-ed25519', 'rsa-sha2-256', 'rsa-sha2-512', 'ecdsa-sha2-nistp256', 'ssh-rsa'];
var CLIENT_CIPHER = ['aes128-ctr', 'aes256-ctr'];
var CLIENT_MAC = ['hmac-sha2-256', 'hmac-sha2-512', 'hmac-sha1'];

function macSpec(name) {
  if (name === 'hmac-sha2-512') return { alg: 'sha512', keyLen: 64, macLen: 64 };
  if (name === 'hmac-sha1') return { alg: 'sha1', keyLen: 20, macLen: 20 };
  return { alg: 'sha256', keyLen: 32, macLen: 32 };
}

function cipherKeyLen(name) {
  return name === 'aes256-ctr' ? 32 : 16;
}

function deriveSshKey(kMpint, h, letter, sessionId, needed) {
  var base = bytes.concat(kMpint, h);
  var key = cryptoHash.sha256(bytes.concat(base, new Uint8Array([letter.charCodeAt(0)]), sessionId));
  while (key.length < needed) {
    key = bytes.concat(key, cryptoHash.sha256(bytes.concat(base, key)));
  }
  return key.subarray(0, needed);
}

// ------------------------------------------------------------------ SFTP Client

function SftpClient(netClient, opts) {
  var o = opts || {};
  this.net = netClient;
  this.host = o.host;
  this.port = o.port || 22;
  this.username = o.username || 'root';
  this.password = o.password || '';
  this.timeout = o.timeout || 15000;

  this.stream = null;
  this.txSeq = 0;
  this.rxSeq = 0;
  this.txCipher = null;
  this.rxCipher = null;
  this.txMac = null;
  this.rxMac = null;
  this.sessionId = null;
  this.serverBanner = '';

  this.localChannel = 0;
  this.remoteChannel = 0;
  this.remoteWindow = 0;
  this.remoteMaxPacket = 32768;
  this.localWindow = 2 * 1024 * 1024;
  this.sftpBuf = new Uint8Array(0);
  this.reqId = 1;
  this.sftpExtensions = {};
  this.homeDir = '/';
  this.connected = false;
}

SftpClient.prototype._sendPacket = function (payload) {
  var blockSize = this.txCipher ? 16 : 8;
  var padLen = blockSize - ((payload.length + 5) % blockSize);
  if (padLen < 4) padLen += blockSize;
  var pktLen = payload.length + padLen + 1;
  var plain = new Uint8Array(4 + pktLen);
  w32be(plain, 0, pktLen);
  plain[4] = padLen;
  plain.set(payload, 5);
  plain.set(cryptoRand.bytes(padLen), 5 + payload.length);

  var mac = new Uint8Array(0);
  if (this.txMac) {
    mac = cryptoHash.hmac(this.txMac.alg, this.txMac.key, bytes.concat(sshU32(this.txSeq), plain));
  }
  var wire = this.txCipher ? this.txCipher.process(plain) : plain;
  this.txSeq = (this.txSeq + 1) >>> 0;
  this.stream.write(mac.length ? bytes.concat(wire, mac) : wire);
};

SftpClient.prototype._readPacket = function (timeoutMs) {
  var self = this;
  var t = timeoutMs || this.timeout;
  var firstBlockSize = this.rxCipher ? 16 : 4;

  return this.stream.readExact(firstBlockSize, t).then(function (encFirst) {
    var decFirst = self.rxCipher ? self.rxCipher.process(encFirst) : encFirst;
    var pktLen = u32be(decFirst, 0);
    if (pktLen < 2 || 4 + pktLen < firstBlockSize || pktLen > 4 * 1024 * 1024) {
      throw streamUtil.makeError('protocol', 'Invalid SSH packet length: ' + pktLen);
    }
    var remBody = 4 + pktLen - firstBlockSize;
    var macLen = self.rxMac ? self.rxMac.macLen : 0;
    return self.stream.readExact(remBody + macLen, t).then(function (rest) {
      var encRest = rest.subarray(0, remBody);
      var rxMacBytes = macLen ? rest.subarray(remBody) : null;
      var decRest = self.rxCipher ? self.rxCipher.process(encRest) : encRest;
      var plain = bytes.concat(decFirst, decRest);
      if (self.rxMac) {
        var expected = cryptoHash.hmac(self.rxMac.alg, self.rxMac.key, bytes.concat(sshU32(self.rxSeq), plain));
        var diff = 0;
        for (var i = 0; i < expected.length; i++) diff |= expected[i] ^ rxMacBytes[i];
        if (diff !== 0) {
          throw streamUtil.makeError('protocol', 'SSH MAC verification failed');
        }
      }
      self.rxSeq = (self.rxSeq + 1) >>> 0;
      var padLen = plain[4];
      var payload = plain.slice(5, 4 + pktLen - padLen);
      var type = payload[0];
      if (type === SSH_MSG_IGNORE || type === SSH_MSG_DEBUG || type === SSH_MSG_EXT_INFO) {
        return self._readPacket(t);
      }
      if (type === SSH_MSG_GLOBAL_REQUEST) {
        // Reply with SSH_MSG_REQUEST_FAILURE if want_reply is true
        var r = new Reader(payload, 1);
        r.str();
        if (r.u8()) self._sendPacket(new Uint8Array([SSH_MSG_REQUEST_FAILURE]));
        return self._readPacket(t);
      }
      if (type === SSH_MSG_DISCONNECT) {
        var dr = new Reader(payload, 1);
        var reason = dr.u32();
        var desc = dr.str();
        throw streamUtil.makeError('eof', 'SSH disconnected (' + reason + '): ' + desc);
      }
      return payload;
    });
  });
};

SftpClient.prototype._buildKexInit = function () {
  return bytes.concat(
    new Uint8Array([SSH_MSG_KEXINIT]),
    cryptoRand.bytes(16),
    sshStr(CLIENT_KEX.join(',')),
    sshStr(CLIENT_HOSTKEY.join(',')),
    sshStr(CLIENT_CIPHER.join(',')),
    sshStr(CLIENT_CIPHER.join(',')),
    sshStr(CLIENT_MAC.join(',')),
    sshStr(CLIENT_MAC.join(',')),
    sshStr('none'),
    sshStr('none'),
    sshStr(''),
    sshStr(''),
    new Uint8Array([0]),
    sshU32(0)
  );
};

SftpClient.prototype._parseKexInit = function (payload) {
  var r = new Reader(payload, 17);
  return {
    kex: r.str().split(','),
    hostKey: r.str().split(','),
    cipherC2S: r.str().split(','),
    cipherS2C: r.str().split(','),
    macC2S: r.str().split(','),
    macS2C: r.str().split(','),
  };
};

SftpClient.prototype.connect = function () {
  var self = this;
  var clientKexPayload;
  var serverKexPayload;
  var chosenCipherC2S;
  var chosenCipherS2C;
  var chosenMacC2S;
  var chosenMacS2C;
  var keyPair;

  return cryptoRand
    .ready(this.net && this.net.link)
    .then(function () {
      return streamUtil.TcpStream.connect(self.net, self.host, self.port, { timeout: self.timeout });
    })
    .then(function (s) {
      self.stream = s;
      // Read SSH banner (skip optional pre-banner lines)
      function readBanner() {
        return self.stream.readLine(self.timeout).then(function (line) {
          if (line.indexOf('SSH-') === 0) return line.trim();
          return readBanner();
        });
      }
      self.stream.write(bytes.fromText(CLIENT_BANNER + '\r\n'));
      return readBanner();
    })
    .then(function (banner) {
      self.serverBanner = banner;
      clientKexPayload = self._buildKexInit();
      self._sendPacket(clientKexPayload);
      return self._readPacket(self.timeout);
    })
    .then(function (pkt) {
      if (pkt[0] !== SSH_MSG_KEXINIT) {
        throw streamUtil.makeError('protocol', 'Expected SSH_MSG_KEXINIT, got ' + pkt[0]);
      }
      serverKexPayload = pkt;
      var sKex = self._parseKexInit(pkt);
      var kexAlg = negotiateAlgo(CLIENT_KEX, sKex.kex);
      chosenCipherC2S = negotiateAlgo(CLIENT_CIPHER, sKex.cipherC2S);
      chosenCipherS2C = negotiateAlgo(CLIENT_CIPHER, sKex.cipherS2C);
      chosenMacC2S = negotiateAlgo(CLIENT_MAC, sKex.macC2S);
      chosenMacS2C = negotiateAlgo(CLIENT_MAC, sKex.macS2C);
      if (!kexAlg || !chosenCipherC2S || !chosenCipherS2C || !chosenMacC2S || !chosenMacS2C) {
        throw streamUtil.makeError('protocol', 'No compatible SSH2 algorithms negotiated');
      }

      keyPair = cryptoCurve.x25519.keyPair();
      self._sendPacket(bytes.concat(new Uint8Array([SSH_MSG_KEX_ECDH_INIT]), sshStr(keyPair.publicKey)));
      return self._readPacket(self.timeout);
    })
    .then(function (pkt) {
      if (pkt[0] !== SSH_MSG_KEX_ECDH_REPLY) {
        throw streamUtil.makeError('protocol', 'Expected SSH_MSG_KEX_ECDH_REPLY, got ' + pkt[0]);
      }
      var r = new Reader(pkt, 1);
      var hostKeyBlob = r.bytes();
      var serverPub = r.bytes();
      // signature blob follows (host key accepted per user session)
      r.bytes();

      var shared = cryptoCurve.x25519.sharedKey(keyPair.secretKey, serverPub);
      var kMpint = sshMpint(shared);
      var exchangeHash = cryptoHash.sha256(
        bytes.concat(
          sshStr(CLIENT_BANNER),
          sshStr(self.serverBanner),
          sshStr(clientKexPayload),
          sshStr(serverKexPayload),
          sshStr(hostKeyBlob),
          sshStr(keyPair.publicKey),
          sshStr(serverPub),
          kMpint
        )
      );
      if (!self.sessionId) self.sessionId = exchangeHash;

      self._sendPacket(new Uint8Array([SSH_MSG_NEWKEYS]));
      return self._readPacket(self.timeout).then(function (nk) {
        if (nk[0] !== SSH_MSG_NEWKEYS) {
          throw streamUtil.makeError('protocol', 'Expected SSH_MSG_NEWKEYS, got ' + nk[0]);
        }
        var ivC2S = deriveSshKey(kMpint, exchangeHash, 'A', self.sessionId, 16);
        var ivS2C = deriveSshKey(kMpint, exchangeHash, 'B', self.sessionId, 16);
        var keyC2S = deriveSshKey(kMpint, exchangeHash, 'C', self.sessionId, cipherKeyLen(chosenCipherC2S));
        var keyS2C = deriveSshKey(kMpint, exchangeHash, 'D', self.sessionId, cipherKeyLen(chosenCipherS2C));
        var mC2S = macSpec(chosenMacC2S);
        var mS2C = macSpec(chosenMacS2C);
        var macKeyC2S = deriveSshKey(kMpint, exchangeHash, 'E', self.sessionId, mC2S.keyLen);
        var macKeyS2C = deriveSshKey(kMpint, exchangeHash, 'F', self.sessionId, mS2C.keyLen);

        self.txCipher = new AesCtrState(keyC2S, ivC2S);
        self.rxCipher = new AesCtrState(keyS2C, ivS2C);
        self.txMac = { alg: mC2S.alg, macLen: mC2S.macLen, key: macKeyC2S };
        self.rxMac = { alg: mS2C.alg, macLen: mS2C.macLen, key: macKeyS2C };
      });
    })
    .then(function () {
      return self._authenticate();
    })
    .then(function () {
      return self._openSftpSubsystem();
    })
    .then(function () {
      return self.realpath('.').catch(function () {
        return '/';
      });
    })
    .then(function (home) {
      self.homeDir = home || '/';
      self.connected = true;
      return {
        banner: self.serverBanner,
        homeDir: self.homeDir,
        extensions: Object.keys(self.sftpExtensions),
      };
    });
};

SftpClient.prototype._authenticate = function () {
  var self = this;
  this._sendPacket(bytes.concat(new Uint8Array([SSH_MSG_SERVICE_REQUEST]), sshStr('ssh-userauth')));
  return this._readPacket(this.timeout)
    .then(function (pkt) {
      if (pkt[0] !== SSH_MSG_SERVICE_ACCEPT) {
        throw streamUtil.makeError('auth', 'SSH ssh-userauth service rejected');
      }
      // Try password auth first
      self._sendPacket(
        bytes.concat(
          new Uint8Array([SSH_MSG_USERAUTH_REQUEST]),
          sshStr(self.username),
          sshStr('ssh-connection'),
          sshStr('password'),
          new Uint8Array([0]),
          sshStr(self.password)
        )
      );
      return self._waitAuth(true);
    });
};

SftpClient.prototype._waitAuth = function (allowKbdInteractive) {
  var self = this;
  return this._readPacket(this.timeout).then(function (pkt) {
    if (pkt[0] === SSH_MSG_USERAUTH_BANNER) {
      return self._waitAuth(allowKbdInteractive);
    }
    if (pkt[0] === SSH_MSG_USERAUTH_SUCCESS) {
      return;
    }
    if (pkt[0] === SSH_MSG_USERAUTH_INFO_REQUEST) {
      var r = new Reader(pkt, 1);
      r.str(); // name
      r.str(); // instruction
      r.str(); // lang
      var numPrompts = r.u32();
      var parts = [new Uint8Array([SSH_MSG_USERAUTH_INFO_RESPONSE]), sshU32(numPrompts)];
      for (var i = 0; i < numPrompts; i++) parts.push(sshStr(self.password));
      self._sendPacket(bytes.concat.apply(null, parts));
      return self._waitAuth(false);
    }
    if (pkt[0] === SSH_MSG_USERAUTH_FAILURE) {
      var fr = new Reader(pkt, 1);
      var methods = fr.str();
      if (allowKbdInteractive && methods.indexOf('keyboard-interactive') >= 0) {
        self._sendPacket(
          bytes.concat(
            new Uint8Array([SSH_MSG_USERAUTH_REQUEST]),
            sshStr(self.username),
            sshStr('ssh-connection'),
            sshStr('keyboard-interactive'),
            sshStr(''),
            sshStr('')
          )
        );
        return self._waitAuth(false);
      }
      throw streamUtil.makeError('auth', 'SSH/SFTP authentication failed (allowed: ' + methods + ')');
    }
    throw streamUtil.makeError('auth', 'Unexpected SSH auth packet: ' + pkt[0]);
  });
};

SftpClient.prototype._openSftpSubsystem = function () {
  var self = this;
  this._sendPacket(
    bytes.concat(
      new Uint8Array([SSH_MSG_CHANNEL_OPEN]),
      sshStr('session'),
      sshU32(this.localChannel),
      sshU32(this.localWindow),
      sshU32(32768)
    )
  );
  return this._readPacket(this.timeout)
    .then(function (pkt) {
      if (pkt[0] === SSH_MSG_CHANNEL_OPEN_FAILURE) {
        throw streamUtil.makeError('protocol', 'SSH session channel open failed');
      }
      if (pkt[0] !== SSH_MSG_CHANNEL_OPEN_CONFIRMATION) {
        throw streamUtil.makeError('protocol', 'Expected CHANNEL_OPEN_CONFIRMATION, got ' + pkt[0]);
      }
      var r = new Reader(pkt, 1);
      r.u32(); // recipient channel
      self.remoteChannel = r.u32();
      self.remoteWindow = r.u32();
      self.remoteMaxPacket = Math.min(r.u32() || 32768, 32768);

      self._sendPacket(
        bytes.concat(
          new Uint8Array([SSH_MSG_CHANNEL_REQUEST]),
          sshU32(self.remoteChannel),
          sshStr('subsystem'),
          new Uint8Array([1]), // want_reply
          sshStr('sftp')
        )
      );
      function waitSub() {
        return self._readPacket(self.timeout).then(function (p) {
          if (p[0] === SSH_MSG_CHANNEL_WINDOW_ADJUST) {
            var wr = new Reader(p, 5);
            self.remoteWindow += wr.u32();
            return waitSub();
          }
          if (p[0] === SSH_MSG_CHANNEL_SUCCESS) return;
          if (p[0] === SSH_MSG_CHANNEL_FAILURE) {
            throw streamUtil.makeError('protocol', 'SFTP subsystem not enabled on SSH server');
          }
          return waitSub();
        });
      }
      return waitSub();
    })
    .then(function () {
      // Send SFTP FXP_INIT (version 3)
      self._sendSftpFrame(bytes.concat(new Uint8Array([FXP_INIT]), sshU32(3)));
      return self._readSftpFrame();
    })
    .then(function (frame) {
      if (frame[0] !== FXP_VERSION) {
        throw streamUtil.makeError('protocol', 'Expected SFTP FXP_VERSION, got ' + frame[0]);
      }
      var r = new Reader(frame, 1);
      r.u32(); // version
      while (r.off + 8 <= frame.length) {
        var extName = r.str();
        var extData = r.str();
        self.sftpExtensions[extName] = extData;
      }
    });
};

SftpClient.prototype._sendChannelData = function (data) {
  var offset = 0;
  var maxChunk = Math.max(4096, Math.min(this.remoteMaxPacket - 64, 30000));
  while (offset < data.length) {
    var slice = data.subarray(offset, Math.min(offset + maxChunk, data.length));
    this._sendPacket(
      bytes.concat(new Uint8Array([SSH_MSG_CHANNEL_DATA]), sshU32(this.remoteChannel), sshStr(slice))
    );
    this.remoteWindow = Math.max(0, this.remoteWindow - slice.length);
    offset += slice.length;
  }
};

SftpClient.prototype._sendSftpFrame = function (payload) {
  var frame = new Uint8Array(4 + payload.length);
  w32be(frame, 0, payload.length);
  frame.set(payload, 4);
  this._sendChannelData(frame);
};

SftpClient.prototype._readSftpFrame = function () {
  var self = this;
  function step() {
    if (self.sftpBuf.length >= 4) {
      var len = u32be(self.sftpBuf, 0);
      if (self.sftpBuf.length >= 4 + len) {
        var frame = self.sftpBuf.slice(4, 4 + len);
        self.sftpBuf = self.sftpBuf.subarray(4 + len);
        return Promise.resolve(frame);
      }
    }
    return self._readPacket(self.timeout).then(function (pkt) {
      var type = pkt[0];
      if (type === SSH_MSG_CHANNEL_DATA) {
        var r = new Reader(pkt, 5);
        var chunk = r.bytes();
        self.sftpBuf = self.sftpBuf.length ? bytes.concat(self.sftpBuf, chunk) : chunk;
        self.localWindow -= chunk.length;
        if (self.localWindow < 512 * 1024) {
          var add = 1024 * 1024;
          self.localWindow += add;
          self._sendPacket(
            bytes.concat(new Uint8Array([SSH_MSG_CHANNEL_WINDOW_ADJUST]), sshU32(self.remoteChannel), sshU32(add))
          );
        }
        return step();
      }
      if (type === SSH_MSG_CHANNEL_WINDOW_ADJUST) {
        var wr = new Reader(pkt, 5);
        self.remoteWindow += wr.u32();
        return step();
      }
      if (type === SSH_MSG_CHANNEL_EXTENDED_DATA) {
        return step();
      }
      if (type === SSH_MSG_CHANNEL_EOF || type === SSH_MSG_CHANNEL_CLOSE) {
        throw streamUtil.makeError('eof', 'SFTP channel closed');
      }
      return step();
    });
  }
  return step();
};

SftpClient.prototype._request = function (type, bodyParts) {
  var id = this.reqId++;
  var payload = bytes.concat.apply(null, [new Uint8Array([type]), sshU32(id)].concat(bodyParts || []));
  this._sendSftpFrame(payload);
  return this._readSftpFrame().then(function (frame) {
    return { type: frame[0], id: u32be(frame, 1), reader: new Reader(frame, 5) };
  });
};

function readAttrs(r) {
  var flags = r.u32();
  var size = 0;
  var mode = 0;
  var mtime = 0;
  if (flags & ATTR_SIZE) size = r.u64();
  if (flags & ATTR_UIDGID) {
    r.u32();
    r.u32();
  }
  if (flags & ATTR_PERMISSIONS) mode = r.u32();
  if (flags & ATTR_ACMODTIME) {
    r.u32(); // atime
    mtime = r.u32() * 1000;
  }
  if (flags & ATTR_EXTENDED) {
    var count = r.u32();
    for (var i = 0; i < count; i++) {
      r.bytes();
      r.bytes();
    }
  }
  var fmt = mode & 0xf000;
  return {
    size: size,
    mode: mode,
    mtime: mtime,
    isDir: fmt === 0x4000,
    isSymlink: fmt === 0xa000,
  };
}

function checkStatus(resp, op) {
  if (resp.type !== FXP_STATUS) return resp;
  var code = resp.reader.u32();
  var msg = resp.reader.off + 4 <= resp.reader.buf.length ? resp.reader.str() : '';
  if (code === FX_OK) return resp;
  if (code === FX_NO_SUCH_FILE) throw streamUtil.makeError('not_found', msg || 'SFTP file not found');
  if (code === FX_PERMISSION_DENIED) throw streamUtil.makeError('permission', msg || 'SFTP permission denied');
  throw streamUtil.makeError('protocol', 'SFTP ' + op + ' failed (' + code + '): ' + msg);
}

SftpClient.prototype.realpath = function (path) {
  return this._request(FXP_REALPATH, [sshStr(path || '.')]).then(function (resp) {
    if (resp.type === FXP_NAME) {
      var count = resp.reader.u32();
      if (count > 0) return resp.reader.str();
    }
    checkStatus(resp, 'REALPATH');
    return '/';
  });
};

SftpClient.prototype.listDir = function (path) {
  var self = this;
  var dir = streamUtil.normalizePath(path || '/');
  var entries = [];
  var handle = null;

  return this._request(FXP_OPENDIR, [sshStr(dir)])
    .then(function (resp) {
      if (resp.type !== FXP_HANDLE) checkStatus(resp, 'OPENDIR');
      handle = resp.reader.bytes();
      function nextBatch() {
        return self._request(FXP_READDIR, [sshStr(handle)]).then(function (r) {
          if (r.type === FXP_STATUS) {
            var code = r.reader.u32();
            if (code === FX_EOF) return entries;
            throw streamUtil.makeError('protocol', 'SFTP READDIR failed (' + code + ')');
          }
          if (r.type !== FXP_NAME) return entries;
          var count = r.reader.u32();
          for (var i = 0; i < count; i++) {
            var name = r.reader.str();
            var longname = r.reader.str();
            var attrs = readAttrs(r.reader);
            if (!name || name === '.' || name === '..') continue;
            var isDir = attrs.isDir || (attrs.mode === 0 && longname.charAt(0) === 'd');
            var isSymlink = attrs.isSymlink || (attrs.mode === 0 && longname.charAt(0) === 'l');
            entries.push(
              streamUtil.toEntry({
                name: name,
                path: streamUtil.joinPath(dir, name),
                isDir: isDir,
                isSymlink: isSymlink,
                size: isDir ? 0 : attrs.size,
                mtime: attrs.mtime,
                mode: attrs.mode & 0x0fff,
              })
            );
          }
          return nextBatch();
        });
      }
      return nextBatch();
    })
    .then(
      function (list) {
        return self._request(FXP_CLOSE, [sshStr(handle)]).catch(function () {}).then(function () {
          return list;
        });
      },
      function (err) {
        return (handle ? self._request(FXP_CLOSE, [sshStr(handle)]).catch(function () {}) : Promise.resolve()).then(
          function () {
            throw err;
          }
        );
      }
    );
};

SftpClient.prototype.statFs = function (path) {
  if (!this.sftpExtensions['statvfs@openssh.com']) return Promise.resolve(null);
  return this._request(FXP_EXTENDED, [sshStr('statvfs@openssh.com'), sshStr(streamUtil.normalizePath(path || '/'))])
    .then(function (resp) {
      if (resp.type !== FXP_EXTENDED_REPLY) return null;
      var r = resp.reader;
      r.u64(); // f_bsize
      var frsize = r.u64();
      var blocks = r.u64();
      var bfree = r.u64();
      var bavail = r.u64();
      var total = blocks * frsize;
      var free = bavail * frsize;
      var used = Math.max(0, (blocks - bfree) * frsize);
      return { total: total, used: used, free: free };
    })
    .catch(function () {
      return null;
    });
};

SftpClient.prototype.readFile = function (path, opts) {
  var self = this;
  var o = opts || {};
  var maxBytes = o.maxBytes || 32 * 1024 * 1024;
  var p = streamUtil.normalizePath(path);
  var handle = null;
  var chunks = [];
  var offset = 0;

  return this._request(FXP_OPEN, [sshStr(p), sshU32(FXF_READ), sshU32(0)])
    .then(function (resp) {
      if (resp.type !== FXP_HANDLE) checkStatus(resp, 'OPEN(read)');
      handle = resp.reader.bytes();
      function nextChunk() {
        if (offset >= maxBytes) return Promise.resolve(chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0));
        var want = Math.min(32768, maxBytes - offset);
        return self._request(FXP_READ, [sshStr(handle), sshU64(offset), sshU32(want)]).then(function (r) {
          if (r.type === FXP_STATUS) {
            var code = r.reader.u32();
            if (code === FX_EOF) return chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0);
            throw streamUtil.makeError('protocol', 'SFTP READ failed (' + code + ')');
          }
          if (r.type !== FXP_DATA) {
            return chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0);
          }
          var data = r.reader.bytes();
          if (data.length === 0) return chunks.length ? bytes.concat.apply(null, chunks) : new Uint8Array(0);
          chunks.push(data);
          offset += data.length;
          return nextChunk();
        });
      }
      return nextChunk();
    })
    .then(
      function (data) {
        return self._request(FXP_CLOSE, [sshStr(handle)]).catch(function () {}).then(function () {
          return data;
        });
      },
      function (err) {
        return (handle ? self._request(FXP_CLOSE, [sshStr(handle)]).catch(function () {}) : Promise.resolve()).then(
          function () {
            throw err;
          }
        );
      }
    );
};

SftpClient.prototype.writeFile = function (path, data) {
  var self = this;
  var p = streamUtil.normalizePath(path);
  var payload = typeof data === 'string' ? bytes.fromText(data) : bytes.of(data);
  var handle = null;
  var offset = 0;

  return this._request(FXP_OPEN, [sshStr(p), sshU32(FXF_WRITE | FXF_CREAT | FXF_TRUNC), sshU32(0)])
    .then(function (resp) {
      if (resp.type !== FXP_HANDLE) checkStatus(resp, 'OPEN(write)');
      handle = resp.reader.bytes();
      function nextChunk() {
        if (offset >= payload.length) return Promise.resolve({ ok: true, bytes: payload.length });
        var slice = payload.subarray(offset, Math.min(offset + 28672, payload.length));
        return self._request(FXP_WRITE, [sshStr(handle), sshU64(offset), sshStr(slice)]).then(function (r) {
          checkStatus(r, 'WRITE');
          offset += slice.length;
          return nextChunk();
        });
      }
      return nextChunk();
    })
    .then(
      function (res) {
        return self._request(FXP_CLOSE, [sshStr(handle)]).catch(function () {}).then(function () {
          return res;
        });
      },
      function (err) {
        return (handle ? self._request(FXP_CLOSE, [sshStr(handle)]).catch(function () {}) : Promise.resolve()).then(
          function () {
            throw err;
          }
        );
      }
    );
};

SftpClient.prototype.mkdir = function (path) {
  return this._request(FXP_MKDIR, [sshStr(streamUtil.normalizePath(path)), sshU32(0)]).then(function (resp) {
    checkStatus(resp, 'MKDIR');
    return { ok: true };
  });
};

SftpClient.prototype.rename = function (oldPath, newPath) {
  return this._request(FXP_RENAME, [
    sshStr(streamUtil.normalizePath(oldPath)),
    sshStr(streamUtil.normalizePath(newPath)),
  ]).then(function (resp) {
    checkStatus(resp, 'RENAME');
    return { ok: true };
  });
};

SftpClient.prototype.remove = function (path, isDir) {
  var self = this;
  var p = streamUtil.normalizePath(path);
  if (!isDir) {
    return this._request(FXP_REMOVE, [sshStr(p)]).then(function (resp) {
      checkStatus(resp, 'REMOVE');
      return { ok: true };
    });
  }
  return this._request(FXP_RMDIR, [sshStr(p)]).then(function (resp) {
    if (resp.type === FXP_STATUS && u32be(resp.reader.buf, 5) === FX_OK) return { ok: true };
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
        return self._request(FXP_RMDIR, [sshStr(p)]).then(function (r2) {
          checkStatus(r2, 'RMDIR');
          return { ok: true };
        });
      });
    });
  });
};

SftpClient.prototype.close = function () {
  this.connected = false;
  if (this.stream) {
    try {
      this._sendPacket(bytes.concat(new Uint8Array([SSH_MSG_CHANNEL_CLOSE]), sshU32(this.remoteChannel)));
    } catch (_) {}
    this.stream.close();
    this.stream = null;
  }
};

module.exports = {
  SftpClient: SftpClient,
};
