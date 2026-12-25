'use strict';

const NOT_GATEWAY = 'the device did not answer like an ESP32 OpenIoTHub gateway';

function isFwVerOk(s) {
  return typeof s === 'string' && /^[0-9A-Za-z._+-]{1,31}$/.test(s);
}

function shouldUpdateFirmware(current, latest) {
  if (!current) return true;
  if (current === latest) return false;
  if (/^\d{8}-/.test(current) && /^\d{8}-/.test(latest) && current.slice(0, 8) > latest.slice(0, 8)) return false;
  return true;
}

function evalFirmwareIndex(data, meta) {
  const chip = meta && typeof meta.target === 'string' ? meta.target : '';
  const flash = meta && typeof meta.flash === 'string' && meta.flash ? meta.flash.toLowerCase() : '4mb';
  const current = meta && typeof meta.version === 'string' ? meta.version : '';
  if (!/^[a-z0-9]{2,16}$/.test(chip)) {
    return { ok: false, update: false, error: '固件清单无效' };
  }
  let maxSize = 4 * 1024 * 1024;
  let file = '';
  if (flash === '4mb') {
    file = `gateway-c-${chip}-app.bin`;
  } else if (flash === '8mb') {
    file = `gateway-c-${chip}-8mb-app.bin`;
  } else if (flash === '16mb' || flash === '32mb' || flash === '64mb' || flash === '128mb') {
    maxSize = 8 * 1024 * 1024;
    file = `gateway-c-${chip}-${flash}-app.bin`;
  } else {
    return { ok: false, update: false, error: '固件清单无效' };
  }
  if (!data || typeof data !== 'object' || !isFwVerOk(data.version) || !Array.isArray(data.chips)) {
    return { ok: false, update: false, error: '固件清单无效' };
  }
  const top = data.version;
  for (let i = 0; i < data.chips.length; i += 1) {
    const it = data.chips[i];
    if (!it || typeof it !== 'object' || it.chip !== chip) continue;
    if (!isFwVerOk(it.version) || it.version !== top) {
      return { ok: false, update: false, error: '固件清单无效' };
    }
    const app = it.app;
    const sz = app && typeof app.size === 'number' ? app.size : NaN;
    if (!app || typeof app !== 'object' || app.path !== file || !Number.isFinite(sz) || Math.floor(sz) !== sz || sz < 32 || sz > maxSize) {
      return { ok: false, update: false, error: '固件清单无效' };
    }
    return {
      ok: true,
      current,
      latest: top,
      update: shouldUpdateFirmware(current, top),
      error: '',
    };
  }
  return { ok: false, update: false, error: '站点上没有本芯片的固件' };
}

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
    const sup = await getJson('/api/services/supported', undefined, 6000).catch(() => null);
    if (sup && sup.ota === false) {
      return {
        current: sup.fw_version || '',
        latest: '',
        update_available: false,
        error: 'OTA is not enabled in this firmware.',
      };
    }
    if (sup && sup.fw_index_url && sup.target && typeof fetch === 'function') {
      try {
        const res = await fetch(sup.fw_index_url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const offer = evalFirmwareIndex(data, {
          target: sup.target,
          version: sup.fw_version || '',
          flash: sup.flash || '4mb',
        });
        if (!offer.ok) {
          return {
            current: sup.fw_version || '',
            latest: '',
            update_available: false,
            error: offer.error || 'Could not check for updates.',
          };
        }
        if (!offer.update) {
          return {
            current: offer.current,
            latest: offer.latest,
            update_available: false,
            error: '',
          };
        }
      } catch (err) {
        return {
          current: sup.fw_version || '',
          latest: '',
          update_available: false,
          error: (err && err.message) || 'Could not check for updates.',
        };
      }
    } else if (sup && typeof sup.fw_version === 'string' && !sup.fw_index_url) {
      return {
        current: sup.fw_version,
        latest: '',
        update_available: false,
        error: 'Could not check for updates.',
      };
    }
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
      rawBody: '1',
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
