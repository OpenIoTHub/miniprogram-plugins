'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const cloud = require('../utils/libs/cloud/index.js');
const netatmo = require('../utils/libs/protocols/netatmo/index.js');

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
    throw new Error('No Netatmo entity "' + ref + '".');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No matching Netatmo entity found.');
  return match;
}

const sameSignIn = (stored, previous) => !stored || !previous || stored.refresh_token === previous.refresh_token;

async function withNetatmo(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Netatmo Cloud requires an OpenIoTHub link runtime.');
  const client = cloud.client(link);
  const store = entities.createStore({ optimistic: true });
  const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const hints = (record && record.hints) || {};
  const label = typeof hints.account === 'string' ? hints.account : '';
  const stored = (await cloud.account.read(link, label)) || {};
  if (!stored.clientId || !stored.clientSecret || !stored.token) {
    throw new Error('Netatmo account is not signed in. Open the Netatmo mini program once to sign in.');
  }
  const api = netatmo.api(client, {
    clientId: stored.clientId,
    clientSecret: stored.clientSecret,
    token: stored.token,
    save: (token, previous) =>
      cloud.account.update(link, label, { token }, (current) => !!current && sameSignIn(current.token, previous)),
  });
  const hub = netatmo.createHub({ api, store });
  try {
    return await fn({ api, hub, store, record });
  } finally {
    hub.close();
    if (typeof client.close === 'function') client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withNetatmo(endpoint, async ({ api, hub, store, record }) => {
    const items = await api.list();
    if (name === 'list_devices') {
      return {
        devices: items.map((item) => ({
          id: item.id,
          name: item.name || item.id,
          kind: item.kind,
          home: item.homeName || item.home || '',
        })),
      };
    }
    const targetId = (args && args.target_id) || (record && record.hints && String(record.hints.id || '')) || '';
    const chosen = targetId
      ? items.find((i) => String(i.id) === String(targetId) || String(i.name || '').toLowerCase() === String(targetId).toLowerCase())
      : items[0];
    if (!chosen) throw new Error('Netatmo device "' + targetId + '" not found. Call netatmo_list_devices first.');
    await hub.add(chosen);

    if (name === 'get_status') {
      return { device: chosen.name || chosen.id, kind: chosen.kind, entities: summarize(store) };
    }
    if (name === 'set_temperature') {
      const entity = pickEntity(store, args.entity_id, 'climate');
      await store.call(entity.entityId, 'set_temperature', { temperature: args.temperature });
      return { entity_id: entity.entityId, temperature: args.temperature };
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
