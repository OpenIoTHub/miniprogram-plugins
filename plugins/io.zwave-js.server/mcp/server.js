'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const zwavejs = require('../utils/libs/protocols/zwavejs/index.js');

const ADDRESS_KEY = 'server';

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
    throw new Error('No Z-Wave entity "' + ref + '". Call zwave_list_entities first.');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No Z-Wave entity found.');
  return match;
}

async function resolveAddress(link, endpoint) {
  const saved = link.available ? await link.config.get(ADDRESS_KEY).catch(() => null) : null;
  if (saved && saved.host) return { host: saved.host, port: Number(saved.port) || zwavejs.DEFAULT_PORT };
  const record = link.available && link.device ? await link.devices.get(link.device).catch(() => null) : null;
  const hints = (record && record.hints) || {};
  const txt = endpoint.txt || {};
  const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
  const port = Number(hints.port || txt['ha.port'] || endpoint.remotePort || endpoint.port) || zwavejs.DEFAULT_PORT;
  if (!host) throw new Error('Missing Z-Wave JS Server address.');
  return { host, port };
}

async function withZwave(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Z-Wave JS requires an OpenIoTHub link runtime.');
  const address = await resolveAddress(link, endpoint);
  const store = entities.createStore({ optimistic: true });
  const connection = zwavejs.connect({
    link,
    host: address.host,
    port: address.port,
  });
  zwavejs.bind(connection, store);
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out connecting to Z-Wave JS Server.'));
        }
      }, 12000);
      connection.on('ready', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      connection.on('state', (event) => {
        if (settled) return;
        if (event && event.state === 'closed' && event.error) {
          settled = true;
          clearTimeout(timer);
          reject(event.error instanceof Error ? event.error : new Error(String(event.error)));
        }
      });
    });
    return await fn({ store, connection });
  } finally {
    connection.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withZwave(endpoint, async ({ store, connection }) => {
    if (name === 'list_entities') {
      return {
        version: connection.version || {},
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['switch', 'light', 'fan']);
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
