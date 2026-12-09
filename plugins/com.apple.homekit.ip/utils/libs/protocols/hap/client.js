// The HAP requests on a connection: the accessory database, reading and
// writing characteristics, events, and managing pairings (HAP "IP
// accessories": /accessories, /characteristics, /pairings, /identify).
// Behaviour checked against aiohomekit 4.0.1 (controller/ip/pairing.py,
// controller/ip/connection.py); no code is copied.

'use strict';

var bytes = require('../../bytes/bytes.js');
var session = require('./session.js');
var pairing = require('./pairing.js');
var tlv8 = require('./tlv8.js');
var types = require('./types.js');
var HapError = require('./errors.js').HapError;

var T = tlv8.TYPE;

function key(aid, iid) {
  return aid + '.' + iid;
}

function parseJson(message, what) {
  var text = bytes.toText(message.body);
  if (text === null) throw HapError('protocol', what + ': the answer is not UTF-8');
  if (text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw HapError('protocol', what + ': the answer is not JSON');
  }
}

/** Rejects statuses outside 2xx; 470 means the session is not verified. */
function checkStatus(message, what) {
  if (message.status >= 200 && message.status < 300) return;
  var body = null;
  try {
    body = parseJson(message, what);
  } catch (error) {
    body = null;
  }
  var hapStatus = body && typeof body.status === 'number' ? body.status : null;
  if (message.status === 470) throw HapError('not_paired', what + ': the accessory wants a verified session', { status: 470 });
  throw HapError(
    'http_' + message.status,
    what + ': the accessory answered ' + message.status + (hapStatus !== null ? ' (' + types.statusText(hapStatus) + ')' : ''),
    { status: message.status, hapStatus: hapStatus }
  );
}

/** The failed rows of a 207 answer: `[{ aid, iid, status, description }]`. */
function failures(body) {
  var out = [];
  var rows = body && Array.isArray(body.characteristics) ? body.characteristics : [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row !== 'object' || row.aid === undefined || row.iid === undefined) continue;
    if (row.status === undefined || row.status === 0) continue;
    out.push({ aid: row.aid, iid: row.iid, status: row.status, description: types.statusText(row.status) });
  }
  return out;
}

/**
 * A verified session with a paired accessory. Create it with connect().
 * Events: `on('event', listener([{ aid, iid, value }]))`, `on('close',
 * listener({ error }))`; `on` returns the function that removes the listener.
 */
function Client(connection, pairingData) {
  this.connection = connection;
  this.pairing = pairingData;
  this.host = connection.host;
  this.port = connection.port;
}

Client.prototype.on = function (name, listener) {
  if (name !== 'event') return this.connection.on(name, listener);
  return this.connection.on('event', function (message) {
    var body;
    try {
      body = parseJson(message, 'EVENT');
    } catch (error) {
      return;
    }
    var rows = body && Array.isArray(body.characteristics) ? body.characteristics : [];
    var changes = [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].aid !== undefined && rows[i].iid !== undefined && 'value' in rows[i]) {
        changes.push({ aid: rows[i].aid, iid: rows[i].iid, value: rows[i].value });
      }
    }
    if (changes.length > 0) listener(changes);
  });
};

Client.prototype.getJson = function (path) {
  return this.connection.request('GET', path).then(function (message) {
    checkStatus(message, 'GET ' + path);
    return parseJson(message, 'GET ' + path);
  });
};

Client.prototype.putJson = function (path, body) {
  return this.connection.request('PUT', path, { body: body, contentType: 'application/hap+json' }).then(function (message) {
    if (message.status === 207) return parseJson(message, 'PUT ' + path);
    checkStatus(message, 'PUT ' + path);
    return message.body.length > 0 ? parseJson(message, 'PUT ' + path) : null;
  });
};

/** The accessory database: the `accessories` list of GET /accessories, as the accessory sent it. */
Client.prototype.accessories = function () {
  return this.getJson('/accessories').then(function (body) {
    if (!body || !Array.isArray(body.accessories)) throw HapError('protocol', '/accessories has no list of accessories');
    return body.accessories;
  });
};

/**
 * Reads characteristics: `ids` is a list of `[aid, iid]` (or "aid.iid").
 * `flags`: `meta`, `perms`, `type`, `ev` ask for more members. Resolves with
 * `{ "aid.iid": { value } or { status, description } }`.
 */
Client.prototype.get = function (ids, flags) {
  var list = [];
  for (var i = 0; i < ids.length; i++) list.push(Array.isArray(ids[i]) ? key(ids[i][0], ids[i][1]) : String(ids[i]));
  if (list.length === 0) return Promise.resolve({});
  var path = '/characteristics?id=' + list.join(',');
  var options = flags || {};
  ['meta', 'perms', 'type', 'ev'].forEach(function (name) {
    if (options[name]) path += '&' + name + '=1';
  });
  return this.connection.request('GET', path).then(function (message) {
    if (message.status !== 207) checkStatus(message, 'GET /characteristics');
    var body = parseJson(message, 'GET /characteristics');
    var out = {};
    var rows = body && Array.isArray(body.characteristics) ? body.characteristics : [];
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      if (!row || row.aid === undefined || row.iid === undefined) continue;
      if (row.status !== undefined && row.status !== 0) {
        out[key(row.aid, row.iid)] = { status: row.status, description: types.statusText(row.status) };
      } else {
        out[key(row.aid, row.iid)] = { value: row.value };
      }
    }
    return out;
  });
};

/**
 * Writes characteristics: `writes` is `[{ aid, iid, value }]`. Resolves with
 * the failed rows (`[]` when all were written); rejects only when the
 * request itself fails.
 */
Client.prototype.put = function (writes) {
  var rows = [];
  for (var i = 0; i < writes.length; i++) rows.push({ aid: writes[i].aid, iid: writes[i].iid, value: writes[i].value });
  if (rows.length === 0) return Promise.resolve([]);
  return this.putJson('/characteristics', { characteristics: rows }).then(failures);
};

/**
 * Turns events on (or off with `enable` false) for `ids` (`[aid, iid]`).
 * One request per accessory, as iOS does. Resolves with the failed rows.
 */
Client.prototype.subscribe = function (ids, enable) {
  var self = this;
  var byAid = {};
  var order = [];
  for (var i = 0; i < ids.length; i++) {
    var aid = ids[i][0];
    if (!byAid[aid]) {
      byAid[aid] = [];
      order.push(aid);
    }
    byAid[aid].push({ aid: aid, iid: ids[i][1], ev: enable !== false });
  }
  var failed = [];
  var chain = Promise.resolve();
  order.forEach(function (aid) {
    chain = chain.then(function () {
      return self.putJson('/characteristics', { characteristics: byAid[aid] }).then(function (body) {
        failed = failed.concat(failures(body));
      });
    });
  });
  return chain.then(function () {
    return failed;
  });
};

/** POST /pairings with TLV8; resolves with the decoded list of the answer after checking state and error. */
Client.prototype.pairings = function (items, stage) {
  return this.connection.postTlv('/pairings', tlv8.encode(items)).then(function (body) {
    var list = tlv8.decode(body);
    var map = tlv8.toMap(list);
    if (map[T.state] && tlv8.toNumber(map[T.state]) !== 2) throw HapError('protocol', stage + ': the accessory answered another state');
    var error = tlv8.errorOf(map, stage);
    if (error) throw error;
    return list;
  });
};

/** The controllers paired with the accessory: `[{ pairingId, publicKey (hex), permissions, admin }]`. Admins only. */
Client.prototype.listPairings = function () {
  return this.pairings([[T.state, 1], [T.method, tlv8.METHOD.listPairings]], 'list pairings').then(function (list) {
    var out = [];
    var current = null;
    for (var i = 0; i < list.length; i++) {
      var type = list[i][0];
      var value = list[i][1];
      if (type === T.identifier) {
        current = { pairingId: bytes.decodeText(value), publicKey: '', permissions: 0, admin: false };
        out.push(current);
      } else if (current && type === T.publicKey) {
        current.publicKey = bytes.toHex(value);
      } else if (current && type === T.permissions) {
        current.permissions = tlv8.toNumber(value);
        current.admin = (current.permissions & 1) === 1;
      }
    }
    return out;
  });
};

/** Adds another controller: `pairingId`, `publicKey` (hex), `admin`. */
Client.prototype.addPairing = function (pairingId, publicKey, admin) {
  var keyBytes = bytes.fromHex(publicKey || '');
  if (!keyBytes || keyBytes.length !== 32) return Promise.reject(HapError('bad_request', 'a public key is 32 bytes in hex'));
  return this.pairings(
    [
      [T.state, 1],
      [T.method, tlv8.METHOD.addPairing],
      [T.identifier, String(pairingId)],
      [T.publicKey, keyBytes],
      [T.permissions, admin ? 1 : 0],
    ],
    'add pairing'
  ).then(function () {});
};

/**
 * Removes a controller; without `pairingId` this controller itself, after
 * which the accessory forgets it and closes the session (and, when it was
 * the last admin, can be paired again).
 */
Client.prototype.removePairing = function (pairingId) {
  var self = this;
  var id = pairingId === undefined ? this.pairing.iOSPairingId : String(pairingId);
  return this.pairings([[T.state, 1], [T.method, tlv8.METHOD.removePairing], [T.identifier, id]], 'remove pairing').then(function () {
    if (id === self.pairing.iOSPairingId) self.close();
  });
};

Client.prototype.close = function () {
  this.connection.close();
};

/**
 * Opens a verified session. `options`: `host`, `port`, `pairing` (see
 * pairing.js), `link` (sdk/link.js or null), `route`, `timeout`,
 * `requestTimeout`. Call `crypto.random.ready()` first.
 */
function connect(options) {
  var connection = new session.Connection(options.host, options.port, options);
  return connection
    .open()
    .then(function () {
      return pairing.pairVerify(function (path, body) {
        return connection.postTlv(path, body);
      }, options.pairing);
    })
    .then(
      function (keys) {
        connection.secure(keys);
        return new Client(connection, options.pairing);
      },
      function (error) {
        connection.close();
        throw error;
      }
    );
}

/**
 * Pairs with an accessory that is not paired. `options`: `host`, `port`,
 * `link`, `route`, `pin`, `identity`, `withAuth`, `onProgress` (see
 * pairing.pairSetup). Resolves with the pairing plus `AccessoryIP`,
 * `AccessoryPort` and `Connection: 'IP'`; the connection is closed.
 */
function pair(options) {
  var connection = new session.Connection(options.host, options.port, options);
  return connection
    .open()
    .then(function () {
      return pairing.pairSetup(function (path, body) {
        return connection.postTlv(path, body);
      }, options);
    })
    .then(
      function (result) {
        connection.close();
        result.AccessoryIP = options.host;
        result.AccessoryPort = options.port;
        result.Connection = 'IP';
        return result;
      },
      function (error) {
        connection.close();
        throw error;
      }
    );
}

/** Asks an accessory that is not paired to identify itself (POST /identify). */
function identify(options) {
  var connection = new session.Connection(options.host, options.port, options);
  return connection
    .open()
    .then(function () {
      return connection.request('POST', '/identify', { body: '', contentType: 'application/hap+json' });
    })
    .then(
      function (message) {
        connection.close();
        checkStatus(message, 'POST /identify');
      },
      function (error) {
        connection.close();
        throw error;
      }
    );
}

module.exports = {
  Client: Client,
  connect: connect,
  pair: pair,
  identify: identify,
  key: key,
};
