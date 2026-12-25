'use strict';

const linkClient = require('../utils/link.js');
const entities = require('../utils/libs/entities/index.js');
const scan = require('../utils/scan.js');

const BINDKEY = 'bindkey';
const PASSWORD = 'password';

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

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name !== 'read_sensors') throw new Error('Unknown tool "' + name + '".');
  const link = linkClient.of({ link: endpoint.link });
  if (!link.available) throw new Error('Bluetooth sensors require an OpenIoTHub link runtime with BLE support.');

  const store = entities.createStore();
  const hub = new scan.Hub(link, store);
  const [bindkeys, passwords, recordsList] = await Promise.all([
    link.config.get('bindkeys').catch(() => null),
    link.config.get('passwords').catch(() => null),
    link.devices.list().catch(() => []),
  ]);
  const mergedKeys = {};
  const mergedPasswords = {};
  if (bindkeys && typeof bindkeys === 'object') {
    Object.keys(bindkeys).forEach((k) => { mergedKeys[String(k).toLowerCase()] = bindkeys[k]; });
  }
  if (passwords && typeof passwords === 'object') {
    Object.keys(passwords).forEach((k) => { mergedPasswords[String(k).toLowerCase()] = passwords[k]; });
  }
  for (let i = 0; i < recordsList.length; i++) {
    const r = recordsList[i];
    const mac = r.hints && r.hints.ble;
    if (!mac) continue;
    const cfg = link.config.device(r.id);
    const [k, p] = await Promise.all([cfg.get(BINDKEY).catch(() => null), cfg.get(PASSWORD).catch(() => null)]);
    if (k) mergedKeys[String(mac).toLowerCase()] = k;
    if (p) mergedPasswords[String(mac).toLowerCase()] = p;
  }
  hub.setKeys(mergedKeys);
  hub.setPasswords(mergedPasswords);
  const opened = link.device ? recordsList.find((r) => r.id === link.device) : null;
  if (opened && opened.hints && opened.hints.ble) {
    hub.only(opened.hints.ble);
  } else if (args.address) {
    hub.only(String(args.address));
  }

  const durationMs = typeof args.duration_ms === 'number' ? Math.max(1000, Math.min(args.duration_ms, 10000)) : 4000;
  try {
    await hub.start();
    await new Promise((r) => setTimeout(r, durationMs));
    return {
      scanned_ms: durationMs,
      sensors: summarize(store),
    };
  } finally {
    if (typeof hub.stop === 'function') hub.stop();
    else if (typeof hub.close === 'function') hub.close();
  }
}

module.exports = { call };
