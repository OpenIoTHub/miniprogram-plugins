'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const hap = require('../utils/libs/protocols/hap/index.js');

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
    throw new Error('No HomeKit entity "' + ref + '". Call homekit_list_entities first.');
  }
  const match = domains ? list.find((e) => domains.indexOf(e.domain) >= 0) : list[0];
  if (!match) throw new Error('No matching HomeKit entity found.');
  return match;
}

async function withHomeKit(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('HomeKit requires an OpenIoTHub link runtime.');
  let entry = null;
  if (link.device) {
    const record = await link.devices.get(link.device).catch(() => null);
    if (record) {
      const pairing = await hap.storage.loadPairing(link, record.id).catch(() => null);
      if (pairing) entry = { record, pairing };
    }
  }
  if (!entry) {
    const paired = await hap.storage.listPaired(link).catch(() => []);
    const txt = endpoint.txt || {};
    const wantedId = String(txt.id || '').toLowerCase();
    const wantedHost = txt['ha.host'] || endpoint.remoteHost || endpoint.host || '';
    entry =
      paired.find((p) => wantedId && String((p.record.hints || {}).id || '').toLowerCase() === wantedId) ||
      paired.find((p) => wantedHost && (p.record.hints || {}).host === wantedHost) ||
      null;
  }
  if (!entry || !entry.pairing) {
    throw new Error('This HomeKit accessory is not paired yet. Open the HomeKit mini program once to pair it with its 8-digit setup code.');
  }
  const store = entities.createStore({ optimistic: true });
  const bridge = hap.bridge.create(store);
  const controller = hap.controllerFor(link, entry.record, entry.pairing);
  bridge.add(controller, { id: entry.pairing.AccessoryPairingID, name: entry.record.name });
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out connecting to HomeKit accessory.'));
        }
      }, 12000);
      controller.on('state', (event) => {
        if (settled) return;
        if (event.state === 'connected') {
          settled = true;
          clearTimeout(timer);
          resolve();
        } else if (event.state === 'unpaired') {
          settled = true;
          clearTimeout(timer);
          reject(new Error('HomeKit accessory rejected the stored pairing. Pair it again in the HomeKit mini program.'));
        } else if (event.state === 'disconnected' && event.error) {
          settled = true;
          clearTimeout(timer);
          reject(event.error instanceof Error ? event.error : new Error(String(event.error)));
        }
      });
      controller.start();
    });
    return await fn({ store, controller, record: entry.record });
  } finally {
    controller.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withHomeKit(endpoint, async ({ store, controller, record }) => {
    if (name === 'list_entities') {
      return {
        accessory: record.name,
        entities: summarize(store),
      };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, ['light', 'switch', 'fan']);
      const on = args.on === true;
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', {});
      return { entity_id: entity.entityId, on: on };
    }
    if (name === 'identify') {
      await controller.identify();
      return { accessory: record.name, identified: true };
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
