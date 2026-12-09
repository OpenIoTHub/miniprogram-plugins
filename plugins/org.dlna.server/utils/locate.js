// Finds the UPnP description of the device this launch is for, and keeps
// the device record of it. The app's SSDP search hands over ha.location; a
// launch from a device record has it in the record's hints; a port the user
// mapped by hand has neither, so the device is asked by a unicast M-SEARCH
// through the link.

'use strict';

var upnp = require('./libs/protocols/upnp/index.js');

/**
 * Resolves with `{ device, found, location }`: a upnp Device (not loaded)
 * and what the launch says about it. `st` is the search target for the
 * unicast search. Rejects with `not_found` when nothing names a description.
 */
function locate(context, link, client, st) {
  var found = upnp.context.fromContext(context);
  function make(location) {
    return { device: new upnp.Device({ client: client, location: location, reach: found.reach }), found: found, location: location };
  }
  var location = upnp.context.descriptionUrl(found);
  if (location) return Promise.resolve(make(location));
  var fromRecord = link.available && link.device
    ? link.devices.get(link.device).then(
        function (record) {
          return record && record.hints && typeof record.hints.location === 'string' ? record.hints.location : null;
        },
        function () {
          return null;
        }
      )
    : Promise.resolve(null);
  return fromRecord
    .then(function (path) {
      if (path && found.host && found.port) {
        return upnp.url.format({ scheme: 'http', host: found.host, port: found.port, path: path });
      }
      if (!found.host || !link.available || !link.has('datagram')) return null;
      return upnp.ssdp.search(link, { st: st, hosts: [found.host], timeout: 2500 }).then(
        function (answers) {
          for (var i = 0; i < answers.length; i++) {
            var parsed = upnp.url.parse(answers[i].location);
            if (answers[i].address === found.host && parsed) {
              return upnp.url.format({ scheme: 'http', host: found.host, port: parsed.port, path: parsed.path });
            }
          }
          return null;
        },
        function () {
          return null;
        }
      );
    })
    .then(function (address) {
      if (!address) {
        var error = new Error('the device did not say where its UPnP description is');
        error.name = 'OihError';
        error.code = 'not_found';
        throw error;
      }
      return make(address);
    });
}

/**
 * The device record of this device (by UDN, else by address), or null.
 * Resolves with null as well when the host has no link.
 */
function findRecord(link, udn, host, port) {
  if (!link.available) return Promise.resolve(null);
  return link.devices.list().then(
    function (records) {
      for (var i = 0; i < records.length; i++) {
        var hints = records[i].hints || {};
        if ((udn && hints.udn === udn) || (!udn && hints.host === host && hints.port === port)) return records[i];
      }
      return null;
    },
    function () {
      return null;
    }
  );
}

/** Adds a device record with the hints that find the device again. */
function addRecord(link, name, found, info, location) {
  var parsed = upnp.url.parse(location);
  return link.devices.add({
    name: String(name || 'UPnP').slice(0, 64),
    hints: {
      host: found.host,
      port: found.port,
      udn: (info && info.udn) || found.udn || '',
      location: parsed ? parsed.path : '',
      deviceType: (info && info.deviceType) || found.deviceType || '',
    },
  });
}

module.exports = {
  locate: locate,
  findRecord: findRecord,
  addRecord: addRecord,
};
