// The Netatmo Connect API with the user's own Netatmo app: OAuth 2.0 sign-in
// in the system browser (libs/cloud oauth2), tokens refreshed three hours at
// most after they were issued and written back every time (Netatmo renews
// the refresh token on each refresh), and the Energy, Weather and Security
// endpoints. Answers are { body, status: "ok" }; errors
// { error: { code, message } }, with HTTP 403 and code 2 or 3 for an invalid
// or expired access token.

'use strict';

var cloud = require('../../cloud/index.js');
var devices = require('./devices.js');

var CloudError = cloud.CloudError;

var AUTHORIZE_URL = 'https://api.netatmo.com/oauth2/authorize';
var TOKEN_URL = 'https://api.netatmo.com/oauth2/token';
var API = 'https://api.netatmo.com/api';
// Weather and heating, then security (cameras, doorbell, presence, smoke and
// CO alarms) and the Legrand / BTicino control modules (lights, switches,
// shutters, fans), then the Healthy Home Coach.
var SCOPES = [
  'read_station',
  'read_thermostat',
  'write_thermostat',
  'read_camera',
  'write_camera',
  'read_presence',
  'write_presence',
  'read_smokedetector',
  'read_carbonmonoxidedetector',
  'read_magellan',
  'write_magellan',
  'read_bubendorff',
  'write_bubendorff',
  'read_smarther',
  'write_smarther',
  'read_mhs1',
  'write_mhs1',
  'read_mx',
  'write_mx',
  'read_bfi',
  'write_bfi',
  'read_homecoach',
];

/** Codes of an invalid (2) or expired (3) access token: refresh and send again once. */
var TOKEN_CODES = [2, 3];

var ERRORS = {
  9: ['not_found', 'Netatmo does not know this device'],
  10: ['bad_request', 'a parameter is missing'],
  13: ['permission_denied', 'the sign-in does not include the rights for this; sign in again'],
  21: ['bad_request', 'a parameter is not valid'],
  26: ['busy', 'the account has made too many requests; try again later'],
};

function errorOf(answer, value) {
  var error = value && value.error && typeof value.error === 'object' ? value.error : null;
  var code = error ? Number(error.code) : null;
  var known = ERRORS[code];
  var message = known ? known[1] : 'Netatmo answered ' + answer.status + (error && error.message ? ': ' + error.message : '');
  return CloudError(known ? known[0] : 'http_' + answer.status, message, { status: answer.status, netatmoCode: code });
}

/**
 * `http` is a libs/cloud client; `options`: `clientId`, `clientSecret` (of
 * the user's app at dev.netatmo.com), `token` (as login() resolved),
 * `save(token, previous)` (writes each refreshed token back),
 * `onSaveError(error)` (when that kept failing), `now`.
 */
function Api(http, options) {
  var settings = options || {};
  if (!settings.clientId || !settings.clientSecret) throw CloudError('bad_request', 'the client id and the client secret of the Netatmo app are both needed');
  this.http = http;
  this.session = new cloud.oauth2.Session(http, {
    tokenUrl: TOKEN_URL,
    clientId: String(settings.clientId).trim(),
    clientSecret: String(settings.clientSecret).trim(),
    token: settings.token || null,
    save: settings.save,
    onSaveError: settings.onSaveError,
    now: settings.now,
  });
}

/** Resolves with `body` of an answer; `params` go in the query (GET) or the form (POST). `options.json` sends a JSON body instead. */
Api.prototype.call = function (method, path, params, options) {
  var self = this;
  var settings = options || {};
  function attempt(renew) {
    var request = { method: method, url: API + path };
    if (settings.json !== undefined) request.json = settings.json;
    else if (method === 'GET') request.query = params || {};
    else request.form = params || {};
    var ready = renew ? self.session.refresh() : Promise.resolve();
    return ready
      .then(function () {
        return self.session.request(request);
      })
      .then(function (answer) {
        var value = null;
        try {
          value = answer.json();
        } catch (error) {
          value = null;
        }
        if (answer.ok && value && value.status === 'ok') return value.body || {};
        var code = value && value.error && typeof value.error === 'object' ? Number(value.error.code) : null;
        if (!renew && TOKEN_CODES.indexOf(code) >= 0) return attempt(true);
        if (answer.ok) throw CloudError('failed', 'Netatmo answered something unexpected');
        throw errorOf(answer, value);
      });
  }
  return attempt(false);
};

/** The homes with their rooms and modules (GET /homesdata). */
Api.prototype.homes = function () {
  return this.call('GET', '/homesdata').then(function (body) {
    return body.homes || [];
  });
};

/** The status of a home's rooms and modules (GET /homestatus). */
Api.prototype.homeStatus = function (homeId) {
  return this.call('GET', '/homestatus', { home_id: homeId }).then(function (body) {
    return body.home || {};
  });
};

/** A room's setpoint: `mode` manual (with `temp`), max, home or off; `endtime` in seconds since 1970, or the home's default duration. */
Api.prototype.setRoomThermpoint = function (homeId, roomId, mode, temp, endtime) {
  var form = { home_id: homeId, room_id: roomId, mode: mode };
  if (temp !== undefined && temp !== null) form.temp = temp;
  if (endtime) form.endtime = endtime;
  return this.call('POST', '/setroomthermpoint', form);
};

/** The heating mode of a whole home: schedule, away or hg (frost guard). */
Api.prototype.setThermMode = function (homeId, mode) {
  return this.call('POST', '/setthermmode', { home_id: homeId, mode: mode });
};

/**
 * Changes modules of a home (POST /setstate): lights, switches, shutters,
 * fans, camera monitoring and the Presence floodlight. `changes` is
 * { id, …fields } per module, as Netatmo documents them.
 */
Api.prototype.setState = function (homeId, changes) {
  return this.call('POST', '/setstate', null, {
    json: { home: { id: homeId, modules: changes } },
  });
};

/** The Healthy Home Coaches and their last measures (GET /gethomecoachsdata). */
Api.prototype.homeCoaches = function (deviceId) {
  var query = {};
  if (deviceId) query.device_id = deviceId;
  return this.call('GET', '/gethomecoachsdata', query).then(function (body) {
    return body.devices || [];
  });
};

/** The recent events of a home (GET /getevents): cameras, smoke and CO alarms. */
Api.prototype.events = function (homeId, deviceId, size) {
  var query = { home_id: homeId };
  if (deviceId) query.device_id = deviceId;
  if (size) query.size = size;
  return this.call('GET', '/getevents', query).then(function (body) {
    var home = body.home || {};
    return home.events || [];
  });
};

/**
 * One event picture (GET /getcamerapicture), as bytes. `image` is the id of
 * the event and `key` its snapshot or vignette id, as getevents reports them.
 */
Api.prototype.cameraPicture = function (imageId, key) {
  return this.bytes('GET', '/getcamerapicture', { image_id: imageId, key: key });
};

/**
 * Bytes from an address that is not the API: a camera's vpn_url snapshot or
 * an event picture hosted by Netatmo, with its query (signed addresses need
 * it). Only https addresses of netatmo.net are fetched, as the request
 * carries the token; anything else resolves with null.
 */
Api.prototype.picture = function (url) {
  var target = typeof url === 'string' ? url : '';
  var match = /^https:\/\/([^/?#]+\.netatmo\.net)(\/[^#]*)/.exec(target);
  if (!match) return Promise.resolve(null);
  return this.bytes('GET', match[2], null, 'https://' + match[1]);
};

/** Resolves with the raw bytes of an answer; null when there are none. */
Api.prototype.bytes = function (method, path, params, base) {
  var self = this;
  function attempt(renew) {
    var ready = renew ? self.session.refresh() : Promise.resolve();
    return ready
      .then(function () {
        return self.session.request({ method: method, url: (base || API) + path, query: params || {}, headers: { Accept: 'image/jpeg' } });
      })
      .then(function (answer) {
        if (answer.ok) return answer.body && answer.body.length > 0 ? answer.body : null;
        var value = null;
        try {
          value = answer.json();
        } catch (error) {
          value = null;
        }
        var code = value && value.error && typeof value.error === 'object' ? Number(value.error.code) : null;
        if (!renew && TOKEN_CODES.indexOf(code) >= 0) return attempt(true);
        throw errorOf(answer, value);
      });
  }
  return attempt(false);
};

/** The weather stations with their modules and last measures (GET /getstationsdata). */
Api.prototype.stations = function (deviceId) {
  var query = { get_favorites: 'false' };
  if (deviceId) query.device_id = deviceId;
  return this.call('GET', '/getstationsdata', query).then(function (body) {
    return body.devices || [];
  });
};

/** Nothing instead of a refusal, for a sign-in that left out the scope of one half. */
function orNone(read) {
  return read.catch(function (error) {
    if (error && error.code === 'permission_denied') return [];
    throw error;
  });
}

/** The rooms, modules, weather stations and Home Coaches of the account, as devices.itemsOf(). */
Api.prototype.list = function () {
  var self = this;
  return orNone(this.homes()).then(function (homes) {
    return orNone(self.stations()).then(function (stations) {
      return orNone(self.homeCoaches()).then(function (coaches) {
        return devices.itemsOf(homes, stations, coaches);
      });
    });
  });
};

/**
 * Starts a sign-in in the system browser and resolves with a libs/cloud
 * Login (url, listening, wait(), paste(), cancel()). `options`: `clientId`,
 * `clientSecret`, `redirect` (the address registered for the app; the app
 * listens only on a loopback one), `timeout`, `now`.
 */
function login(link, http, options) {
  var settings = options || {};
  return cloud.oauth2.login(link, http, {
    authorizeUrl: AUTHORIZE_URL,
    tokenUrl: TOKEN_URL,
    clientId: String(settings.clientId || '').trim(),
    clientSecret: String(settings.clientSecret || '').trim(),
    redirect: settings.redirect,
    scope: SCOPES,
    timeout: settings.timeout,
    now: settings.now,
  });
}

module.exports = {
  Api: Api,
  login: login,
  AUTHORIZE_URL: AUTHORIZE_URL,
  TOKEN_URL: TOKEN_URL,
  SCOPES: SCOPES,
};
