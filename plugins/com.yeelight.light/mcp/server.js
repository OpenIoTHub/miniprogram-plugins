'use strict';

const linkClient = require('../utils/link.js');
const net = require('../utils/libs/net/index.js');
const entities = require('../utils/libs/entities/index.js');
const yeelight = require('../utils/libs/protocols/yeelight/index.js');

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
    throw new Error('No Yeelight entity "' + ref + '".');
  }
  const match = domain ? list.find((e) => e.domain === domain) : list[0];
  if (!match) throw new Error('No Yeelight lamp found.');
  return match;
}

async function withYeelight(endpoint, fn) {
  const link = linkClient.of({ link: endpoint.link });
  const client = net.create(link);
  const store = entities.createStore({ optimistic: true });
  let driver = null;
  try {
    const record = link.available && link.device ? await link.devices.get(link.device).catch(() => null) : null;
    const hints = (record && record.hints) || {};
    const txt = endpoint.txt || {};
    const host = hints.host || txt['ha.host'] || endpoint.remoteHost || endpoint.host;
    const port = Number(hints.port || txt['ha.port'] || endpoint.remotePort || endpoint.port) || yeelight.CONTROL_PORT;
    if (!host) throw new Error('Missing Yeelight lamp IP address.');
    const support = typeof hints.support === 'string' ? hints.support.split(' ').filter(Boolean) : [];
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out connecting to Yeelight lamp.'));
        }
      }, 8000);
      driver = yeelight.attach({
        net: client,
        store,
        host,
        port,
        id: hints.id || '',
        model: hints.model || '',
        support,
        name: (record && record.name) || endpoint.name || 'Yeelight',
        onState: (state) => {
          if (settled) return;
          if (state === 'online') {
            settled = true;
            clearTimeout(timer);
            resolve();
          } else if (state === 'offline') {
            settled = true;
            clearTimeout(timer);
            reject(new Error('Yeelight lamp is offline.'));
          }
        },
      });
    });
    await driver.refresh();
    return await fn({ store });
  } finally {
    if (driver) driver.close();
    client.close();
  }
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  return withYeelight(endpoint, async ({ store }) => {
    if (name === 'get_status') {
      return { entities: summarize(store) };
    }
    if (name === 'set_power') {
      const entity = pickEntity(store, args.entity_id, 'light');
      const on = args.on === true;
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', {});
      return { entity_id: entity.entityId, on: on };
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
        if (args.effect !== undefined) data.effect = args.effect;
      }
      await store.call(entity.entityId, on ? 'turn_on' : 'turn_off', data);
      return { entity_id: entity.entityId, on: on, data: data };
    }
    throw new Error('Unknown tool "' + name + '".');
  });
}

module.exports = { call };
