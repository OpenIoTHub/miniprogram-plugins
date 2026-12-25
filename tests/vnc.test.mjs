import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { PNG } from 'pngjs';

const cache = new Map();

function load(path) {
  const href = new URL(path, import.meta.url).href;
  if (cache.has(href)) return cache.get(href);
  const module = { exports: {} };
  const dirname = href.slice(0, href.lastIndexOf('/') + 1);
  function require(id) {
    if (id.startsWith('.')) return load(new URL(id, dirname).pathname.replace(dirname, ''));
    throw new Error('unexpected import ' + id);
  }
  // require paths above are wrong for nested files. Resolve from the file URL.
  function localRequire(id) {
    if (!id.startsWith('.')) throw new Error('unexpected import ' + id);
    return load(new URL(id, href).href);
  }
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(new URL(href), 'utf8')}\n})`,
    { filename: href },
  )(module, module.exports, localRequire);
  cache.set(href, module.exports);
  return module.exports;
}

const des = load('../plugins/com.iotserv.services.vnc/utils/des.js');
const rfb = load('../plugins/com.iotserv.services.vnc/utils/rfb.js');
const png = load('../plugins/com.iotserv.services.vnc/utils/png.js');
const webgl = load('../plugins/com.iotserv.services.vnc/utils/webgl.js');
const screen = load('../plugins/com.iotserv.services.vnc/utils/screen.js');
const touch = load('../plugins/com.iotserv.services.vnc/utils/touch.js');
const keys = load('../plugins/com.iotserv.services.vnc/utils/keys.js');

function bytes(...parts) {
  const list = parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : Buffer.from(part)));
  return new Uint8Array(Buffer.concat(list));
}

function u16(value) {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u32(value) {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

test('the pako bundle keeps its own loader so the page can start', () => {
  const source = readFileSync(
    new URL('../plugins/com.iotserv.services.vnc/utils/pako_inflate.js', import.meta.url),
    'utf8',
  );
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.equal(/\brequire\b/.test(code), false);
  assert.equal(typeof load('../plugins/com.iotserv.services.vnc/utils/inflate.js').createInflate, 'function');
});

test('a retina desktop is uploaded in strips the canvas bridge can carry', () => {
  const view = screen.fitSize(5120, 2880);
  const parts = screen.tiles({ x: 0, y: 0, w: view.width, h: view.height });
  assert.ok(parts.length > 1);
  let covered = 0;
  for (const part of parts) {
    assert.ok(part.w * part.h <= screen.MAX_UPLOAD_PIXELS);
    assert.ok(part.x === 0 && part.w === view.width);
    covered += part.w * part.h;
  }
  assert.equal(covered, view.width * view.height);
  assert.equal(parts[0].y, 0);
  assert.equal(parts[parts.length - 1].y + parts[parts.length - 1].h, view.height);
});

test('a retina desktop is shown smaller than the canvas limit', () => {
  const view = screen.fitSize(5120, 2880);
  assert.ok(view.width <= 480);
  assert.ok(view.height <= 270);
  assert.ok(view.width * view.height <= screen.MAX_PIXELS);
  assert.ok(view.width <= 4096 && view.height <= 4096);
  const full = screen.displayRect(
    { x: 0, y: 0, w: 5120, h: 2880, sw: 5120, sh: 2880 },
    view,
  );
  assert.deepEqual(full, { x: 0, y: 0, w: view.width, h: view.height });
  const fb = new Uint8Array(2 * 1 * 4);
  fb.set([10, 20, 30, 255, 40, 50, 60, 255]);
  const packed = screen.sample(fb, 2, 1, { width: 2, height: 1 }, { x: 0, y: 0, w: 2, h: 1 });
  assert.deepEqual(Array.from(packed), [10, 20, 30, 255, 40, 50, 60, 255]);
});

test('DES matches the published single-block vector', () => {
  const key = Uint8Array.from([0x13, 0x34, 0x57, 0x79, 0x9b, 0xbc, 0xdf, 0xf1]);
  const plain = Uint8Array.from([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef]);
  assert.deepEqual(
    Array.from(des.encryptBlock(key, plain)),
    [0x85, 0xe8, 0x13, 0x54, 0x0f, 0x0a, 0xb4, 0x05],
  );
});

test('VNC authentication encrypts with the bit-reversed password', () => {
  const challenge = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  const password = 'secret';
  const key = new Uint8Array(8);
  for (let i = 0; i < password.length; i++) {
    let reversed = 0;
    for (let bit = 0; bit < 8; bit++) {
      if (password.charCodeAt(i) & (1 << bit)) reversed |= 1 << (7 - bit);
    }
    key[i] = reversed;
  }
  const expected = new Uint8Array(16);
  expected.set(des.encryptBlock(key, challenge.subarray(0, 8)));
  expected.set(des.encryptBlock(key, challenge.subarray(8)), 8);
  assert.deepEqual(des.vncResponse(password, challenge), expected);
});

test('none security, then a raw rectangle', () => {
  const seen = [];
  const session = rfb.createSession({
    onFrame(x, y, w, h) { seen.push([x, y, w, h]); },
  });
  const server = bytes(
    'RFB 003.008\n',
    [1, 1],
    [0, 0, 0, 0],
    u16(2), u16(1), new Uint8Array(16), u32(4), 'desk',
    [0, 0], u16(1),
    u16(0), u16(0), u16(2), u16(1), u32(0),
    [10, 20, 30, 0, 40, 50, 60, 0],
  );
  session.push(server);
  assert.equal(session.ready, true);
  assert.equal(session.name, 'desk');
  assert.equal(session.width, 2);
  assert.equal(session.height, 1);
  assert.deepEqual(Array.from(session.fb), [10, 20, 30, 255, 40, 50, 60, 255]);
  assert.deepEqual(seen, [[0, 0, 2, 1]]);
  const reply = Buffer.from(session.takeOutput());
  assert.equal(reply.subarray(0, 12).toString(), 'RFB 003.008\n');
  assert.equal(reply[12], 1);
  assert.equal(reply[13], 1);
});

test('a tall desktop arrives in bands instead of one huge frame', () => {
  const session = rfb.createSession({});
  session.push(bytes(
    'RFB 003.008\n',
    [1, 1],
    [0, 0, 0, 0],
    u16(100), u16(400), new Uint8Array(16), u32(0),
  ));
  const first = session.takeOutput();
  const req = first.subarray(first.length - 10);
  assert.equal(req[0], 3);
  assert.equal(req[1], 0);
  assert.equal((req[4] << 8) | req[5], 0);
  assert.equal((req[8] << 8) | req[9], rfb.SCAN_ROWS);
  session.push(bytes([0, 0, 0, 0]));
  const next = session.takeOutput();
  assert.equal(next[0], 3);
  assert.equal(next[1], 0);
  assert.equal((next[4] << 8) | next[5], rfb.SCAN_ROWS);
  assert.equal((next[8] << 8) | next[9], rfb.SCAN_ROWS);
});

test('refresh asks for the whole desktop again', () => {
  const session = rfb.createSession({});
  session.push(bytes(
    'RFB 003.008\n',
    [1, 1],
    [0, 0, 0, 0],
    u16(2), u16(1), new Uint8Array(16), u32(0),
  ));
  session.takeOutput();
  session.refresh();
  const reply = session.takeOutput();
  assert.equal(reply[0], 3);
  assert.equal(reply[1], 0);
  assert.equal((reply[6] << 8) | reply[7], 2);
  assert.equal((reply[8] << 8) | reply[9], 1);
});

test('VNC auth is chosen when a password is set', () => {
  const session = rfb.createSession({ password: 'secret' });
  const challenge = Uint8Array.from({ length: 16 }, (_, i) => 255 - i);
  session.push(bytes('RFB 003.008\n', [1, 2], challenge));
  const reply = session.takeOutput();
  assert.equal(reply[12], 2);
  assert.deepEqual(reply.subarray(13), des.vncResponse('secret', challenge));
});

test('hextile background and a coloured subrect', () => {
  const session = rfb.createSession({});
  session.push(bytes(
    'RFB 003.008\n',
    [1, 1],
    [0, 0, 0, 0],
    u16(4), u16(4), new Uint8Array(16), u32(0),
  ));
  session.takeOutput();
  const mask = 2 | 8 | 16;
  session.push(bytes(
    [0, 0], u16(1),
    u16(0), u16(0), u16(4), u16(4), u32(5),
    [mask],
    [1, 2, 3, 0],
    [1, 9, 8, 7, 0, 0x00, 0x11],
  ));
  assert.equal(session.fb[0], 9);
  assert.equal(session.fb[1], 8);
  assert.equal(session.fb[(3 * 4 + 3) * 4], 1);
});

test('ZRLE solid tile', () => {
  const plain = Buffer.from([1, 200, 10, 20]);
  const compressed = zlib.deflateSync(plain);
  const session = rfb.createSession({});
  session.push(bytes(
    'RFB 003.008\n',
    [1, 1],
    [0, 0, 0, 0],
    u16(1), u16(1), new Uint8Array(16), u32(0),
  ));
  session.takeOutput();
  session.push(bytes(
    [0, 0], u16(1),
    u16(0), u16(0), u16(1), u16(1), u32(16),
    u32(compressed.length),
    compressed,
  ));
  assert.deepEqual(Array.from(session.fb.subarray(0, 3)), [200, 10, 20]);
});

test('a zoomed window samples that part of the desktop', () => {
  const fb = new Uint8Array([
    10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 255,
  ]);
  const packed = screen.sample(
    fb, 4, 1, { width: 2, height: 1 }, { x: 0, y: 0, w: 2, h: 1 },
    { x: 2, y: 0, w: 2, h: 1 },
  );
  assert.deepEqual(Array.from(packed), [30, 0, 0, 255, 40, 0, 0, 255]);
  const view = { width: 100, height: 50 };
  assert.equal(screen.displayRect(
    { x: 50, y: 0, w: 50, h: 50, sw: 100, sh: 50 },
    view,
    { x: 0, y: 0, w: 50, h: 50 },
  ), null);
  assert.deepEqual(screen.displayRect(
    { x: 0, y: 0, w: 50, h: 50, sw: 100, sh: 50 },
    view,
    { x: 0, y: 0, w: 50, h: 50 },
  ), { x: 0, y: 0, w: 100, h: 50 });
});

test('the picture keeps the desktop aspect inside the stage', () => {
  assert.deepEqual(touch.letterbox(200, 200, 200, 100), { x: 0, y: 50, width: 200, height: 100 });
});

test('a second tap close to the first hits the same remote pixel', () => {
  const frame = { left: 0, top: 0, image: { x: 0, y: 0, width: 100, height: 50 } };
  const pointer = touch.createTouch({ remoteWidth: 1000, remoteHeight: 500 });
  const first = pointer.down([{ identifier: 1, clientX: 10, clientY: 10 }], frame, 1000, 1);
  pointer.up([], [{ identifier: 1, clientX: 10, clientY: 10 }], frame);
  const second = pointer.down([{ identifier: 2, clientX: 12, clientY: 11 }], frame, 1400, 1);
  assert.equal(second[0].mask, touch.BUTTON.left);
  assert.equal(second[0].x, first[0].x);
  assert.equal(second[0].y, first[0].y);
  pointer.up([], [{ identifier: 2, clientX: 12, clientY: 11 }], frame);
  const third = pointer.down([{ identifier: 3, clientX: 80, clientY: 40 }], frame, 1500, 1);
  assert.notEqual(third[0].x, first[0].x);
});

test('two fingers scroll and a pinch zooms around the fingers', () => {
  const frame = { left: 0, top: 0, image: { x: 0, y: 0, width: 200, height: 100 } };
  const scrolled = touch.wheelSteps(0, 25, { x: 0, y: 0 });
  assert.deepEqual(scrolled.steps, [touch.WHEEL.down, touch.WHEEL.down]);
  assert.equal(scrolled.pending.y, 5);
  assert.deepEqual(touch.wheelSteps(-10, 0, null).steps, [touch.WHEEL.left]);

  const pointer = touch.createTouch({ remoteWidth: 1000, remoteHeight: 500 });
  pointer.down([
    { identifier: 1, clientX: 10, clientY: 10 },
    { identifier: 2, clientX: 30, clientY: 10 },
  ], frame, 0, 1);
  const wheeled = pointer.move([
    { identifier: 1, clientX: 10, clientY: 40 },
    { identifier: 2, clientX: 30, clientY: 40 },
  ], frame);
  assert.deepEqual(wheeled.map((action) => action.mask), [touch.WHEEL.down, touch.WHEEL.down, touch.WHEEL.down]);
  pointer.up([], [], frame);

  const zoom = touch.createTouch({ remoteWidth: 1000, remoteHeight: 500 });
  zoom.down([
    { identifier: 1, clientX: 80, clientY: 50 },
    { identifier: 2, clientX: 120, clientY: 50 },
  ], frame, 0, 1);
  const zoomed = zoom.move([
    { identifier: 1, clientX: 40, clientY: 50 },
    { identifier: 2, clientX: 160, clientY: 50 },
  ], frame);
  assert.equal(zoomed[0].type, 'viewport');
  assert.ok(Math.abs(zoomed[0].viewport.zoom - 3) < 1e-6);
  assert.ok(Math.abs(zoomed[0].viewport.x + zoomed[0].viewport.w / 2 - 500) < 1);
  assert.ok(Math.abs(zoomed[0].viewport.y + zoomed[0].viewport.h / 2 - 250) < 1);
  zoom.up([], [], frame);
  zoom.setButton('move');
  const before = zoom.viewport.x;
  zoom.down([{ identifier: 3, clientX: 100, clientY: 50 }], frame, 5000, 1);
  const panned = zoom.move([{ identifier: 3, clientX: 140, clientY: 50 }], frame);
  assert.equal(panned[0].type, 'viewport');
  assert.ok(panned[0].viewport.x < before);
  assert.equal(touch.panViewport({ x: 0, y: 0, w: 100, h: 50, zoom: 2 }, 200, 100, -50, 0).x, 0);
});

test('typed characters use web keysyms and clipboard is utf-8', () => {
  assert.equal(keys.keysymOf('A'), 65);
  assert.equal(keys.keysymOf('a'), 97);
  assert.equal(keys.keysymOf('你'), 0x01000000 | '你'.codePointAt(0));
  assert.deepEqual(keys.keysymsOf('A你'), [65, 0x01004f60]);
  const chord = keys.ctrlAltDel({ ctrl: true, alt: false });
  assert.deepEqual(chord[2], [keys.KEY.del, true]);
  assert.deepEqual(chord[chord.length - 1], [keys.KEY.ctrl, true]);

  const session = rfb.createSession({});
  session.clipboard('A你');
  const reply = session.takeOutput();
  assert.equal(reply[0], 6);
  assert.equal((reply[4] << 24) | (reply[5] << 16) | (reply[6] << 8) | reply[7], 4);
  assert.deepEqual(Array.from(reply.subarray(8)), [0x41, 0xe4, 0xbd, 0xa0]);
});

function handshakeBytes(w, h) {
  return bytes(
    'RFB 003.008\n',
    [1, 1],
    [0, 0, 0, 0],
    u16(w), u16(h), new Uint8Array(16), u32(0),
  );
}

test('PNG encoder compresses UI frames and decodes pixel-exact via pngjs', () => {
  // 1) Solid + striped UI pattern (should compress heavily)
  const w = 64;
  const h = 32;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = y < 16 ? 20 : 240;
      rgba[i + 1] = x < 32 ? 100 : 180;
      rgba[i + 2] = 60;
      rgba[i + 3] = 255;
    }
  }
  const encoded = png.encodeRgba(rgba, w, h);
  assert.ok(encoded.length < w * h, `expected UI PNG (${encoded.length}B) < ${w * h}B`);
  const decoded = PNG.sync.read(Buffer.from(encoded));
  assert.equal(decoded.width, w);
  assert.equal(decoded.height, h);
  assert.deepEqual(Array.from(decoded.data), Array.from(rgba));

  // 2) Random photographic noise (stored-block fallback)
  const nw = 37;
  const nh = 19;
  const noise = new Uint8Array(nw * nh * 4);
  let seed = 1234567;
  for (let i = 0; i < nw * nh; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    noise[i * 4] = (seed >>> 16) & 0xff;
    noise[i * 4 + 1] = (seed >>> 8) & 0xff;
    noise[i * 4 + 2] = seed & 0xff;
    noise[i * 4 + 3] = 255;
  }
  const noisePng = png.encodeRgba(noise, nw, nh);
  const decodedNoise = PNG.sync.read(Buffer.from(noisePng));
  assert.deepEqual(Array.from(decodedNoise.data), Array.from(noise));

  // 3) sampleForDraw fast solid detection + PNG URL
  const solidFb = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i++) solidFb.set([12, 34, 56, 255], i * 4);
  const solidRes = screen.sampleForDraw(solidFb, 4, 4, { width: 4, height: 4 }, { x: 0, y: 0, w: 4, h: 4 });
  assert.deepEqual(solidRes, { solid: true, color: 'rgb(12,34,56)' });

  solidFb.set([99, 88, 77, 255], 0);
  const imgRes = screen.sampleForDraw(solidFb, 4, 4, { width: 4, height: 4 }, { x: 0, y: 0, w: 4, h: 4 });
  assert.equal(imgRes.solid, false);
  assert.ok(imgRes.url.startsWith('data:image/png;base64,'));
  const roundTrip = PNG.sync.read(Buffer.from(imgRes.url.slice('data:image/png;base64,'.length), 'base64'));
  assert.deepEqual(Array.from(roundTrip.data.subarray(0, 4)), [99, 88, 77, 255]);
  assert.deepEqual(Array.from(roundTrip.data.subarray(4, 8)), [12, 34, 56, 255]);
});

test('Tight encoding: Fill, CopyFilter, PaletteFilter, GradientFilter, JPEG and LastRect', () => {
  const images = [];
  const session = rfb.createSession({
    onImage(x, y, w, h, mime, data) {
      images.push({ x, y, w, h, mime, len: data.length, first: data[0] });
    },
  });
  session.push(handshakeBytes(4, 4));
  session.takeOutput();

  // 1) Tight Fill (0x80) + Tight CopyFilter raw (< 12 bytes, 0x00) + Tight JPEG (0x90) + LastRect (-224)
  const jpegFake = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const update1 = bytes(
    [0, 0], u16(0xffff), // 0xFFFF rects terminated by LastRect
    // Rect 1: Fill whole 4x4 with (10, 20, 30)
    u16(0), u16(0), u16(4), u16(4), u32(7),
    [0x80, 10, 20, 30],
    // Rect 2: CopyFilter 2x1 at (1, 1) -> 6 bytes (< 12 -> uncompressed)
    u16(1), u16(1), u16(2), u16(1), u32(7),
    [0x00, 100, 110, 120, 200, 210, 220],
    // Rect 3: Tight JPEG at (0, 2, 2, 2)
    u16(0), u16(2), u16(2), u16(2), u32(7),
    [0x90, jpegFake.length], jpegFake,
    // Rect 4: LastRect (-224)
    u16(0), u16(0), u16(0), u16(0), u32(-224),
  );
  // Push 1 byte at a time to test fragmented TCP handling!
  for (let i = 0; i < update1.length; i++) {
    session.push(update1.subarray(i, i + 1));
  }
  assert.deepEqual(Array.from(session.fb.subarray(0, 3)), [10, 20, 30]);
  assert.deepEqual(Array.from(session.fb.subarray((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 3)), [100, 110, 120]);
  assert.deepEqual(Array.from(session.fb.subarray((1 * 4 + 2) * 4, (1 * 4 + 2) * 4 + 3)), [200, 210, 220]);
  assert.equal(images.length, 1);
  assert.deepEqual(images[0], { x: 0, y: 2, w: 2, h: 2, mime: 'image/jpeg', len: 4, first: 0xff });
  // LastRect ended the update and triggered next FramebufferUpdateRequest
  const nextReq = session.takeOutput();
  assert.equal(nextReq[0], 3);

  // 2) Tight PaletteFilter (2-color 1-bit packed) & zlib-compressed CopyFilter
  const palRect = bytes(
    [0, 0], u16(1),
    u16(0), u16(0), u16(4), u16(1), u32(7),
    // compControl: stream 0 + explicit filter (0x40), filterId = 1 (Palette), numColors-1 = 1 (2 colors)
    [0x40, 1, 1, 1, 2, 3, 250, 240, 230, 0b10100000], // pixels: 1, 0, 1, 0
  );
  session.push(palRect);
  assert.deepEqual(Array.from(session.fb.subarray(0, 3)), [250, 240, 230]);
  assert.deepEqual(Array.from(session.fb.subarray(4, 7)), [1, 2, 3]);
  assert.deepEqual(Array.from(session.fb.subarray(8, 11)), [250, 240, 230]);
  assert.deepEqual(Array.from(session.fb.subarray(12, 15)), [1, 2, 3]);

  // 3) Tight GradientFilter (4x2 = 24 bytes >= 12 -> zlib compressed)
  const diffs = new Uint8Array(4 * 2 * 3);
  diffs[0] = 50; diffs[1] = 60; diffs[2] = 70; // (0,0) = (50,60,70), rest 0 diff -> all (50,60,70)
  const compGrad = zlib.deflateSync(diffs);
  session.push(bytes(
    [0, 0], u16(1),
    u16(0), u16(0), u16(4), u16(2), u32(7),
    [0x41, 2, compGrad.length], compGrad,
  ));
  assert.deepEqual(Array.from(session.fb.subarray((1 * 4 + 3) * 4, (1 * 4 + 3) * 4 + 3)), [50, 60, 70]);
});

test('ZRLE palette RLE handles both single pixels and run-length entries (RFC 6143)', () => {
  // mode = 130 (palette size 2): color0=(10,20,30), color1=(200,210,220)
  // data: index 0 (single, bit7=0), index 1 with run of 3 (0x81, 0x02 -> 1+2=3)
  const plain = Buffer.from([130, 10, 20, 30, 200, 210, 220, 0x00, 0x81, 0x02]);
  const compressed = zlib.deflateSync(plain);
  const session = rfb.createSession({});
  session.push(handshakeBytes(4, 1));
  session.takeOutput();
  session.push(bytes(
    [0, 0], u16(1),
    u16(0), u16(0), u16(4), u16(1), u32(16),
    u32(compressed.length),
    compressed,
  ));
  assert.deepEqual(Array.from(session.fb.subarray(0, 3)), [10, 20, 30]);
  assert.deepEqual(Array.from(session.fb.subarray(4, 7)), [200, 210, 220]);
  assert.deepEqual(Array.from(session.fb.subarray(8, 11)), [200, 210, 220]);
  assert.deepEqual(Array.from(session.fb.subarray(12, 15)), [200, 210, 220]);
});

test('Zlib encoding, 16-bit RGB565, CopyRect overlap, Fence and ContinuousUpdates', () => {
  const session = rfb.createSession({ quality: 'low' }); // 16-bit RGB565
  session.push(handshakeBytes(2, 2));
  session.takeOutput();
  assert.equal(session.bpp, 16);

  // Pure red in RGB565 = 0xf800 (little endian: 0x00, 0xf8), pure green = 0x07e0 (0xe0, 0x07)
  const raw16 = Buffer.from([0x00, 0xf8, 0xe0, 0x07]);
  const compZlib = zlib.deflateSync(raw16);
  session.push(bytes(
    [0, 0], u16(1),
    u16(0), u16(0), u16(2), u16(1), u32(6), // Zlib encoding
    u32(compZlib.length), compZlib,
  ));
  assert.deepEqual(Array.from(session.fb.subarray(0, 3)), [255, 0, 0]);
  assert.deepEqual(Array.from(session.fb.subarray(4, 7)), [0, 255, 0]);

  // CopyRect row 0 -> row 1
  session.push(bytes(
    [0, 0], u16(1),
    u16(0), u16(1), u16(2), u16(1), u32(1),
    u16(0), u16(0),
  ));
  assert.deepEqual(Array.from(session.fb.subarray(8, 11)), [255, 0, 0]);
  assert.deepEqual(Array.from(session.fb.subarray(12, 15)), [0, 255, 0]);
  session.takeOutput();

  // Fence request (flags with bit 31 set + payload "ok") -> must echo with bit 31 cleared
  session.push(bytes([248, 0, 0, 0], u32(0x80000007), [2], 'ok'));
  const fenceReply = session.takeOutput();
  assert.equal(fenceReply[0], 248);
  assert.equal(((fenceReply[4] << 24) | (fenceReply[5] << 16) | (fenceReply[6] << 8) | fenceReply[7]) >>> 0, 7);
  assert.equal(fenceReply[8], 2);
  assert.equal(Buffer.from(fenceReply.subarray(9)).toString(), 'ok');

  // EndOfContinuousUpdates (150) -> enables ContinuousUpdates (150, 1, ...)
  session.push(bytes([150]));
  const cuReply = session.takeOutput();
  assert.equal(cuReply[0], 150);
  assert.equal(cuReply[1], 1);
  assert.equal(session.continuous, true);
});

test('Trackpad mode: relative move, tap left-click, double-tap-drag, long-press & 2-finger right-click', () => {
  const frame = { left: 0, top: 0, image: { x: 0, y: 0, width: 200, height: 100 } };
  const tp = touch.createTouch({ remoteWidth: 1000, remoteHeight: 500, mode: 'trackpad' });
  assert.deepEqual(tp.cursor, { x: 500, y: 250 });

  // 1-finger drag moves cursor relatively without pressing buttons
  tp.down([{ identifier: 1, clientX: 50, clientY: 50 }], frame, 100, 1);
  const moved = tp.move([{ identifier: 1, clientX: 70, clientY: 60 }], frame);
  assert.equal(moved[0].type, 'pointer');
  assert.equal(moved[0].mask, 0);
  assert.ok(moved[0].x > 500 && moved[0].y > 250);
  tp.up([], [{ identifier: 1, clientX: 70, clientY: 60 }], frame, 200);

  // Quick 1-finger tap -> left click down + up at cursor
  const cx = tp.cursor.x;
  const cy = tp.cursor.y;
  tp.down([{ identifier: 2, clientX: 80, clientY: 50 }], frame, 1000, 1);
  const clicked = tp.up([], [{ identifier: 2, clientX: 80, clientY: 50 }], frame, 1080);
  assert.deepEqual(clicked, [
    { type: 'pointer', x: cx, y: cy, mask: touch.BUTTON.left },
    { type: 'pointer', x: cx, y: cy, mask: 0 },
  ]);

  // Double-tap-and-drag within 350ms -> holds left button during drag, releases on up
  tp.down([{ identifier: 3, clientX: 80, clientY: 50 }], frame, 1200, 1);
  const dragged = tp.move([{ identifier: 3, clientX: 100, clientY: 50 }], frame);
  assert.ok(dragged.some((a) => a.type === 'pointer' && a.mask === touch.BUTTON.left));
  const released = tp.up([], [{ identifier: 3, clientX: 100, clientY: 50 }], frame, 1350);
  assert.equal(released[0].mask, 0);

  // Long press -> right click + haptic
  tp.down([{ identifier: 4, clientX: 80, clientY: 50 }], frame, 2000, 1);
  const lp = tp.longPress();
  assert.equal(lp[0].type, 'haptic');
  assert.equal(lp[1].mask, touch.BUTTON.right);
  assert.equal(lp[2].mask, 0);
  tp.up([], [{ identifier: 4, clientX: 80, clientY: 50 }], frame, 2500);

  // 2-finger quick tap -> right click + haptic
  tp.down([
    { identifier: 5, clientX: 40, clientY: 40 },
    { identifier: 6, clientX: 70, clientY: 40 },
  ], frame, 3000, 1);
  const twoTap = tp.up([], [], frame, 3100);
  assert.equal(twoTap[0].type, 'haptic');
  assert.equal(twoTap[1].mask, touch.BUTTON.right);
  assert.equal(twoTap[2].mask, 0);
});

test('Keyboard diffInput handles sentinel backspace, IME replacement, control chars and shortcuts', () => {
  // Empty field backspace via sentinel deletion
  const bs = keys.diffInput(keys.INPUT_SENTINEL, '', keys.INPUT_SENTINEL);
  assert.equal(bs.backspaces, 1);
  assert.equal(bs.keysyms.length, 0);
  assert.equal(bs.reset, true);

  // IME replacement: "ni" -> "你"
  const ime = keys.diffInput(keys.INPUT_SENTINEL + 'ni', keys.INPUT_SENTINEL + '你', keys.INPUT_SENTINEL);
  assert.equal(ime.backspaces, 2);
  assert.deepEqual(ime.keysyms, [0x01004f60]);

  // Control characters & CRLF
  assert.deepEqual(keys.keysymsOf('a\r\nb\tc'), [97, keys.KEY.enter, 98, keys.KEY.tab, 99]);

  // Shortcuts preserve latched modifiers
  const copy = keys.shortcut('copy', { ctrl: true });
  assert.deepEqual(copy[0], [keys.KEY.ctrl, true]);
  assert.deepEqual(copy[1], [0x63, true]);
  assert.deepEqual(copy[copy.length - 1], [keys.KEY.ctrl, true]);
});

test('Apple Screen Sharing security types negotiate 16-bit RGB565 and WebGL renderer uploads RGBA Uint8Array', () => {
  // Server offers ARD security type 30 alongside VNC auth 2
  const s = rfb.createSession({ password: 'secret', quality: 'balanced', bandScan: false });
  s.push(bytes(
    'RFB 003.008\n',
    [2, 30, 2],
    new Uint8Array(16),
    [0, 0, 0, 0],
    u16(100), u16(100), new Uint8Array(16), u32(0),
  ));
  assert.equal(s.bpp, 16);
  const req = s.takeOutput();
  // FramebufferUpdateRequest (incremental=0, x=0, y=0, w=100, h=100)
  const last10 = req.subarray(req.length - 10);
  assert.equal(last10[0], 3);
  assert.equal(last10[1], 0);
  assert.equal((last10[8] << 8) | last10[9], 100);

  // Explicit high quality keeps 32bpp even on Apple server
  const sHigh = rfb.createSession({ password: 'secret', quality: 'high' });
  sHigh.push(bytes('RFB 003.008\n', [2, 30, 2], new Uint8Array(16), [0, 0, 0, 0], u16(100), u16(100), new Uint8Array(16), u32(0)));
  assert.equal(sHigh.bpp, 32);

  // WebGL renderer smoke test with mock GL context
  const calls = [];
  const glMock = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, ARRAY_BUFFER: 3, STATIC_DRAW: 4,
    FLOAT: 5, TEXTURE_2D: 6, TEXTURE0: 7, TEXTURE_MIN_FILTER: 8, TEXTURE_MAG_FILTER: 9,
    TEXTURE_WRAP_S: 10, TEXTURE_WRAP_T: 11, LINEAR: 12, CLAMP_TO_EDGE: 13,
    RGBA: 14, UNSIGNED_BYTE: 15, TRIANGLE_STRIP: 16, FRAMEBUFFER: 17, COLOR_ATTACHMENT0: 18,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    createProgram: () => ({}), attachShader: () => {}, bindAttribLocation: () => {},
    linkProgram: () => {}, deleteShader: () => {}, deleteProgram: () => {},
    createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, deleteBuffer: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {},
    createTexture: () => ({}), bindTexture: () => {}, texParameteri: () => {}, deleteTexture: () => {},
    createFramebuffer: () => ({}), bindFramebuffer: () => {}, framebufferTexture2D: () => {}, deleteFramebuffer: () => {},
    getUniformLocation: (_p, n) => n, useProgram: () => {}, uniform1i: () => {},
    uniform4f: (...a) => calls.push(['u4f', ...a]),
    activeTexture: () => {}, viewport: () => {},
    texImage2D: (...a) => calls.push(['texImage2D', a[3], a[4], a[8] ? a[8].constructor.name : null]),
    texSubImage2D: (...a) => calls.push(['texSubImage2D', a[2], a[3], a[4], a[5], a[8].constructor.name]),
    drawArrays: () => calls.push(['draw']),
  };
  const node = { width: 0, height: 0, getContext: (type) => (type === 'webgl' ? glMock : null) };
  const renderer = webgl.createRenderer(node);
  assert.ok(renderer);
  renderer.resize(10, 10);
  const rgba = screen.sampleRgba(new Uint8Array(10 * 10 * 4), 10, 10, { width: 10, height: 10 }, { x: 2, y: 3, w: 4, h: 5 });
  assert.equal(rgba.constructor, Uint8Array);
  renderer.uploadRect(2, 3, 4, 5, rgba);
  assert.ok(calls.some((c) => c[0] === 'texSubImage2D' && c[1] === 2 && c[2] === 3 && c[3] === 4 && c[4] === 5 && c[5] === 'Uint8Array'));
  renderer.setUv(0.25, 0.25, 0.5, 0.5);
  assert.ok(calls.some((c) => c[0] === 'u4f' && c[2] === 0.25 && c[4] === 0.5));
  renderer.dispose();
});

test('VNC MCP server completes get_info and send_text once RFB ServerInit marks session ready', async () => {
  const mcpPath = new URL('../plugins/com.iotserv.services.vnc/mcp/server.js', import.meta.url);
  const sentPackets = [];
  const fakeWx = {
    createTCPSocket() {
      let onMsg = null;
      return {
        onMessage(fn) { onMsg = fn; },
        onError() {},
        onClose() {},
        write(ab) { sentPackets.push(new Uint8Array(ab)); },
        close() {},
        connect() {
          setImmediate(() => {
            const nameBytes = new TextEncoder().encode('Lab');
            const initPkt = bytes(
              'RFB 003.008\n',
              [1, 1], // security: None
              [0, 0, 0, 0], // SecurityResult OK
              u16(640), u16(480), new Uint8Array(16), u32(nameBytes.length), nameBytes,
            );
            onMsg({ message: initPkt.buffer.slice(initPkt.byteOffset, initPkt.byteOffset + initPkt.byteLength) });
          });
        },
      };
    },
  };
  const mod = { exports: {} };
  vm.runInThisContext(
    `(function (module, exports, require, wx) {${readFileSync(mcpPath, 'utf8')}\n})`,
    { filename: mcpPath.pathname },
  )(mod, mod.exports, () => rfb, fakeWx);

  const ep = { id: 'vnc1', host: '127.0.0.1', port: 5900 };
  const info = await mod.exports.call('get_info', {}, ep);
  assert.deepEqual(info, { name: 'Lab', width: 640, height: 480 });

  sentPackets.length = 0;
  const typed = await mod.exports.call('send_text', { text: 'A', enter: true }, ep);
  assert.deepEqual(typed, { sent: 1, enter: true });
  const combined = bytes(...sentPackets);
  // Expect at least KeyEvent (type 4) messages after SetPixelFormat/SetEncodings/UpdateRequest
  let hasKeyA = false;
  for (let i = 0; i + 7 < combined.length; i++) {
    if (combined[i] === 4 && combined[i + 1] === 1 && combined[i + 7] === 0x41) {
      hasKeyA = true;
      break;
    }
  }
  assert.equal(hasKeyA, true, 'send_text must emit RFB KeyEvent after session becomes ready');
});
