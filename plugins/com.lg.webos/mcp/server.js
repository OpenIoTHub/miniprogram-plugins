'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const records = require('../utils/libs/records/records.js');
const webos = require('../utils/libs/protocols/webos/protocol.js');

const TV = 'tv';
const KEYS = [['udn'], ['host']];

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

function tvHost(endpoint) {
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

async function withWebOs(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('LG webOS requires an OpenIoTHub link runtime.');
  const host = tvHost(endpoint);
  if (!host) throw new Error('Missing LG webOS TV IP address.');
  const txt = endpoint.txt || {};
  const hints = { host, udn: String(txt['ha.udn'] || '').toLowerCase() };
  let saved = null;
  const record = await records.find(link, hints, KEYS).catch(() => null);
  if (record) {
    saved = await records
      .deviceValue(link, record, TV, { key: TV, matches: (old) => !!old && old.host === host })
      .catch(() => null);
  }
  if (!saved) {
    const old = await link.config.get(TV).catch(() => null);
    if (old && old.host === host) saved = old;
  }
  if (!saved || !saved.key) {
    throw new Error('LG webOS TV is not paired yet. Open the LG webOS mini program once and accept the pairing prompt on the TV.');
  }
  const store = entities.createStore();
  const hub = webos.createHub({
    link,
    store,
    host,
    name: txt['ha.friendlyname'] || endpoint.name || 'LG webOS TV',
    mac: saved.mac || '',
  });
  try {
    try {
      await hub.start(saved.key);
    } catch (err) {
      if (!saved.mac && !hub.mac) throw err;
      hub.mac = hub.mac || saved.mac;
      hub.showOff();
    }
    return await fn({ store, hub });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withWebOs(endpoint, async ({ store }) => {
    const list = store.list();
    const player = list.find((e) => e.domain === 'media_player') || list[0];
    if (name === 'get_status') {
      return { entities: summarize(store) };
    }
    if (name === 'set_power') {
      if (!player) throw new Error('No webOS TV entity found.');
      const on = args.on === true;
      await store.call(player.entityId, on ? 'turn_on' : 'turn_off', {});
      return { on: on };
    }
    if (name === 'set_volume') {
      if (!player) throw new Error('No webOS TV entity found.');
      if (args.volume_percent !== undefined) {
        await store.call(player.entityId, 'volume_set', { volume_level: args.volume_percent / 100 });
      }
      if (args.muted !== undefined) {
        await store.call(player.entityId, 'volume_mute', { is_volume_muted: args.muted === true });
      }
      return { volume_percent: args.volume_percent, muted: args.muted };
    }
    if (name === 'select_source') {
      if (!player) throw new Error('No webOS TV entity found.');
      await store.call(player.entityId, 'select_source', { source: String(args.source || '') });
      return { source: args.source };
    }
    if (name === 'playback') {
      if (!player) throw new Error('No webOS TV entity found.');
      const map = { play: 'media_play', pause: 'media_pause', stop: 'media_stop' };
      const service = map[args.action];
      if (!service) throw new Error('Unsupported action "' + args.action + '".');
      await store.call(player.entityId, service, {});
      return { action: args.action };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
