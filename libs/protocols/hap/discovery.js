// Finding IP accessories: `_hap._tcp` services and their TXT records (HAP
// "Bonjour TXT record", read the way aiohomekit 4.0.1 zeroconf.py does: keys
// without regard to case, `id` in lower case, missing numbers as defaults).

'use strict';

var types = require('./types.js');

var TYPE = '_hap._tcp';

function number(value, fallback) {
  var parsed = parseInt(value, 10);
  return isNaN(parsed) ? fallback : parsed;
}

/** TXT as `{ key: value }` from an object or a list of "key=value" texts; keys in lower case. */
function txtObject(text) {
  var out = {};
  if (Array.isArray(text)) {
    for (var i = 0; i < text.length; i++) {
      var item = String(text[i]);
      var equals = item.indexOf('=');
      if (equals <= 0) continue;
      out[item.slice(0, equals).toLowerCase()] = item.slice(equals + 1);
    }
  } else if (text && typeof text === 'object') {
    var keys = Object.keys(text);
    for (var k = 0; k < keys.length; k++) {
      if (text[keys[k]] !== null && text[keys[k]] !== undefined) out[keys[k].toLowerCase()] = String(text[keys[k]]);
    }
  }
  return out;
}

/**
 * What the TXT record says about an accessory: `id` (the pairing id in lower
 * case, "aa:bb:cc:dd:ee:ff"), `configNumber` (`c#`, changes when the
 * accessory database changes), `stateNumber` (`s#`), `featureFlags` (`ff`;
 * bit 1 an MFi coprocessor, bit 2 software authentication), `statusFlags`
 * (`sf`; bit 1 not paired), `paired`, `category` (`ci`), `categoryName`,
 * `model` (`md`), `protocolVersion` (`pv`), `setupHash` (`sh`). Null without `id`.
 */
function parseTxt(text) {
  var props = txtObject(text);
  if (!props.id) return null;
  var statusFlags = number(props.sf, 0);
  var category = number(props.ci, 1);
  return {
    id: props.id.toLowerCase(),
    configNumber: number(props['c#'], 0),
    stateNumber: number(props['s#'], 0),
    featureFlags: number(props.ff, 0),
    statusFlags: statusFlags,
    paired: (statusFlags & 1) === 0,
    category: category,
    categoryName: types.CATEGORY[category] || 'other',
    model: props.md || '',
    protocolVersion: props.pv || '1.0',
    setupHash: props.sh || '',
  };
}

/** Whether pairing should ask for the MFi method (aiohomekit utils.pair_with_auth). */
function pairWithAuth(featureFlags) {
  return (featureFlags & 1) !== 0;
}

/**
 * An accessory from a service of link.mdns(): `{ name, host, port,
 * addresses, hostname, ...parseTxt }`, or null when the TXT has no `id`.
 */
function fromService(service) {
  if (!service) return null;
  var info = parseTxt(service.text);
  if (!info) return null;
  var addresses = [].concat(service.addripv4 || [], service.addripv6 || []);
  var hostname = String(service.hostname || '').replace(/\.$/, '');
  info.name = String(service.name || info.model || info.id);
  info.host = addresses.length > 0 ? addresses[0] : hostname;
  info.port = Number(service.port) || 0;
  info.addresses = addresses;
  info.hostname = hostname;
  return info;
}

/**
 * The accessory a launch was opened for, from `oih.endpoint`: a discovery
 * rule puts the device's address in `ha.host` / `ha.port` and keeps its TXT
 * record. Null when the endpoint is not a HAP accessory.
 */
function fromEndpoint(endpoint) {
  if (!endpoint || !endpoint.txt) return null;
  var info = parseTxt(endpoint.txt);
  if (!info) return null;
  var txt = endpoint.txt;
  var host = txt['ha.host'] || endpoint.remoteHost || endpoint.host;
  var port = number(txt['ha.port'], 0) || endpoint.remotePort || endpoint.port;
  info.name = String(txt['ha.name'] || txt.instance || endpoint.name || info.model || info.id);
  info.host = host;
  info.port = port;
  info.addresses = host ? [host] : [];
  info.hostname = txt['ha.hostname'] || '';
  return info;
}

/** Browses `_hap._tcp` through the link. Resolves with the accessories found; `options.timeout` in ms. */
function browse(link, options) {
  var timeout = options && options.timeout ? options.timeout : 3000;
  return link.mdns(TYPE, { timeout: timeout }).then(function (services) {
    var out = [];
    var seen = {};
    for (var i = 0; i < services.length; i++) {
      var info = fromService(services[i]);
      if (!info || !info.host || !info.port || seen[info.id]) continue;
      seen[info.id] = true;
      out.push(info);
    }
    return out;
  });
}

/** Browses and resolves with the accessory of this pairing id (any case), or null. */
function find(link, id, options) {
  var wanted = String(id).toLowerCase();
  return browse(link, options).then(function (found) {
    for (var i = 0; i < found.length; i++) if (found[i].id === wanted) return found[i];
    return null;
  });
}

module.exports = {
  TYPE: TYPE,
  parseTxt: parseTxt,
  pairWithAuth: pairWithAuth,
  fromService: fromService,
  fromEndpoint: fromEndpoint,
  browse: browse,
  find: find,
};
