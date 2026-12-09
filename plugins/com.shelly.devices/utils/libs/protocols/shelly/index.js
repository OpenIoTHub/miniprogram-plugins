// libs/protocols/shelly: Shelly devices of every generation, after Home
// Assistant's shelly integration (commit 64337aea) and the library it pins,
// aioshelly 14.8.0. API: README.md of this directory.
//
// Copy libs/protocols/shelly, libs/net and libs/bytes to utils/libs/ of the
// mini program and require utils/libs/protocols/shelly/index.js.

'use strict';

var common = require('./common.js');
var coiot = require('./coiot.js');
var rpc = require('./rpc.js');
var rpcEntities = require('./rpc-entities.js');
var blockEntities = require('./block-entities.js');
var RpcDevice = require('./rpc-device.js').RpcDevice;
var BlockDevice = require('./block-device.js').BlockDevice;

var PROBE_TIMEOUT = 8000;
var MDNS_TYPES = ['_shelly._tcp', '_http._tcp'];

/**
 * GET /shelly, which needs no password on any generation. Resolves with
 * `{ gen, model, mac, id, name, auth, firmware, raw }`: `gen` is 1 for the
 * first generation (no `gen` member), `auth` whether a password is set.
 */
function probe(client, host, port) {
  return client.json({ host: host, port: port || 80, path: '/shelly', timeout: PROBE_TIMEOUT }).then(function (raw) {
    if (!common.isObject(raw) || !raw.mac) throw common.ShellyError('protocol', 'not a Shelly device: /shelly has no mac');
    var gen = common.isNumber(raw.gen) ? raw.gen : 1;
    return {
      gen: gen,
      model: gen === 1 ? raw.type || '' : raw.model || '',
      app: raw.app || '',
      mac: raw.mac,
      id: raw.id || '',
      name: raw.name || null,
      auth: gen === 1 ? !!raw.auth : !!raw.auth_en,
      firmware: gen === 1 ? raw.fw || '' : raw.ver || raw.fw_id || '',
      raw: raw,
    };
  });
}

/** Whether `host` is an IPv4 address that is not a loopback address (where CoIoT can be sent). */
function isDeviceAddress(host) {
  return typeof host === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host.indexOf('127.') !== 0;
}

/**
 * Where to reach the device of a launch (`oih.endpoint`): `{ host, port }`
 * for HTTP (the endpoint, which on any app leads to the device), and
 * `coapHost`, its own IPv4 address in the gateway's network for CoIoT
 * (`ha.host` of a discovered endpoint, the remote address of a tunnel, or
 * the endpoint itself), or null.
 */
function addressOf(endpoint) {
  var txt = (endpoint && endpoint.txt) || {};
  var candidates = [txt['ha.host'], endpoint && endpoint.remoteHost, endpoint && endpoint.host];
  var coapHost = null;
  for (var i = 0; i < candidates.length; i++) {
    if (isDeviceAddress(candidates[i])) {
      coapHost = candidates[i];
      break;
    }
  }
  return { host: endpoint.host, port: endpoint.port || 80, coapHost: coapHost };
}

/**
 * Finds a device on the gateway's network with the link's mDNS: `options`
 * `mac` and/or `instance` (the mDNS instance name), `timeout` (ms). Resolves
 * with `{ host, port, name, type }` or null.
 */
function discover(link, options) {
  var settings = options || {};
  var mac = common.macKey(settings.mac);
  var instance = settings.instance ? String(settings.instance).toLowerCase() : '';
  if (!link || !link.available || !link.has('mdns')) return Promise.resolve(null);
  var index = 0;
  function next() {
    if (index >= MDNS_TYPES.length) return Promise.resolve(null);
    var type = MDNS_TYPES[index++];
    return link.mdns(type, { timeout: settings.timeout || 3000 }).then(
      function (services) {
        for (var i = 0; i < services.length; i++) {
          var service = services[i];
          var name = String(service.name || '').toLowerCase();
          if (type === '_http._tcp' && name.indexOf('shelly') !== 0) continue;
          var text = JSON.stringify(service.text || {}).toLowerCase();
          var matches = (instance && name === instance) || (mac && (name.indexOf(mac) >= 0 || name.indexOf(mac.slice(-6)) >= 0 || text.indexOf(mac) >= 0));
          var address = (service.addripv4 && service.addripv4[0]) || (service.addripv6 && service.addripv6[0]);
          if (matches && address) return { host: address, port: service.port || 80, name: service.name, type: type };
        }
        return next();
      },
      function () {
        return next();
      }
    );
  }
  return next();
}

/**
 * Connects to one device and keeps its entities in `options.store`.
 * `options`: `client` (net.create(link)), `store`, `link` (sdk/link.js, for
 * CoIoT; may be null), `host`, `port`, `coapHost`, `auth` (`{ username,
 * password }`; the second generation only uses the password), `name`,
 * `onState(state)`, `onEvent(event)` (second generation: NotifyEvent),
 * `coiot` (a shared coiot.Channel; opened from `link` when not given:
 * the multicast group where the link can listen to it, the datagram socket
 * that asks when `coapHost` is known).
 *
 * Resolves after the first read with `{ gen, info, state, handle(call),
 * refresh(), setAuth(auth), close() }`; `handle` is what `store.handle`
 * needs for this device. Rejects only when /shelly cannot be read.
 */
function connect(options) {
  var ownChannel = null;
  return probe(options.client, options.host, options.port).then(function (info) {
    var auth = options.auth || null;
    var device;
    var channel = Promise.resolve(options.coiot || null);
    if (info.gen === 1 && !options.coiot && options.link) {
      // Without the device's own address only the group can be heard.
      channel = coiot.open(options.link, { ask: !!options.coapHost }).then(function (opened) {
        ownChannel = opened;
        return opened;
      });
    }
    return channel.then(function (coiotChannel) {
      if (info.gen === 1) {
        device = new BlockDevice({
          client: options.client,
          store: options.store,
          host: options.host,
          port: options.port,
          coapHost: options.coapHost,
          coiot: coiotChannel,
          info: info.raw,
          auth: auth,
          name: options.name,
          onState: options.onState,
        });
      } else {
        device = new RpcDevice({
          client: options.client,
          store: options.store,
          host: options.host,
          port: options.port,
          info: info.raw,
          password: auth ? auth.password : null,
          name: options.name,
          onState: options.onState,
          onEvent: options.onEvent,
        });
      }
      return device.start();
    }).then(function () {
      var handle = {
        gen: info.gen,
        info: info,
        device: device,
        handle: function (call) {
          return device.handle(call);
        },
        refresh: function () {
          return device.refresh();
        },
        setAuth: function (next) {
          if (info.gen === 1) return device.setAuth(next || null);
          return device.setPassword(next ? next.password : null);
        },
        close: function () {
          device.close();
          if (ownChannel) ownChannel.close();
          ownChannel = null;
        },
      };
      Object.defineProperty(handle, 'state', {
        enumerable: true,
        get: function () {
          return device.state;
        },
      });
      return handle;
    });
  });
}

module.exports = {
  probe: probe,
  connect: connect,
  discover: discover,
  addressOf: addressOf,
  isDeviceAddress: isDeviceAddress,
  coiot: coiot,
  rpc: rpc,
  rpcEntities: rpcEntities,
  blockEntities: blockEntities,
  RpcDevice: RpcDevice,
  BlockDevice: BlockDevice,
  ShellyError: common.ShellyError,
  macKey: common.macKey,
};
