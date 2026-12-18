'use strict';

const des = require('./des.js');
const inflate = require('./inflate.js');

const RAW = 0;
const COPY_RECT = 1;
const HEXTILE = 5;
const ZLIB = 6;
const TIGHT = 7;
const ZRLE = 16;

const COMPRESSION_BASE = -256; // -256..-247 (levels 0..9)
const QUALITY_BASE = -32;      // -32..-23 (levels 0..9)
const CURSOR = -239;
const DESKTOP_SIZE = -223;
const LAST_RECT = -224;
const EXTENDED_DESKTOP_SIZE = -308;
const FENCE = -312;
const CONTINUOUS_UPDATES = -313;

// Ask for the desktop in bands so pixels appear progressively while avoiding
// excessive round trips on high-resolution displays.
const SCAN_ROWS = 160;

const RAW_TILE = 1;
const BG = 2;
const FG = 4;
const ANY = 8;
const COLOURED = 16;

const QUALITY_PRESETS = {
  high: { bpp: 32, jpegQuality: 8, compression: 4 },
  balanced: { bpp: 32, jpegQuality: 5, compression: 6 },
  fast: { bpp: 32, jpegQuality: 2, compression: 8 },
  low: { bpp: 16, jpegQuality: -1, compression: 8 },
};

const ENCODING_NAMES = {
  0: 'Raw',
  1: 'CopyRect',
  5: 'Hextile',
  6: 'Zlib',
  7: 'Tight',
  16: 'ZRLE',
};

let rgb565Lut = null;
function getRgb565Lut() {
  if (rgb565Lut) return rgb565Lut;
  const lut = new Uint32Array(65536);
  for (let v = 0; v < 65536; v++) {
    const r5 = (v >>> 11) & 31;
    const g6 = (v >>> 5) & 63;
    const b5 = v & 31;
    const r = (r5 << 3) | (r5 >>> 2);
    const g = (g6 << 2) | (g6 >>> 4);
    const b = (b5 << 3) | (b5 >>> 2);
    lut[v] = (r | (g << 8) | (b << 16) | 0xff000000) >>> 0;
  }
  rgb565Lut = lut;
  return lut;
}

function u16(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function u32(bytes, offset) {
  return ((bytes[offset] * 16777216) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function i32(bytes, offset) {
  const value = u32(bytes, offset);
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function put16(value) {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

function put32(value) {
  const n = value >>> 0;
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

function readCompactLength(bytes, pos, limit) {
  if (pos >= limit) return null;
  const b0 = bytes[pos];
  let len = b0 & 0x7f;
  if ((b0 & 0x80) === 0) return { length: len, used: 1 };
  if (pos + 1 >= limit) return null;
  const b1 = bytes[pos + 1];
  len |= (b1 & 0x7f) << 7;
  if ((b1 & 0x80) === 0) return { length: len, used: 2 };
  if (pos + 2 >= limit) return null;
  len |= bytes[pos + 2] << 14;
  return { length: len, used: 3 };
}

/**
 * RFB 3.3 / 3.7 / 3.8 client. Feed socket bytes to push(); takeOutput() is
 * what to write back. The framebuffer is RGBA, 32-bit little-endian true colour.
 */
function createSession(options) {
  const opts = options || {};
  const password = opts.password || '';
  const onResize = opts.onResize || function () {};
  const onFrame = opts.onFrame || function () {};
  const onImage = typeof opts.onImage === 'function' ? opts.onImage : null;
  const onClipboard = opts.onClipboard || function () {};
  const onBell = opts.onBell || function () {};
  const onCursor = typeof opts.onCursor === 'function' ? opts.onCursor : null;
  const fail = opts.onError || function (error) { throw error; };
  const cooperative = opts.cooperative === true;
  const bandScan = opts.bandScan !== false;
  const explicitColorDepth = opts.colorDepth === 16 || opts.colorDepth === 32 ? opts.colorDepth : 0;
  const allowJpeg = Boolean(onImage) || opts.jpeg === true;

  let qualityMode = QUALITY_PRESETS[opts.quality] ? opts.quality : 'balanced';
  let bpp = explicitColorDepth || QUALITY_PRESETS[qualityMode].bpp;
  let bytesPerPixel = bpp === 16 ? 2 : 4;
  let tpixelSize = bpp === 16 ? 2 : 3;
  let isAppleVnc = false;

  // Growable receive buffer: O(N) amortized instead of O(N^2) per-chunk concat.
  let buf = new Uint8Array(65536);
  let offset = 0;
  let end = 0;

  const output = [];
  let state = 'version';
  let version = 0;
  let security = 0;
  let width = 0;
  let height = 0;
  let fb = new Uint8Array(0);
  let fb32 = new Uint32Array(0);
  let name = '';
  let zlibZrle = null;
  let zlibRaw = null;
  const tightZlib = [null, null, null, null];
  let ready = false;
  let failed = false;
  let rectsLeft = 0;
  let scanY = 0;
  let scanning = true;
  let scanReset = false;
  let continuousSupported = false;
  let continuousActive = false;
  let yielded = false;
  let job = null;
  let lastEncoding = '';
  let bytesReceived = 0;
  let framesReceived = 0;

  function send(bytes) {
    output.push(bytes);
  }

  function need(count) {
    return offset + count <= end;
  }

  function take(count) {
    const slice = buf.subarray(offset, offset + count);
    offset += count;
    return slice;
  }

  function compact() {
    if (offset === 0) return;
    if (offset >= end) {
      offset = 0;
      end = 0;
      if (buf.length > 262144) buf = new Uint8Array(65536);
      return;
    }
    if (offset > (buf.length >>> 1) && offset > 65536) {
      const rem = end - offset;
      buf.copyWithin(0, offset, end);
      offset = 0;
      end = rem;
    }
  }

  function append(bytes) {
    const add = bytes.length;
    if (!add) return;
    bytesReceived += add;
    if (end + add > buf.length) {
      const rem = end - offset;
      if (rem + add <= buf.length) {
        if (rem > 0) buf.copyWithin(0, offset, end);
        offset = 0;
        end = rem;
      } else {
        let nextCap = buf.length;
        const needed = rem + add;
        while (nextCap < needed) nextCap = nextCap < 1048576 ? nextCap * 2 : nextCap + 1048576;
        const grown = new Uint8Array(nextCap);
        if (rem > 0) grown.set(buf.subarray(offset, end), 0);
        buf = grown;
        offset = 0;
        end = rem;
      }
    }
    buf.set(bytes, end);
    end += add;
  }

  function die(message) {
    failed = true;
    state = 'dead';
    fail(new Error(message));
  }

  function bandRows() {
    if (height > 800) return Math.max(SCAN_ROWS, Math.ceil(height / 4));
    return SCAN_ROWS;
  }

  function resize(w, h) {
    width = w;
    height = h;
    fb = new Uint8Array(w * h * 4);
    fb32 = new Uint32Array(fb.buffer, fb.byteOffset, fb.byteLength >>> 2);
    fb32.fill(0xff000000);
    scanY = 0;
    scanning = bandScan;
    continuousActive = false;
    if (ready) scanReset = true;
    onResize(w, h);
  }

  function pixel32FromRaw(bytes, at) {
    if (bpp === 16) {
      const lut = getRgb565Lut();
      return lut[bytes[at] | (bytes[at + 1] << 8)];
    }
    return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | 0xff000000) >>> 0;
  }

  function fill32(x, y, w, h, pixel) {
    if (w <= 0 || h <= 0 || x >= width || y >= height) return;
    const left = x < 0 ? 0 : x;
    const top = y < 0 ? 0 : y;
    const right = Math.min(width, x + w);
    const bottom = Math.min(height, y + h);
    if (right <= left || bottom <= top) return;
    const span = right - left;
    for (let row = top; row < bottom; row++) {
      const start = row * width + left;
      fb32.fill(pixel, start, start + span);
    }
  }

  function sendUpdateRequest(x, y, w, h, incremental) {
    const msg = new Uint8Array(10);
    msg[0] = 3;
    msg[1] = incremental ? 1 : 0;
    msg.set(put16(Math.max(0, x | 0)), 2);
    msg.set(put16(Math.max(0, y | 0)), 4);
    msg.set(put16(Math.max(0, w | 0)), 6);
    msg.set(put16(Math.max(0, h | 0)), 8);
    send(msg);
  }

  function enableContinuous(enable) {
    const msg = new Uint8Array(10);
    msg[0] = 150;
    msg[1] = enable ? 1 : 0;
    msg.set(put16(0), 2);
    msg.set(put16(0), 4);
    msg.set(put16(width), 6);
    msg.set(put16(height), 8);
    send(msg);
    continuousActive = Boolean(enable);
  }

  function request(incremental) {
    let y = 0;
    let h = height;
    let inc = incremental ? 1 : 0;
    if (!incremental && scanning) {
      y = scanY;
      h = Math.min(bandRows(), height - scanY);
      if (h <= 0) {
        scanning = false;
        y = 0;
        h = height;
        inc = 1;
      }
    }
    sendUpdateRequest(0, y, width, h, inc);
  }

  function finishedUpdate() {
    framesReceived += 1;
    if (scanReset) {
      scanReset = false;
      request(false);
      return;
    }
    if (scanning) {
      scanY += Math.min(bandRows(), height - scanY);
      if (scanY >= height) {
        scanning = false;
        if (continuousSupported) enableContinuous(true);
        else request(true);
      } else {
        request(false);
      }
      return;
    }
    if (!continuousActive) request(true);
  }

  function setFormat() {
    const msg = new Uint8Array(20);
    msg[0] = 0;
    if (bpp === 16) {
      // 16-bit little-endian RGB565
      msg[4] = 16;
      msg[5] = 16;
      msg[6] = 0;
      msg[7] = 1;
      msg.set(put16(31), 8);
      msg.set(put16(63), 10);
      msg.set(put16(31), 12);
      msg[14] = 11;
      msg[15] = 5;
      msg[16] = 0;
    } else {
      // 32-bit little-endian RGB888
      msg[4] = 32;
      msg[5] = 24;
      msg[6] = 0;
      msg[7] = 1;
      msg.set(put16(255), 8);
      msg.set(put16(255), 10);
      msg.set(put16(255), 12);
      msg[14] = 0;
      msg[15] = 8;
      msg[16] = 16;
    }
    send(msg);
  }

  function setEncodings() {
    const preset = QUALITY_PRESETS[qualityMode] || QUALITY_PRESETS.balanced;
    const list = [
      TIGHT,
      ZRLE,
      ZLIB,
      HEXTILE,
      COPY_RECT,
      RAW,
      COMPRESSION_BASE + preset.compression,
    ];
    if (allowJpeg && bpp === 32 && preset.jpegQuality >= 0) {
      list.push(QUALITY_BASE + preset.jpegQuality);
    }
    list.push(
      LAST_RECT,
      EXTENDED_DESKTOP_SIZE,
      DESKTOP_SIZE,
      CONTINUOUS_UPDATES,
      FENCE,
      CURSOR,
    );
    const msg = new Uint8Array(4 + list.length * 4);
    msg[0] = 2;
    msg.set(put16(list.length), 2);
    for (let i = 0; i < list.length; i++) msg.set(put32(list[i]), 4 + i * 4);
    send(msg);
  }

  function decodeRaw(x, y, w, h, bytes) {
    if (w <= 0 || h <= 0) return;
    const clipLeft = x < 0 ? -x : 0;
    const clipTop = y < 0 ? -y : 0;
    const clipRight = Math.min(w, width - x);
    const clipBottom = Math.min(h, height - y);
    if (clipRight <= clipLeft || clipBottom <= clipTop) return;

    if (bpp === 16) {
      const lut = getRgb565Lut();
      const stride = w * 2;
      for (let row = clipTop; row < clipBottom; row++) {
        let src = row * stride + clipLeft * 2;
        let dst = (y + row) * width + x + clipLeft;
        for (let col = clipLeft; col < clipRight; col++) {
          fb32[dst++] = lut[bytes[src] | (bytes[src + 1] << 8)];
          src += 2;
        }
      }
      return;
    }

    const stride = w * 4;
    for (let row = clipTop; row < clipBottom; row++) {
      let src = row * stride + clipLeft * 4;
      let dst = (y + row) * width + x + clipLeft;
      for (let col = clipLeft; col < clipRight; col++) {
        fb32[dst++] = (bytes[src] | (bytes[src + 1] << 8) | (bytes[src + 2] << 16) | 0xff000000) >>> 0;
        src += 4;
      }
    }
  }

  function decodeCopy(x, y, w, h, srcX, srcY) {
    if (w <= 0 || h <= 0) return;
    // Clip both source and destination to framebuffer bounds.
    let dx = x;
    let dy = y;
    let sx = srcX;
    let sy = srcY;
    let cw = w;
    let ch = h;
    if (dx < 0) { sx -= dx; cw += dx; dx = 0; }
    if (dy < 0) { sy -= dy; ch += dy; dy = 0; }
    if (sx < 0) { dx -= sx; cw += sx; sx = 0; }
    if (sy < 0) { dy -= sy; ch += sy; sy = 0; }
    cw = Math.min(cw, width - dx, width - sx);
    ch = Math.min(ch, height - dy, height - sy);
    if (cw <= 0 || ch <= 0) return;

    // Copy in non-clobbering row order (or copyWithin per row if same row).
    if (dy > sy) {
      for (let row = ch - 1; row >= 0; row--) {
        const sStart = (sy + row) * width + sx;
        const dStart = (dy + row) * width + dx;
        fb32.copyWithin(dStart, sStart, sStart + cw);
      }
    } else if (dy < sy) {
      for (let row = 0; row < ch; row++) {
        const sStart = (sy + row) * width + sx;
        const dStart = (dy + row) * width + dx;
        fb32.copyWithin(dStart, sStart, sStart + cw);
      }
    } else {
      for (let row = 0; row < ch; row++) {
        const sStart = (sy + row) * width + sx;
        const dStart = (dy + row) * width + dx;
        fb32.copyWithin(dStart, sStart, sStart + cw);
      }
    }
  }

  function hextileLength(bytes, base, limit, w, h) {
    let at = base;
    const bppBytes = bytesPerPixel;
    for (let ty = 0; ty < h; ty += 16) {
      for (let tx = 0; tx < w; tx += 16) {
        const tw = Math.min(16, w - tx);
        const th = Math.min(16, h - ty);
        if (at >= limit) return -1;
        const mask = bytes[at++];
        if (mask & RAW_TILE) {
          const size = tw * th * bppBytes;
          if (at + size > limit) return -1;
          at += size;
          continue;
        }
        if (mask & BG) {
          if (at + bppBytes > limit) return -1;
          at += bppBytes;
        }
        if (mask & FG) {
          if (at + bppBytes > limit) return -1;
          at += bppBytes;
        }
        if (mask & ANY) {
          if (at >= limit) return -1;
          const count = bytes[at++];
          const each = (mask & COLOURED ? bppBytes : 0) + 2;
          if (at + count * each > limit) return -1;
          at += count * each;
        }
      }
    }
    return at - base;
  }

  function decodeHextile(x, y, w, h, bytes, base, limit) {
    const length = hextileLength(bytes, base, limit, w, h);
    if (length < 0) return -1;
    let at = base;
    let bg = 0xff000000;
    let fg = 0xff000000;
    const bppBytes = bytesPerPixel;
    for (let ty = 0; ty < h; ty += 16) {
      for (let tx = 0; tx < w; tx += 16) {
        const tw = Math.min(16, w - tx);
        const th = Math.min(16, h - ty);
        const mask = bytes[at++];
        if (mask & RAW_TILE) {
          decodeRaw(x + tx, y + ty, tw, th, bytes.subarray(at, at + tw * th * bppBytes));
          at += tw * th * bppBytes;
          continue;
        }
        if (mask & BG) {
          bg = pixel32FromRaw(bytes, at);
          at += bppBytes;
        }
        fill32(x + tx, y + ty, tw, th, bg);
        if (mask & FG) {
          fg = pixel32FromRaw(bytes, at);
          at += bppBytes;
        }
        if (mask & ANY) {
          const count = bytes[at++];
          for (let i = 0; i < count; i++) {
            let colour = fg;
            if (mask & COLOURED) {
              colour = pixel32FromRaw(bytes, at);
              at += bppBytes;
            }
            const xy = bytes[at++];
            const wh = bytes[at++];
            fill32(x + tx + (xy >> 4), y + ty + (xy & 15), (wh >> 4) + 1, (wh & 15) + 1, colour);
          }
        }
      }
    }
    return length;
  }

  function readTightPixel(bytes, at) {
    if (bpp === 16) {
      const lut = getRgb565Lut();
      return lut[bytes[at] | (bytes[at + 1] << 8)];
    }
    return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | 0xff000000) >>> 0;
  }

  function decodeTight(x, y, w, h) {
    if (!need(1)) return -1;
    let pos = offset;
    const compControl = buf[pos++];
    const resetMask = compControl & 0x0f;
    const sub = compControl >>> 4;

    if (sub === 0x08) {
      // FillCompression
      if (pos + tpixelSize > end) return -1;
      for (let i = 0; i < 4; i++) if (resetMask & (1 << i)) tightZlib[i] = null;
      const pixel = readTightPixel(buf, pos);
      offset = pos + tpixelSize;
      fill32(x, y, w, h, pixel);
      onFrame(x, y, w, h);
      return 0;
    }

    if (sub === 0x09 || sub === 0x0a) {
      // JPEG (0x09) or TightPNG (0x0a)
      const clen = readCompactLength(buf, pos, end);
      if (!clen) return -1;
      pos += clen.used;
      if (pos + clen.length > end) return -1;
      for (let i = 0; i < 4; i++) if (resetMask & (1 << i)) tightZlib[i] = null;
      const imgBytes = buf.slice(pos, pos + clen.length);
      offset = pos + clen.length;
      if (onImage) {
        onImage(x, y, w, h, sub === 0x09 ? 'image/jpeg' : 'image/png', imgBytes);
      }
      return 0;
    }

    if (sub > 0x07) {
      die('unsupported Tight subencoding ' + sub);
      return 0;
    }

    // BasicCompression
    const streamId = sub & 0x03;
    let filterId = 0;
    if (compControl & 0x40) {
      if (pos >= end) return -1;
      filterId = buf[pos++];
    }

    let numColors = 0;
    let palettePos = 0;
    let dataSize = 0;
    if (filterId === 0) {
      // CopyFilter
      dataSize = w * h * tpixelSize;
    } else if (filterId === 1) {
      // PaletteFilter
      if (pos >= end) return -1;
      numColors = buf[pos++] + 1;
      palettePos = pos;
      const palBytes = numColors * tpixelSize;
      if (pos + palBytes > end) return -1;
      pos += palBytes;
      dataSize = numColors === 2 ? Math.floor((w + 7) / 8) * h : w * h;
    } else if (filterId === 2) {
      // GradientFilter
      if (tpixelSize !== 3) {
        die('Tight gradient filter requires 24-bit colour');
        return 0;
      }
      dataSize = w * h * 3;
    } else {
      die('unsupported Tight filter ' + filterId);
      return 0;
    }

    let plain;
    if (dataSize < 12) {
      if (pos + dataSize > end) return -1;
      for (let i = 0; i < 4; i++) if (resetMask & (1 << i)) tightZlib[i] = null;
      plain = buf.subarray(pos, pos + dataSize);
      offset = pos + dataSize;
    } else {
      const clen = readCompactLength(buf, pos, end);
      if (!clen) return -1;
      pos += clen.used;
      if (pos + clen.length > end) return -1;
      for (let i = 0; i < 4; i++) if (resetMask & (1 << i)) tightZlib[i] = null;
      if (!tightZlib[streamId]) tightZlib[streamId] = inflate.createInflate();
      const compressed = buf.subarray(pos, pos + clen.length);
      offset = pos + clen.length;
      plain = tightZlib[streamId].push(compressed);
    }

    const clipLeft = x < 0 ? -x : 0;
    const clipTop = y < 0 ? -y : 0;
    const clipRight = Math.min(w, width - x);
    const clipBottom = Math.min(h, height - y);

    if (filterId === 0) {
      if (clipRight > clipLeft && clipBottom > clipTop) {
        if (bpp === 16) {
          const lut = getRgb565Lut();
          for (let row = clipTop; row < clipBottom; row++) {
            let src = (row * w + clipLeft) * 2;
            let dst = (y + row) * width + x + clipLeft;
            for (let col = clipLeft; col < clipRight; col++) {
              fb32[dst++] = lut[plain[src] | (plain[src + 1] << 8)];
              src += 2;
            }
          }
        } else {
          for (let row = clipTop; row < clipBottom; row++) {
            let src = (row * w + clipLeft) * 3;
            let dst = (y + row) * width + x + clipLeft;
            for (let col = clipLeft; col < clipRight; col++) {
              fb32[dst++] = (plain[src] | (plain[src + 1] << 8) | (plain[src + 2] << 16) | 0xff000000) >>> 0;
              src += 3;
            }
          }
        }
      }
    } else if (filterId === 1) {
      const palette = new Uint32Array(numColors);
      for (let i = 0; i < numColors; i++) {
        palette[i] = readTightPixel(buf, palettePos + i * tpixelSize);
      }
      if (clipRight > clipLeft && clipBottom > clipTop) {
        if (numColors === 2) {
          const rowBytes = Math.floor((w + 7) / 8);
          for (let row = clipTop; row < clipBottom; row++) {
            const rBase = row * rowBytes;
            let dst = (y + row) * width + x + clipLeft;
            for (let col = clipLeft; col < clipRight; col++) {
              const bit = (plain[rBase + (col >>> 3)] >>> (7 - (col & 7))) & 1;
              fb32[dst++] = palette[bit];
            }
          }
        } else {
          for (let row = clipTop; row < clipBottom; row++) {
            let src = row * w + clipLeft;
            let dst = (y + row) * width + x + clipLeft;
            for (let col = clipLeft; col < clipRight; col++) {
              fb32[dst++] = palette[plain[src++]];
            }
          }
        }
      }
    } else if (filterId === 2) {
      // GradientFilter: 24-bit RGB predictor left + above - aboveLeft clamped [0, 255]
      const prevRow = new Uint8Array(w * 3);
      const currRow = new Uint8Array(w * 3);
      let p = 0;
      for (let row = 0; row < h; row++) {
        let lr = 0;
        let lg = 0;
        let lb = 0;
        const dstRow = y + row;
        const inY = dstRow >= 0 && dstRow < height;
        const rowBase = dstRow * width + x;
        for (let col = 0; col < w; col++) {
          const ci = col * 3;
          const ar = prevRow[ci];
          const ag = prevRow[ci + 1];
          const ab = prevRow[ci + 2];
          let alr = 0;
          let alg = 0;
          let alb = 0;
          if (col > 0) {
            alr = prevRow[ci - 3];
            alg = prevRow[ci - 2];
            alb = prevRow[ci - 1];
          }
          let er = lr + ar - alr;
          let eg = lg + ag - alg;
          let eb = lb + ab - alb;
          if (er < 0) er = 0; else if (er > 255) er = 255;
          if (eg < 0) eg = 0; else if (eg > 255) eg = 255;
          if (eb < 0) eb = 0; else if (eb > 255) eb = 255;
          const r = (er + plain[p++]) & 0xff;
          const g = (eg + plain[p++]) & 0xff;
          const b = (eb + plain[p++]) & 0xff;
          lr = r;
          lg = g;
          lb = b;
          currRow[ci] = r;
          currRow[ci + 1] = g;
          currRow[ci + 2] = b;
          if (inY && x + col >= 0 && x + col < width) {
            fb32[rowBase + col] = (r | (g << 8) | (b << 16) | 0xff000000) >>> 0;
          }
        }
        prevRow.set(currRow);
      }
    }

    onFrame(x, y, w, h);
    return 0;
  }

  function decodeZrle(x, y, w, h, plain, resume) {
    let at = resume ? resume.at : 0;
    const len = plain.length;
    const started = Date.now();
    let tiles = 0;
    const is16 = bpp === 16;
    const lut = is16 ? getRgb565Lut() : null;
    const cpBytes = is16 ? 2 : 3;
    const palette = new Uint32Array(128);

    function readCpixel() {
      if (at + cpBytes > len) throw new Error('truncated ZRLE');
      let px;
      if (is16) {
        px = lut[plain[at] | (plain[at + 1] << 8)];
        at += 2;
      } else {
        px = (plain[at] | (plain[at + 1] << 8) | (plain[at + 2] << 16) | 0xff000000) >>> 0;
        at += 3;
      }
      return px;
    }

    function pause(tx, ty) {
      let nextTx = tx + 64;
      let nextTy = ty;
      if (nextTx >= w) {
        nextTx = 0;
        nextTy = ty + 64;
      }
      return { done: false, at: at, tx: nextTx, ty: nextTy };
    }

    const ty0 = resume ? resume.ty : 0;
    const tx0 = resume ? resume.tx : 0;
    for (let ty = ty0; ty < h; ty += 64) {
      for (let tx = ty === ty0 ? tx0 : 0; tx < w; tx += 64) {
        if (at >= len) throw new Error('truncated ZRLE');
        const tw = Math.min(64, w - tx);
        const th = Math.min(64, h - ty);
        const mode = plain[at++];
        const count = tw * th;
        const baseX = x + tx;
        const baseY = y + ty;
        const inside = baseX >= 0 && baseY >= 0 && baseX + tw <= width && baseY + th <= height;

        if (mode === 0) {
          // Raw tile (hot path: inlined with zero per-pixel function calls or bounds checks)
          if (at + count * cpBytes > len) throw new Error('truncated ZRLE');
          if (inside) {
            if (is16) {
              for (let row = 0; row < th; row++) {
                let dst = (baseY + row) * width + baseX;
                const dstEnd = dst + tw;
                while (dst < dstEnd) {
                  fb32[dst++] = lut[plain[at] | (plain[at + 1] << 8)];
                  at += 2;
                }
              }
            } else {
              for (let row = 0; row < th; row++) {
                let dst = (baseY + row) * width + baseX;
                const dstEnd = dst + tw;
                while (dst < dstEnd) {
                  fb32[dst++] = (plain[at] | (plain[at + 1] << 8) | (plain[at + 2] << 16) | 0xff000000) >>> 0;
                  at += 3;
                }
              }
            }
          } else {
            for (let row = 0; row < th; row++) {
              const py = baseY + row;
              if (py >= 0 && py < height) {
                const rowStart = py * width + baseX;
                for (let col = 0; col < tw; col++) {
                  const px = readCpixel();
                  if (baseX + col >= 0 && baseX + col < width) fb32[rowStart + col] = px;
                }
              } else {
                at += tw * cpBytes;
              }
            }
          }
        } else if (mode === 1) {
          // Solid tile
          fill32(baseX, baseY, tw, th, readCpixel());
        } else if (mode >= 2 && mode <= 16) {
          // Packed palette tile
          for (let i = 0; i < mode; i++) palette[i] = readCpixel();
          const bits = mode === 2 ? 1 : mode <= 4 ? 2 : 4;
          const mask = (1 << bits) - 1;
          if (inside) {
            for (let row = 0; row < th; row++) {
              let left = 0;
              let current = 0;
              let dst = (baseY + row) * width + baseX;
              for (let col = 0; col < tw; col++) {
                if (left === 0) {
                  if (at >= len) throw new Error('truncated ZRLE');
                  current = plain[at++];
                  left = 8;
                }
                left -= bits;
                fb32[dst++] = palette[(current >>> left) & mask];
              }
            }
          } else {
            for (let row = 0; row < th; row++) {
              let left = 0;
              let current = 0;
              const py = baseY + row;
              const inY = py >= 0 && py < height;
              const rowStart = py * width + baseX;
              for (let col = 0; col < tw; col++) {
                if (left === 0) {
                  if (at >= len) throw new Error('truncated ZRLE');
                  current = plain[at++];
                  left = 8;
                }
                left -= bits;
                const idx = (current >>> left) & mask;
                if (inY && baseX + col >= 0 && baseX + col < width) {
                  fb32[rowStart + col] = palette[idx];
                }
              }
            }
          }
        } else if (mode === 128) {
          // Plain RLE
          let produced = 0;
          let row = 0;
          let col = 0;
          while (produced < count) {
            const px = readCpixel();
            let run = 1;
            let extra;
            do {
              if (at >= len) throw new Error('truncated ZRLE');
              extra = plain[at++];
              run += extra;
            } while (extra === 255);
            let rem = Math.min(run, count - produced);
            produced += rem;
            if (inside) {
              while (rem > 0) {
                const span = Math.min(rem, tw - col);
                const start = (baseY + row) * width + baseX + col;
                if (span === 1) fb32[start] = px;
                else fb32.fill(px, start, start + span);
                col += span;
                if (col >= tw) { col = 0; row += 1; }
                rem -= span;
              }
            } else {
              while (rem > 0) {
                const span = Math.min(rem, tw - col);
                const py = baseY + row;
                if (py >= 0 && py < height) {
                  const leftC = Math.max(0, baseX + col);
                  const rightC = Math.min(width, baseX + col + span);
                  if (rightC > leftC) {
                    const rowOff = py * width;
                    fb32.fill(px, rowOff + leftC, rowOff + rightC);
                  }
                }
                col += span;
                if (col >= tw) { col = 0; row += 1; }
                rem -= span;
              }
            }
          }
        } else if (mode >= 130) {
          // Palette RLE (RFC 6143 7.7.6: bit 7 clear = single pixel, bit 7 set = run follows)
          const size = mode - 128;
          for (let i = 0; i < size; i++) palette[i] = readCpixel();
          let produced = 0;
          let row = 0;
          let col = 0;
          while (produced < count) {
            if (at >= len) throw new Error('truncated ZRLE');
            const code = plain[at++];
            const px = palette[code & 0x7f];
            let run = 1;
            if (code & 0x80) {
              let extra;
              do {
                if (at >= len) throw new Error('truncated ZRLE');
                extra = plain[at++];
                run += extra;
              } while (extra === 255);
            }
            let rem = Math.min(run, count - produced);
            produced += rem;
            if (inside) {
              while (rem > 0) {
                const span = Math.min(rem, tw - col);
                const start = (baseY + row) * width + baseX + col;
                if (span === 1) fb32[start] = px;
                else fb32.fill(px, start, start + span);
                col += span;
                if (col >= tw) { col = 0; row += 1; }
                rem -= span;
              }
            } else {
              while (rem > 0) {
                const span = Math.min(rem, tw - col);
                const py = baseY + row;
                if (py >= 0 && py < height) {
                  const leftC = Math.max(0, baseX + col);
                  const rightC = Math.min(width, baseX + col + span);
                  if (rightC > leftC) {
                    const rowOff = py * width;
                    fb32.fill(px, rowOff + leftC, rowOff + rightC);
                  }
                }
                col += span;
                if (col >= tw) { col = 0; row += 1; }
                rem -= span;
              }
            }
          }
        } else {
          throw new Error('unsupported ZRLE tile ' + mode);
        }
        tiles += 1;
        if (cooperative && tiles >= 32 && Date.now() - started > 50) return pause(tx, ty);
      }
    }
    return { done: true, at: at, tx: 0, ty: h };
  }

  function rectangle(encoding, x, y, w, h) {
    if (encoding === DESKTOP_SIZE) {
      resize(w, h);
      onFrame(0, 0, w, h);
      return 0;
    }
    if (encoding === EXTENDED_DESKTOP_SIZE) {
      if (!need(4)) return -1;
      const numScreens = buf[offset];
      const total = 4 + numScreens * 16;
      if (!need(total)) return -1;
      offset += total;
      if (w > 0 && h > 0 && (w !== width || h !== height)) {
        resize(w, h);
        onFrame(0, 0, w, h);
      }
      return 0;
    }
    if (encoding === LAST_RECT) {
      rectsLeft = 1;
      return 0;
    }
    if (encoding === CURSOR) {
      const pixelBytes = w * h * bytesPerPixel;
      const maskBytes = Math.floor((w + 7) / 8) * h;
      const total = pixelBytes + maskBytes;
      if (!need(total)) return -1;
      const payload = take(total);
      if (onCursor) {
        onCursor({
          hotX: x,
          hotY: y,
          width: w,
          height: h,
          pixels: payload.subarray(0, pixelBytes),
          mask: payload.subarray(pixelBytes),
        });
      }
      return 0;
    }

    if (ENCODING_NAMES[encoding]) lastEncoding = ENCODING_NAMES[encoding];

    if (encoding === RAW) {
      if (!job || job.encoding !== 'raw') {
        const size = w * h * bytesPerPixel;
        if (!need(size)) return -1;
        const bytes = take(size);
        if (!cooperative || h <= 160) {
          decodeRaw(x, y, w, h, bytes);
          onFrame(x, y, w, h);
          return 0;
        }
        job = { encoding: 'raw', x: x, y: y, w: w, h: h, rows: 0, bytes: bytes.slice() };
      }
      const rows = Math.min(job.h - job.rows, 160);
      decodeRaw(
        job.x,
        job.y + job.rows,
        job.w,
        rows,
        job.bytes.subarray(job.rows * job.w * bytesPerPixel),
      );
      onFrame(job.x, job.y + job.rows, job.w, rows);
      job.rows += rows;
      if (job.rows < job.h) return 1;
      job = null;
      return 0;
    }
    if (encoding === COPY_RECT) {
      if (!need(4)) return -1;
      const src = take(4);
      decodeCopy(x, y, w, h, u16(src, 0), u16(src, 2));
      onFrame(x, y, w, h);
      return 0;
    }
    if (encoding === HEXTILE) {
      const used = decodeHextile(x, y, w, h, buf, offset, end);
      if (used < 0) return -1;
      offset += used;
      onFrame(x, y, w, h);
      return 0;
    }
    if (encoding === ZLIB) {
      if (!need(4)) return -1;
      const length = u32(buf, offset);
      if (!need(4 + length)) return -1;
      offset += 4;
      const chunk = take(length);
      if (!zlibRaw) zlibRaw = inflate.createInflate();
      const plain = zlibRaw.push(chunk);
      decodeRaw(x, y, w, h, plain);
      onFrame(x, y, w, h);
      return 0;
    }
    if (encoding === TIGHT) {
      return decodeTight(x, y, w, h);
    }
    if (encoding === ZRLE) {
      if (!job || job.encoding !== 'zrle') {
        if (!need(4)) return -1;
        const length = u32(buf, offset);
        if (!need(4 + length)) return -1;
        offset += 4;
        const chunk = take(length);
        if (!zlibZrle) zlibZrle = inflate.createInflate();
        const plain = zlibZrle.push(chunk);
        if (!cooperative) {
          decodeZrle(x, y, w, h, plain);
          onFrame(x, y, w, h);
          return 0;
        }
        job = { encoding: 'zrle', x: x, y: y, w: w, h: h, plain: plain, at: 0, tx: 0, ty: 0, painted: 0 };
      }
      const res = decodeZrle(job.x, job.y, job.w, job.h, job.plain, job);
      job.at = res.at;
      job.tx = res.tx;
      job.ty = res.ty;
      if (res.ty > job.painted) {
        onFrame(job.x, job.y + job.painted, job.w, Math.min(job.h, res.ty) - job.painted);
        job.painted = res.ty;
      }
      if (!res.done) return 1;
      if (job.painted < job.h) onFrame(job.x, job.y + job.painted, job.w, job.h - job.painted);
      job = null;
      return 0;
    }
    die('unsupported encoding ' + encoding);
    return 0;
  }

  function finishRect() {
    rectsLeft -= 1;
    if (rectsLeft === 0) finishedUpdate();
  }

  function oneRect() {
    if (job) {
      const result = rectangle(job.encoding === 'raw' ? RAW : ZRLE, job.x, job.y, job.w, job.h);
      if (result < 0) return false;
      if (result > 0) return true;
      finishRect();
      return true;
    }
    if (!need(12)) return false;
    const x = u16(buf, offset);
    const y = u16(buf, offset + 2);
    const w = u16(buf, offset + 4);
    const h = u16(buf, offset + 6);
    const encoding = i32(buf, offset + 8);
    const mark = offset;
    offset += 12;
    const result = rectangle(encoding, x, y, w, h);
    if (result < 0) {
      offset = mark;
      return false;
    }
    if (result > 0) return true;
    finishRect();
    return true;
  }

  function messages() {
    if (rectsLeft > 0) return oneRect();
    if (!need(1)) return false;
    const type = buf[offset];
    if (type === 0) {
      if (!need(4)) return false;
      rectsLeft = u16(buf, offset + 2);
      offset += 4;
      if (rectsLeft === 0) finishedUpdate();
      return true;
    }
    if (type === 1) {
      if (!need(6)) return false;
      const colours = u16(buf, offset + 4);
      if (!need(6 + colours * 6)) return false;
      offset += 6 + colours * 6;
      return true;
    }
    if (type === 2) {
      offset += 1;
      onBell();
      return true;
    }
    if (type === 3) {
      if (!need(8)) return false;
      const length = i32(buf, offset + 4);
      const size = length < 0 ? -length : length;
      if (!need(8 + size)) return false;
      offset += 8;
      const text = length > 0 ? utf8(take(length)) : '';
      if (length < 0) offset += size;
      if (text) onClipboard(text);
      return true;
    }
    if (type === 150) {
      // EndOfContinuousUpdates
      offset += 1;
      continuousSupported = true;
      continuousActive = false;
      if (!scanning) enableContinuous(true);
      return true;
    }
    if (type === 248) {
      // Fence
      if (!need(9)) return false;
      const flags = u32(buf, offset + 4);
      const payloadLen = buf[offset + 8];
      if (!need(9 + payloadLen)) return false;
      const payload = buf.slice(offset + 9, offset + 9 + payloadLen);
      offset += 9 + payloadLen;
      if (flags & 0x80000000) {
        const reply = new Uint8Array(9 + payloadLen);
        reply[0] = 248;
        reply.set(put32(flags & 0x7fffffff), 4);
        reply[8] = payloadLen;
        reply.set(payload, 9);
        send(reply);
      }
      return true;
    }
    die('unsupported server message ' + type);
    return false;
  }

  function utf8(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    try {
      return decodeURIComponent(escape(text));
    } catch (error) {
      return text;
    }
  }

  function step() {
    if (failed) return false;
    if (state === 'version') {
      if (!need(12)) return false;
      const banner = utf8(take(12)).trim();
      const match = /^RFB (\d+)\.(\d+)$/.exec(banner);
      if (!match) {
        die('not a VNC server');
        return false;
      }
      const minor = Number(match[2]);
      version = minor;
      const reply = minor >= 8 ? 'RFB 003.008\n' : minor >= 7 ? 'RFB 003.007\n' : 'RFB 003.003\n';
      send(ascii(reply));
      state = version >= 7 ? 'types' : 'type33';
      return true;
    }
    if (state === 'type33') {
      if (!need(4)) return false;
      security = u32(buf, offset);
      offset += 4;
      if (security === 0) {
        state = 'reason';
        return true;
      }
      return choose(security);
    }
    if (state === 'types') {
      if (!need(1)) return false;
      const count = buf[offset];
      if (count === 0) {
        offset += 1;
        state = 'reason';
        return true;
      }
      if (!need(1 + count)) return false;
      offset += 1;
      const types = take(count);
      const offered = [];
      for (let i = 0; i < types.length; i++) offered.push(types[i]);
      // Apple Screen Sharing (macOS) advertises ARD/Apple security types 30/33/35/36
      // and does not support Tight JPEG (falls back to ZRLE). Using 16-bit RGB565
      // cuts Retina ZRLE payloads by ~3x unless the user explicitly asked for High.
      if (offered.indexOf(30) >= 0 || offered.indexOf(33) >= 0 || offered.indexOf(35) >= 0 || offered.indexOf(36) >= 0) {
        isAppleVnc = true;
        if (!explicitColorDepth && qualityMode !== 'high') {
          bpp = 16;
          bytesPerPixel = 2;
          tpixelSize = 2;
        }
      }
      const wanted = password ? 2 : 1;
      security = offered.indexOf(wanted) >= 0 ? wanted : offered.indexOf(1) >= 0 ? 1 : offered.indexOf(2) >= 0 ? 2 : 0;
      if (!security) {
        die('no supported security type (' + offered.join(',') + ')');
        return false;
      }
      if (security === 2 && !password) {
        die('password required');
        return false;
      }
      send(new Uint8Array([security]));
      return choose(security);
    }
    if (state === 'reason') {
      if (!need(4)) return false;
      const length = u32(buf, offset);
      if (!need(4 + length)) return false;
      offset += 4;
      die(utf8(take(length)) || 'the server refused the connection');
      return false;
    }
    if (state === 'challenge') {
      if (!need(16)) return false;
      send(des.vncResponse(password, take(16)));
      state = 'result';
      return true;
    }
    if (state === 'result') {
      if (!need(4)) return false;
      const code = u32(buf, offset);
      offset += 4;
      if (code !== 0) {
        state = version >= 8 ? 'reason' : 'dead';
        if (version < 8) die('authentication failed');
        return version >= 8;
      }
      send(new Uint8Array([1]));
      state = 'init';
      return true;
    }
    if (state === 'init') {
      if (!need(24)) return false;
      const w = u16(buf, offset);
      const h = u16(buf, offset + 2);
      const length = u32(buf, offset + 20);
      if (!need(24 + length)) return false;
      offset += 24;
      name = utf8(take(length));
      resize(w, h);
      setFormat();
      setEncodings();
      request(false);
      ready = true;
      state = 'messages';
      return true;
    }
    if (state === 'messages') return messages();
    return false;
  }

  function choose(type) {
    if (type === 2 && !password) {
      die('password required');
      return false;
    }
    if (type === 1) {
      if (version >= 8) {
        state = 'result';
        return true;
      }
      send(new Uint8Array([1]));
      state = 'init';
      return true;
    }
    if (type === 2) {
      state = 'challenge';
      return true;
    }
    die('unsupported security type ' + type);
    return false;
  }

  function pump() {
    yielded = false;
    const started = Date.now();
    try {
      while (step()) {
        if (cooperative && Date.now() - started > 50) {
          yielded = true;
          break;
        }
      }
    } catch (error) {
      die(error.message || 'protocol error');
    }
    compact();
  }

  return {
    push(chunk) {
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      append(bytes);
      pump();
    },
    work() {
      pump();
    },
    pending() {
      return yielded || job !== null;
    },
    takeOutput() {
      if (output.length === 0) return new Uint8Array(0);
      if (output.length === 1) return output.pop();
      let length = 0;
      for (let i = 0; i < output.length; i++) length += output[i].length;
      const out = new Uint8Array(length);
      let at = 0;
      for (let i = 0; i < output.length; i++) {
        out.set(output[i], at);
        at += output[i].length;
      }
      output.length = 0;
      return out;
    },
    setQuality(mode) {
      if (!QUALITY_PRESETS[mode]) return;
      qualityMode = mode;
      let nextBpp = QUALITY_PRESETS[mode].bpp;
      if (isAppleVnc && mode !== 'high') nextBpp = 16;
      const bppChanged = nextBpp !== bpp;
      bpp = nextBpp;
      bytesPerPixel = bpp === 16 ? 2 : 4;
      tpixelSize = bpp === 16 ? 2 : 3;
      if (!ready) return;
      if (bppChanged) setFormat();
      setEncodings();
      scanY = 0;
      scanning = bandScan;
      request(false);
    },
    refresh() {
      if (!ready || width <= 0 || height <= 0) return;
      scanY = 0;
      scanning = bandScan;
      request(false);
    },
    requestRect(x, y, w, h, incremental) {
      if (!ready || width <= 0 || height <= 0) return;
      const rx = Math.max(0, Math.min(width - 1, Math.floor(x)));
      const ry = Math.max(0, Math.min(height - 1, Math.floor(y)));
      const rw = Math.max(1, Math.min(width - rx, Math.ceil(w)));
      const rh = Math.max(1, Math.min(height - ry, Math.ceil(h)));
      sendUpdateRequest(rx, ry, rw, rh, Boolean(incremental));
    },
    pointer(x, y, mask) {
      const msg = new Uint8Array(6);
      msg[0] = 5;
      msg[1] = mask & 0xff;
      msg.set(put16(Math.max(0, Math.min(width - 1, x | 0))), 2);
      msg.set(put16(Math.max(0, Math.min(height - 1, y | 0))), 4);
      send(msg);
    },
    key(keysym, down) {
      const msg = new Uint8Array(8);
      msg[0] = 4;
      msg[1] = down ? 1 : 0;
      msg.set(put32(keysym >>> 0), 4);
      send(msg);
    },
    clipboard(text) {
      const bytes = utf8Encode(text);
      const msg = new Uint8Array(8 + bytes.length);
      msg[0] = 6;
      msg.set(put32(bytes.length), 4);
      msg.set(bytes, 8);
      send(msg);
    },
    get width() { return width; },
    get height() { return height; },
    get name() { return name; },
    get fb() { return fb; },
    get ready() { return ready; },
    get failed() { return failed; },
    get quality() { return qualityMode; },
    get bpp() { return bpp; },
    get lastEncoding() { return lastEncoding; },
    get bytesReceived() { return bytesReceived; },
    get framesReceived() { return framesReceived; },
    get continuous() { return continuousActive; },
  };
}

function utf8Encode(text) {
  const value = String(text || '');
  const bytes = [];
  for (let i = 0; i < value.length; ) {
    const code = value.codePointAt(i);
    i += code > 0xffff ? 2 : 1;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function ascii(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

module.exports = {
  createSession: createSession,
  SCAN_ROWS: SCAN_ROWS,
  QUALITY_PRESETS: QUALITY_PRESETS,
};
