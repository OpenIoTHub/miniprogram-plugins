// libs/cloud: what mini programs for vendor clouds share. HTTPS JSON
// requests over the link (TLS verified by the app) or wx.request, OAuth 2.0
// with PKCE and the system browser, signing helpers, and where accounts are
// kept. API: docs/LIBS.md.
//
// Copy libs/cloud with libs/net, libs/bytes and libs/crypto to utils/libs/
// of the mini program (node tools/lib/libs.mjs add <dir> cloud) and require
// utils/libs/cloud/index.js by its relative path.

'use strict';

var http = require('./http.js');
var oauth2 = require('./oauth2.js');
var sign = require('./sign.js');
var account = require('./account.js');
var CloudError = require('../net/errors.js').NetError;

module.exports = {
  /** A Client of http.js for one vendor: client(link, { timeout, headers, transport }). */
  client: function (link, options) {
    return new http.Client(link, options);
  },
  Client: http.Client,
  parseUrl: http.parseUrl,
  oauth2: oauth2,
  sign: sign,
  account: account,
  CloudError: CloudError,
};
