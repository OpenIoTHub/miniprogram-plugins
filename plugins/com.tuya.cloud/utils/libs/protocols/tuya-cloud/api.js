// The Tuya cloud API of a cloud project on the Tuya Developer Platform
// (https://developer.tuya.com/en/docs/iot/api-request): the project's Access
// ID and Access Secret get a token in simple mode, every request is signed
// with HMAC-SHA256 over the method, the body's SHA-256, the signed headers and
// the path with its query sorted, and answers are { success, code, msg,
// result }. Devices are those of the app accounts linked to the project.

'use strict';

var cloud = require('../../cloud/index.js');

var CloudError = cloud.CloudError;

/** The data centres of the API (Request Structure, Endpoints). */
var REGIONS = [
  { id: 'cn', host: 'openapi.tuyacn.com', name: { en: 'China', zh: '中国' } },
  { id: 'us', host: 'openapi.tuyaus.com', name: { en: 'Western America', zh: '美国西部' } },
  { id: 'us-e', host: 'openapi-ueaz.tuyaus.com', name: { en: 'Eastern America', zh: '美国东部' } },
  { id: 'eu', host: 'openapi.tuyaeu.com', name: { en: 'Central Europe', zh: '欧洲中部' } },
  { id: 'eu-w', host: 'openapi-weaz.tuyaeu.com', name: { en: 'Western Europe', zh: '欧洲西部' } },
  { id: 'in', host: 'openapi.tuyain.com', name: { en: 'India', zh: '印度' } },
  { id: 'sg', host: 'openapi-sg.iotbing.com', name: { en: 'Singapore', zh: '新加坡' } },
];

/** Codes of an expired or invalid token: get one again and repeat the request once. */
var TOKEN_CODES = [1010, 1011, 1012, 1400];

var ERRORS = {
  1001: ['unauthorized', 'the Access Secret is not that of the project'],
  1004: ['unauthorized', 'the signature was refused: check the Access ID and Access Secret'],
  1005: ['unauthorized', 'the Access ID is not that of a project'],
  1013: ['bad_time', 'the clock of the phone is too far from the cloud'],
  1106: ['permission_denied', 'the project may not use this API or this device'],
  1114: ['permission_denied', 'the IP allowlist of the project does not take this address'],
  2007: ['wrong_region', 'the project is in another data centre'],
  28841001: ['not_subscribed', 'the project has no cloud development plan'],
  28841002: ['not_subscribed', 'the cloud development plan of the project has expired'],
  28841101: ['not_subscribed', 'the project has not subscribed to this API'],
  2001: ['offline', 'the device is offline'],
  2003: ['unsupported', 'the device does not have this function'],
  2008: ['unsupported', 'the device does not take this command or value'],
  2009: ['unsupported', 'the API does not support this device'],
  1110: ['busy', 'the cloud is busy; try again later'],
  1111: ['busy', 'the cloud is busy; try again later'],
  1199: ['busy', 'too many requests; try again later'],
};

var PAGE_SIZE = 50;
var MAX_PAGES = 40;
var STATUS_BATCH = 20;

function regionOf(id) {
  for (var i = 0; i < REGIONS.length; i++) if (REGIONS[i].id === id) return REGIONS[i];
  return null;
}

/** The URL of the string to sign: the path, then `key=value` sorted by key and not encoded. */
function signedUrl(path, query) {
  var keys = Object.keys(query || {})
    .filter(function (key) {
      return query[key] !== undefined && query[key] !== null;
    })
    .sort();
  if (keys.length === 0) return path;
  return (
    path +
    '?' +
    keys
      .map(function (key) {
        return key + '=' + query[key];
      })
      .join('&')
  );
}

/**
 * stringToSign: method, SHA-256 of the body (hex), one `name:value` line per
 * signed header, and the URL, joined by line feeds. `headers` is a list of
 * [name, value] in the order of Signature-Headers.
 */
function stringToSign(method, body, headers, url) {
  var lines = '';
  for (var i = 0; i < (headers || []).length; i++) lines += headers[i][0] + ':' + headers[i][1] + '\n';
  return String(method).toUpperCase() + '\n' + cloud.sign.sha256Hex(body || '') + '\n' + lines + '\n' + url;
}

/**
 * The `sign` header: upper-case hex of HMAC-SHA256 under the secret of
 * client_id, the access token (none for token requests), t, nonce and the
 * string to sign.
 */
function signOf(options) {
  var text = String(options.clientId) + (options.accessToken || '') + String(options.t) + (options.nonce || '') + stringToSign(options.method, options.body, options.headers, options.url);
  return cloud.sign.hmacSha256Hex(options.secret, text).toUpperCase();
}

function errorOf(value) {
  var code = value ? Number(value.code) : null;
  var known = ERRORS[code];
  var message = known ? known[1] : 'Tuya answered ' + ((value && value.msg) || 'something unexpected') + (code ? ' (' + code + ')' : '');
  return CloudError(known ? known[0] : 'failed', message, { tuyaCode: code });
}

/** A device of the list as the mini program keeps it. */
function itemOf(device) {
  return {
    id: String(device.id),
    name: device.name || String(device.id),
    category: device.category || '',
    product: device.product_name || '',
    model: device.model || '',
    online: device.online !== false,
    sub: device.sub === true,
    status: Array.isArray(device.status) ? device.status : null,
  };
}

/**
 * `client` is a libs/cloud client; `options`: `clientId` and `secret` (the
 * Access ID and Access Secret of the cloud project), `region` (an id of
 * REGIONS) or `host`, `link` (random nonces on a container without a
 * generator), `now`.
 */
function Api(client, options) {
  var settings = options || {};
  if (!settings.clientId || !settings.secret) throw CloudError('bad_request', 'the Access ID and the Access Secret of the cloud project are both needed');
  var region = regionOf(settings.region);
  var host = settings.host || (region && region.host);
  if (!host) throw CloudError('bad_request', 'unknown data centre: ' + settings.region);
  this.client = client;
  this.clientId = String(settings.clientId).trim();
  this.secret = String(settings.secret).trim();
  this.base = 'https://' + host;
  this.link = settings.link || null;
  this.now = typeof settings.now === 'function' ? settings.now : Date.now;
  this.token = null;
  this.pending = null;
}

/** Sends one signed request and resolves with the parsed answer ({ success, code, msg, result, t }). */
Api.prototype.send = function (method, path, query, json, accessToken) {
  var self = this;
  var body = json === undefined ? '' : JSON.stringify(json);
  return cloud.sign
    .uuid(this.link)
    .then(function (nonce) {
      var t = String(self.now());
      var headers = {
        client_id: self.clientId,
        sign_method: 'HMAC-SHA256',
        t: t,
        nonce: nonce,
        sign: signOf({ clientId: self.clientId, secret: self.secret, accessToken: accessToken, t: t, nonce: nonce, method: method, body: body, url: signedUrl(path, query) }),
      };
      if (accessToken) headers.access_token = accessToken;
      var sorted = {};
      Object.keys(query || {})
        .sort()
        .forEach(function (key) {
          sorted[key] = query[key];
        });
      var request = { method: method, url: self.base + path, query: sorted, headers: headers };
      if (json !== undefined) request.json = json;
      return self.client.request(request);
    })
    .then(function (answer) {
      var value = null;
      try {
        value = answer.json();
      } catch (error) {
        value = null;
      }
      if (!answer.ok) {
        throw CloudError('http_' + answer.status, 'Tuya answered ' + answer.status + (value && value.msg ? ': ' + value.msg : ''), { status: answer.status });
      }
      if (!value || typeof value !== 'object') throw CloudError('failed', 'Tuya answered something that is not JSON');
      return value;
    });
};

Api.prototype.keep = function (result) {
  if (!result || !result.access_token) throw CloudError('failed', 'Tuya answered a token request without a token');
  var seconds = Number(result.expire_time) > 0 ? Number(result.expire_time) : 7200;
  this.token = { access: result.access_token, refresh: result.refresh_token || '', uid: result.uid || '', expiresAt: this.now() + seconds * 1000 };
  return this.token;
};

/** A new token in simple mode (GET /v1.0/token?grant_type=1). */
Api.prototype.grant = function () {
  var self = this;
  return this.send('GET', '/v1.0/token', { grant_type: 1 }).then(function (value) {
    if (!value.success) throw errorOf(value);
    return self.keep(value.result);
  });
};

/** A token refreshed with the refresh token (each works once), or a new one when that fails. */
Api.prototype.refresh = function () {
  var self = this;
  var previous = this.token;
  this.token = null;
  if (!previous || !previous.refresh) return this.grant();
  return this.send('GET', '/v1.0/token/' + encodeURIComponent(previous.refresh)).then(
    function (value) {
      return value.success ? self.keep(value.result) : self.grant();
    },
    function () {
      return self.grant();
    }
  );
};

/** Resolves with a token valid for at least a minute more; one request for it at a time. */
Api.prototype.accessToken = function (renew) {
  var self = this;
  if (!renew && this.token && this.token.expiresAt - 60000 > this.now()) return Promise.resolve(this.token.access);
  if (!this.pending) {
    var next = this.token ? this.refresh() : this.grant();
    this.pending = next.then(
      function (token) {
        self.pending = null;
        return token;
      },
      function (error) {
        self.pending = null;
        throw error;
      }
    );
  }
  return this.pending.then(function (token) {
    return token.access;
  });
};

/** A business request: resolves with `result`; a token the cloud calls expired is renewed once. */
Api.prototype.call = function (method, path, query, json) {
  var self = this;
  function attempt(renew) {
    return self.accessToken(renew).then(function (token) {
      return self.send(method, path, query, json, token).then(function (value) {
        if (value.success) return value.result;
        if (!renew && TOKEN_CODES.indexOf(Number(value.code)) >= 0) return attempt(true);
        throw errorOf(value);
      });
    });
  }
  return attempt(false);
};

/** Every device of the app accounts linked to the project: [{ id, name, category, product, model, online, sub, status }]. */
Api.prototype.devices = function () {
  var self = this;
  var out = [];
  function page(lastRowKey, count) {
    var query = { size: PAGE_SIZE };
    if (lastRowKey) query.last_row_key = lastRowKey;
    return self.call('GET', '/v1.0/iot-01/associated-users/devices', query).then(function (result) {
      var list = (result && result.devices) || [];
      for (var i = 0; i < list.length; i++) out.push(itemOf(list[i]));
      if (result && result.has_more && result.last_row_key && count < MAX_PAGES) return page(result.last_row_key, count + 1);
      return out;
    });
  }
  return page('', 1);
};

/** { category, functions, status }: the data points a device takes and reports, values as JSON text. */
Api.prototype.specification = function (id) {
  return this.call('GET', '/v1.0/iot-03/devices/' + encodeURIComponent(id) + '/specification');
};

/** The latest status of devices, 20 a request: { id: [{ code, value }] }. */
Api.prototype.statuses = function (ids) {
  var self = this;
  var batches = [];
  for (var i = 0; i < ids.length; i += STATUS_BATCH) batches.push(ids.slice(i, i + STATUS_BATCH));
  var out = {};
  return Promise.all(
    batches.map(function (batch) {
      return self.call('GET', '/v1.0/iot-03/devices/status', { device_ids: batch.join(',') }).then(function (result) {
        for (var j = 0; j < (result || []).length; j++) out[String(result[j].id)] = result[j].status || [];
      });
    })
  ).then(function () {
    return out;
  });
};

/** Sends data points to a device in one request: `commands` is [{ code, value }]. */
Api.prototype.commands = function (id, commands) {
  return this.call('POST', '/v1.0/iot-03/devices/' + encodeURIComponent(id) + '/commands', undefined, { commands: commands });
};

module.exports = {
  Api: Api,
  REGIONS: REGIONS,
  regionOf: regionOf,
  signOf: signOf,
  signedUrl: signedUrl,
  stringToSign: stringToSign,
  itemOf: itemOf,
  TOKEN_CODES: TOKEN_CODES,
};
