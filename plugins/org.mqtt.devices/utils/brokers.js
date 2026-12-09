// The brokers the user set up, kept in the link's config (with the user's
// account) under `brokers`: [{ id, name, host, port, transport, path, verify,
// username, password, clientId, ha, haPrefix, tasmota, tasmotaPrefix }].

const mqtt = require('./libs/protocols/mqtt/index.js');

const KEY = 'brokers';
const CURRENT = 'current';
const TRANSPORTS = ['tcp', 'tls', 'ws', 'wss'];

function defaults(fields) {
  const broker = Object.assign(
    {
      id: '',
      name: '',
      host: '',
      port: 1883,
      transport: 'tcp',
      path: '/mqtt',
      verify: true,
      username: '',
      password: '',
      clientId: '',
      ha: true,
      haPrefix: 'homeassistant',
      tasmota: true,
      tasmotaPrefix: 'tasmota/discovery',
    },
    fields || {},
  );
  if (TRANSPORTS.indexOf(broker.transport) < 0) broker.transport = 'tcp';
  return broker;
}

function list(link) {
  return link.config.get(KEY).then((value) => (Array.isArray(value) ? value.map(defaults) : []));
}

function newId() {
  return 'b' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
}

/** Adds or replaces a broker; resolves with the list. */
function save(link, broker) {
  return list(link).then((brokers) => {
    const kept = defaults(broker);
    if (!kept.id) kept.id = newId();
    const index = brokers.findIndex((item) => item.id === kept.id);
    if (index >= 0) brokers[index] = kept;
    else brokers.push(kept);
    return link.config.set(KEY, brokers).then(() => ({ broker: kept, brokers }));
  });
}

function remove(link, id) {
  return list(link).then((brokers) => {
    const left = brokers.filter((item) => item.id !== id);
    return link.config.set(KEY, left).then(() => left);
  });
}

function current(link) {
  return link.config.get(CURRENT).then((value) => (typeof value === 'string' ? value : ''));
}

function setCurrent(link, id) {
  return link.config.set(CURRENT, id).catch(() => null);
}

/** The options of mqtt.Client for a broker. */
function clientOptions(broker, extra) {
  const options = {
    host: broker.host,
    port: Number(broker.port) || mqtt.DEFAULT_PORTS[broker.transport],
    transport: broker.transport,
    keepalive: 60,
  };
  if (broker.transport === 'ws' || broker.transport === 'wss') options.path = broker.path || '/';
  if (broker.transport === 'tls' || broker.transport === 'wss') options.tls = broker.verify === false ? 'insecure' : true;
  if (broker.username) options.username = broker.username;
  if (broker.username && broker.password) options.password = broker.password;
  if (broker.clientId) options.clientId = broker.clientId;
  return Object.assign(options, extra || {});
}

function addressOf(broker) {
  const scheme = { tcp: 'mqtt', tls: 'mqtts', ws: 'ws', wss: 'wss' }[broker.transport] || 'mqtt';
  const host = broker.host.indexOf(':') >= 0 ? '[' + broker.host + ']' : broker.host;
  const path = broker.transport === 'ws' || broker.transport === 'wss' ? broker.path || '/' : '';
  return scheme + '://' + host + ':' + broker.port + path;
}

/** What identifies a broker's connection: a change of any of these needs a new client. */
function fingerprint(broker) {
  return JSON.stringify([
    broker.host,
    broker.port,
    broker.transport,
    broker.path,
    broker.verify,
    broker.username,
    broker.password,
    broker.clientId,
    broker.ha,
    broker.haPrefix,
    broker.tasmota,
    broker.tasmotaPrefix,
  ]);
}

module.exports = {
  TRANSPORTS,
  defaults,
  list,
  save,
  remove,
  current,
  setCurrent,
  clientOptions,
  addressOf,
  fingerprint,
};
