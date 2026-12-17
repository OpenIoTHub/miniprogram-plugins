'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const entities = require('../utils/libs/entities/index.js');
const wled = require('../utils/wled.js');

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

function pickEntity(store, ref, preferredDomain) {
  const list = store.list();
  if (ref) {
    const exact = store.get(ref);
    if (exact) return exact;
    const lower = String(ref).trim().toLowerCase();
    const byName = list.find((e) => labelOf(e.name, '').toLowerCase() === lower);
    if (byName) return byName;
    throw new Error('No entity "' + ref + '". Call wled_get_status to list entities.');
  }
  const match = preferredDomain ? list.find((e) => e.domain === preferredDomain) : list[0];
  if (!match) throw new Error('No matching WLED entity found.');
  return match;
}

function ownAddress(endpoint) {
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || (net.isLoopback(endpoint.host) ? '' : endpoint.host);
  const port = Number(txt['ha.port']) || endpoint.remotePort || endpoint.port || 80;
  return { host: host || '', port: port };
}

async function withWled(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  const client = net.create(link);
  const store = entities.createStore({ optimistic: true });
  let device = null;
  try {
    const saved = link.available && link.device ? await link.devices.get(link.device).catch(() => null) : null;
    const hints = (saved && saved.hints) || {};
    const addresses = [];
    if (endpoint.host && endpoint.port > 0) addresses.push({ host: endpoint.host, port: endpoint.port });
    if (hints.host) addresses.push({ host: hints.host, port: hints.port || 80 });
    const own = ownAddress(endpoint);
    if (own.host) addresses.push(own);
    const found = await wled.locate({ client, link, addresses, mac: hints.mac, instance: hints.instance });
    device = wled.connect({
      client,
      store,
      host: found.host,
      port: found.port,
      mac: found.info.mac,
    });
    const info = await device.ready;
    return await fn({ store, device, info });
  } finally {
    if (device) device.close();
    client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withWled(endpoint, async ({ store, info }) => {
    if (name === 'get_status') {
      return {
        name: info.name || endpoint.name || 'WLED',
        version: info.ver || '',
        mac: info.mac || '',
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, 'light');
      const service = args.on === true ? 'turn_on' : 'turn_off';
      await store.call(entity.entityId, service, {});
      return { entity_id: entity.entityId, on: args.on === true };
    }
    if (name === 'set_light') {
      const entity = pickEntity(store, args.entity_id, 'light');
      const data = {};
      if (args.brightness !== undefined) data.brightness = args.brightness;
      if (args.red !== undefined && args.green !== undefined && args.blue !== undefined) {
        data.rgb_color = [args.red, args.green, args.blue];
      }
      if (args.color_temp_kelvin !== undefined) data.color_temp_kelvin = args.color_temp_kelvin;
      if (args.effect !== undefined) data.effect = args.effect;
      const service = args.on === false ? 'turn_off' : 'turn_on';
      await store.call(entity.entityId, service, service === 'turn_on' ? data : {});
      return { entity_id: entity.entityId, service: service, data: data };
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
