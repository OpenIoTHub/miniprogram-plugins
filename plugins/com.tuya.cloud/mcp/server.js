'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const cloud = require('../utils/libs/cloud/index.js');
const tuya = require('../utils/libs/protocols/tuya-cloud/index.js');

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
    throw new Error('No Tuya entity "' + ref + '".');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No matching Tuya entity found.');
  return match;
}

async function withTuya(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Tuya Cloud requires an OpenIoTHub link runtime.');
  const client = cloud.client(link);
  const store = entities.createStore({ optimistic: true });
  const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const hints = (record && record.hints) || {};
  const label = typeof hints.account === 'string' ? hints.account : '';
  const stored = await cloud.account.read(link, label);
  if (!stored || !stored.clientId || !stored.secret || !tuya.regionOf(stored.region)) {
    throw new Error('Tuya Cloud credentials are not saved. Open the Tuya Cloud mini program once to enter Access ID, Secret, and region.');
  }
  const api = tuya.api(client, { clientId: stored.clientId, secret: stored.secret, region: stored.region, link });
  const hub = tuya.createHub({ api, store });
  try {
    return await fn({ api, hub, store, record });
  } finally {
    hub.close();
    if (typeof client.close === 'function') client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withTuya(endpoint, async ({ api, hub, store, record }) => {
    if (name === 'list_devices') {
      const list = await api.devices();
      return {
        devices: list.map((d) => ({
          id: d.id,
          name: d.name || d.id,
          category: d.category || '',
          product: d.product || '',
          online: d.online !== false,
        })),
      };
    }
    let item = null;
    if (args && args.target_id) {
      const list = await api.devices();
      const wanted = String(args.target_id).toLowerCase();
      item = list.find((d) => String(d.id).toLowerCase() === wanted || String(d.name || '').toLowerCase() === wanted);
      if (!item) throw new Error('Tuya device "' + args.target_id + '" not found. Call tuya_list_devices first.');
    } else if (record && record.hints && record.hints.id) {
      item = {
        id: String(record.hints.id),
        name: record.name,
        category: record.hints.category || '',
        product: record.hints.product || '',
      };
    } else {
      const list = await api.devices();
      item = list[0];
      if (!item) throw new Error('No Tuya devices found in this account.');
    }
    await hub.add(item);

    if (name === 'get_status') {
      return { device: item.name || item.id, category: item.category || '', entities: summarize(store) };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['switch', 'light', 'fan', 'climate']);
      const on = args.on === true;
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', {});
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
