'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const upnp = require('../utils/libs/protocols/upnp/index.js');
const locate = require('../utils/locate.js');

async function withRenderer(endpoint, fn) {
  const ctx = { endpoint: endpoint, link: endpoint.link };
  const link = linkClient.of(ctx);
  const client = net.create(link);
  try {
    const located = await locate.locate(ctx, link, client, upnp.dmr.MEDIA_RENDERER);
    const device = await located.device.load();
    if (!device.findDevice(upnp.dmr.MEDIA_RENDERER) && !device.service(upnp.dmr.AV_TRANSPORT)) {
      throw new Error('This device is not a DLNA media renderer.');
    }
    const renderer = new upnp.Renderer(device);
    await renderer.prepare();
    return await fn({ renderer, info: device.info() });
  } finally {
    client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withRenderer(endpoint, async ({ renderer, info }) => {
    if (name === 'get_status') {
      const snapshot = await renderer.poll();
      const entity = renderer.entity(snapshot);
      return {
        name: info.friendlyName || endpoint.name || 'DLNA Renderer',
        manufacturer: info.manufacturer || '',
        model: info.modelName || info.modelNumber || '',
        state: entity.state,
        attributes: entity.attributes,
      };
    }
    if (name === 'playback') {
      const map = {
        play: 'media_play',
        pause: 'media_pause',
        stop: 'media_stop',
        next: 'media_next_track',
        previous: 'media_previous_track',
      };
      const service = map[args.action];
      if (!service) throw new Error('Unsupported playback action "' + args.action + '".');
      await renderer.handle({ service: service, data: {} });
      return { action: args.action };
    }
    if (name === 'set_volume') {
      if (args.volume_percent !== undefined) {
        await renderer.handle({ service: 'volume_set', data: { volume_level: args.volume_percent / 100 } });
      }
      if (args.muted !== undefined) {
        await renderer.handle({ service: 'volume_mute', data: { is_volume_muted: args.muted === true } });
      }
      return { volume_percent: args.volume_percent, muted: args.muted };
    }
    if (name === 'play_url') {
      const url = String(args.url || '').trim();
      if (!/^https?:\/\//i.test(url)) throw new Error('url must start with http:// or https://.');
      const fallbackTitle = url.split('/').pop().split('?')[0] || url;
      let title = fallbackTitle;
      if (args.title) {
        title = String(args.title);
      } else {
        try {
          title = decodeURIComponent(fallbackTitle);
        } catch (_) {
          title = fallbackTitle;
        }
      }
      await renderer.playMedia(url, { title: title });
      return { url: url, title: title };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
