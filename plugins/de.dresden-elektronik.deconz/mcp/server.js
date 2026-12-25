'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const entities = require('../utils/libs/entities/index.js');
const deconz = require('../utils/deconz.js');

const KEY = 'apikey';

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

function pickEntity(store, ref, domains) {
  const list = store.list();
  if (ref) {
    const exact = store.get(ref);
    if (exact) return exact;
    const lower = String(ref).trim().toLowerCase();
    const byName = list.find((e) => labelOf(e.name, '').toLowerCase() === lower);
    if (byName) return byName;
    throw new Error('No deCONZ entity "' + ref + '". Call deconz_list_entities first.');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No matching deCONZ entity found.');
  return match;
}

async function withDeconz(endpoint, overrideKey, fn) {
  const link = linkClient.of({ link: endpoint.link });
  const client = net.create(link);
  const store = entities.createStore({ optimistic: true });
  const txt = endpoint.txt || {};
  const savedRecord =
    link.available && link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const hints = (savedRecord && savedRecord.hints) || {};
  const endpointHost = endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
  const deviceHost = hints.host || txt['ha.host'] || endpoint.remoteHost || endpointHost;
  const hasMappedEndpoint = Boolean(endpoint.host) && Number(endpoint.port) > 0;
  const targetHost = hasMappedEndpoint ? endpoint.host : deviceHost;
  const targetPort = hasMappedEndpoint
    ? Number(endpoint.port)
    : Number(hints.port || txt['ha.port'] || endpoint.remotePort) || 80;
  if (!targetHost) throw new Error('Missing deCONZ gateway address.');
  const gateway = new deconz.Gateway({
    client,
    host: targetHost,
    port: targetPort,
    deviceHost: deviceHost || targetHost,
    store,
    openSocket: () => Promise.resolve(null),
  });
  try {
    const config = await gateway.probe();
    let apiKey = overrideKey || null;
    if (!apiKey && link.available) {
      let record = savedRecord;
      if (!record) {
        const records = await link.devices.list().catch(() => []);
        record =
          records.find((r) => r.id === link.device) ||
          records.find((r) => r.hints && config && config.bridgeid && r.hints.bridgeid === config.bridgeid) ||
          null;
      }
      if (record) {
        apiKey = await link.config.device(record.id).get(KEY).catch(() => null);
      }
    }
    if (!apiKey) {
      throw new Error('deCONZ gateway is not paired yet. Open the deCONZ mini program once to authenticate with Phoscon.');
    }
    await gateway.start(apiKey);
    return await fn({ store, config });
  } finally {
    gateway.close();
    client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withDeconz(endpoint, args && args.api_key, async ({ store, config }) => {
    if (name === 'list_entities') {
      return {
        gateway: {
          name: (config && config.name) || endpoint.name || 'deCONZ',
          bridgeid: (config && config.bridgeid) || '',
          apiversion: (config && config.apiversion) || '',
        },
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['light', 'switch']);
      const on = args.on === true;
      const data = {};
      if (on && args.brightness !== undefined && entity.domain === 'light') {
        data.brightness = args.brightness;
      }
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', data);
      return { entity_id: entity.entityId, on: on };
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
