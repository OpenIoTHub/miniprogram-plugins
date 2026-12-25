'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const esphome = require('../utils/libs/protocols/esphome/index.js');

const PSK = 'psk';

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
    throw new Error('No ESPHome entity "' + ref + '". Call esphome_list_entities first.');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No matching ESPHome entity found.');
  return match;
}

async function withEspHome(endpoint, overridePsk, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('ESPHome requires an OpenIoTHub link runtime.');
  let record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const candidate = esphome.describe(endpoint);
  if (!record) {
    const all = await link.devices.list().catch(() => []);
    record =
      all.find(
        (r) =>
          r.hints &&
          ((candidate.name && r.hints.instance === candidate.name) ||
            (candidate.mac && r.hints.mac === candidate.mac) ||
            (candidate.host && r.hints.host === candidate.host)),
      ) || null;
  }
  const hints = (record && record.hints) || {};
  const host = hints.host || candidate.host;
  const port = Number(hints.port || candidate.port) || 6053;
  if (!host) throw new Error('Missing ESPHome device address.');
  let psk = overridePsk || null;
  if (!psk && record) {
    psk = await link.config.device(record.id).get(PSK).catch(() => null);
  }
  const store = entities.createStore({ optimistic: true });
  const device = new esphome.Device({
    link,
    store,
    deviceId: (record && record.id) || endpoint.id || 'esphome',
    host,
    port,
    psk: psk || null,
    name: hints.instance || candidate.name || null,
  });
  try {
    await device.start();
    // Allow initial state packets after subscription to settle.
    await new Promise((r) => setTimeout(r, 250));
    return await fn({ store, device });
  } finally {
    await device.stop().catch(() => null);
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withEspHome(endpoint, args && args.encryption_key, async ({ store }) => {
    if (name === 'list_entities') {
      return { entities: summarize(store) };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['light', 'switch', 'fan']);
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
