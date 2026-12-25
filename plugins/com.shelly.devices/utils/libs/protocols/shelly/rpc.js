// JSON-RPC 2.0 of the second and later generations (Plus, Pro, Gen3, Gen4):
// over the WebSocket /rpc, which also carries the device's notifications, or
// over HTTP POST /rpc when the WebSocket is down.
//
// Authentication over the WebSocket is a digest inside the frame: a call
// without it is answered with error 401 whose message is the challenge
// (JSON: realm, nonce, nc, algorithm SHA-256); the call is sent again with
// `auth: { realm, username, nonce, cnonce, nc, response, algorithm }`, where
// response = SHA-256(HA1:nonce:nc:cnonce:auth:HA2), HA1 = SHA-256(user:realm:
// password) and HA2 = SHA-256("dummy_method:dummy_uri"). Over HTTP it is
// RFC 7616 Digest with SHA-256, which libs/net answers. The user is always
// `admin`.

'use strict';

var bytes = require('../../bytes/bytes.js');
var net = require('../../net/index.js');
var common = require('./common.js');

var USER = 'admin';
var TIMEOUT = 10000;

function sha256Hex(text) {
  return bytes.toHex(net.hash.sha256(bytes.fromText(text)));
}

var HA2 = null;

/** The digest state of one session: the challenge it answers and the counter. */
function Digest(realm, username, password) {
  this.realm = realm;
  this.username = username;
  this.password = password;
  this.ha1 = sha256Hex(username + ':' + realm + ':' + password);
  this.nonce = '';
  this.nc = 1;
}

/** Takes a challenge from an error 401; throws `unauthorized` for an algorithm other than SHA-256. */
Digest.prototype.challenge = function (challenge) {
  if (challenge.algorithm && String(challenge.algorithm).toUpperCase() !== 'SHA-256') {
    throw common.ShellyError('unauthorized', 'the device asks for ' + challenge.algorithm + ', which is not supported');
  }
  if (challenge.realm && String(challenge.realm) !== this.realm) {
    this.realm = String(challenge.realm);
    this.ha1 = sha256Hex(this.username + ':' + this.realm + ':' + this.password);
  }
  this.nonce = String(challenge.nonce);
  var nc = parseInt(challenge.nc, 10);
  this.nc = isFinite(nc) && nc > 0 ? nc : 1;
};

/** The `auth` member of the next frame. */
Digest.prototype.frame = function () {
  if (HA2 === null) HA2 = sha256Hex('dummy_method:dummy_uri');
  var cnonce = bytes.toBase64(bytes.random(16));
  var response = sha256Hex(this.ha1 + ':' + this.nonce + ':' + this.nc + ':' + cnonce + ':auth:' + HA2);
  var auth = {
    realm: this.realm,
    username: this.username,
    nonce: this.nonce,
    nc: this.nc,
    cnonce: cnonce,
    response: response,
    algorithm: 'SHA-256',
  };
  this.nc += 1;
  return auth;
};

function rpcError(error) {
  var code = error && error.code;
  var message = (error && error.message) || 'the device refused the call';
  if (code === 401) return common.ShellyError('unauthorized', 'the password is missing or wrong', { rpcCode: 401 });
  return common.ShellyError('rpc', message, { rpcCode: code });
}

function parseChallenge(error) {
  try {
    var challenge = JSON.parse(error.message);
    return challenge && challenge.nonce !== undefined ? challenge : null;
  } catch (failure) {
    return null;
  }
}

/**
 * A client of one device. `options`: `client` (net.create(link)), `host`,
 * `port` (80), `password` (or null), `realm` (the device id, from
 * Shelly.GetDeviceInfo's `auth_domain` or `id`), `timeout` (ms).
 *
 *   open()                 → Promise: the WebSocket is open
 *   call(method, params)   → Promise<result>, over the WebSocket when open, else HTTP
 *   onNotification(fn)        fn(method, params) for NotifyStatus, NotifyFullStatus, NotifyEvent, …
 *   onClose(fn)               fn({ code, reason }) when an open WebSocket closes
 *   connected              → whether the WebSocket is open
 *   close()
 */
function RpcClient(options) {
  this.client = options.client;
  this.host = options.host;
  this.port = options.port || 80;
  this.timeout = options.timeout || TIMEOUT;
  this.password = options.password || null;
  this.realm = options.realm || '';
  this.src = 'oih-' + bytes.toHex(bytes.random(6));
  this.socket = null;
  this.connected = false;
  this.nextId = 1;
  this.pending = {};
  this.listeners = { notification: [], close: [] };
  this.digest = this.password ? new Digest(this.realm, USER, this.password) : null;
}

RpcClient.prototype.onNotification = function (listener) {
  if (typeof listener === 'function') this.listeners.notification.push(listener);
};

RpcClient.prototype.onClose = function (listener) {
  if (typeof listener === 'function') this.listeners.close.push(listener);
};

RpcClient.prototype.emit = function (name, a, b) {
  var list = this.listeners[name].slice();
  for (var i = 0; i < list.length; i++) {
    try {
      list[i](a, b);
    } catch (error) {
      // A listener's failure does not stop the others.
    }
  }
};

/** Changes the password (null for none); the next calls use it. */
RpcClient.prototype.setPassword = function (password, realm) {
  this.password = password || null;
  if (realm) this.realm = realm;
  this.digest = this.password ? new Digest(this.realm, USER, this.password) : null;
};

/** Opens the WebSocket. Resolves when it is open; rejects when it cannot be opened. */
RpcClient.prototype.open = function () {
  var self = this;
  if (this.socket) return Promise.resolve();
  return new Promise(function (resolve, reject) {
    var opened = false;
    var socket = self.client.webSocket({ host: self.host, port: self.port, path: '/rpc', timeout: self.timeout });
    self.socket = socket;
    socket.onOpen(function () {
      opened = true;
      self.connected = true;
      resolve();
    });
    socket.onMessage(function (event) {
      if (typeof event.data !== 'string') return;
      var frame;
      try {
        frame = JSON.parse(event.data);
      } catch (error) {
        return;
      }
      self.frame(frame);
    });
    socket.onError(function () {
      // onClose follows with the reason.
    });
    socket.onClose(function (event) {
      if (self.socket === socket) self.socket = null;
      self.connected = false;
      var ids = Object.keys(self.pending);
      for (var i = 0; i < ids.length; i++) {
        var call = self.pending[ids[i]];
        delete self.pending[ids[i]];
        clearTimeout(call.timer);
        call.reject(common.ShellyError('closed', 'the connection to the device closed'));
      }
      if (!opened) {
        reject(common.ShellyError('unreachable', (event && event.reason) || 'the WebSocket did not open'));
        return;
      }
      self.emit('close', { code: event && event.code, reason: event && event.reason });
    });
  });
};

/** One frame from the device: an answer to a call, or a notification. */
RpcClient.prototype.frame = function (frame) {
  if (!frame || typeof frame !== 'object') return;
  if (frame.method && frame.id === undefined) {
    this.emit('notification', frame.method, frame.params);
    return;
  }
  if (frame.method) {
    this.send({ id: frame.id, src: this.src, error: { code: 500, message: 'Not Implemented' } });
    return;
  }
  var call = this.pending[frame.id];
  if (!call) return;
  delete this.pending[frame.id];
  clearTimeout(call.timer);
  call.settle(frame);
};

RpcClient.prototype.send = function (frame) {
  if (!this.socket || !this.connected) return false;
  this.socket.send(JSON.stringify(frame));
  return true;
};

/** One call over the WebSocket, answering an authentication challenge once (twice for a stale nonce). */
RpcClient.prototype.wsCall = function (method, params, retries) {
  var self = this;
  return new Promise(function (resolve, reject) {
    var id = self.nextId++;
    var frame = { id: id, src: self.src, method: method };
    if (params !== undefined && params !== null) frame.params = params;
    if (self.digest && self.digest.nonce) frame.auth = self.digest.frame();
    var call = {
      reject: reject,
      timer: setTimeout(function () {
        delete self.pending[id];
        reject(common.ShellyError('timeout', method + ' had no answer in time'));
      }, self.timeout),
      settle: function (answer) {
        if (answer.result !== undefined || !answer.error) {
          resolve(answer.result === undefined ? null : answer.result);
          return;
        }
        if (answer.error.code === 401 && self.digest && retries > 0) {
          var challenge = parseChallenge(answer.error);
          if (challenge) {
            try {
              self.digest.challenge(challenge);
            } catch (error) {
              reject(error);
              return;
            }
            resolve(self.wsCall(method, params, retries - 1));
            return;
          }
        }
        reject(rpcError(answer.error));
      },
    };
    self.pending[id] = call;
    if (!self.send(frame)) {
      delete self.pending[id];
      clearTimeout(call.timer);
      reject(common.ShellyError('closed', 'the WebSocket is not open'));
    }
  });
};

/** One call over HTTP POST /rpc. */
RpcClient.prototype.httpCall = function (method, params) {
  var frame = { id: this.nextId++, src: this.src, method: method };
  if (params !== undefined && params !== null) frame.params = params;
  return this.client
    .request({
      host: this.host,
      port: this.port,
      method: 'POST',
      path: '/rpc',
      json: frame,
      timeout: this.timeout,
      auth: this.password ? { username: USER, password: this.password } : undefined,
    })
    .then(function (response) {
      if (response.status === 401) throw common.ShellyError('unauthorized', 'the password is missing or wrong');
      var answer = null;
      try {
        answer = response.json();
      } catch (error) {
        answer = null;
      }
      if (answer && answer.error) throw rpcError(answer.error);
      if (!response.ok) {
        if (answer && answer.code !== undefined) throw rpcError(answer);
        throw common.ShellyError('http_' + response.status, method + ' answered ' + response.status);
      }
      if (!answer) return null;
      return answer.result === undefined ? answer : answer.result;
    });
};

RpcClient.prototype.call = function (method, params) {
  if (this.connected) return this.wsCall(method, params, 2);
  return this.httpCall(method, params);
};

RpcClient.prototype.close = function () {
  var socket = this.socket;
  this.socket = null;
  this.connected = false;
  if (socket) socket.close({ code: 1000 });
};

module.exports = {
  USER: USER,
  Digest: Digest,
  RpcClient: RpcClient,
  sha256Hex: sha256Hex,
};
