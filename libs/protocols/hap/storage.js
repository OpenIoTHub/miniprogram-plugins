// Where the keys live: the controller identity once per account
// (link.config 'identity'), and each accessory as a device record of the
// mini program with its pairing in that record's config ('pairing'), so the
// pairing follows the account to the user's other phones. A record's hints
// are { mdnsType, id, instance, host, port }: id is the accessory's pairing
// id, the way to find it again by mDNS when its address changes.

'use strict';

var crypto = require('../../crypto/index.js');
var pairing = require('./pairing.js');
var discovery = require('./discovery.js');
var HapError = require('./errors.js').HapError;

var IDENTITY = 'identity';
var PAIRING = 'pairing';

function needLink(link) {
  if (!link || !link.available) throw HapError('no_link', 'keeping HomeKit pairings needs the OpenIoTHub app (sdk/link.js)');
}

function validIdentity(value) {
  return !!(value && typeof value.pairingId === 'string' && /^[0-9a-f]{64}$/i.test(value.ltsk || '') && /^[0-9a-f]{64}$/i.test(value.ltpk || ''));
}

/** This account's controller identity `{ pairingId, ltsk, ltpk }`; made and stored the first time. */
function identity(link) {
  needLink(link);
  return link.config.get(IDENTITY).then(function (value) {
    if (validIdentity(value)) return value;
    return crypto.random.ready().then(function () {
      var made = pairing.createIdentity();
      return link.config.set(IDENTITY, made).then(function () {
        return made;
      });
    });
  });
}

function validPairing(value) {
  return !!(value && typeof value.AccessoryPairingID === 'string' && typeof value.AccessoryLTPK === 'string' && typeof value.iOSPairingId === 'string' && typeof value.iOSDeviceLTSK === 'string');
}

/** The pairing kept for a device record, or null. */
function loadPairing(link, recordId) {
  needLink(link);
  return link.config.device(recordId).get(PAIRING).then(function (value) {
    return validPairing(value) ? value : null;
  });
}

function hintsOf(where, accessoryId) {
  return {
    mdnsType: discovery.TYPE,
    id: accessoryId,
    instance: where.name || '',
    host: where.host || '',
    port: where.port || 0,
  };
}

/**
 * Stores a new pairing: finds the record of this accessory (by the pairing
 * id in its hints) or adds one, then keeps the pairing in its config.
 * `where`: `{ name, host, port }`. Resolves with the record.
 */
function savePairing(link, result, where, name) {
  needLink(link);
  var accessoryId = String(result.AccessoryPairingID).toLowerCase();
  var place = where || {};
  return findRecord(link, accessoryId)
    .then(function (record) {
      var hints = hintsOf(place, accessoryId);
      if (record) return link.devices.update(record.id, { hints: hints });
      return link.devices.add({ name: name || place.name || 'HomeKit ' + accessoryId, hints: hints });
    })
    .then(function (record) {
      return link.config
        .device(record.id)
        .set(PAIRING, result)
        .then(function () {
          return record;
        });
    });
}

/** Remembers where the accessory was found last. */
function updateAddress(link, record, where) {
  needLink(link);
  var hints = record.hints || {};
  if (hints.host === where.host && hints.port === where.port) return Promise.resolve(record);
  return link.devices.update(record.id, { hints: hintsOf({ name: where.name || hints.instance, host: where.host, port: where.port }, hints.id) });
}

/** The record of an accessory by its pairing id, or null. */
function findRecord(link, accessoryId) {
  needLink(link);
  var wanted = String(accessoryId).toLowerCase();
  return link.devices.list().then(function (records) {
    for (var i = 0; i < records.length; i++) {
      var hints = records[i].hints || {};
      if (typeof hints.id === 'string' && hints.id.toLowerCase() === wanted) return records[i];
    }
    return null;
  });
}

/** Every record with its pairing: `[{ record, pairing }]` (pairing null when it was lost). */
function listPaired(link) {
  needLink(link);
  return link.devices.list().then(function (records) {
    var mine = records.filter(function (record) {
      return record.hints && record.hints.mdnsType === discovery.TYPE;
    });
    return Promise.all(
      mine.map(function (record) {
        return loadPairing(link, record.id).then(
          function (value) {
            return { record: record, pairing: value };
          },
          function () {
            return { record: record, pairing: null };
          }
        );
      })
    );
  });
}

/** Removes the record and its pairing (the accessory itself is not told; see Controller.unpair). */
function forget(link, recordId) {
  needLink(link);
  return link.devices.remove(recordId);
}

module.exports = {
  identity: identity,
  loadPairing: loadPairing,
  savePairing: savePairing,
  updateAddress: updateAddress,
  findRecord: findRecord,
  listPaired: listPaired,
  forget: forget,
};
