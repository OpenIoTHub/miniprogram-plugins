'use strict';

const QR_STD_HOST = 'guonei.servers.iothub.cloud';

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function utf8Bytes(str) {
  const s = String(str || '');
  const out = [];
  for (let i = 0; i < s.length; i += 1) {
    let code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function bytesToBase64(bytes) {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += has2 ? B64_CHARS[b2 & 63] : '=';
  }
  return out;
}

function basicAuthHeader(password) {
  const p = String(password || '');
  if (!p) return '';
  return 'Basic ' + bytesToBase64(utf8Bytes('admin:' + p));
}

function maskId(id) {
  const s = String(id || '').trim();
  if (s.length <= 14) return s;
  return s.slice(0, 8) + '…' + s.slice(-4);
}

function maskUuids(text) {
  return String(text || '').replace(
    /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g,
    (m) => maskId(m),
  );
}

function gatewayShareUrl(runId, host) {
  const id = String(runId || '').trim();
  if (!id) return '';
  const h = String(host || '').trim();
  if (!h || h === QR_STD_HOST) {
    return 'https://iothub.cloud/a/g?id=' + id;
  }
  return 'https://iothub.cloud/a/g?id=' + id + '&host=' + h;
}

// ---------------- Pure-JS PNG encoder for /DisplayQrHandler SVG ----------------

let crcTable = null;
function getCrcTable() {
  if (crcTable) return crcTable;
  crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }
  return crcTable;
}

function crc32(bytes, start, length) {
  const table = getCrcTable();
  let c = 0xffffffff;
  const end = start + length;
  for (let i = start; i < end; i += 1) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return (((b << 16) | a) >>> 0);
}

function writeU32BE(buf, offset, val) {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function zlibStore(raw) {
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let src = 0;
  let dst = 2;
  for (let b = 0; b < blocks; b += 1) {
    const chunkLen = Math.min(65535, raw.length - src);
    const last = b === blocks - 1 ? 1 : 0;
    out[dst] = last;
    out[dst + 1] = chunkLen & 0xff;
    out[dst + 2] = (chunkLen >>> 8) & 0xff;
    const nlen = (~chunkLen) & 0xffff;
    out[dst + 3] = nlen & 0xff;
    out[dst + 4] = (nlen >>> 8) & 0xff;
    dst += 5;
    out.set(raw.subarray(src, src + chunkLen), dst);
    src += chunkLen;
    dst += chunkLen;
  }
  writeU32BE(out, dst, adler32(raw));
  return out;
}

function pngChunk(type, data) {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  writeU32BE(chunk, 8 + data.length, crc32(chunk, 4, 4 + data.length));
  return chunk;
}

function encode1BitGrayPng(width, height, isBlack) {
  const rowBytes = Math.ceil(width / 8);
  const raw = new Uint8Array(height * (1 + rowBytes));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + rowBytes);
    raw[rowStart] = 0; // filter: None
    for (let xb = 0; xb < rowBytes; xb += 1) {
      let byte = 0xff; // 1 = white in 1-bit grayscale
      for (let bit = 0; bit < 8; bit += 1) {
        const x = xb * 8 + bit;
        if (x < width && isBlack(x, y)) {
          byte &= ~(1 << (7 - bit));
        }
      }
      raw[rowStart + 1 + xb] = byte;
    }
  }

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 1; // 1-bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIhdr = pngChunk('IHDR', ihdr);
  const cIdat = pngChunk('IDAT', zlibStore(raw));
  const cIend = pngChunk('IEND', new Uint8Array(0));

  const total = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  total.set(sig, off); off += sig.length;
  total.set(cIhdr, off); off += cIhdr.length;
  total.set(cIdat, off); off += cIdat.length;
  total.set(cIend, off);
  return total;
}

/**
 * Converts the crisp SVG returned by ESP32 gateway-c's /DisplayQrHandler
 * into a 1-bit PNG data URL so <image> displays reliably across Android, iOS and Desktop.
 */
function svgQrToPngDataUrl(svgText, scale) {
  if (typeof svgText !== 'string' || svgText.indexOf('<svg') < 0) return '';
  const vb = /viewBox\s*=\s*["']0\s+0\s+(\d+)\s+(\d+)["']/.exec(svgText);
  if (!vb) return '';
  const dim = Number(vb[1]);
  if (!Number.isInteger(dim) || dim < 10 || dim > 200 || dim !== Number(vb[2])) return '';

  const grid = new Uint8Array(dim * dim);
  const re = /M(\d+),(\d+)h1v1h-1z/g;
  let count = 0;
  let m;
  while ((m = re.exec(svgText)) !== null) {
    const x = Number(m[1]);
    const y = Number(m[2]);
    if (x >= 0 && x < dim && y >= 0 && y < dim) {
      grid[y * dim + x] = 1;
      count += 1;
    }
  }
  if (count === 0) return '';

  const px = Math.max(1, Math.min(12, Math.floor(scale || Math.max(4, Math.floor(240 / dim)))));
  const side = dim * px;
  const png = encode1BitGrayPng(side, side, (x, y) => grid[Math.floor(y / px) * dim + Math.floor(x / px)] === 1);
  return 'data:image/png;base64,' + bytesToBase64(png);
}

// ---------------- Formatters & Helpers ----------------

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return Math.round(n) + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KiB';
  return (n / (1024 * 1024)).toFixed(2) + ' MiB';
}

function formatUptime(seconds, isZh) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts = [];
  if (d > 0) parts.push(d + (isZh ? '天' : 'd'));
  if (h > 0 || d > 0) parts.push(h + (isZh ? '时' : 'h'));
  if (m > 0 || h > 0 || d > 0) parts.push(m + (isZh ? '分' : 'm'));
  parts.push(s + (isZh ? '秒' : 's'));
  return parts.join(' ');
}

function bandOfChannel(channel) {
  const ch = Number(channel) || 0;
  if (ch >= 36) return '5GHz';
  if (ch > 0) return '2.4GHz';
  return '';
}

function formatTimestamp(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1000000000) {
    // Device clock not synced yet (monotonic uptime seconds)
    return '+' + formatUptime(n, false);
  }
  const d = new Date(n * 1000);
  const pad = (v) => (v < 10 ? '0' + v : '' + v);
  return (
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes()) +
    ':' +
    pad(d.getSeconds())
  );
}

function expectsLogin(status) {
  if (!status || typeof status !== 'object') return false;
  return (
    (Array.isArray(status.servers) && status.servers.length > 0) ||
    (Array.isArray(status.configs) && status.configs.length > 0)
  );
}

function isAnyOnline(status) {
  if (!status || typeof status !== 'object') return false;
  const servers = Array.isArray(status.servers) ? status.servers : [];
  for (let i = 0; i < servers.length; i += 1) {
    if (servers[i] && servers[i].online) return true;
  }
  const configs = Array.isArray(status.configs) ? status.configs : [];
  for (let i = 0; i < configs.length; i += 1) {
    if (configs[i] && configs[i].online) return true;
  }
  return false;
}

function isRunningOtaPhase(phase) {
  return phase === 'check' || phase === 'download' || phase === 'downloaded' || phase === 'write';
}

function parseNdjsonLines(text) {
  const lines = String(text || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch (_) {
      out.push({ phase: 'error', msg: line });
    }
  }
  return out;
}

const SERVER_MSG_EN = {
  '已解绑': 'Unbound.',
  '没有这个服务器': 'No such server configuration.',
  '已保存，设备正在重启…': 'Saved. Device is restarting…',
  '设备正在重启…': 'Device is restarting…',
  '已恢复出厂，设备正在重启…': 'Factory reset complete. Device is restarting…',
  '清除配置失败': 'Failed to clear configuration.',
  '缺少 Wi-Fi 名称': 'Wi-Fi name (SSID) is required.',
  'Wi-Fi 名称或密码长度不合法（密码需 8~64 个字符）': 'Invalid Wi-Fi name or password length (password must be 8–64 characters).',
  '写入配置失败': 'Failed to save configuration.',
  '正在升级，请稍候': 'An update is already in progress.',
  '内存不足，无法下载固件': 'Not enough memory to download firmware.',
  '暂时无法检查更新': 'Cannot check for updates right now.',
  '站点上没有本芯片的固件': 'No firmware published for this chip.',
  '固件清单无效': 'Invalid firmware manifest.',
  '固件下载失败': 'Firmware download failed.',
  '升级成功，设备正在重启…': 'Update succeeded. Device is restarting…',
  '升级失败：不是本芯片的固件，或写入 Flash 出错': 'Update failed: firmware is not for this chip or flash write failed.',
  '升级失败：固件校验未通过': 'Update failed: firmware verification failed.',
  '分区表里没有可用的 OTA 分区': 'No OTA partition available in the partition table.',
  '固件大小不合法（为空或超过 OTA 分区）': 'Invalid firmware size (empty or larger than OTA partition).',
  '本固件不能向管理后端申请配置': 'This firmware cannot request a configuration from the management server.',
  '本固件未启用从服务器获取配置': 'Cloud configuration is disabled in this firmware.',
  '请求体为空或过长': 'Request body is empty or too long.',
};

function translateServerMessage(raw, locale) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (String(locale || '').toLowerCase().startsWith('zh')) return maskUuids(text);
  if (SERVER_MSG_EN[text]) return SERVER_MSG_EN[text];
  if (text.startsWith('需要认证')) return 'Authentication required (username: admin).';
  if (text.startsWith('正在进入配网')) return 'Restarting into provisioning mode…';
  if (text.startsWith('申请失败：')) return 'Request failed: ' + maskUuids(text.slice('申请失败：'.length));
  return maskUuids(text);
}

const ALL_BUILTIN_SERVICES = ['espcam', 'nas', 'zbthread'];

/**
 * Normalizes supported built-in service types & OTA flag from
 * GET /api/services/supported, GET /api/services, or GET /status.
 */
function parseSupportedServices(info) {
  let list = null;
  let ota = null;
  let target = '';
  let fwVersion = '';
  let flash = '';
  let fwIndexUrl = '';
  if (info && typeof info === 'object') {
    if (typeof info.ota === 'boolean') {
      ota = info.ota;
    }
    if (typeof info.target === 'string') {
      target = info.target;
    }
    if (typeof info.fw_version === 'string') {
      fwVersion = info.fw_version;
    }
    if (typeof info.flash === 'string') {
      flash = info.flash;
    }
    if (typeof info.fw_index_url === 'string') {
      fwIndexUrl = info.fw_index_url;
    }
    if (Array.isArray(info.supported_services)) {
      list = info.supported_services;
    } else if (Array.isArray(info.supported_types)) {
      list = info.supported_types;
    } else if (Array.isArray(info.services)) {
      if (info.services.length === 0 || typeof info.services[0] === 'string') {
        list = info.services;
      } else {
        list = info.services.filter((s) => s && s.supported && s.id).map((s) => s.id);
      }
    }
  }
  const normalized = [];
  const src = Array.isArray(list) ? list : ALL_BUILTIN_SERVICES;
  for (let i = 0; i < src.length; i += 1) {
    const id = String(src[i] || '').trim();
    if (id && normalized.indexOf(id) < 0) {
      normalized.push(id);
    }
  }
  const hasCam = normalized.indexOf('espcam') >= 0;
  const hasNas = normalized.indexOf('nas') >= 0;
  const hasZb = normalized.indexOf('zbthread') >= 0;
  return {
    services: normalized,
    hasCam,
    hasNas,
    hasZb,
    hasAny: hasCam || hasNas || hasZb,
    ota,
    target,
    fwVersion,
    flash,
    fwIndexUrl,
  };
}

function isFwVerOk(s) {
  return typeof s === 'string' && /^[0-9A-Za-z._+-]{1,31}$/.test(s);
}

function isFwDateVer(s) {
  return typeof s === 'string' && /^\d{8}-/.test(s);
}

function shouldUpdateFirmware(current, latest) {
  if (!current) return true;
  if (current === latest) return false;
  if (isFwDateVer(current) && isFwDateVer(latest) && current.slice(0, 8) > latest.slice(0, 8)) return false;
  return true;
}

/**
 * Evaluates a published firmware/index*.json document against this gateway's
 * chip target, flash size key, and running firmware version (matching fw_index.c).
 */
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
    if (
      !app ||
      typeof app !== 'object' ||
      app.path !== file ||
      !Number.isFinite(sz) ||
      Math.floor(sz) !== sz ||
      sz < 32 ||
      sz > maxSize
    ) {
      return { ok: false, update: false, error: '固件清单无效' };
    }
    return {
      ok: true,
      current,
      latest: top,
      update: shouldUpdateFirmware(current, top),
      chip,
      flash: flash.toUpperCase(),
      size: sz,
      error: '',
    };
  }
  return { ok: false, update: false, error: '站点上没有本芯片的固件' };
}

module.exports = {
  QR_STD_HOST,
  ALL_BUILTIN_SERVICES,
  utf8Bytes,
  bytesToBase64,
  basicAuthHeader,
  maskId,
  maskUuids,
  gatewayShareUrl,
  svgQrToPngDataUrl,
  formatBytes,
  formatUptime,
  bandOfChannel,
  formatTimestamp,
  expectsLogin,
  isAnyOnline,
  isRunningOtaPhase,
  parseNdjsonLines,
  parseSupportedServices,
  evalFirmwareIndex,
  translateServerMessage,
};
