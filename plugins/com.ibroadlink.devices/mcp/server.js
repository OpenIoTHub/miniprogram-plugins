'use strict';

const linkClient = require('../utils/link.js');
const bytes = require('../utils/libs/bytes/bytes.js');
const entities = require('../utils/libs/entities/index.js');
const broadlink = require('../utils/libs/protocols/broadlink/index.js');

const codesName = (mac) => 'codes_' + String(mac || '').toLowerCase();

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
    throw new Error('No Broadlink entity "' + ref + '".');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No Broadlink entity found.');
  return match;
}

function answerOf(endpoint) {
  const txt = endpoint.txt || {};
  if (txt['ha.source'] !== 'broadcast' || !txt['ha.payload']) return null;
  try {
    return broadlink.parseDiscover(bytes.fromHex(txt['ha.payload']), txt['ha.host'] || endpoint.remoteHost || endpoint.host);
  } catch (_) {
    return null;
  }
}

async function withBroadlink(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Broadlink requires an OpenIoTHub link runtime.');
  const store = entities.createStore({ optimistic: true });
  const hub = broadlink.createHub({
    link,
    store,
    codes: {
      load: (mac) => link.config.get(codesName(mac)).catch(() => null),
      save: (mac, lib) =>
        Object.keys(lib || {}).length
          ? link.config.set(codesName(mac), lib).catch(() => null)
          : link.config.remove(codesName(mac)).catch(() => null),
    },
  });
  try {
    const record = link.device ? await link.devices.get(link.device).catch(() => null) : null;
    const hints = (record && record.hints) || {};
    const txt = endpoint.txt || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || (endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '');
    if (!host) throw new Error('Missing Broadlink device IP address.');
    const answer = answerOf(endpoint);
    const name = (record && record.name) || endpoint.name || undefined;
    const target = record
      ? { host, mac: hints.mac, devtype: hints.devtype, name }
      : answer
        ? Object.assign({}, answer, { name: name || answer.name })
        : { host, name };
    const entry = await hub.add(target);
    return await fn({ store, hub, entry });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withBroadlink(endpoint, async ({ store, hub, entry }) => {
    if (name === 'get_status') {
      const codes = entry && entry.codes ? Object.keys(entry.codes) : [];
      return {
        entities: summarize(store),
        learned_commands: codes,
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['switch', 'light']);
      const on = args.on === true;
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', {});
      return { entity_id: entity.entityId, on: on };
    }
    if (name === 'send_command') {
      const command = String(args.command || '').trim();
      if (!command) throw new Error('command is required.');
      const entity = pickEntity(store, args.entity_id || command, ['button']);
      await store.call(entity.entityId, 'press', {});
      return { entity_id: entity.entityId, command: labelOf(entity.name, command) };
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
