// libs/protocols/upnp: UPnP and DLNA for mini programs. README.md has the API.
//
// Copy libs/protocols/upnp, libs/net and libs/bytes to utils/libs/ of the
// mini program (node tools/lib/libs.mjs add <dir> protocols/upnp) and
// require utils/libs/protocols/upnp/index.js by its relative path.

'use strict';

var xml = require('./xml.js');
var url = require('./url.js');
var description = require('./description.js');
var soap = require('./soap.js');
var device = require('./device.js');
var gena = require('./gena.js');
var ssdp = require('./ssdp.js');
var didl = require('./didl.js');
var context = require('./context.js');
var dmr = require('./dmr.js');
var dms = require('./dms.js');

/**
 * The device a mini program was opened for: `client` (net.create(link)),
 * `context` (oih.context), `fallbackPath` (the description's path when the
 * launch has no `ha.location`, such as `/xml/device_description.xml` for
 * Sonos). Returns a Device (not loaded yet) and `found` (context.fromContext).
 */
function fromLaunch(client, launchContext, options) {
  var o = options || {};
  var found = context.fromContext(launchContext, o.reach);
  var location = context.descriptionUrl(found, o.fallbackPath);
  if (!location) throw soap.UpnpError('bad_request', 'the launch names no UPnP description');
  return { device: new device.Device({ client: client, location: location, reach: found.reach, timeout: o.timeout }), found: found };
}

module.exports = {
  xml: xml,
  url: url,
  description: description,
  soap: soap,
  gena: gena,
  ssdp: ssdp,
  didl: didl,
  context: context,
  dmr: dmr,
  dms: dms,
  Device: device.Device,
  Service: device.Service,
  Renderer: dmr.Renderer,
  MediaServer: dms.MediaServer,
  Poller: gena.Poller,
  fromLaunch: fromLaunch,
  UpnpError: soap.UpnpError,
};
