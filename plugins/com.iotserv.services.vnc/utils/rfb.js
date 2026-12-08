'use strict';

const des = require('./des.js');
const inflate = require('./inflate.js');

const RAW = 0;
const COPY_RECT = 1;
const HEXTILE = 5;
const ZRLE = 16;
const DESKTOP_SIZE = -223;

// Ask for the desktop in short bands. One full retina frame is tens of
// megabytes and the picture stays black until it has all arrived.
const SCAN_ROWS = 160;

const RAW_TILE = 1;
const BG = 2;
const FG = 4;
const ANY = 8;
const COLOURED = 16;

function concat(left, right) {
  if (!left.length) return right;
  if (!right.length) return left;
  const out = new Uint8Array(left.length + right.length);
  out.set(left);
  out.set(right, left.length);
  return out;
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

/**
 * RFB 3.3 / 3.7 / 3.8 client. Feed socket bytes to push(); takeOutput() is
 * what to write back. The framebuffer is RGBA, 32-bit little-endian true colour.
 */
function createSession(options) {
  const password = options.password || '';
  const onResize = options.onResize || function () {};
  const onFrame = options.onFrame || function () {};
  const onClipboard = options.onClipboard || function () {};
  const onBell = options.onBell || function () {};
  const fail = options.onError || function (error) { throw error; };
  const cooperative = options.cooperative === true;

  let data = new Uint8Array(0);
  let offset = 0;
  const output = [];
  let state = 'version';
  let version = 0;
  let security = 0;
  let width = 0;
  let height = 0;
  let fb = new Uint8Array(0);
  let name = '';
  let zlib = null;
  let ready = false;
  let failed = false;
  let rectsLeft = 0;
  let scanY = 0;
  let scanning = true;
  let scanReset = false;
  let yielded = false;
  let job = null;

  function send(bytes) {
    output.push(bytes);
  }

  function need(count) {
    return offset + count <= data.length;
  }

  function take(count) {
    const slice = data.subarray(offset, offset + count);
    offset += count;
    return slice;
  }

  function compact() {
    if (offset === 0) return;
    data = data.subarray(offset);
    offset = 0;
  }

  function die(message) {
    failed = true;
    state = 'dead';
    fail(new Error(message));
  }

  function resize(w, h) {
    width = w;
    height = h;
    fb = new Uint8Array(w * h * 4);
    new Uint32Array(fb.buffer).fill(0xff000000);
    scanY = 0;
    scanning = true;
    if (ready) scanReset = true;
    onResize(w, h);
  }

  function pixelAt(x, y, rgb) {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    fb[i] = rgb[0];
    fb[i + 1] = rgb[1];
    fb[i + 2] = rgb[2];
    fb[i + 3] = 255;
  }

  function fill(x, y, w, h, rgb) {
    if (w <= 0 || h <= 0 || x >= width || y >= height) return;
    const left = x < 0 ? 0 : x;
    const top = y < 0 ? 0 : y;
    const right = Math.min(width, x + w);
    const bottom = Math.min(height, y + h);
    if (right <= left || bottom <= top) return;
    const pixel = (rgb[0] | (rgb[1] << 8) | (rgb[2] << 16) | 0xff000000) >>> 0;
    const view32 = new Uint32Array(fb.buffer, fb.byteOffset, fb.byteLength >>> 2);
    const span = right - left;
    for (let row = top; row < bottom; row++) {
      const start = row * width + left;
      view32.fill(pixel, start, start + span);
    }
  }

  function rgbOf(bytes, at) {
    return [bytes[at], bytes[at + 1], bytes[at + 2]];
  }

  function request(incremental) {
    let y = 0;
    let h = height;
    let inc = incremental ? 1 : 0;
    if (!incremental && scanning) {
      y = scanY;
      h = Math.min(SCAN_ROWS, height - scanY);
      if (h <= 0) {
        scanning = false;
        y = 0;
        h = height;
        inc = 1;
      }
    }
    const msg = new Uint8Array(10);
    msg[0] = 3;
    msg[1] = inc;
    msg.set(put16(0), 2);
    msg.set(put16(y), 4);
    msg.set(put16(width), 6);
    msg.set(put16(h), 8);
    send(msg);
  }

  function finishedUpdate() {
    if (scanReset) {
      scanReset = false;
      request(false);
      return;
    }
    if (scanning) {
      scanY += Math.min(SCAN_ROWS, height - scanY);
      if (scanY >= height) {
        scanning = false;
        request(true);
      } else {
        request(false);
      }
      return;
    }
    request(true);
  }

  function setFormat() {
    const msg = new Uint8Array(20);
    msg[0] = 0;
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
    send(msg);
  }

  function setEncodings() {
    const list = [ZRLE, HEXTILE, COPY_RECT, RAW, DESKTOP_SIZE];
    const msg = new Uint8Array(4 + list.length * 4);
    msg[0] = 2;
    msg.set(put16(list.length), 2);
    for (let i = 0; i < list.length; i++) msg.set(put32(list[i]), 4 + i * 4);
    send(msg);
  }

  function decodeRaw(x, y, w, h, bytes) {
    let at = 0;
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        pixelAt(x + col, y + row, rgbOf(bytes, at));
        at += 4;
      }
    }
  }

  function decodeCopy(x, y, w, h, srcX, srcY) {
    const copy = new Uint8Array(w * h * 4);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const sx = srcX + col;
        const sy = srcY + row;
        const di = (row * w + col) * 4;
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        const si = (sy * width + sx) * 4;
        copy.set(fb.subarray(si, si + 4), di);
      }
    }
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const di = (row * w + col) * 4;
        pixelAt(x + col, y + row, [copy[di], copy[di + 1], copy[di + 2]]);
      }
    }
  }

  function hextileLength(bytes, w, h) {
    let at = 0;
    for (let ty = 0; ty < h; ty += 16) {
      for (let tx = 0; tx < w; tx += 16) {
        const tw = Math.min(16, w - tx);
        const th = Math.min(16, h - ty);
        if (at >= bytes.length) return -1;
        const mask = bytes[at++];
        if (mask & RAW_TILE) {
          const size = tw * th * 4;
          if (at + size > bytes.length) return -1;
          at += size;
          continue;
        }
        if (mask & BG) {
          if (at + 4 > bytes.length) return -1;
          at += 4;
        }
        if (mask & FG) {
          if (at + 4 > bytes.length) return -1;
          at += 4;
        }
        if (mask & ANY) {
          if (at >= bytes.length) return -1;
          const count = bytes[at++];
          const each = (mask & COLOURED ? 4 : 0) + 2;
          if (at + count * each > bytes.length) return -1;
          at += count * each;
        }
      }
    }
    return at;
  }

  function decodeHextile(x, y, w, h, bytes) {
    const length = hextileLength(bytes, w, h);
    if (length < 0) return -1;
    let at = 0;
    let bg = [0, 0, 0];
    let fg = [0, 0, 0];
    for (let ty = 0; ty < h; ty += 16) {
      for (let tx = 0; tx < w; tx += 16) {
        const tw = Math.min(16, w - tx);
        const th = Math.min(16, h - ty);
        const mask = bytes[at++];
        if (mask & RAW_TILE) {
          decodeRaw(x + tx, y + ty, tw, th, bytes.subarray(at));
          at += tw * th * 4;
          continue;
        }
        if (mask & BG) {
          bg = rgbOf(bytes, at);
          at += 4;
        }
        fill(x + tx, y + ty, tw, th, bg);
        if (mask & FG) {
          fg = rgbOf(bytes, at);
          at += 4;
        }
        if (mask & ANY) {
          const count = bytes[at++];
          for (let i = 0; i < count; i++) {
            let colour = fg;
            if (mask & COLOURED) {
              colour = rgbOf(bytes, at);
              at += 4;
            }
            const xy = bytes[at++];
            const wh = bytes[at++];
            fill(x + tx + (xy >> 4), y + ty + (xy & 15), (wh >> 4) + 1, (wh & 15) + 1, colour);
          }
        }
      }
    }
    return length;
  }

  function readRun(count, readValue, readByte) {
    const values = [];
    let produced = 0;
    while (produced < count) {
      const value = readValue();
      let run = 1;
      let extra;
      do {
        extra = readByte();
        run += extra;
      } while (extra === 255);
      for (let i = 0; i < run && produced < count; i++) {
        values.push(value);
        produced++;
      }
    }
    return values;
  }

  function decodeZrle(x, y, w, h, plain, resume) {
    let at = resume ? resume.at : 0;
    const started = Date.now();
    let tiles = 0;
    function byte() {
      if (at >= plain.length) throw new Error('truncated ZRLE');
      return plain[at++];
    }
    function cpixel() {
      const rgb = rgbOf(plain, at);
      at += 3;
      if (at > plain.length) throw new Error('truncated ZRLE');
      return rgb;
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
        const tw = Math.min(64, w - tx);
        const th = Math.min(64, h - ty);
        const mode = plain[at++];
        const count = tw * th;
        if (mode === 0) {
          for (let i = 0; i < count; i++) pixelAt(x + tx + (i % tw), y + ty + ((i / tw) | 0), cpixel());
        } else if (mode === 1) {
          fill(x + tx, y + ty, tw, th, cpixel());
        } else if (mode >= 2 && mode <= 16) {
          const palette = [];
          for (let i = 0; i < mode; i++) palette.push(cpixel());
          const bits = mode === 2 ? 1 : mode <= 4 ? 2 : 4;
          const indexes = new Uint8Array(count);
          let p = 0;
          for (let row = 0; row < th; row++) {
            let left = 0;
            let current = 0;
            for (let col = 0; col < tw; col++) {
              if (left === 0) {
                current = plain[at++];
                left = 8;
              }
              left -= bits;
              indexes[p++] = (current >>> left) & ((1 << bits) - 1);
            }
          }
          for (let i = 0; i < count; i++) {
            pixelAt(x + tx + (i % tw), y + ty + ((i / tw) | 0), palette[indexes[i]]);
          }
        } else if (mode === 128) {
          const values = readRun(count, cpixel, byte);
          for (let i = 0; i < count; i++) pixelAt(x + tx + (i % tw), y + ty + ((i / tw) | 0), values[i]);
        } else if (mode >= 130) {
          const size = mode - 128;
          const palette = [];
          for (let i = 0; i < size; i++) palette.push(cpixel());
          const values = readRun(count, byte, byte);
          for (let i = 0; i < count; i++) {
            pixelAt(x + tx + (i % tw), y + ty + ((i / tw) | 0), palette[values[i]]);
          }
        } else {
          throw new Error('unsupported ZRLE tile ' + mode);
        }
        tiles += 1;
        if (cooperative && tiles >= 4 && Date.now() - started > 16) return pause(tx, ty);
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
    if (encoding === RAW) {
      if (!job || job.encoding !== 'raw') {
        const size = w * h * 4;
        if (!need(size)) return -1;
        if (!cooperative) {
          decodeRaw(x, y, w, h, take(size));
          onFrame(x, y, w, h);
          return 0;
        }
        job = { encoding: 'raw', x: x, y: y, w: w, h: h, rows: 0, bytes: take(size) };
      }
      const rows = Math.min(job.h - job.rows, 40);
      decodeRaw(job.x, job.y + job.rows, job.w, rows, job.bytes.subarray(job.rows * job.w * 4));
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
      const used = decodeHextile(x, y, w, h, data.subarray(offset));
      if (used < 0) return -1;
      offset += used;
      onFrame(x, y, w, h);
      return 0;
    }
    if (encoding === ZRLE) {
      if (!job || job.encoding !== 'zrle') {
        if (!need(4)) return -1;
        const length = u32(data, offset);
        if (!need(4 + length)) return -1;
        offset += 4;
        const chunk = take(length);
        if (!zlib) zlib = inflate.createInflate();
        const plain = zlib.push(chunk);
        if (!cooperative) {
          decodeZrle(x, y, w, h, plain);
          onFrame(x, y, w, h);
          return 0;
        }
        job = { encoding: 'zrle', x: x, y: y, w: w, h: h, plain: plain, at: 0, tx: 0, ty: 0, painted: 0 };
      }
      const state = decodeZrle(job.x, job.y, job.w, job.h, job.plain, job);
      job.at = state.at;
      job.tx = state.tx;
      job.ty = state.ty;
      if (state.ty > job.painted) {
        onFrame(job.x, job.y + job.painted, job.w, Math.min(job.h, state.ty) - job.painted);
        job.painted = state.ty;
      }
      if (!state.done) return 1;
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
    const x = u16(data, offset);
    const y = u16(data, offset + 2);
    const w = u16(data, offset + 4);
    const h = u16(data, offset + 6);
    const encoding = i32(data, offset + 8);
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
    const type = data[offset];
    if (type === 0) {
      if (!need(4)) return false;
      rectsLeft = u16(data, offset + 2);
      offset += 4;
      if (rectsLeft === 0) finishedUpdate();
      return true;
    }
    if (type === 1) {
      if (!need(6)) return false;
      const colours = u16(data, offset + 4);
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
      const length = i32(data, offset + 4);
      const size = length < 0 ? -length : length;
      if (!need(8 + size)) return false;
      offset += 8;
      const text = length > 0 ? utf8(take(length)) : '';
      if (length < 0) offset += size;
      if (text) onClipboard(text);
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
      security = u32(data, offset);
      offset += 4;
      if (security === 0) {
        state = 'reason';
        return true;
      }
      return choose(security);
    }
    if (state === 'types') {
      if (!need(1)) return false;
      const count = data[offset];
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
      const wanted = password ? 2 : 1;
      security = offered.indexOf(wanted) >= 0 ? wanted : offered.indexOf(1) >= 0 ? 1 : offered.indexOf(2) >= 0 ? 2 : 0;
      if (!security) {
        die('no supported security type');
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
      const length = u32(data, offset);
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
      const code = u32(data, offset);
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
      const w = u16(data, offset);
      const h = u16(data, offset + 2);
      const length = u32(data, offset + 20);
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
        if (cooperative && Date.now() - started > 16) {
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
      data = concat(data.subarray(offset), bytes);
      offset = 0;
      pump();
    },
    work() {
      pump();
    },
    pending() {
      return yielded || job !== null;
    },
    takeOutput() {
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
    refresh() {
      if (!ready || width <= 0 || height <= 0) return;
      scanY = 0;
      scanning = true;
      request(false);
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

module.exports = { createSession: createSession, SCAN_ROWS: SCAN_ROWS };
