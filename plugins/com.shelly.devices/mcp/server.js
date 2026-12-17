'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const entities = require('../utils/libs/entities/index.js');
const shelly = require('../utils/libs/protocols/shelly/index.js');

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
    throw new Error('No entity "' + ref + '". Call shelly_list_entities to see available entities.');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No controllable Shelly entity found.');
  return match;
}

async function withShelly(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  const client = net.create(link, { maxSockets: 1 });
  const store = entities.createStore({ optimistic: true });
  let device = null;
  try {
    let record = link.available && link.device ? await link.devices.get(link.device).catch(() => null) : null;
    let address = shelly.addressOf(endpoint);
    const hints = record && record.hints;
    if (!endpoint.port && hints && shelly.isDeviceAddress(hints.host)) {
      address = { host: hints.host, port: hints.port || 80, coapHost: hints.host };
    }
    let auth = record ? await link.config.device(record.id).get('auth').catch(() => null) : null;
    device = await shelly.connect({
      client,
      store,
      link: link.available ? link : null,
      host: address.host,
      port: address.port,
      coapHost: address.coapHost,
      auth: auth || null,
      name: endpoint.name || undefined,
    });
    if (!record && link.available && device.info && device.info.mac) {
      const mac = shelly.macKey(device.info.mac);
      const records = await link.devices.list().catch(() => []);
      record = records.find((item) => item.hints && shelly.macKey(item.hints.mac) === mac) || null;
      if (record && device.state && device.state.phase === 'auth') {
        auth = await link.config.device(record.id).get('auth').catch(() => null);
        if (auth) await device.setAuth(auth);
      }
    }
    store.handle((c) => device.handle(c));
    return await fn({ store, device });
  } finally {
    if (device) device.close();
    client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withShelly(endpoint, async ({ store, device }) => {
    if (name === 'list_entities') {
      return {
        info: device.info || {},
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['switch', 'light']);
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
