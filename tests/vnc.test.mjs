import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';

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
