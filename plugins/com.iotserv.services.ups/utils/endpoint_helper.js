'use strict';

var net = require('./libs/net/index.js');

/**
 * Resolve connectable target address and metadata from an OpenIoTHub endpoint,
 * optional link instance, and saved device record hints.
 */
function resolveEndpoint(endpoint, link, hints, defaultPort) {
  var ep = endpoint || {};
  var txt = ep.txt || {};
  var h = hints || {};
  var canLinkTcp = !!(link && link.available && link.has('tcp'));

  var realHost = '';
  var realPort = 0;
  if (ep.origin === 'tunnel' && ep.remoteHost) {
    realHost = ep.remoteHost;
    realPort = Number(ep.remotePort) || 0;
  } else if (txt['ha.host']) {
    realHost = txt['ha.host'];
    realPort = Number(txt['ha.port']) || 0;
  } else if (ep.host && !net.isLoopback(ep.host)) {
    realHost = ep.host;
    realPort = Number(ep.port) || 0;
  } else if (h.host && !net.isLoopback(h.host)) {
    realHost = h.host;
    realPort = Number(h.port) || 0;
  }

  var host = '';
  var port = 0;
  if (canLinkTcp && realHost) {
    host = realHost;
    port = realPort || Number(h.port) || Number(ep.remotePort) || Number(ep.port) || defaultPort || 80;
  } else if (ep.host && Number(ep.port) > 0) {
    host = ep.host;
    port = Number(ep.port);
  } else if (h.host) {
    host = h.host;
    port = Number(h.port) || defaultPort || 80;
  } else if (realHost) {
    host = realHost;
    port = realPort || defaultPort || 80;
  }

  var mdnsType = String(ep.mdnsType || txt['ha.type'] || txt.service || h.mdnsType || '').toLowerCase();
  var instance = String(txt['ha.name'] || txt.instance || h.instance || ep.name || '');

  return {
    host: host,
    port: port || defaultPort || 80,
    realHost: realHost || host,
    realPort: realPort || port || defaultPort || 80,
    mdnsType: mdnsType,
    instance: instance,
    name: ep.name || instance || realHost || host || '',
    txt: txt,
    canLinkTcp: canLinkTcp,
    canTls: !!(canLinkTcp && link.supports && link.supports('tls'))
  };
}

module.exports = {
  resolveEndpoint: resolveEndpoint
};
