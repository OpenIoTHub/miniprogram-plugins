'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const miio = require('../utils/libs/protocols/miio/index.js');

const TOKEN_KEY = 'token';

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

function pickEntity(store, ref) {
  const list = store.list();
  if (ref) {
    const exact = store.get(ref);
    if (exact) return exact;
    const lower = String(ref).trim().toLowerCase();
    const byName = list.find((e) => labelOf(e.name, '').toLowerCase() === lower);
    if (byName) return byName;
    throw new Error('No Xiaomi miIO entity "' + ref + '".');
  }
  if (!list.length) throw new Error('No Xiaomi miIO entity found.');
  return list[0];
}

async function withMiio(endpoint, overrideToken, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Xiaomi miIO requires an OpenIoTHub link runtime.');
  const transport = await miio.open(link);
  let device = null;
  let driver = null;
  try {
    let record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
    const txt = endpoint.txt || {};
    const hints = (record && record.hints) || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
    if (!record) {
      const all = await link.devices.list().catch(() => []);
      record = all.find((r) => r.hints && r.hints.host === host) || null;
    }
    let token = overrideToken || null;
    if (!token && record) {
      token = await link.config.device(record.id).get(TOKEN_KEY).catch(() => null);
    }
    if (!host) throw new Error('Missing Xiaomi miIO device IP address.');
    if (!token) throw new Error('Xiaomi miIO device token is not configured. Open the Xiaomi Home (miIO) mini program once to enter its 32-hex token.');
    device = new miio.Device({ transport, host, token, model: (record && record.hints && record.hints.model) || '' });
    const info = await device.info();
    const model = (info && info.model) || (record && record.hints && record.hints.model) || '';
    const store = entities.createStore({ optimistic: true });
    driver = miio.attach({
      device,
      store,
      model,
      info,
      deviceId: 'miio_' + device.deviceId,
      name: (record && record.name) || endpoint.name || model || host,
    });
    await driver.refresh().catch(() => null);
    return await fn({ store, device, info });
  } finally {
    if (driver) driver.close();
    if (device) device.close();
    transport.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withMiio(endpoint, args && args.token, async ({ store, device, info }) => {
    if (name === 'get_status') {
      return {
        info: info || {},
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id);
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
    if (name === 'call_rpc') {
      const method = String(args.method || '').trim();
      if (!method) throw new Error('method is required.');
      const params = args.params_json ? JSON.parse(args.params_json) : [];
      const result = await device.call(method, params);
      return { method: method, result: result };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
