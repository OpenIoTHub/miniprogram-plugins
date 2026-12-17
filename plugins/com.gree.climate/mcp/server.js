'use strict';

const linkClient = require('../utils/link.js');
const bytes = require('../utils/libs/bytes/bytes.js');
const entities = require('../utils/libs/entities/index.js');
const gree = require('../utils/libs/protocols/gree/index.js');

const KEY_NAME = 'key';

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
    throw new Error('No Gree entity "' + ref + '".');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No Gree climate entity found.');
  return match;
}

function answerOf(endpoint) {
  const txt = endpoint.txt || {};
  if (txt['ha.source'] !== 'broadcast' || !txt['ha.payload']) return null;
  try {
    return gree.parseScan(bytes.fromHex(txt['ha.payload']), txt['ha.host'] || endpoint.remoteHost || endpoint.host);
  } catch (_) {
    return null;
  }
}

async function withGree(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Gree requires an OpenIoTHub link runtime.');
  const records = await link.devices.list().catch(() => []);
  const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const recordOf = (mac) => records.find((r) => r.hints && r.hints.mac === mac) || null;
  const store = entities.createStore({ optimistic: true });
  const hub = gree.createHub({
    link,
    store,
    interval: 60000,
    keys: {
      load: (mac) => {
        const r = recordOf(mac);
        return r ? link.config.device(r.id).get(KEY_NAME).catch(() => null) : null;
      },
      save: (mac, value) => {
        const r = recordOf(mac);
        return r ? link.config.device(r.id).set(KEY_NAME, value).catch(() => null) : null;
      },
    },
  });
  try {
    const hints = (record && record.hints) || {};
    const txt = endpoint.txt || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
    if (!host) throw new Error('Missing Gree device IP address.');
    const answer = answerOf(endpoint);
    const target = record
      ? { host, mac: hints.mac, cid: hints.cid, name: record.name }
      : answer
        ? Object.assign({}, answer, { name: endpoint.name || answer.name })
        : { host, name: endpoint.name || undefined };
    await hub.add(target);
    return await fn({ store, hub });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withGree(endpoint, async ({ store }) => {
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
