'use strict';

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BACKEND_LABELS = {
  sd_spi: { en: 'TFCard (SPI)', zh: 'TF 卡 (SPI)' },
  sd_mmc_1bit: { en: 'TFCard (SDMMC 1-bit)', zh: 'TF 卡 (SDMMC 1-bit)' },
  sd_mmc_4bit: { en: 'TFCard (SDMMC 4-bit)', zh: 'TF 卡 (SDMMC 4-bit)' },
  usb_msc: { en: 'USB Flash Drive', zh: 'USB U 盘' },
};

const IMAGE_EXTS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
const TEXT_EXTS = {
  txt: true, log: true, md: true, json: true, csv: true, ini: true, cfg: true,
  yaml: true, yml: true, xml: true, html: true, htm: true, css: true, js: true,
  ts: true, c: true, h: true, py: true, sh: true,
};
const AUDIO_EXTS = { mp3: true, wav: true, flac: true, ogg: true, m4a: true };
const VIDEO_EXTS = { mp4: true, mkv: true, mov: true, webm: true, avi: true };
const ARCHIVE_EXTS = { zip: true, tar: true, gz: true, rar: true, '7z': true };

function extOf(name) {
  const s = String(name || '');
  const i = s.lastIndexOf('.');
  if (i <= 0 || i === s.length - 1) return '';
  return s.slice(i + 1).toLowerCase();
}

function fileKind(entry) {
  if (entry && entry.dir) return 'dir';
  const ext = extOf(entry && entry.name);
  if (IMAGE_EXTS[ext]) return 'image';
  if (TEXT_EXTS[ext]) return 'text';
  if (AUDIO_EXTS[ext]) return 'audio';
  if (VIDEO_EXTS[ext]) return 'video';
  if (ARCHIVE_EXTS[ext]) return 'archive';
  return 'file';
}

function imageMime(name) {
  return IMAGE_EXTS[extOf(name)] || '';
}

function joinPath(dir, name) {
  const base = String(dir || '/').replace(/\/+$/, '') || '';
  const seg = String(name || '').replace(/^\/+|\/+$/g, '');
  if (!seg) return base || '/';
  return base + '/' + seg;
}

function parentPath(path) {
  const clean = String(path || '/').replace(/\/+$/, '');
  if (!clean || clean === '/') return '/';
  const i = clean.lastIndexOf('/');
  return i <= 0 ? '/' : clean.slice(0, i);
}

function breadcrumbs(path) {
  const clean = String(path || '/').replace(/\/+$/, '');
  const parts = clean ? clean.split('/').filter(Boolean) : [];
  const out = [{ label: '/', path: '/' }];
  let acc = '';
  for (let i = 0; i < parts.length; i += 1) {
    acc += '/' + parts[i];
    out.push({ label: parts[i], path: acc });
  }
  return out;
}

function isValidSegment(name) {
  const s = String(name || '').trim();
  if (!s || s === '.' || s === '..') return false;
  if (s.indexOf('/') >= 0 || s.indexOf('\\') >= 0) return false;
  return true;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return Math.round(n) + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatDate(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 946684800) return '';
  const d = new Date(n * 1000);
  const pad = (v) => (v < 10 ? '0' + v : '' + v);
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

function usagePercent(used, total) {
  const u = Number(used) || 0;
  const t = Number(total) || 0;
  if (t <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((u * 100) / t)));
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

function toUint8Array(data) {
  if (!data) return null;
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function imageDataUrl(data, filename) {
  const mime = imageMime(filename);
  const bytes = toUint8Array(data);
  if (!mime || !bytes || bytes.length === 0) return '';
  return 'data:' + mime + ';base64,' + bytesToBase64(bytes);
}

module.exports = {
  BACKEND_LABELS,
  extOf,
  fileKind,
  imageMime,
  joinPath,
  parentPath,
  breadcrumbs,
  isValidSegment,
  formatBytes,
  formatDate,
  usagePercent,
  bytesToBase64,
  toUint8Array,
  imageDataUrl,
};
