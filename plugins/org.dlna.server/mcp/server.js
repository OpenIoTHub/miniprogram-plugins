'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const upnp = require('../utils/libs/protocols/upnp/index.js');
const locate = require('../utils/locate.js');

async function withServer(endpoint, fn) {
  const ctx = { endpoint: endpoint, link: endpoint.link };
  const link = linkClient.of(ctx);
  const client = net.create(link);
  try {
    const located = await locate.locate(ctx, link, client, upnp.dms.MEDIA_SERVER);
    const device = await located.device.load();
    if (!device.service(upnp.dms.CONTENT_DIRECTORY)) {
      throw new Error('This device is not a DLNA media server.');
    }
    const server = new upnp.MediaServer(device);
    await server.prepare();
    return await fn({ server, info: device.info() });
  } finally {
    client.close();
  }
}

function mapItem(item) {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title || item.id,
    upnp_class: item.upnpClass || '',
    artist: item.artist || '',
    album: item.album || '',
    duration_seconds: typeof item.duration === 'number' ? item.duration : null,
    child_count: typeof item.childCount === 'number' ? item.childCount : null,
    uri: item.uri || '',
  };
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withServer(endpoint, async ({ server, info }) => {
    if (name === 'get_info') {
      return {
        name: info.friendlyName || endpoint.name || 'DLNA Media Server',
        manufacturer: info.manufacturer || '',
        model: info.modelName || info.modelNumber || '',
        can_search: server.cd.hasAction('Search') === true,
      };
    }
    if (name === 'browse') {
      const objectId = String(args.object_id || upnp.dms.ROOT);
      const start = typeof args.start === 'number' ? args.start : 0;
      const count = typeof args.count === 'number' ? args.count : 50;
      const res = await server.browse(objectId, { start: start, count: count });
      return {
        object_id: objectId,
        total: res.total,
        returned: res.returned,
        items: res.items.map(mapItem),
      };
    }
    if (name === 'search') {
      const query = String(args.query || '').trim();
      if (!query) throw new Error('query is required.');
      const count = typeof args.count === 'number' ? args.count : 50;
      const res = await server.search(upnp.dms.ROOT, upnp.dms.titleContains(query), { start: 0, count: count });
      return {
        query: query,
        total: res.total,
        returned: res.returned,
        items: res.items.map(mapItem),
      };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
