'use strict';

const linkClient = require('../utils/link.js');
const bytes = require('../utils/libs/bytes/bytes.js');
const entities = require('../utils/libs/entities/index.js');
const fluxled = require('../utils/libs/protocols/fluxled/index.js');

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
    throw new Error('No Magic Home entity "' + ref + '".');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No Magic Home light found.');
  return match;
}

async function withFlux(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Magic Home requires an OpenIoTHub link runtime.');
  const store = entities.createStore({ optimistic: true });
  const hub = fluxled.createHub({ link, store });
  try {
    const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
    const hints = (record && record.hints) || {};
    const txt = endpoint.txt || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
    if (!host) throw new Error('Missing Magic Home device IP address.');
    const answer = fluxled.protocol.parseDiscovery(bytes.fromHex(txt['ha.payload'] || '') || new Uint8Array(0));
    await hub.add({
      host,
      mac: hints.mac || (answer && answer.mac),
      model: (answer && answer.model) || hints.model,
      name: (record && record.name) || endpoint.name || undefined,
    });
    return await fn({ store });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withFlux(endpoint, async ({ store }) => {
    if (name === 'get_status') {
      return { entities: summarize(store) };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, 'light');
      const on = args.on === true;
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', {});
      return { entity_id: entity.entityId, on: on };
    }
    if (name === 'set_light') {
      const entity = pickEntity(store, args.entity_id, 'light');
      const on = args.on !== false;
      const data = {};
      if (on) {
        if (args.brightness !== undefined) data.brightness = args.brightness;
        if (args.color_temp_kelvin !== undefined) data.color_temp_kelvin = args.color_temp_kelvin;
        if (args.red !== undefined && args.green !== undefined && args.blue !== undefined) {
          data.rgb_color = [args.red, args.green, args.blue];
        }
        if (args.effect !== undefined) data.effect = args.effect;
      }
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', data);
      return { entity_id: entity.entityId, on: on, data: data };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
