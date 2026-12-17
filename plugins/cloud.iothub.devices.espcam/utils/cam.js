'use strict';

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Exact framesize_t enum values from espressif/esp32-camera driver/include/sensor.h
const FRAME_SIZES = [
  { val: 0, label: '96×96' },
  { val: 1, label: 'QQVGA (160×120)' },
  { val: 2, label: '128×128' },
  { val: 3, label: 'QCIF (176×144)' },
  { val: 4, label: 'HQVGA (240×176)' },
  { val: 5, label: '240×240' },
  { val: 6, label: 'QVGA (320×240)' },
  { val: 7, label: '320×320' },
  { val: 8, label: 'CIF (400×296)' },
  { val: 9, label: 'HVGA (480×320)' },
  { val: 10, label: 'VGA (640×480)' },
  { val: 11, label: 'SVGA (800×600)' },
  { val: 12, label: 'XGA (1024×768)' },
  { val: 13, label: 'HD (1280×720)' },
  { val: 14, label: 'SXGA (1280×1024)' },
  { val: 15, label: 'UXGA (1600×1200)' },
];

const SPECIAL_EFFECTS = [
  { val: 0, en: 'None', zh: '无特效' },
  { val: 1, en: 'Negative', zh: '负片' },
  { val: 2, en: 'Grayscale', zh: '灰度' },
  { val: 3, en: 'Red Tint', zh: '偏红' },
  { val: 4, en: 'Green Tint', zh: '偏绿' },
  { val: 5, en: 'Blue Tint', zh: '偏蓝' },
  { val: 6, en: 'Sepia', zh: '复古' },
];

const WB_MODES = [
  { val: 0, en: 'Auto', zh: '自动' },
  { val: 1, en: 'Sunny', zh: '晴天' },
  { val: 2, en: 'Cloudy', zh: '阴天' },
  { val: 3, en: 'Office', zh: '办公室' },
  { val: 4, en: 'Home', zh: '室内' },
];

const INTERVAL_OPTIONS = [
  { ms: 80, en: 'Fast (live)', zh: '实时 (最快)' },
  { ms: 500, en: '0.5 s', zh: '0.5 秒' },
  { ms: 1000, en: '1 s', zh: '1 秒' },
  { ms: 2000, en: '2 s', zh: '2 秒' },
];

const ALLOWED_CONTROLS = {
  framesize: true,
  quality: true,
  brightness: true,
  contrast: true,
  saturation: true,
  special_effect: true,
  wb_mode: true,
  awb: true,
  awb_gain: true,
  aec: true,
  aec2: true,
  ae_level: true,
  aec_value: true,
  agc: true,
  agc_gain: true,
  gainceiling: true,
  bpc: true,
  wpc: true,
  raw_gma: true,
  lenc: true,
  hmirror: true,
  vflip: true,
  dcw: true,
  colorbar: true,
  led_intensity: true,
};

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

function isJpegBytes(bytes) {
  return Boolean(bytes && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8);
}

function jpegDataUrl(data) {
  const bytes = toUint8Array(data);
  if (!isJpegBytes(bytes)) return '';
  return 'data:image/jpeg;base64,' + bytesToBase64(bytes);
}

function frameSizeLabel(val) {
  const n = Number(val);
  for (let i = 0; i < FRAME_SIZES.length; i += 1) {
    if (FRAME_SIZES[i].val === n) return FRAME_SIZES[i].label;
  }
  return String(val != null ? val : '?');
}

function frameSizeIndex(val) {
  const n = Number(val);
  for (let i = 0; i < FRAME_SIZES.length; i += 1) {
    if (FRAME_SIZES[i].val === n) return i;
  }
  return 0;
}

function formatKb(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 KB';
  return (n / 1024).toFixed(1) + ' KB';
}

function isAllowedControl(name) {
  return Boolean(name && ALLOWED_CONTROLS[String(name)] === true);
}

module.exports = {
  FRAME_SIZES,
  SPECIAL_EFFECTS,
  WB_MODES,
  INTERVAL_OPTIONS,
  bytesToBase64,
  toUint8Array,
  isJpegBytes,
  jpegDataUrl,
  frameSizeLabel,
  frameSizeIndex,
  formatKb,
  isAllowedControl,
};
