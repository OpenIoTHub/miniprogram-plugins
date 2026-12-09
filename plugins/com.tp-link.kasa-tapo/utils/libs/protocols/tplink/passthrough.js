// The AES transport of older Tapo firmware: an RSA handshake that hands over
// an AES-128-CBC key, a login_device with the hashed account, then every
// request wrapped in securePassthrough and sent with the session token.

'use strict';

var util = require('../../crypto/util.js');
var hash = require('../../crypto/hash.js');
var aes = require('../../crypto/aes.js');
var random = require('../../crypto/random.js');
var rsa = require('./rsa.js');
var klap = require('./klap.js');

var TransportError = klap.TransportError;
var ONE_DAY_S = 86400;
var EXPIRY_MARGIN_S = 20 * 60;
var HEADERS = { 'Content-Type': 'application/json', requestByApp: 'true', Accept: 'application/json' };
var TAPO_DEFAULT = { username: 'test@tp-link.net', password: 'test' };

// error_code values (python-kasa SmartErrorCode).
var AUTH_ERRORS = [-1501, 1111, -1005, 1100, 1003, -40412];
var RETRY_ERRORS = [1002, 1112, -1001, 9999, -40401, -40413];
var LOGIN_ERROR = -1501;

function sha1Hex(text) {
  return util.toHex(hash.sha1(util.fromText(text)));
}

function base64Text(text) {
  return util.toBase64(util.fromText(text));
}

/** The login_device parameters of an account; version 2 hashes the password too. */
function loginParams(credentials, loginVersion) {
  var params = { username: base64Text(sha1Hex(credentials.username || '')) };
  if (loginVersion === 2) params.password2 = base64Text(sha1Hex(credentials.password || ''));
  else params.password = base64Text(credentials.password || '');
  return params;
}

function errorOf(code, what, host) {
  var message = what + ' failed on ' + host + ' (error_code ' + code + ')';
  if (AUTH_ERRORS.indexOf(code) >= 0) return TransportError('auth', message, { errorCode: code });
  if (RETRY_ERRORS.indexOf(code) >= 0) return TransportError('retry', message, { errorCode: code });
  return TransportError('device', message, { errorCode: code });
}

var keyPair = null;

/** One key pair per launch: generating it takes a while. */
function sharedKeyPair() {
  if (!keyPair) keyPair = rsa.generate(1024);
  return keyPair;
}

function cookieOf(response, names) {
  var values = response.headerValues('set-cookie');
  for (var n = 0; n < names.length; n++) {
    for (var i = 0; i < values.length; i++) {
      var parts = values[i].split(';');
      for (var j = 0; j < parts.length; j++) {
        var pair = parts[j].trim();
        if (pair.indexOf(names[n] + '=') === 0) return pair.slice(names[n].length + 1);
      }
    }
  }
  return null;
}

/**
 * The AES transport to one device. `options`: `http` (a libs/net client),
 * `link` (for the random source), `host`, `port` (80), `loginVersion`,
 * `credentials` ({ username, password } or null), `timeout`, `tls`.
 */
function AesTransport(options) {
  this.http = options.http;
  this.link = options.link;
  this.host = options.host;
  this.port = options.port || (options.tls ? 443 : 80);
  this.tls = options.tls || undefined;
  this.loginVersion = options.loginVersion || null;
  this.credentials = options.credentials || null;
  this.timeout = options.timeout || 10000;
  this.cipher = null;
  this.iv = null;
  this.cookie = null;
  this.token = null;
  this.expires = 0;
  this.queue = Promise.resolve();
}

AesTransport.prototype.post = function (body, withToken) {
  var headers = {};
  var names = Object.keys(HEADERS);
  for (var i = 0; i < names.length; i++) headers[names[i]] = HEADERS[names[i]];
  if (this.cookie) headers.Cookie = 'TP_SESSIONID=' + this.cookie;
  return this.http.request({
    host: this.host,
    port: this.port,
    method: 'POST',
    path: '/app',
    query: withToken && this.token ? { token: this.token } : undefined,
    body: util.fromText(JSON.stringify(body)),
    headers: headers,
    timeout: this.timeout,
    tls: this.tls,
  });
};

AesTransport.prototype.handshake = function () {
  var self = this;
  this.cipher = null;
  this.token = null;
  this.cookie = null;
  return random.ready(this.link).then(function () {
    var key = sharedKeyPair();
    return self.post({ method: 'handshake', params: { key: rsa.publicKeyPem(key) } }, false).then(function (response) {
      if (response.status !== 200) throw TransportError('failed', self.host + ' answered ' + response.status + ' to the handshake');
      var answer = response.json();
      if (!answer || answer.error_code !== 0) throw errorOf(answer ? answer.error_code : -1, 'the handshake', self.host);
      var secret = rsa.decrypt(key, util.fromBase64(answer.result.key));
      if (secret.length !== 32) throw TransportError('protocol', self.host + ' sent a session key of ' + secret.length + ' bytes');
      self.cipher = aes.create(secret.subarray(0, 16));
      self.iv = new Uint8Array(secret.subarray(16, 32));
      self.cookie = cookieOf(response, ['TP_SESSIONID', 'SESSIONID']);
      var timeout = parseInt(cookieOf(response, ['TIMEOUT']) || '', 10) || ONE_DAY_S;
      self.expires = Date.now() + (timeout - EXPIRY_MARGIN_S) * 1000;
    });
  });
};

AesTransport.prototype.encrypt = function (text) {
  return util.toBase64(aes.cbc.encrypt(this.cipher, this.iv, util.fromText(text)));
};

AesTransport.prototype.decrypt = function (text) {
  return util.toText(aes.cbc.decrypt(this.cipher, this.iv, util.fromBase64(text)));
};

/** Sends `request` (a JSON value) in securePassthrough and resolves with the inner answer. */
AesTransport.prototype.passthrough = function (request) {
  var self = this;
  var body = { method: 'securePassthrough', params: { request: this.encrypt(JSON.stringify(request)) } };
  return this.post(body, true).then(function (response) {
    if (response.status !== 200) throw TransportError('failed', self.host + ' answered ' + response.status + ' to securePassthrough');
    var outer = response.json();
    if (!outer || outer.error_code !== 0) throw errorOf(outer ? outer.error_code : -1, 'securePassthrough', self.host);
    var raw = outer.result && outer.result.response;
    if (typeof raw !== 'string') throw TransportError('protocol', self.host + ' sent no securePassthrough response');
    try {
      return JSON.parse(self.decrypt(raw));
    } catch (error) {
      try {
        return JSON.parse(raw);
      } catch (error2) {
        throw TransportError('protocol', self.host + ' sent a securePassthrough response that does not decrypt');
      }
    }
  });
};

AesTransport.prototype.login = function (credentials) {
  var self = this;
  var account = credentials || { username: '', password: '' };
  return this.passthrough({ method: 'login_device', params: loginParams(account, this.loginVersion), request_time_milis: Date.now() }).then(function (answer) {
    if (!answer || answer.error_code !== 0) throw errorOf(answer ? answer.error_code : -1, 'login_device', self.host);
    self.token = answer.result.token;
  });
};

/** Handshake and login, with the Tapo default account when the user's is refused. */
AesTransport.prototype.connect = function () {
  var self = this;
  return this.handshake()
    .then(function () {
      return self.login(self.credentials);
    })
    .catch(function (error) {
      if (error.errorCode !== LOGIN_ERROR) throw error;
      return self.handshake().then(function () {
        return self.login(TAPO_DEFAULT);
      });
    })
    .catch(function (error) {
      self.cipher = null;
      self.token = null;
      throw error;
    });
};

/** Sends a JSON value and resolves with the JSON answer; one request at a time. */
AesTransport.prototype.send = function (request) {
  var self = this;
  var value = typeof request === 'string' ? JSON.parse(request) : request;
  var run = function () {
    return self.exchange(value, true);
  };
  var result = this.queue.then(run, run);
  this.queue = result.catch(function () {});
  return result;
};

AesTransport.prototype.exchange = function (request, retry) {
  var self = this;
  var ready = this.cipher && this.token && Date.now() < this.expires ? Promise.resolve() : this.connect();
  return ready
    .then(function () {
      return self.passthrough(request);
    })
    .catch(function (error) {
      if (!retry || (error.code !== 'retry' && error.code !== 'auth')) throw error;
      self.cipher = null;
      self.token = null;
      return self.exchange(request, false);
    });
};

AesTransport.prototype.reset = function () {
  this.cipher = null;
  this.token = null;
};

module.exports = {
  AesTransport: AesTransport,
  loginParams: loginParams,
  errorOf: errorOf,
  AUTH_ERRORS: AUTH_ERRORS,
  RETRY_ERRORS: RETRY_ERRORS,
};
