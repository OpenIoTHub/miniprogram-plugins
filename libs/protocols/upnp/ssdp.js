// SSDP (UDA 2.0, 1.3): M-SEARCH over the link's datagram channel. The app
// already searches for the rules of match.ssdp and hands the answer over in
// the launch context (ha.* in endpoint.txt); this is for what a mini program
// looks for itself, such as the renderers a media server can play on, or a
// device opened by hand. The gateway sends to the multicast group when its
// datagram capability has `multicast`; a known address is searched unicast
// (UPnP 1.1), which every gateway can do.

'use strict';

var bytes = require('../../bytes/bytes.js');
var soap = require('./soap.js');

var GROUP = '239.255.255.250';
var PORT = 1900;
var UpnpError = soap.UpnpError;

/** The M-SEARCH request for `st`: to the group with `MX`, or unicast to `host`. */
function searchRequest(st, mx, host) {
  var lines = ['M-SEARCH * HTTP/1.1'];
  lines.push('HOST: ' + (host ? host + ':' + PORT : GROUP + ':' + PORT));
  lines.push('MAN: "ssdp:discover"');
  if (!host) lines.push('MX: ' + Math.max(1, Math.min(5, mx || 2)));
  lines.push('ST: ' + (st || 'ssdp:all'));
  lines.push('USER-AGENT: OpenIoTHub UPnP/1.1 upnp/1.0');
  return lines.join('\r\n') + '\r\n\r\n';
}

/**
 * A search answer or announcement: `{ kind: 'response' | 'notify', status,
 * headers }` with lower-case header names (`st`, `nt`, `nts`, `usn`,
 * `location`, `server`, `cache-control`), or null when it is not SSDP.
 */
function parseMessage(text) {
  var lines = String(text || '').split(/\r?\n/);
  var first = lines[0] || '';
  var kind;
  var status = 0;
  var match = /^HTTP\/1\.[01]\s+(\d{3})/i.exec(first);
  if (match) {
    kind = 'response';
    status = parseInt(match[1], 10);
  } else if (/^NOTIFY\s+\*\s+HTTP\/1\.[01]/i.test(first)) {
    kind = 'notify';
  } else {
    return null;
  }
  var headers = {};
  for (var i = 1; i < lines.length; i++) {
    var line = lines[i];
    if (line === '') break;
    var colon = line.indexOf(':');
    if (colon <= 0) continue;
    var name = line.slice(0, colon).trim().toLowerCase();
    if (!headers[name]) headers[name] = line.slice(colon + 1).trim();
  }
  return { kind: kind, status: status, headers: headers };
}

/** `max-age` of CACHE-CONTROL in seconds, or null. */
function maxAge(headers) {
  var match = /max-age\s*=\s*(\d+)/i.exec(headers['cache-control'] || '');
  return match ? parseInt(match[1], 10) : null;
}

function capabilityOf(link) {
  if (typeof link.info !== 'function') return Promise.resolve({});
  return link.info().then(
    function (info) {
      var list = (info && info.capabilities) || [];
      for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === 'datagram') return list[i];
      return {};
    },
    function () {
      return {};
    }
  );
}

/**
 * Searches and resolves after `timeout` ms with the answers, one per USN
 * (or LOCATION): `[{ address, port, st, usn, location, server, maxAge,
 * headers }]`, `address` being where the answer came from.
 *
 * `options`: `st` (`ssdp:all`), `timeout` (3000), `mx` (2), `hosts`
 * (addresses to search unicast as well; with them the group is only asked
 * when `multicast` is true), `multicast` (default: when the gateway can).
 * Rejects with `unsupported` when there is neither a group to ask nor a host,
 * and with the link's codes (`forbidden` without `datagram`).
 */
function search(link, options) {
  var settings = options || {};
  if (!link || !link.available) return Promise.reject(UpnpError('unsupported', 'SSDP needs the link; update the OpenIoTHub app'));
  var st = settings.st || 'ssdp:all';
  var timeout = Math.max(500, Math.min(15000, settings.timeout || 3000));
  var hosts = settings.hosts || [];
  return capabilityOf(link).then(function (capability) {
    var wanted = settings.multicast !== undefined ? !!settings.multicast : hosts.length === 0;
    var multicast = wanted && !!capability.multicast;
    if (!multicast && hosts.length === 0) {
      throw UpnpError('unsupported', 'the gateway cannot send multicast; give the address of the device');
    }
    return link.datagram().then(function (udp) {
      return new Promise(function (resolve) {
        var found = [];
        var seen = {};
        udp.onMessage(function (message) {
          var parsed = parseMessage(bytes.decodeText(bytes.of(message.data)));
          if (!parsed || parsed.kind !== 'response' || parsed.status !== 200) return;
          var h = parsed.headers;
          var key = (h.usn || '') + '|' + (h.location || '') + '|' + (h.st || '');
          if (seen[key]) return;
          seen[key] = true;
          found.push({
            address: message.host,
            port: message.port,
            st: h.st || '',
            usn: h.usn || '',
            location: h.location || '',
            server: h.server || '',
            maxAge: maxAge(h),
            headers: h,
          });
        });
        function send() {
          try {
            if (multicast) udp.send(GROUP, PORT, searchRequest(st, settings.mx));
            for (var i = 0; i < hosts.length; i++) udp.send(hosts[i], PORT, searchRequest(st, settings.mx, hosts[i]));
          } catch (error) {
            // A send that fails now may work on the repeat; the answers decide.
          }
        }
        send();
        var repeat = setTimeout(send, Math.min(1000, timeout / 3));
        setTimeout(function () {
          clearTimeout(repeat);
          udp.close();
          resolve(found);
        }, timeout);
      });
    });
  });
}

module.exports = {
  GROUP: GROUP,
  PORT: PORT,
  searchRequest: searchRequest,
  parseMessage: parseMessage,
  maxAge: maxAge,
  search: search,
};
