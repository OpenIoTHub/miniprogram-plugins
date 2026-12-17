'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const records = require('../utils/libs/records/records.js');
const modbus = require('../utils/libs/protocols/modbus/index.js');

const CONNECTION = 'connection';
const PORT = 502;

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
    throw new Error('No Modbus entity "' + ref + '". Call modbus_list_entities first.');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No Modbus entity found.');
  return match;
}

async function loadConnection(link, endpoint) {
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
  const port = Number(txt['ha.port'] || endpoint.remotePort || endpoint.port) || PORT;
  const record = await records.find(link, host ? { host, port } : {}, [['host', 'port']]).catch(() => null);
  if (record) {
    const where = record.hints || {};
    const matches = (old) => (where.serial ? old.serial === where.serial : old.host === where.host);
    const saved = await records.deviceValue(link, record, CONNECTION, { key: CONNECTION, matches }).catch(() => null);
    if (saved) return saved;
  }
  const fallback = await link.config.get(CONNECTION).catch(() => null);
  if (fallback && (!host || fallback.host === host)) return fallback;
  return null;
}

async function withModbus(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Modbus requires an OpenIoTHub link runtime.');
  const saved = await loadConnection(link, endpoint);
  if (!saved || !saved.table || (!saved.host && !saved.serial)) {
    throw new Error('Modbus registers are not configured yet. Open the Modbus mini program once to configure the register table.');
  }
  const store = entities.createStore({ optimistic: true });
  const hub = modbus.createHub({ link, store });
  hub.configure(saved);
  try {
    await hub.start();
    return await fn({ store, saved });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withModbus(endpoint, async ({ store, saved }) => {
    if (name === 'list_entities') {
      return {
        target: saved.serial || (saved.host + ':' + (saved.port || PORT)),
        unit: saved.unit,
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['switch', 'light']);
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
