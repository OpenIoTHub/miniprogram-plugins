'use strict';

const linkClient = require('../utils/link.js');
const bytes = require('../utils/libs/bytes/bytes.js');
const entities = require('../utils/libs/entities/index.js');
const midea = require('../utils/libs/protocols/midea/index.js');

const SECRET_NAME = 'secret';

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

function pickEntity(store, ref, domain) {
  const list = store.list();
  if (ref) {
    const exact = store.get(ref);
    if (exact) return exact;
    const lower = String(ref).trim().toLowerCase();
    const byName = list.find((e) => labelOf(e.name, '').toLowerCase() === lower);
    if (byName) return byName;
    throw new Error('No Midea entity "' + ref + '".');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No Midea entity found.');
  return match;
}

function answerOf(endpoint) {
  const txt = endpoint.txt || {};
  if (txt['ha.source'] !== 'broadcast' || !txt['ha.payload']) return null;
  try {
    return midea.parseBroadcast(bytes.fromHex(txt['ha.payload']), txt['ha.host'] || endpoint.remoteHost || endpoint.host);
  } catch (_) {
    return null;
  }
}

async function withMidea(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Midea requires an OpenIoTHub link runtime.');
  const records = await link.devices.list().catch(() => []);
  const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const recordOf = (deviceId) => records.find((r) => r.hints && String(r.hints.deviceId) === String(deviceId)) || null;
  const store = entities.createStore({ optimistic: true });
  const hub = midea.createHub({
    link,
    store,
    interval: 30000,
    credentials: {
      load: (deviceId) => {
        const r = recordOf(deviceId);
        return r ? link.config.device(r.id).get(SECRET_NAME).catch(() => null) : null;
      },
      save: (deviceId, value) => {
        const r = recordOf(deviceId);
        return r ? link.config.device(r.id).set(SECRET_NAME, value).catch(() => null) : null;
      },
    },
  });
  try {
    const hints = (record && record.hints) || {};
    const txt = endpoint.txt || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
    if (!host) throw new Error('Missing Midea appliance IP address.');
    const answer = answerOf(endpoint);
    const name = (record && record.name) || endpoint.name || undefined;
    let info;
    if (record && hints.deviceId) {
      info = { host, port: hints.tcpPort, deviceId: hints.deviceId, type: hints.type, protocol: hints.protocol, model: hints.model, name };
    } else if (answer) {
      info = Object.assign({}, answer, { name });
    } else {
      info = Object.assign({}, await hub.identify(host), { name });
    }
    await hub.add(info);
    return await fn({ store });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withMidea(endpoint, async ({ store }) => {
    if (name === 'get_status') {
      return { entities: summarize(store) };
    }
    if (name === 'set_climate') {
      const entity = pickEntity(store, args.entity_id, 'climate');
      if (args.hvac_mode !== undefined) {
        await store.call(entity.entityId, 'set_hvac_mode', { hvac_mode: args.hvac_mode });
      }
      if (args.temperature !== undefined) {
        await store.call(entity.entityId, 'set_temperature', { temperature: args.temperature });
      }
      if (args.fan_mode !== undefined) {
        await store.call(entity.entityId, 'set_fan_mode', { fan_mode: args.fan_mode });
      }
      if (args.swing_mode !== undefined) {
        await store.call(entity.entityId, 'set_swing_mode', { swing_mode: args.swing_mode });
      }
      return { entity_id: entity.entityId, updated: true };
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
