'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const govee = require('../utils/libs/protocols/govee/index.js');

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
    throw new Error('No Govee entity "' + ref + '".');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No Govee light found.');
  return match;
}

function targetHost(endpoint, hints) {
  const txt = endpoint.txt || {};
  return (hints && hints.host) || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
}

async function withGovee(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Govee LAN requires an OpenIoTHub link runtime.');
  const store = entities.createStore({ optimistic: true });
  const hub = govee.createHub({ link, store });
  try {
    const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
    const hints = (record && record.hints) || {};
    const host = targetHost(endpoint, hints);
    if (!host) throw new Error('Missing Govee device IP address.');
    await hub.add({
      host: host,
      id: hints.mac || undefined,
      sku: hints.model || undefined,
      name: (record && record.name) || endpoint.name || undefined,
    });
    return await fn({ store, hub });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withGovee(endpoint, async ({ store }) => {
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
      }
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', data);
      return { entity_id: entity.entityId, on: on, data: data };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
