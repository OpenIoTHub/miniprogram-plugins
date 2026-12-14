// OAuth 2.0 authorization code flow for mini programs (RFC 6749, PKCE RFC
// 7636, native apps RFC 8252): the user signs in in the system browser
// (link.authorize), the vendor sends the browser back to a loopback address
// the app listens on, or the user pastes that address. The user brings the
// client id and secret of an application they made in the vendor's
// developer console; no mini program ships one.

'use strict';

var bytes = require('../bytes/bytes.js');
var hash = require('../crypto/hash.js');
var net = require('../net/index.js');
var sign = require('./sign.js');
var jsonOf = require('./http.js').jsonOf;
var CloudError = require('../net/errors.js').NetError;

var DEFAULT_MARGIN = 60000;
// Writing a refreshed token back is tried this many times before onSaveError.
var SAVE_TRIES = 3;
var LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d{4,5})(?:\/[^?#\s]*)?$/;
// Token errors that only a new sign-in mends (RFC 6749 5.2).
var SIGN_IN_AGAIN = ['invalid_grant', 'invalid_client', 'unauthorized_client'];

function base64Url(data) {
  return bytes.toBase64Url(data);
}

/** The S256 code challenge of a verifier. */
function challengeOf(verifier) {
  return base64Url(hash.sha256(String(verifier)));
}

/** Resolves with { verifier, challenge, method: 'S256' }; the verifier has 43 characters. */
function pkce(link) {
  return sign.randomBytes(32, link).then(function (value) {
    var verifier = base64Url(value);
    return { verifier: verifier, challenge: challengeOf(verifier), method: 'S256' };
  });
}

/** Resolves with a random value for `state`. */
function newState(link) {
  return sign.randomBytes(16, link).then(base64Url);
}

/** Whether the app can listen for the browser at this redirect address (http, loopback, port 1024–65535). */
function isLoopbackRedirect(redirect) {
  var match = typeof redirect === 'string' ? LOOPBACK.exec(redirect) : null;
  return !!match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535;
}

/**
 * The address of the vendor's sign-in page. `options`: `endpoint`,
 * `clientId`, `redirect`, `scope` (string or array, joined with spaces),
 * `state`, `challenge` (S256), `extra` (more query members).
 */
function authorizeUrl(options) {
  var settings = options || {};
  if (typeof settings.endpoint !== 'string' || !/^https:\/\//.test(settings.endpoint)) {
    throw CloudError('bad_request', 'endpoint is the https address of the sign-in page');
  }
  if (typeof settings.clientId !== 'string' || settings.clientId === '') {
    throw CloudError('bad_request', 'clientId is the id of your application at the vendor');
  }
  var query = {
    response_type: 'code',
    client_id: settings.clientId,
    redirect_uri: settings.redirect,
    scope: Array.isArray(settings.scope) ? settings.scope.join(' ') : settings.scope,
    state: settings.state,
    code_challenge: settings.challenge,
    code_challenge_method: settings.challenge ? 'S256' : undefined,
  };
  var extra = settings.extra || {};
  var names = Object.keys(extra);
  for (var i = 0; i < names.length; i++) query[names[i]] = extra[names[i]];
  var endpoint = settings.endpoint;
  return endpoint + (endpoint.indexOf('?') >= 0 ? '&' : '?') + net.encodeQuery(query);
}

function decodeQuery(text) {
  var out = {};
  var parts = String(text).split('&');
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === '') continue;
    var equals = parts[i].indexOf('=');
    var name = equals >= 0 ? parts[i].slice(0, equals) : parts[i];
    var value = equals >= 0 ? parts[i].slice(equals + 1) : '';
    try {
      name = decodeURIComponent(name.replace(/\+/g, ' '));
      value = decodeURIComponent(value.replace(/\+/g, ' '));
    } catch (error) {
      continue;
    }
    if (out[name] === undefined) out[name] = value;
  }
  return out;
}

/**
 * The code in the address the browser came back to (or its query alone, as
 * a user may paste it). Throws `denied` when the user or the vendor refused,
 * `bad_state` when `state` is given and differs, `bad_request` without code.
 */
function parseRedirect(address, state) {
  var text = String(address === undefined || address === null ? '' : address).trim();
  var question = text.indexOf('?');
  var query = question >= 0 ? text.slice(question + 1) : text;
  var fragment = query.indexOf('#');
  if (fragment >= 0) query = query.slice(0, fragment);
  var params = decodeQuery(query);
  if (params.error) {
    throw CloudError('denied', params.error_description || 'the sign-in was refused: ' + params.error, {
      error: params.error,
    });
  }
  if (!params.code) {
    throw CloudError('bad_request', 'the address has no code; paste the whole address the browser shows after you sign in');
  }
  if (state !== undefined && state !== null && params.state !== state) {
    throw CloudError('bad_state', 'this address is from another sign-in; sign in again');
  }
  return { code: params.code, state: params.state === undefined ? null : params.state, params: params };
}

/**
 * The token to keep: the vendor's answer with `expires_at` (ms since 1970,
 * null when the vendor gives no lifetime) instead of `expires_in`, and the
 * previous refresh token when the answer has none.
 */
function tokenOf(answer, previous, now) {
  if (!answer || typeof answer !== 'object' || typeof answer.access_token !== 'string' || answer.access_token === '') {
    throw CloudError('protocol', 'the token answer has no access_token');
  }
  var token = {};
  var names = Object.keys(answer);
  for (var i = 0; i < names.length; i++) {
    if (names[i] !== 'expires_in') token[names[i]] = answer[names[i]];
  }
  var lifetime = Number(answer.expires_in);
  token.expires_at = answer.expires_in !== undefined && answer.expires_in !== null && lifetime > 0 ? now + lifetime * 1000 : null;
  if (!token.refresh_token) token.refresh_token = (previous && previous.refresh_token) || null;
  if (!token.token_type) token.token_type = 'Bearer';
  return token;
}

/**
 * POSTs a token request. `options`: `tokenUrl`, `clientId`, `clientSecret`
 * (optional), `auth`: 'body' (default: client_id and client_secret in the
 * form) or 'basic' (HTTP Basic, RFC 6749 2.3.1).
 */
function tokenRequest(http, options, form) {
  var headers = {};
  if (options.auth === 'basic' && options.clientSecret) {
    var pair = encodeURIComponent(options.clientId) + ':' + encodeURIComponent(options.clientSecret);
    headers.Authorization = 'Basic ' + bytes.toBase64(bytes.fromText(pair));
  } else {
    form.client_id = options.clientId;
    if (options.clientSecret) form.client_secret = options.clientSecret;
  }
  return http.request({ method: 'POST', url: options.tokenUrl, form: form, headers: headers }).then(function (answer) {
    if (answer.ok) return jsonOf(answer);
    var body = null;
    try {
      body = answer.json();
    } catch (error) {
      body = null;
    }
    var code = body && typeof body.error === 'string' ? body.error : null;
    if (SIGN_IN_AGAIN.indexOf(code) >= 0) {
      throw CloudError('login_required', (body && body.error_description) || 'the vendor no longer accepts this sign-in (' + code + '); sign in again', {
        status: answer.status,
        error: code,
      });
    }
    return jsonOf(answer);
  });
}

function nowOf(options) {
  return typeof options.now === 'function' ? options.now() : Date.now();
}

/** Trades the code for a token. `options`: those of tokenRequest, `code`, `redirect`, `verifier`, `now`. */
function exchange(http, options) {
  var form = { grant_type: 'authorization_code', code: options.code };
  if (options.redirect) form.redirect_uri = options.redirect;
  if (options.verifier) form.code_verifier = options.verifier;
  return tokenRequest(http, options, form).then(function (answer) {
    return tokenOf(answer, null, nowOf(options));
  });
}

/** A new token from `options.token.refresh_token`. Rejects with `login_required` when there is none or it is refused. */
function refresh(http, options) {
  var previous = options.token || null;
  if (!previous || !previous.refresh_token) {
    return Promise.reject(CloudError('login_required', 'the sign-in has no refresh token; sign in again'));
  }
  var form = { grant_type: 'refresh_token', refresh_token: previous.refresh_token };
  if (options.scope) form.scope = Array.isArray(options.scope) ? options.scope.join(' ') : options.scope;
  return tokenRequest(http, options, form).then(function (answer) {
    return tokenOf(answer, previous, nowOf(options));
  });
}

/**
 * A signed-in account. `http` is a Client of http.js. `options`: those of
 * tokenRequest, `token` (as exchange resolved), `save(token, previous)`
 * (called after every refresh, to write the token back to the account; tried
 * up to three times, and again on the next use while it fails),
 * `onSaveError(error)` (when the tries failed: a provider that renews the
 * refresh token stops accepting the stored one), `margin` (ms before expiry
 * to refresh, default 60000), `now`.
 */
function Session(http, options) {
  this.http = http;
  this.options = options || {};
  this.token = this.options.token || null;
  this.margin = this.options.margin >= 0 ? this.options.margin : DEFAULT_MARGIN;
  this.pending = null;
  /** The last error of save(), or null: the refreshed token is used anyway. */
  this.saveError = null;
  this.unsaved = null;
  this.saving = null;
}

/** Writes `token` back with options.save, up to SAVE_TRIES times; keeps it to try again when that fails. */
Session.prototype.save = function (token, previous) {
  var self = this;
  if (typeof this.options.save !== 'function') return Promise.resolve();
  var tries = 0;
  function attempt() {
    tries += 1;
    return Promise.resolve()
      .then(function () {
        return self.options.save(token, previous);
      })
      .then(
        function () {
          self.saveError = null;
          if (self.unsaved && self.unsaved.token === token) self.unsaved = null;
        },
        function (error) {
          if (tries < SAVE_TRIES) return attempt();
          self.saveError = error;
          self.unsaved = { token: token, previous: previous };
          if (typeof self.options.onSaveError === 'function') self.options.onSaveError(error);
        }
      );
  }
  this.saving = attempt().then(function () {
    self.saving = null;
  });
  return this.saving;
};

/** Tries once more to write back a token that could not be saved, unless a newer one replaced it. */
Session.prototype.saveAgain = function () {
  var unsaved = this.unsaved;
  if (!unsaved || this.saving || this.pending) return;
  if (unsaved.token !== this.token) {
    this.unsaved = null;
    return;
  }
  this.save(unsaved.token, unsaved.previous);
};

Session.prototype.expiring = function () {
  if (!this.token) return true;
  if (!this.token.expires_at) return false;
  return this.token.expires_at - this.margin <= nowOf(this.options);
};

/** Refreshes now; concurrent callers share one refresh. */
Session.prototype.refresh = function () {
  var self = this;
  if (this.pending) return this.pending;
  var settings = {};
  var names = Object.keys(this.options);
  for (var i = 0; i < names.length; i++) settings[names[i]] = this.options[names[i]];
  settings.token = this.token;
  var previous = this.token;
  this.pending = refresh(this.http, settings)
    .then(function (token) {
      self.token = token;
      return self.save(token, previous).then(function () {
        return token;
      });
    })
    .then(
      function (token) {
        self.pending = null;
        return token;
      },
      function (error) {
        self.pending = null;
        throw error;
      }
    );
  return this.pending;
};

/** Resolves with an access token that is good for at least `margin`. */
Session.prototype.accessToken = function () {
  if (!this.token) return Promise.reject(CloudError('login_required', 'not signed in'));
  this.saveAgain();
  if (!this.expiring()) return Promise.resolve(this.token.access_token);
  return this.refresh().then(function (token) {
    return token.access_token;
  });
};

function withBearer(options, accessToken) {
  var settings = {};
  var names = Object.keys(options || {});
  for (var i = 0; i < names.length; i++) settings[names[i]] = options[names[i]];
  var headers = {};
  var given = settings.headers || {};
  var keys = Object.keys(given);
  for (var j = 0; j < keys.length; j++) {
    if (keys[j].toLowerCase() !== 'authorization') headers[keys[j]] = given[keys[j]];
  }
  headers.Authorization = 'Bearer ' + accessToken;
  settings.headers = headers;
  return settings;
}

/** http.request with the bearer token; a 401 refreshes once and sends again. */
Session.prototype.request = function (options) {
  var self = this;
  return this.accessToken().then(function (accessToken) {
    return self.http.request(withBearer(options, accessToken)).then(function (answer) {
      if (answer.status !== 401 || !self.token || !self.token.refresh_token) return answer;
      return self.refresh().then(function (token) {
        return self.http.request(withBearer(options, token.access_token));
      });
    });
  });
};

/** Like http.json, with the bearer token. */
Session.prototype.json = function (options) {
  return this.request(options).then(jsonOf);
};

/** One sign-in in the browser; see login(). */
function Login(http, options, codes, state, url, handle) {
  this.http = http;
  this.options = options;
  this.codes = codes;
  this.state = state;
  /** The sign-in page; show it so the user can open it by hand when the browser did not. */
  this.url = url;
  /** Whether the app waits for the browser to come back; otherwise only paste() finishes. */
  this.listening = handle.listening;
  this.handle = handle;
  this.result = null;
}

Login.prototype.finish = function (address) {
  if (this.result) return this.result;
  var parsed;
  try {
    parsed = parseRedirect(address, this.state);
  } catch (error) {
    return Promise.reject(error);
  }
  this.handle.cancel();
  var settings = {};
  var names = Object.keys(this.options);
  for (var i = 0; i < names.length; i++) settings[names[i]] = this.options[names[i]];
  settings.code = parsed.code;
  settings.verifier = this.codes.verifier;
  this.result = exchange(this.http, settings);
  return this.result;
};

/** Resolves with the token once the browser comes back, or null when the sign-in expired or was cancelled. */
Login.prototype.wait = function () {
  var self = this;
  return this.handle.wait().then(function (address) {
    if (self.result) return self.result;
    if (address === null) return null;
    return self.finish(address);
  });
};

/** Finishes with the address the user pasted; rejects (and can be called again) when it is not the right one. */
Login.prototype.paste = function (address) {
  return this.finish(address);
};

Login.prototype.cancel = function () {
  return this.handle.cancel();
};

/**
 * Starts a sign-in: opens the vendor's page in the system browser through
 * link.authorize and resolves with a Login. `options`: `authorizeUrl` (the
 * endpoint of the sign-in page), `tokenUrl`, `clientId`, `clientSecret`,
 * `auth`, `redirect` (registered at the vendor; the app listens only on a
 * loopback address), `scope`, `extra`, `timeout`, `now`. Always offer the
 * user to paste the address the browser lands on.
 */
function login(link, http, options) {
  var settings = options || {};
  if (!link || !link.available || typeof link.authorize !== 'function' || !link.supports('authorize')) {
    return Promise.reject(CloudError('unsupported', 'this app cannot open a sign-in page; update the OpenIoTHub app'));
  }
  if (typeof settings.redirect !== 'string' || settings.redirect === '') {
    return Promise.reject(CloudError('bad_request', 'redirect is the address registered at the vendor'));
  }
  return Promise.all([pkce(link), newState(link)]).then(function (values) {
    var codes = values[0];
    var state = values[1];
    var url = authorizeUrl({
      endpoint: settings.authorizeUrl,
      clientId: settings.clientId,
      redirect: settings.redirect,
      scope: settings.scope,
      state: state,
      challenge: codes.challenge,
      extra: settings.extra,
    });
    var request = { url: url };
    if (isLoopbackRedirect(settings.redirect)) request.redirect = settings.redirect;
    if (settings.timeout) request.timeout = settings.timeout;
    return link.authorize(request).then(function (handle) {
      return new Login(http, settings, codes, state, url, handle);
    });
  });
}

module.exports = {
  pkce: pkce,
  challengeOf: challengeOf,
  newState: newState,
  isLoopbackRedirect: isLoopbackRedirect,
  authorizeUrl: authorizeUrl,
  parseRedirect: parseRedirect,
  tokenOf: tokenOf,
  exchange: exchange,
  refresh: refresh,
  Session: Session,
  Login: Login,
  login: login,
};
