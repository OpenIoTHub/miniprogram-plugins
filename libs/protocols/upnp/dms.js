// The DLNA media server (UPnP MediaServer: ContentDirectory), after the
// profile that Home Assistant's dlna_dms uses (async-upnp-client 0.49.1):
// browsing containers, reading one object, searching.

'use strict';

var didl = require('./didl.js');
var soap = require('./soap.js');

var CONTENT_DIRECTORY = 'urn:schemas-upnp-org:service:ContentDirectory:1';
var MEDIA_SERVER = 'urn:schemas-upnp-org:device:MediaServer:1';
var ROOT = '0';
var PAGE = 100;

/** A media server on a loaded upnp Device (device.js). */
function MediaServer(device) {
  this.device = device;
  this.cd = device.service(CONTENT_DIRECTORY);
  if (!this.cd) throw soap.UpnpError('unsupported', 'the device has no ContentDirectory');
  this.sortCapabilities = null;
}

/** Reads the SCPD and the sort capabilities. Resolves with the server. */
MediaServer.prototype.prepare = function () {
  var self = this;
  return this.cd.loadScpd().then(function () {
    if (self.cd.hasAction('GetSortCapabilities') === false) return self;
    return self.cd.call('GetSortCapabilities', {}).then(
      function (out) {
        self.sortCapabilities = String(out.SortCaps || '')
          .split(',')
          .map(function (name) {
            return name.trim();
          })
          .filter(function (name) {
            return name !== '';
          });
        return self;
      },
      function () {
        return self;
      }
    );
  });
};

function result(out) {
  return {
    items: didl.parse(out.Result),
    returned: parseInt(out.NumberReturned, 10) || 0,
    total: parseInt(out.TotalMatches, 10) || 0,
    updateId: out.UpdateID || '',
  };
}

/** A sort criteria the server accepts: `+dc:title` when it can sort by title, else ''. */
MediaServer.prototype.defaultSort = function () {
  var caps = this.sortCapabilities || [];
  return caps.indexOf('*') >= 0 || caps.indexOf('dc:title') >= 0 ? '+dc:title' : '';
};

/**
 * The children of a container (`objectId`, root `0`): resolves with `{
 * items, returned, total, updateId }`. `options`: `start` (0), `count`
 * (100), `sort` (`+dc:title` when the server can), `filter` (`*`).
 */
MediaServer.prototype.browse = function (objectId, options) {
  var o = options || {};
  return this.cd
    .call('Browse', {
      ObjectID: objectId === undefined || objectId === null ? ROOT : String(objectId),
      BrowseFlag: 'BrowseDirectChildren',
      Filter: o.filter || '*',
      StartingIndex: o.start || 0,
      RequestedCount: o.count || PAGE,
      SortCriteria: o.sort !== undefined ? o.sort : this.defaultSort(),
    })
    .then(result);
};

/** One object itself (BrowseMetadata): resolves with the item or container, or null. */
MediaServer.prototype.metadata = function (objectId) {
  return this.cd
    .call('Browse', {
      ObjectID: String(objectId),
      BrowseFlag: 'BrowseMetadata',
      Filter: '*',
      StartingIndex: 0,
      RequestedCount: 0,
      SortCriteria: '',
    })
    .then(function (out) {
      return result(out).items[0] || null;
    });
};

/**
 * ContentDirectory Search, when the server has it: `criteria` such as
 * `dc:title contains "rain"`. Same result as browse.
 */
MediaServer.prototype.search = function (containerId, criteria, options) {
  var o = options || {};
  if (this.cd.hasAction('Search') === false) return Promise.reject(soap.UpnpError('unsupported', 'the server cannot search'));
  return this.cd
    .call('Search', {
      ContainerID: containerId || ROOT,
      SearchCriteria: criteria,
      Filter: o.filter || '*',
      StartingIndex: o.start || 0,
      RequestedCount: o.count || PAGE,
      SortCriteria: o.sort !== undefined ? o.sort : this.defaultSort(),
    })
    .then(result);
};

/** `"dc:title contains \"x\""` with the quotes and backslashes of `text` escaped. */
function titleContains(text) {
  return 'dc:title contains "' + String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

module.exports = {
  MediaServer: MediaServer,
  CONTENT_DIRECTORY: CONTENT_DIRECTORY,
  MEDIA_SERVER: MEDIA_SERVER,
  ROOT: ROOT,
  titleContains: titleContains,
};
