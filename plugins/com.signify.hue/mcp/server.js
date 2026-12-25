'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const records = require('../utils/libs/records/records.js');
const hue = require('../utils/libs/protocols/hue/api.js');

const BRIDGE = 'bridge';
const KEYS = [['id'], ['host']];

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
    throw new Error('No Hue entity "' + ref + '". Call hue_list_entities first.');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No matching Hue entity found.');
  return match;
}

function bridgeHost(endpoint) {
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

async function loadRecord(link, endpoint, host) {
  if (!link.available) return null;
  if (link.device) {
    const direct = await link.devices.get(link.device).catch(() => null);
    if (direct) return direct;
  }
  const txt = endpoint.txt || {};
  const hints = { host: host, id: String(txt.bridgeid || '').toLowerCase() };
  return records.find(link, hints, KEYS).catch(() => null);
}

async function loadKey(link, record, host, overrideKey) {
  if (overrideKey) return overrideKey;
  if (!link.available) return null;
  if (record) {
    const saved = await link.config.device(record.id).get(BRIDGE).catch(() => null);
    if (saved && saved.key) return saved.key;
  }
  const old = await link.config.get(BRIDGE).catch(() => null);
  if (old && old.key && (!old.host || old.host === host)) return old.key;
  return null;
}

async function withHue(endpoint, apiKey, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Hue requires an OpenIoTHub link runtime.');
  const initialHost = bridgeHost(endpoint);
  const record = await loadRecord(link, endpoint, initialHost);
  const host = initialHost || (record && record.hints && record.hints.host) || '';
  if (!host) throw new Error('Missing Hue Bridge address.');
  const key = await loadKey(link, record, host, apiKey);
  if (!key) throw new Error('Hue Bridge is not paired yet. Open the Philips Hue mini program once to press the bridge button and pair.');
  const store = entities.createStore();
  const hub = hue.createHub({ link, store, host });
  hub.setKey(key);
  try {
    await hub.refresh();
    return await fn({ store, hub });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withHue(endpoint, args && args.api_key, async ({ store }) => {
    if (name === 'list_entities') {
      return { entities: summarize(store) };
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
    if (name === 'activate_scene') {
      const entity = pickEntity(store, args.scene, 'button');
      await store.call(entity.entityId, 'press', {});
      return { scene: labelOf(entity.name, entity.entityId), entity_id: entity.entityId };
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
