'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const mqtt = require('../utils/libs/protocols/mqtt/index.js');
const brokers = require('../utils/brokers.js');

function labelOf(name, fallback) {
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object') return name.en || name.zh || fallback || '';
  return fallback || '';
}

function summarize(store) {
  return store.list().map((e) => ({
    entity_id: e.entityId,
    domain: e.domain,
    name: labelOf(e.name, e.entityId),
    state: e.state,
    available: e.available,
    attributes: e.attributes,
  }));
}

function pickEntity(store, ref) {
  const list = store.list();
  if (ref) {
    const exact = store.get(ref);
    if (exact) return exact;
    const lower = String(ref).trim().toLowerCase();
    const byName = list.find((e) => labelOf(e.name, '').toLowerCase() === lower);
    if (byName) return byName;
    throw new Error('No MQTT entity "' + ref + '". Call mqtt_list_entities first.');
  }
  if (!list.length) throw new Error('No MQTT entities discovered on this broker.');
  return list[0];
}

async function resolveBroker(link, endpoint) {
  let savedList = [];
  if (link.available) {
    savedList = await brokers.list(link).catch(() => []);
  }
  if (link.available && link.device) {
    const record = await link.devices.get(link.device).catch(() => null);
    const hints = (record && record.hints) || {};
    if (hints.broker) {
      const matched = savedList.find((b) => b.id === hints.broker);
      if (matched) return matched;
    }
  }
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
  const port = Number(txt['ha.port'] || endpoint.remotePort || endpoint.port) || 1883;
  if (host) {
    const matched = savedList.find((b) => b.host === host && Number(b.port || 1883) === port);
    if (matched) return matched;
    return brokers.normalize({
      id: endpoint.id || 'launched',
      name: endpoint.name || host,
      host: host,
      port: port,
      transport: 'tcp',
      ha: true,
      tasmota: true,
    });
  }
  if (savedList.length > 0) return savedList[0];
  throw new Error('No MQTT broker address is configured. Open the MQTT mini program once to add a broker.');
}

async function withMqtt(endpoint, waitMs, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('MQTT devices require an OpenIoTHub link runtime.');
  const broker = await resolveBroker(link, endpoint);
  const store = entities.createStore({ optimistic: true });
  const client = new mqtt.Client(link, brokers.clientOptions(broker, { reconnect: false, connectTimeout: 8000 }));
  const discovery = mqtt.attach(client, store, {
    ha: broker.ha !== false ? { prefix: broker.haPrefix || 'homeassistant' } : false,
    tasmota: broker.tasmota !== false ? { prefix: broker.tasmotaPrefix || 'tasmota/discovery' } : false,
  });
  try {
    client.start();
    await client.opened();
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    return await fn({ store, client, broker });
  } finally {
    discovery.stop();
    await client.end().catch(() => null);
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'publish') {
    const topic = String(args.topic || '').trim();
    if (!topic) throw new Error('topic is required.');
    const payload = String(args.payload !== undefined ? args.payload : '');
    const qos = args.qos === 1 ? 1 : 0;
    const retain = args.retain === true;
    return withMqtt(endpoint, 0, async ({ client }) => {
      await client.publish(topic, payload, { qos, retain });
      return { topic, payload, qos, retain };
    });
  }
  const waitMs = typeof args.wait_ms === 'number' ? Math.max(200, Math.min(args.wait_ms, 5000)) : 1200;
  return withMqtt(endpoint, waitMs, async ({ store, broker }) => {
    if (name === 'list_entities') {
      return {
        broker: { name: broker.name || broker.host, host: broker.host, port: broker.port },
        entities: summarize(store),
      };
    }
    if (name === 'call_service') {
      const entity = pickEntity(store, args.entity_id);
      const data = args.data_json ? JSON.parse(args.data_json) : {};
      await store.call(entity.entityId, args.service, data);
      return { entity_id: entity.entityId, service: args.service, ok: true };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
