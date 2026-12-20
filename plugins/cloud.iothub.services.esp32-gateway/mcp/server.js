'use strict';

const NOT_GATEWAY = 'the device did not answer like an ESP32 OpenIoTHub gateway';

function parseJson(body) {
  try {
    const parsed = JSON.parse(body);
    if (parsed === null || typeof parsed !== 'object') {
      throw new Error(NOT_GATEWAY);
    }
    return parsed;
  } catch (error) {
    throw new Error(NOT_GATEWAY);
  }
}

async function getJson(path, query, timeoutMs) {
  const response = await oih.http({
    method: 'GET',
    path,
    query,
    timeoutMs: timeoutMs || 10000,
    checkStatus: true,
  });
  return parseJson(response.body);
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }

  if (name === 'get_status') {
    const s = await getJson('/status');
    if (typeof s.version !== 'string' || typeof s.target !== 'string') {
      throw new Error(NOT_GATEWAY);
    }
    return {
      version: s.version,
      target: s.target,
      idf: s.idf || '',
      build: s.build || '',
      partition: s.partition || '',
      uuid: s.uuid || '',
      link: s.link || '',
      ip: s.ip || '',
      mac: s.mac || '',
      ssid: s.ssid || '',
      rssi: s.rssi,
      channel: s.channel,
      uptime_seconds: s.uptime,
      heap_free_bytes: s.heap_free,
      heap_min_bytes: s.heap_min,
      psram_bytes: s.psram || 0,
      psram_free_bytes: s.psram_free || 0,
      tls: Boolean(s.tls),
      p2p: Boolean(s.p2p),
      servers: Array.isArray(s.servers) ? s.servers : [],
      configs: Array.isArray(s.configs) ? s.configs : [],
    };
  }

  if (name === 'list_access_log') {
    const rawLimit = args && args.limit != null ? Number(args.limit) : 20;
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 20;
    const data = await getJson('/api/access-log', { limit: String(limit) });
    if (!Array.isArray(data.entries)) {
      throw new Error(NOT_GATEWAY);
    }
    return {
      capacity: data.capacity || 0,
      entries: data.entries,
    };
  }

  if (name === 'scan_wifi') {
    const list = await getJson('/scan', undefined, 20000);
    if (!Array.isArray(list)) {
      throw new Error(NOT_GATEWAY);
    }
    return {
      networks: list.map((ap) => ({
        ssid: ap.ssid || '',
        rssi: ap.rssi,
        band: ap.band || '',
        channel: ap.ch,
        open: !ap.auth,
      })),
    };
  }

  if (name === 'check_firmware') {
    const fw = await getJson('/api/firmware', undefined, 20000);
    return {
      current: fw.current || '',
      latest: fw.latest || '',
      update_available: Boolean(fw.update),
      error: fw.error || '',
    };
  }

  if (name === 'get_services') {
    const data = await getJson('/api/services');
    if (!Array.isArray(data.services)) {
      throw new Error(NOT_GATEWAY);
    }
    const supported_types = Array.isArray(data.supported_types)
      ? data.supported_types
      : data.services.filter((s) => s && s.supported && s.id).map((s) => s.id);
    return { supported_types, services: data.services };
  }

  if (name === 'reboot') {
    const response = await oih.http({
      method: 'POST',
      path: '/reboot',
      body: '1',
      timeoutMs: 10000,
      checkStatus: false,
    });
    if (response.status === 401) {
      throw new Error('Authentication required by the gateway web password.');
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Gateway returned HTTP ${response.status}: ${response.body || ''}`);
    }
    return { ok: true, message: String(response.body || 'Restarting') };
  }

  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
