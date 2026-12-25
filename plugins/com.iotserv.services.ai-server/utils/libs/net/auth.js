// HTTP authentication for libs/net: Basic (RFC 7617) and Digest (RFC 7616,
// also the RFC 2069 form without qop) with MD5, MD5-sess, SHA-256 and
// SHA-256-sess. Shelly (Gen2 uses SHA-256) and many cameras need Digest.

'use strict';

var bytes = require('../bytes/bytes.js');
var hash = require('./hash.js');

var ALGORITHMS = {
  'MD5': hash.md5,
  'MD5-SESS': hash.md5,
  'SHA-256': hash.sha256,
  'SHA-256-SESS': hash.sha256,
};

function hex(fn, text) {
  return bytes.toHex(fn(typeof text === 'string' ? bytes.fromText(text) : text));
}

/**
 * Parses the values of WWW-Authenticate headers into challenges:
 * `[{ scheme: 'digest', params: { realm, nonce, … } }]`, scheme and
 * parameter names in lower case.
 */
function parseChallenges(values) {
  var list = Array.isArray(values) ? values : [values];
  var out = [];
  for (var v = 0; v < list.length; v++) {
    var text = String(list[v] || '');
    var i = 0;
    var current = null;
    while (i < text.length) {
      while (i < text.length && (text.charAt(i) === ' ' || text.charAt(i) === ',' || text.charAt(i) === '\t')) i++;
      var start = i;
      while (i < text.length && ' \t,='.indexOf(text.charAt(i)) < 0) i++;
      var token = text.slice(start, i);
      if (token === '') {
        i++;
        continue;
      }
      var j = i;
      while (j < text.length && (text.charAt(j) === ' ' || text.charAt(j) === '\t')) j++;
      if (text.charAt(j) === '=' && current) {
        i = j + 1;
        while (i < text.length && (text.charAt(i) === ' ' || text.charAt(i) === '\t')) i++;
        var value = '';
        if (text.charAt(i) === '"') {
          i++;
          while (i < text.length && text.charAt(i) !== '"') {
            if (text.charAt(i) === '\\' && i + 1 < text.length) i++;
            value += text.charAt(i);
            i++;
          }
          i++;
        } else {
          var valueStart = i;
          while (i < text.length && text.charAt(i) !== ',') i++;
          value = text.slice(valueStart, i).trim();
        }
        current.params[token.toLowerCase()] = value;
      } else if (text.charAt(j) === '=') {
        // A parameter without a scheme: skip it.
        i = j + 1;
        while (i < text.length && text.charAt(i) !== ',') i++;
      } else {
        current = { scheme: token.toLowerCase(), params: {} };
        out.push(current);
      }
    }
  }
  return out;
}

function quote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function basicHeader(credentials) {
  return 'Basic ' + bytes.toBase64(bytes.fromText(credentials.username + ':' + credentials.password));
}

/** Basic authentication: the same header every time. */
function Basic(credentials) {
  this.scheme = 'basic';
  this.username = credentials.username;
  this.password = credentials.password;
  this.header = basicHeader(credentials);
}

Basic.prototype.authorize = function () {
  return this.header;
};

/** Whether this answer was made for `credentials`. */
Basic.prototype.serves = function (credentials) {
  return credentials.username === this.username && credentials.password === this.password;
};

/** Digest authentication from one challenge; counts its uses of the nonce. */
function Digest(params, credentials) {
  this.scheme = 'digest';
  this.username = credentials.username;
  this.password = credentials.password;
  this.realm = params.realm || '';
  this.nonce = params.nonce || '';
  this.opaque = params.opaque;
  this.algorithm = (params.algorithm || 'MD5').toUpperCase();
  this.hash = ALGORITHMS[this.algorithm];
  this.userhash = String(params.userhash || '').toLowerCase() === 'true';
  this.stale = String(params.stale || '').toLowerCase() === 'true';
  var offered = String(params.qop || '')
    .split(',')
    .map(function (item) {
      return item.trim().toLowerCase();
    });
  this.qop = offered.indexOf('auth') >= 0 ? 'auth' : offered.indexOf('auth-int') >= 0 ? 'auth-int' : null;
  this.count = 0;
}

Digest.prototype.serves = Basic.prototype.serves;

/** The Authorization header for one request: `method`, request target `uri`, request `body` bytes. */
Digest.prototype.authorize = function (method, uri, body) {
  var H = this.hash;
  this.count += 1;
  var nc = ('00000000' + this.count.toString(16)).slice(-8);
  var cnonce = bytes.toHex(bytes.random(16));
  var ha1 = hex(H, this.username + ':' + this.realm + ':' + this.password);
  if (/-SESS$/.test(this.algorithm)) ha1 = hex(H, ha1 + ':' + this.nonce + ':' + cnonce);
  var ha2 =
    this.qop === 'auth-int'
      ? hex(H, method + ':' + uri + ':' + hex(H, body || new Uint8Array(0)))
      : hex(H, method + ':' + uri);
  var response = this.qop
    ? hex(H, ha1 + ':' + this.nonce + ':' + nc + ':' + cnonce + ':' + this.qop + ':' + ha2)
    : hex(H, ha1 + ':' + this.nonce + ':' + ha2);
  var username = this.userhash ? hex(H, this.username + ':' + this.realm) : this.username;
  var parts = [
    'username=' + quote(username),
    'realm=' + quote(this.realm),
    'nonce=' + quote(this.nonce),
    'uri=' + quote(uri),
    'algorithm=' + this.algorithm,
    'response=' + quote(response),
  ];
  if (this.qop) parts.push('qop=' + this.qop, 'nc=' + nc, 'cnonce=' + quote(cnonce));
  if (this.opaque !== undefined) parts.push('opaque=' + quote(this.opaque));
  if (this.userhash) parts.push('userhash=true');
  return 'Digest ' + parts.join(', ');
};

/**
 * The authentication to answer `challenges` with, for `credentials`
 * `{ username, password }`: Digest (SHA-256 before MD5) before Basic. Null
 * when none of them is supported.
 */
function choose(challenges, credentials) {
  var best = null;
  for (var i = 0; i < challenges.length; i++) {
    var challenge = challenges[i];
    if (challenge.scheme === 'digest') {
      var digest = new Digest(challenge.params, credentials);
      if (!digest.hash || !digest.nonce) continue;
      if (!best || best.scheme === 'basic' || (/^SHA-256/.test(digest.algorithm) && !/^SHA-256/.test(best.algorithm))) {
        best = digest;
      }
    } else if (challenge.scheme === 'basic' && !best) {
      best = new Basic(credentials);
    }
  }
  return best;
}

module.exports = {
  parseChallenges: parseChallenges,
  choose: choose,
  basicHeader: basicHeader,
  Basic: Basic,
  Digest: Digest,
};
