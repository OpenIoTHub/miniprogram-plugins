'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const cast = require('../utils/libs/protocols/cast/protocol.js');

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

async function withCast(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Google Cast requires an OpenIoTHub link runtime.');
  const txt = endpoint.txt || {};
  let host = txt['ha.host'] || endpoint.remoteHost || '';
  if (!host && endpoint.host && endpoint.host !== '127.0.0.1') host = endpoint.host;
  if (!host) throw new Error('Missing Google Cast IP address.');
  const port = Number(txt['ha.port']) || endpoint.remotePort || endpoint.port || 8009;
  const name = txt.fn || txt['ha.name'] || endpoint.name || 'Google Cast';
  const store = entities.createStore();
  const hub = cast.createHub({ link, store, host, port, name });
  try {
    await hub.start();
    return await fn({ store, hub });
  } finally {
    hub.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withCast(endpoint, async ({ store, hub }) => {
    const list = store.list();
    const player = list.find((e) => e.domain === 'media_player') || list[0];
    if (name === 'get_status') {
      return { entities: summarize(store) };
    }
    if (name === 'playback') {
      if (!player) throw new Error('No Cast media player entity found.');
      const map = {
        play: 'media_play',
        pause: 'media_pause',
        stop: 'media_stop',
        turn_off: 'turn_off',
      };
      const service = map[args.action];
      if (!service) throw new Error('Unsupported Cast playback action "' + args.action + '".');
      await store.call(player.entityId, service, {});
      return { action: args.action };
    }
    if (name === 'set_volume') {
      if (!player) throw new Error('No Cast media player entity found.');
      if (args.volume_percent !== undefined) {
        await store.call(player.entityId, 'volume_set', { volume_level: args.volume_percent / 100 });
      }
      if (args.muted !== undefined) {
        await store.call(player.entityId, 'volume_mute', { is_volume_muted: args.muted === true });
      }
      return { volume_percent: args.volume_percent, muted: args.muted };
    }
    if (name === 'play_url') {
      const url = String(args.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('url must start with http:// or https://.');
      await hub.session.load(url);
      return { url: url };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
