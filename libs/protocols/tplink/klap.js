// KLAP, TP-Link's HTTP transport of newer Kasa and Tapo firmware: two
// handshakes that prove both sides know the hash of the account's e-mail and
// password, then AES-128-CBC messages signed with SHA-256 and numbered by a
// sequence. Version 1 (Kasa IOT over KLAP) hashes with MD5, version 2 (Tapo,
// SMART) with SHA-1 and SHA-256.

'use strict';

var util = require('../../crypto/util.js');
var hash = require('../../crypto/hash.js');
var aes = require('../../crypto/aes.js');
var random = require('../../crypto/random.js');

var SESSION_COOKIE = 'TP_SESSIONID';
var ONE_DAY_S = 86400;
var EXPIRY_MARGIN_S = 20 * 60;

// The pairs the apps fall back to (python-kasa DEFAULT_CREDENTIALS).
var DEFAULTS = [
  { username: 'kasa@tp-link.net', password: 'kasaSetup' },
  { username: 'test@tp-link.net', password: 'test' },
];
var SETUP_PASSWORD = 'kasaSetup';

function TransportError(code, message, extra) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  if (extra) for (var key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) error[key] = extra[key];
  return error;
}

function authHash(version, credentials) {
  var username = util.fromText(credentials.username || '');
  var password = util.fromText(credentials.password || '');
  if (version === 1) return hash.md5(util.concat(hash.md5(username), hash.md5(password)));
  return hash.sha256(util.concat(hash.sha1(username), hash.sha1(password)));
}

function handshake1Hash(version, local, remote, auth) {
  return version === 1 ? hash.sha256(util.concat(local, auth)) : hash.sha256(util.concat(local, remote, auth));
}

function handshake2Hash(version, local, remote, auth) {
  return version === 1 ? hash.sha256(util.concat(remote, auth)) : hash.sha256(util.concat(remote, local, auth));
}

function int32(value) {
  return Uint8Array.from([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

/** The keys of a session after both handshakes. */
function Session(local, remote, auth) {
  var seeds = util.concat(local, remote, auth);
  this.key = hash.sha256(util.concat(util.fromText('lsk'), seeds)).subarray(0, 16);
  var iv = hash.sha256(util.concat(util.fromText('iv'), seeds));
  this.iv = iv.subarray(0, 12);
  this.seq = ((iv[28] << 24) | (iv[29] << 16) | (iv[30] << 8) | iv[31]) | 0;
  this.signature = hash.sha256(util.concat(util.fromText('ldk'), seeds)).subarray(0, 28);
  this.cipher = aes.create(this.key);
}

/** `{ seq, body }`: the next sequence number, and the signature followed by the ciphertext. */
Session.prototype.encrypt = function (text) {
  this.seq = (this.seq + 1) | 0;
  var seq = int32(this.seq);
  var cipher = aes.cbc.encrypt(this.cipher, util.concat(this.iv, seq), util.fromText(text));
  var signature = hash.sha256(util.concat(this.signature, seq, cipher));
  return { seq: this.seq, body: util.concat(signature, cipher) };
};

/** The text of an answer to the request `seq`; null when its signature is wrong. */
Session.prototype.decrypt = function (body, seq) {
  body = util.toBytes(body);
  if (body.length < 48 || (body.length - 32) % 16 !== 0) return null;
  var number = int32(seq);
  var cipher = body.subarray(32);
  if (!util.equal(body.subarray(0, 32), hash.sha256(util.concat(this.signature, number, cipher)))) return null;
  return util.toText(aes.cbc.decrypt(this.cipher, util.concat(this.iv, number), cipher));
};

function cookieOf(response, name) {
  var values = response.headerValues('set-cookie');
  for (var i = 0; i < values.length; i++) {
    var parts = values[i].split(';');
    for (var j = 0; j < parts.length; j++) {
      var pair = parts[j].trim();
      if (pair.indexOf(name + '=') === 0) return pair.slice(name.length + 1);
    }
  }
  return null;
}

/**
 * The KLAP transport to one device. `options`: `http` (a libs/net client),
 * `link` (for the random source), `host`, `port` (80), `version` (1 or 2),
 * `credentials` ({ username, password } or null), `timeout`, `tls`
 * (passed to the HTTP client; true for a device that only speaks HTTPS).
 */
function KlapTransport(options) {
  this.http = options.http;
  this.link = options.link;
  this.host = options.host;
  this.port = options.port || (options.tls ? 443 : 80);
  this.tls = options.tls || undefined;
  this.version = options.version === 1 ? 1 : 2;
  this.credentials = options.credentials || null;
  this.timeout = options.timeout || 10000;
  this.session = null;
  this.cookie = null;
  this.expires = 0;
  this.handshaking = null;
  this.queue = Promise.resolve();
}

/** The auth hashes to try, the user's first. */
KlapTransport.prototype.candidates = function () {
  var version = this.version;
  var given = this.credentials;
  var list = [];
  var seen = {};
  function push(credentials) {
    var auth = authHash(version, credentials);
    var key = util.toHex(auth);
    if (seen[key]) return;
    seen[key] = true;
    list.push({ auth: auth });
  }
  if (given && given.username) {
    push(given);
    push({ username: given.username, password: SETUP_PASSWORD });
    push({ username: given.username.trim().toLowerCase(), password: SETUP_PASSWORD });
  }
  DEFAULTS.forEach(push);
  push({ username: '', password: '' });
  return list;
};

KlapTransport.prototype.post = function (path, body, query) {
  var headers = {};
  if (this.cookie) headers.Cookie = SESSION_COOKIE + '=' + this.cookie;
  return this.http.request({
    host: this.host,
    port: this.port,
    method: 'POST',
    path: path,
    query: query,
    body: body,
    headers: headers,
    timeout: this.timeout,
    tls: this.tls,
  });
};

KlapTransport.prototype.handshake = function () {
  var self = this;
  if (this.handshaking) return this.handshaking;
  this.session = null;
  this.cookie = null;
  this.handshaking = random
    .ready(this.link)
    .then(function () {
      var local = random.bytes(16);
      return self.post('/app/handshake1', local).then(function (response) {
        if (response.status !== 200) throw TransportError('failed', self.host + ' answered ' + response.status + ' to handshake1');
        var body = response.body;
        if (body.length !== 48) throw TransportError('protocol', self.host + ' sent ' + body.length + ' bytes for handshake1');
        var remote = body.subarray(0, 16);
        var server = body.subarray(16);
        self.cookie = cookieOf(response, SESSION_COOKIE);
        var timeout = parseInt(cookieOf(response, 'TIMEOUT') || '', 10) || ONE_DAY_S;
        var candidates = self.candidates();
        var auth = null;
        for (var i = 0; i < candidates.length; i++) {
          if (util.equal(handshake1Hash(self.version, local, remote, candidates[i].auth), server)) {
            auth = candidates[i].auth;
            break;
          }
        }
        if (!auth) {
          throw TransportError('auth', self.host + ' did not accept the TP-Link account; check the e-mail and password (both case-sensitive)');
        }
        return self.post('/app/handshake2', handshake2Hash(self.version, local, remote, auth)).then(function (second) {
          if (second.status !== 200) throw TransportError('failed', self.host + ' answered ' + second.status + ' to handshake2');
          self.session = new Session(local, remote, auth);
          self.expires = Date.now() + (timeout - EXPIRY_MARGIN_S) * 1000;
        });
      });
    })
    .then(
      function () {
        self.handshaking = null;
      },
      function (error) {
        self.handshaking = null;
        self.session = null;
        throw error;
      }
    );
  return this.handshaking;
};

/** Sends a JSON value and resolves with the JSON answer; one request at a time. */
KlapTransport.prototype.send = function (request) {
  var self = this;
  var text = typeof request === 'string' ? request : JSON.stringify(request);
  var run = function () {
    return self.exchange(text, true);
  };
  var result = this.queue.then(run, run);
  this.queue = result.catch(function () {});
  return result;
};

KlapTransport.prototype.exchange = function (text, retry) {
  var self = this;
  var ready = this.session && Date.now() < this.expires ? Promise.resolve() : this.handshake();
  return ready.then(function () {
    var message = self.session.encrypt(text);
    return self.post('/app/request', message.body, { seq: message.seq }).then(function (response) {
      if (response.status === 403 && retry) {
        self.session = null;
        return self.exchange(text, false);
      }
      if (response.status !== 200) throw TransportError('failed', self.host + ' answered ' + response.status + ' to request ' + message.seq);
      var answer = self.session.decrypt(response.body, message.seq);
      if (answer === null) throw TransportError('protocol', self.host + ' sent an answer that is not a KLAP message for request ' + message.seq);
      try {
        return JSON.parse(answer);
      } catch (error) {
        throw TransportError('protocol', self.host + ' sent an answer that is not JSON');
      }
    });
  });
};

KlapTransport.prototype.reset = function () {
  this.session = null;
};

module.exports = {
  KlapTransport: KlapTransport,
  Session: Session,
  authHash: authHash,
  handshake1Hash: handshake1Hash,
  handshake2Hash: handshake2Hash,
  TransportError: TransportError,
  DEFAULTS: DEFAULTS,
};
