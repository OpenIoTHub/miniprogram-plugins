// The SwitchBot Open API v1.1 (https://github.com/OpenWonderLabs/SwitchBotAPI):
// every request carries the open token and a signature of token, time and
// nonce made with the secret; answers wrap the result in { statusCode,
// message, body }, statusCode 100 for success.

'use strict';

var cloud = require('../../cloud/index.js');

var CloudError = cloud.CloudError;
var BASE = 'https://api.switch-bot.com/v1.1';
var STATUS_ERRORS = {
  151: ['bad_request', 'this type of device does not take the command'],
  152: ['not_found', 'the device is not in this SwitchBot account'],
  160: ['unsupported', 'the device does not support the command'],
  161: ['offline', 'the device is offline'],
  171: ['offline', 'the hub of the device is offline'],
  190: ['device_error', 'the device did not take the command; its state may be out of step with the cloud'],
};

/** The `sign` header: base64 of HMAC-SHA256(secret, token + t + nonce), upper case as the API documents. */
function signOf(token, secret, t, nonce) {
  return cloud.sign.hmacSha256Base64(secret, String(token) + String(t) + String(nonce)).toUpperCase();
}

/** One list of the physical devices and the infrared remotes of the account. */
function listOf(body) {
  var out = [];
  var physical = (body && body.deviceList) || [];
  for (var i = 0; i < physical.length; i++) {
    out.push({
      id: String(physical[i].deviceId),
      name: physical[i].deviceName || String(physical[i].deviceId),
      type: physical[i].deviceType || '',
      remote: false,
      hub: physical[i].hubDeviceId || '',
      cloud: physical[i].enableCloudService !== false,
    });
  }
  var remotes = (body && body.infraredRemoteList) || [];
  for (var j = 0; j < remotes.length; j++) {
    out.push({
      id: String(remotes[j].deviceId),
      name: remotes[j].deviceName || String(remotes[j].deviceId),
      type: remotes[j].remoteType || '',
      remote: true,
      hub: remotes[j].hubDeviceId || '',
      cloud: true,
    });
  }
  return out;
}

/**
 * `client` is a libs/cloud client; `options`: `token`, `secret` (from the
 * SwitchBot app: Profile, Preferences, Developer Options), `link` (for
 * random nonces on a container without a generator), `now`.
 */
function Api(client, options) {
  var settings = options || {};
  if (!settings.token || !settings.secret) throw CloudError('bad_request', 'the token and the secret of the SwitchBot app are both needed');
  this.client = client;
  this.token = String(settings.token).trim();
  this.secret = String(settings.secret).trim();
  this.link = settings.link || null;
  this.now = typeof settings.now === 'function' ? settings.now : Date.now;
}

Api.prototype.headers = function () {
  var self = this;
  return cloud.sign.uuid(this.link).then(function (nonce) {
    var t = String(self.now());
    return { Authorization: self.token, sign: signOf(self.token, self.secret, t, nonce), nonce: nonce, t: t };
  });
};

/** Resolves with the `body` of a statusCode 100 answer. */
Api.prototype.call = function (method, path, body) {
  var self = this;
  return this.headers()
    .then(function (headers) {
      var options = { method: method, url: BASE + path, headers: headers };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json; charset=utf8';
        options.json = body;
      }
      return self.client.request(options);
    })
    .then(function (answer) {
      if (answer.status === 401) {
        throw CloudError('unauthorized', 'SwitchBot refused the token and secret, or the account has used its 10000 requests of today', {
          status: 401,
        });
      }
      var value = null;
      try {
        value = answer.json();
      } catch (error) {
        value = null;
      }
      if (!answer.ok) {
        throw CloudError('http_' + answer.status, 'SwitchBot answered ' + answer.status + (value && value.message ? ': ' + value.message : ''), {
          status: answer.status,
        });
      }
      if (!value || value.statusCode !== 100) {
        var code = value ? value.statusCode : null;
        var known = STATUS_ERRORS[code];
        throw CloudError(known ? known[0] : 'failed', known ? known[1] : 'SwitchBot answered ' + ((value && value.message) || 'something unexpected'), {
          statusCode: code,
        });
      }
      return value.body || {};
    });
};

/** [{ id, name, type, remote, hub, cloud }]: physical devices, then infrared remotes. */
Api.prototype.devices = function () {
  return this.call('GET', '/devices').then(listOf);
};

/** The status of a physical device: its own members (power, slidePosition, temperature, …). */
Api.prototype.status = function (id) {
  return this.call('GET', '/devices/' + encodeURIComponent(id) + '/status');
};

/** Sends a command; `parameter` defaults to 'default', `commandType` to 'command' ('customize' for learned buttons). */
Api.prototype.command = function (id, command, parameter, commandType) {
  return this.call('POST', '/devices/' + encodeURIComponent(id) + '/commands', {
    command: command,
    parameter: parameter === undefined ? 'default' : parameter,
    commandType: commandType || 'command',
  });
};

module.exports = {
  Api: Api,
  signOf: signOf,
  listOf: listOf,
  BASE: BASE,
};
