'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const entities = require('../utils/libs/entities/index.js');
const upnp = require('../utils/libs/protocols/upnp/index.js');
const sonos = require('../utils/sonos.js');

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
    throw new Error('No Sonos entity "' + ref + '". Call sonos_get_status first.');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No Sonos speaker found.');
  return match;
}

async function withSonos(endpoint, fn) {
  const ctx = { endpoint: endpoint, link: endpoint.link };
  const link = linkClient.of(ctx);
  const client = net.create(link);
  const found = upnp.context.fromContext(ctx);
  if (!found.host) {
    client.close();
    throw new Error('Missing Sonos speaker address.');
  }
  const store = entities.createStore({ optimistic: true });
  const household = new sonos.Household({
    client,
    reach: found.reach,
    host: found.host,
    store,
    texts: { standalone: 'Not grouped' },
  });
  store.handle((c) => household.handle(c));
  try {
    await household.poll();
    return await fn({ store, household });
  } finally {
    household.stop();
    client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withSonos(endpoint, async ({ store }) => {
    if (name === 'get_status') {
      return { entities: summarize(store) };
    }
    if (name === 'playback') {
      const entity = pickEntity(store, args.entity_id, 'media_player');
      const map = {
        play: 'media_play',
        pause: 'media_pause',
        stop: 'media_stop',
        next: 'media_next_track',
        previous: 'media_previous_track',
      };
      const service = map[args.action];
      if (!service) throw new Error('Unsupported playback action "' + args.action + '".');
      await store.call(entity.entityId, service, {});
      return { entity_id: entity.entityId, action: args.action };
    }
    if (name === 'set_volume') {
      const entity = pickEntity(store, args.entity_id, 'media_player');
      if (args.volume_percent !== undefined) {
        await store.call(entity.entityId, 'volume_set', { volume_level: args.volume_percent / 100 });
      }
      if (args.muted !== undefined) {
        await store.call(entity.entityId, 'volume_mute', { is_volume_muted: args.muted === true });
      }
      return { entity_id: entity.entityId, volume_percent: args.volume_percent, muted: args.muted };
    }
    if (name === 'select_source') {
      const entity = pickEntity(store, args.entity_id, 'media_player');
      await store.call(entity.entityId, 'select_source', { source: String(args.source || '') });
      return { entity_id: entity.entityId, source: args.source };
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
