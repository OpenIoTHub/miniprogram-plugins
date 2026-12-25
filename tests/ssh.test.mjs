import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { test } from 'node:test';
import vm from 'node:vm';
import ssh2 from 'ssh2';

const { Server } = ssh2;

const cache = new Map();

function load(href) {
  const url = href instanceof URL ? href : new URL(href, import.meta.url);
  const key = url.href;
  if (cache.has(key)) return cache.get(key);
  const module = { exports: {} };
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(url, 'utf8')}\n})`,
    { filename: key },
  )(module, module.exports, function require(id) {
    if (!id.startsWith('.')) throw new Error('unexpected import ' + id);
    return load(new URL(id, url));
  });
  cache.set(key, module.exports);
  return module.exports;
}

const ssh = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/client.js', import.meta.url));
const sftpMod = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/sftp.js', import.meta.url));
const term = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/term.js', import.meta.url));
const keys = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/keys.js', import.meta.url));
const select = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/select.js', import.meta.url));

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('a runtime without Web Crypto can still fill random bytes', () => {
  const random = load(
    new URL('../plugins/com.iotserv.services.ssh.server/utils/random.js', import.meta.url),
  );
  const key = Uint8Array.from({ length: 32 }, (_, i) => i);
  const nonce = Uint8Array.from([0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00]);
  const block = random.chachaBlock(key, 1, nonce);
  assert.deepEqual(
    Array.from(block.subarray(0, 16)),
    [0x10, 0xf1, 0xe7, 0xe4, 0xd1, 0x3b, 0x59, 0x15, 0x50, 0x0f, 0xdd, 0x1f, 0xa3, 0x20, 0x71, 0xc4],
  );

  const root = {};
  random.installCrypto(root);
  const out = root.crypto.getRandomValues(new Uint8Array(32));
  const again = root.crypto.getRandomValues(new Uint8Array(32));
  assert.equal(out.length, 32);
  assert.equal(again.length, 32);
  assert.ok(out.some((byte, index) => byte !== again[index]));

  const calls = [];
  const existing = {
    crypto: {
      getRandomValues(array) {
        calls.push(array.length);
        return array;
      },
    },
  };
  random.installCrypto(existing);
  existing.crypto.getRandomValues(new Uint8Array(4));
  assert.deepEqual(calls, [4]);
});

test('host key base64 does not need Buffer or btoa', () => {
  const encode = vm.runInNewContext(`(${ssh.base64.toString()})`);
  const samples = [
    new Uint8Array([]),
    new Uint8Array([0]),
    new Uint8Array([0xff]),
    new Uint8Array([0xff, 0xee]),
    new Uint8Array([0xff, 0xee, 0xdd]),
    Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 3),
  ];
  for (const sample of samples) {
    assert.equal(encode(sample), Buffer.from(sample).toString('base64'));
  }
  assert.equal(ssh.base64(new Uint8Array([0xff, 0xee, 0xdd])).replace(/=+$/, ''), '/+7d');
});

test('the terminal wraps a prompt and a reply', () => {
  const screen = term.createTerm(8, 3);
  screen.write('ready\r\n$ ');
  assert.match(screen.lines().join('\n'), /ready\n\$/);
});

test('text below the cursor stays on the screen', () => {
  const screen = term.createTerm(4, 3);
  screen.write('ab\r\ncd\x1b[A');
  const snap = screen.snapshot();
  assert.equal(snap.cursor.y, 0);
  assert.equal(snap.cursor.x, 2);
  assert.match(screen.lines().join('\n'), /ab\ncd/);
});

test('the alternate screen restores the shell', () => {
  const screen = term.createTerm(8, 3);
  screen.write('hello');
  screen.write('\x1b[?1049h');
  assert.equal(screen.state().alt, true);
  screen.write('\x1b[Hvim');
  assert.match(screen.lines().join('\n'), /^vim/);
  screen.write('\x1b[?1049l');
  assert.equal(screen.state().alt, false);
  assert.match(screen.lines().join('\n'), /hello/);
});

test('a scroll region leaves the line above it in place', () => {
  const screen = term.createTerm(4, 4);
  screen.write('A\r\nB\r\nC\r\nD');
  screen.write('\x1b[2;4r\x1b[4;1H\n');
  const lines = screen.lines();
  assert.equal(lines[0], 'A');
  assert.equal(lines[1], 'C');
  assert.equal(lines[2], 'D');
});

test('resize keeps the scrollback', () => {
  const screen = term.createTerm(6, 2);
  screen.write('one\r\ntwo\r\nthree\r\n');
  assert.match(screen.lines().join('\n'), /one/);
  screen.resize(8, 3);
  assert.match(screen.lines().join('\n'), /one/);
  assert.match(screen.lines().join('\n'), /three/);
});

test('the cursor sits after a full line instead of covering the last character', () => {
  const screen = term.createTerm(4, 2);
  screen.write('abcd');
  const snap = screen.snapshot();
  assert.equal(snap.cursor.x, 4);
  assert.equal(snap.rows[0].runs.some((run) => String(run.style).includes('background-color:#e8eef2')), false);
  screen.write('\x1b[1;2H');
  const moved = screen.snapshot();
  assert.equal(moved.cursor.x, 1);
  assert.equal(moved.rows[0].runs.some((run) => String(run.style).includes('background-color:#e8eef2')), true);
});

test('wide characters advance the cursor two columns', () => {
  const screen = term.createTerm(8, 2);
  screen.write('中');
  assert.equal(screen.snapshot().cursor.x, 2);
});

test('reverse video is kept as a run', () => {
  const screen = term.createTerm(8, 2);
  screen.write('\x1b[7mX\x1b[0m');
  assert.equal(screen.snapshot().rows[0].runs[0].style.includes('background-color'), true);
  assert.match(screen.lines()[0], /^X/);
});

test('application cursor keys and modifiers', () => {
  const screen = term.createTerm(8, 2);
  assert.equal(keys.encodeKey('up', {}, false), '\u001b[A');
  assert.equal(keys.encodeKey('up', { shift: true }, false), '\u001b[1;2A');
  screen.write('\x1b[?1h');
  assert.equal(keys.encodeKey('up', {}, screen.state().appCursor), '\u001bOA');
  assert.equal(keys.encodeText('c', { ctrl: true }), '\u0003');
  assert.equal(keys.encodeText('x', { alt: true }), '\u001bx');
  assert.equal(keys.encodeKey('backspace', {}, false), '\u007f');
  assert.equal(keys.encodeKey('enter', {}, false), '\r');
  assert.equal(keys.encodeKey('esc', {}, false), '\u001b');
  assert.equal(keys.encodeKey('home', {}, true), '\u001bOH');
  assert.equal(keys.encodeKey('end', {}, true), '\u001bOF');
  assert.equal(keys.encodeKey('pgup', { shift: true }, false), '\u001b[5;2~');
  assert.equal(keys.columns('中'), 2);
});

test('a drag extends the selected word', () => {
  const range = select.cover({ row: 0, start: 0, end: 5 }, { row: 1, col: 2 });
  assert.deepEqual(range.start, { row: 0, col: 0 });
  assert.deepEqual(range.end, { row: 1, col: 3 });
});

test('a long press can copy the word under the finger', () => {
  const screen = term.createTerm(20, 2);
  screen.write('hello world');
  const word = screen.wordAt(0, 1);
  assert.equal(screen.copy({ row: 0, col: word.start }, { row: 0, col: word.end }), 'hello');
});

test('SGR mouse tracking reports the cell', () => {
  const screen = term.createTerm(8, 2);
  assert.equal(screen.pointer(0, true, 0, 0), '');
  screen.write('\x1b[?1006h');
  assert.equal(screen.state().mouse, true);
  assert.equal(screen.pointer(64, true, 1, 0), '\u001b[<64;2;1M');
});

test('keyboard inset keeps the cursor line above the IME', () => {
  assert.equal(term.keyboardInset(0, false, 240, false), 0);
  assert.equal(term.keyboardInset(0, true, 240, false), 240);
  assert.equal(term.keyboardInset(300, true, 240, false), 348);
  assert.equal(term.keyboardInset(300, false, 240, true), 348);
  assert.equal(term.keyboardInset(0, true, 240, true), 0);
  assert.equal(term.keyboardInset(40, true, 240, false), 240);
  assert.ok(term.reserveFor(800, 'mac') < term.reserveFor(800, 'ios'));
  assert.equal(term.reserveFor(2000, 'ios'), 360);
  assert.equal(term.reserveFor(200, 'android'), 160);
});

test('password login reaches a shell and echoes a command', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'root' && ctx.password === 'secret') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (acceptPty) => acceptPty());
      session.on('shell', (acceptShell) => {
        const stream = acceptShell();
        stream.write('ready\r\n');
        stream.on('data', (chunk) => stream.write(chunk));
      });
    });
  });
  const port = await listen(server);
  const socket = net.connect(port, '127.0.0.1');
  const output = [];
  let ready;
  const readyDone = new Promise((resolve) => { ready = resolve; });
  const client = ssh.createClient({
    username: 'root',
    password: 'secret',
    cols: 80,
    rows: 24,
    write: (bytes) => socket.write(bytes),
    onHostKey: () => true,
    onData: (text) => output.push(text),
    onReady: () => ready(),
    onError: (error) => ready(error),
  });
  socket.on('data', (chunk) => client.receive(chunk));
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  client.start();
  const started = await Promise.race([
    readyDone,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timed out before the shell opened')), 3000)),
  ]);
  assert.equal(started, undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  client.send('hi\r');
  const deadline = Date.now() + 1500;
  while (!output.join('').includes('hi')) {
    if (Date.now() > deadline) throw new Error('no echo, got ' + JSON.stringify(output));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  client.close();
  socket.destroy();
  server.close();
});

test('streaming UTF-8 decoder handles multi-byte CJK, box-drawing, and emoji split across chunks', () => {
  const decoder = ssh.createUtf8Decoder();
  const sample = '你好─世界🚀OK';
  const raw = Buffer.from(sample, 'utf8');
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    out += decoder.decode(new Uint8Array([raw[i]]));
  }
  out += decoder.flush();
  assert.equal(out, sample);

  // Invalid byte produces replacement character without crashing
  const bad = ssh.createUtf8Decoder();
  assert.equal(bad.decode(new Uint8Array([0xff, 0x41])), '\ufffdA');
});

test('terminal supports 16-color bright, 256-color, truecolor, attributes, and colored space bars', () => {
  const screen = term.createTerm(20, 3);
  screen.write('\x1b[91mR\x1b[38;5;196mX\x1b[38;2;18;52;86mT\x1b[38:2:17:34:51mC\x1b[1;30mB\x1b[0m\x1b[48:2::10:20:30;3;4;9m   \x1b[0m');
  const runs = screen.snapshot().rows[0].runs;
  assert.ok(runs.some((r) => r.text === 'R' && r.style.includes('color:#ff7b86;')));
  assert.ok(runs.some((r) => r.text === 'X' && r.style.includes('color:#ff0000;')));
  assert.ok(runs.some((r) => r.text === 'T' && r.style.includes('color:#123456;')));
  assert.ok(runs.some((r) => r.text === 'C' && r.style.includes('color:#112233;')));
  assert.ok(runs.some((r) => r.text === 'B' && r.style.includes('color:#5c6370;') && r.style.includes('font-weight:700;')));
  const bar = runs.find((r) => r.text === '   ');
  assert.ok(bar, 'trailing spaces with background color must be preserved');
  assert.ok(bar.style.includes('background-color:#0a141e;'));
  assert.ok(bar.style.includes('font-style:italic;'));
  assert.ok(bar.style.includes('text-decoration:underline line-through;'));
});

test('terminal responds to DSR/CPR/DA/size queries, ignores DCS/modifyOtherKeys, and renders DEC line drawing', () => {
  const replies = [];
  let bells = 0;
  const screen = term.createTerm(20, 6, {
    onResponse: (reply) => replies.push(reply),
    onBell: () => { bells += 1; },
  });
  screen.write('\x1b[3;5H\x1b[6n\x1b[5n\x1b[c\x1b[>c\x1b[18t\x07');
  assert.deepEqual(replies, [
    '\x1b[3;5R',
    '\x1b[0n',
    '\x1b[?62;c',
    '\x1b[>0;276;0c',
    '\x1b[8;6;20t',
  ]);
  assert.equal(bells, 1);

  // CSI > 4 ; 2 m (modifyOtherKeys) must NOT set underline/dim SGR
  screen.write('\x1b[H\x1b[2J\x1b[>4;2mplain');
  const plainRun = screen.snapshot().rows[0].runs[0];
  assert.equal(plainRun.text, 'plain');
  assert.equal(plainRun.style.includes('underline'), false);
  assert.equal(plainRun.style.includes('opacity'), false);

  // DCS string must be swallowed cleanly without printing payload
  screen.write('\x1bP+q544e\x1b\\OK');
  assert.equal(screen.lines()[0], 'plainOK');

  // DEC Special Graphics line drawing (raspi-config / dialog / mc boxes)
  screen.write('\r\n\x1b(0lqqk\x1b(B');
  assert.equal(screen.lines()[1], '┌──┐');

  // Insert mode + REP + CSI 3 J scrollback clear
  screen.write('\x1b[H\x1b[2J12\x1b[1;2H\x1b[4hX\x1b[4l');
  assert.equal(screen.lines()[0], '1X2');
  screen.write('\r\nA\x1b[3b');
  assert.equal(screen.lines()[1], 'AAAA');
});

test('snapshot maxHistory caps DOM rows and reports historyOffset', () => {
  const screen = term.createTerm(10, 2);
  for (let i = 0; i < 10; i++) screen.write('line' + i + '\r\n');
  const full = screen.snapshot();
  assert.ok(full.history.length >= 8);
  const capped = screen.snapshot(null, { maxHistory: 3 });
  assert.equal(capped.history.length, 3);
  assert.equal(capped.historyOffset, full.history.length - 3);
});

test('mobile input sentinel diffing, function keys, combos, and shell symbols', () => {
  const S = keys.INPUT_SENTINEL;
  // Multi-NBSP sentinel allows repeated rapid Backspaces without dropping events
  assert.equal(S.length, 16);
  assert.notEqual(keys.INPUT_SENTINEL, keys.INPUT_SENTINEL_ALT);
  assert.deepEqual(keys.diffInput(S, S.slice(0, -1), S), { backspaces: 1, added: '', reset: false });
  assert.deepEqual(keys.diffInput(S.slice(0, 4), S.slice(0, 3), S), { backspaces: 1, added: '', reset: true });
  // Typing before sentinels (caret at index 0) never leaks sentinel chars and triggers reset
  assert.deepEqual(keys.diffInput(S, 'a' + S, S), { backspaces: 0, added: 'a', reset: true });
  // Deleting both typed text and sentinel counts all backspaces
  assert.deepEqual(keys.diffInput(S + 'x', S.slice(0, -1), S), { backspaces: 2, added: '', reset: false });
  // Legacy single-char sentinel still works
  assert.deepEqual(keys.diffInput('\u200b', '', '\u200b'), { backspaces: 1, added: '', reset: true });
  // Normal typing keeps sentinel
  assert.deepEqual(keys.diffInput(S, S + 'ls', S), { backspaces: 0, added: 'ls', reset: false });
  // IME commit replacing pinyin with CJK emits backspaces + Chinese text
  assert.deepEqual(keys.diffInput(S + 'ni', S + '你', S), { backspaces: 2, added: '你', reset: false });

  // Function keys & editing keys
  assert.equal(keys.encodeKey('del', {}, false), '\u001b[3~');
  assert.equal(keys.encodeKey('insert', {}, false), '\u001b[2~');
  assert.equal(keys.encodeKey('f1', {}, false), '\u001bOP');
  assert.equal(keys.encodeKey('f4', { shift: true }, false), '\u001b[1;2S');
  assert.equal(keys.encodeKey('f5', {}, false), '\u001b[15~');
  assert.equal(keys.encodeKey('f10', {}, false), '\u001b[21~');
  assert.equal(keys.encodeKey('f12', { ctrl: true }, false), '\u001b[24;5~');
  assert.equal(keys.encodeKey('tab', { shift: true }, false), '\u001b[Z');
  assert.equal(keys.encodeKey('space', { ctrl: true }, false), '\u0000');

  // Virtual Shift + Ctrl punctuation + combos + symbols
  assert.equal(keys.encodeText('a', { shift: true }), 'A');
  assert.equal(keys.encodeText(' ', { ctrl: true }), '\u0000');
  assert.equal(keys.encodeText('[', { ctrl: true }), '\u001b');
  assert.equal(keys.encodeText('\\', { ctrl: true }), '\u001c');
  assert.equal(keys.encodeCombo('ctrlC'), '\u0003');
  assert.equal(keys.encodeCombo('ctrlD'), '\u0004');
  assert.equal(keys.encodeCombo('ctrlZ'), '\u001a');
  assert.equal(keys.encodeCombo('ctrlL'), '\u000c');
  assert.equal(keys.encodeCombo('altB'), '\u001bb');
  assert.equal(keys.encodeCombo('shiftTab'), '\u001b[Z');
  assert.ok(keys.SYMBOLS.includes('|') && keys.SYMBOLS.includes('~') && keys.SYMBOLS.includes('\\'));
  assert.ok(term.fontMetrics(10).cellW < term.fontMetrics(16).cellW);
});

test('Ed25519 private key auth, xterm-256color PTY, resize, and keepalive work end-to-end', async () => {
  const noble = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/noble.js', import.meta.url));
  const wire = load(new URL('../plugins/com.iotserv.services.ssh.server/utils/wire.js', import.meta.url));

  // Build a valid unencrypted OpenSSH Ed25519 private key PEM
  const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 11);
  const pub = noble.ed25519.getPublicKey(seed);
  const pubBlobW = new wire.Writer();
  pubBlobW.string('ssh-ed25519');
  pubBlobW.string(pub);
  const pubBlob = pubBlobW.bytes();

  const privSecW = new wire.Writer();
  privSecW.u32(0x12345678);
  privSecW.u32(0x12345678);
  privSecW.string('ssh-ed25519');
  privSecW.string(pub);
  privSecW.string(wire.concat([seed, pub]));
  privSecW.string('test@oih');
  // Pad private section to 8-byte block boundary per OpenSSH key format
  let pad = 1;
  let privSec = privSecW.bytes();
  while (privSec.length % 8 !== 0) {
    privSec = wire.concat([privSec, new Uint8Array([pad++])]);
  }

  const keyW = new wire.Writer();
  keyW.raw(wire.utf8('openssh-key-v1\0'));
  keyW.string('none');
  keyW.string('none');
  keyW.string(new Uint8Array(0));
  keyW.u32(1);
  keyW.string(pubBlob);
  keyW.string(privSec);
  const pem =
    '-----BEGIN OPENSSH PRIVATE KEY-----\n' +
    ssh.base64(keyW.bytes()) +
    '\n-----END OPENSSH PRIVATE KEY-----\n';

  const parsed = ssh.parsePrivateKey(pem);
  assert.equal(parsed.type, 'ssh-ed25519');
  assert.equal(parsed.publicKey.length, 32);

  const expectedKey = ssh2.utils.parseKey(pem);
  let ptyTerm = '';
  let resizedTo = null;
  let verifiedSig = false;
  const server = new Server({ hostKeys: [pem] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && ctx.key.algo === 'ssh-ed25519' && ctx.signature) {
        if (expectedKey.verify(ctx.blob, ctx.signature) === true) {
          verifiedSig = true;
          ctx.accept();
          return;
        }
      }
      ctx.reject(['publickey']);
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (acceptPty, _reject, info) => {
        ptyTerm = info.term;
        acceptPty();
      });
      session.on('window-change', (_accept, _reject, info) => {
        resizedTo = { cols: info.cols, rows: info.rows };
      });
      session.on('shell', (acceptShell) => {
        const stream = acceptShell();
        stream.write(Buffer.from('你好', 'utf8').subarray(0, 2));
        setTimeout(() => stream.write(Buffer.from('你好', 'utf8').subarray(2)), 20);
      });
    });
  });

  const port = await listen(server);
  const socket = net.connect(port, '127.0.0.1');
  const output = [];
  let ready;
  const readyDone = new Promise((resolve) => { ready = resolve; });
  const client = ssh.createClient({
    username: 'admin',
    privateKey: pem,
    cols: 80,
    rows: 24,
    write: (bytes) => socket.write(bytes),
    onHostKey: () => true,
    onData: (text) => output.push(text),
    onReady: () => ready(),
    onError: (error) => ready(error),
  });
  socket.on('data', (chunk) => client.receive(chunk));
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  client.start();
  const started = await Promise.race([
    readyDone,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timed out before shell opened')), 3000)),
  ]);
  assert.equal(started, undefined);
  assert.equal(verifiedSig, true);
  assert.equal(ptyTerm, 'xterm-256color');
  client.resize(100, 32);
  client.keepalive();
  const deadline = Date.now() + 1500;
  while (!output.join('').includes('你好') || !resizedTo) {
    if (Date.now() > deadline) {
      throw new Error('expected split UTF-8 and resize, got ' + JSON.stringify({ output, resizedTo }));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(resizedTo, { cols: 100, rows: 32 });
  client.close();
  socket.destroy();
  server.close();
});

test('SFTP v3 client works over a multiplexed SSH channel alongside a live shell', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });

  // In-memory virtual filesystem backing the ssh2 SFTP server
  const nowSec = Math.floor(Date.now() / 1000);
  const dirs = new Set(['/', '/home', '/home/demo']);
  const files = new Map([
    ['/home/demo/hello.txt', { data: Buffer.from('hello world', 'utf8'), mode: 0o100644, mtime: nowSec }],
  ]);
  const dirModes = new Map([
    ['/', 0o040755],
    ['/home', 0o040755],
    ['/home/demo', 0o040755],
  ]);
  const handles = new Map();
  let nextHandle = 1;
  let ptySeen = false;
  let envSeen = null;

  function normPath(p) {
    if (!p || p === '.') return '/home/demo';
    const clean = p.replace(/\/+/g, '/').replace(/\/$/, '');
    return clean || '/';
  }

  function attrsFor(p) {
    if (dirs.has(p)) {
      return { mode: dirModes.get(p) || 0o040755, uid: 1000, gid: 1000, size: 4096, atime: nowSec, mtime: nowSec };
    }
    const f = files.get(p);
    if (f) {
      return { mode: f.mode, uid: 1000, gid: 1000, size: f.data.length, atime: f.mtime, mtime: f.mtime };
    }
    return null;
  }

  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'demo' && ctx.password === 'pass') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('session', (accept) => {
      const session = accept();
      session.on('pty', (acceptPty) => {
        ptySeen = true;
        acceptPty();
      });
      session.on('env', (acceptEnv, _reject, info) => {
        envSeen = { key: info.key, val: info.val };
        if (acceptEnv) acceptEnv();
      });
      session.on('shell', (acceptShell) => {
        const stream = acceptShell();
        stream.write('shell-ready\r\n');
        stream.on('data', (chunk) => stream.write(chunk));
      });
      session.on('sftp', (acceptSftp) => {
        const sftpStream = acceptSftp();
        const { STATUS_CODE } = ssh2.utils.sftp;

        sftpStream.on('REALPATH', (reqid, reqPath) => {
          const resolved = normPath(reqPath);
          sftpStream.name(reqid, [{ filename: resolved, longname: resolved, attrs: attrsFor(resolved) || {} }]);
        });
        sftpStream.on('STAT', (reqid, reqPath) => {
          const a = attrsFor(normPath(reqPath));
          if (!a) return sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          sftpStream.attrs(reqid, a);
        });
        sftpStream.on('LSTAT', (reqid, reqPath) => {
          const a = attrsFor(normPath(reqPath));
          if (!a) return sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          sftpStream.attrs(reqid, a);
        });
        sftpStream.on('OPENDIR', (reqid, reqPath) => {
          const p = normPath(reqPath);
          if (!dirs.has(p)) return sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          const id = Buffer.from('d' + nextHandle++);
          const list = [];
          const prefix = p === '/' ? '/' : p + '/';
          for (const d of dirs) {
            if (d !== p && d.startsWith(prefix)) {
              const rest = d.slice(prefix.length);
              if (rest && !rest.includes('/')) {
                list.push({ filename: rest, longname: 'drwxr-xr-x 1 demo demo 4096 ' + rest, attrs: attrsFor(d) });
              }
            }
          }
          for (const [fp] of files) {
            if (fp.startsWith(prefix)) {
              const rest = fp.slice(prefix.length);
              if (rest && !rest.includes('/')) {
                list.push({ filename: rest, longname: '-rw-r--r-- 1 demo demo 0 ' + rest, attrs: attrsFor(fp) });
              }
            }
          }
          handles.set(id.toString(), { kind: 'dir', entries: list, sent: false });
          sftpStream.handle(reqid, id);
        });
        sftpStream.on('READDIR', (reqid, handle) => {
          const h = handles.get(handle.toString());
          if (!h || h.sent) return sftpStream.status(reqid, STATUS_CODE.EOF);
          h.sent = true;
          if (!h.entries.length) return sftpStream.status(reqid, STATUS_CODE.EOF);
          sftpStream.name(reqid, h.entries);
        });
        sftpStream.on('OPEN', (reqid, filename, flags) => {
          const p = normPath(filename);
          const { OPEN_MODE } = ssh2.utils.sftp;
          if (flags & OPEN_MODE.WRITE) {
            if ((flags & OPEN_MODE.TRUNC) || !files.has(p)) {
              files.set(p, { data: Buffer.alloc(0), mode: 0o100644, mtime: nowSec });
            }
          } else if (!files.has(p)) {
            return sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          }
          const id = Buffer.from('f' + nextHandle++);
          handles.set(id.toString(), { kind: 'file', path: p });
          sftpStream.handle(reqid, id);
        });
        sftpStream.on('READ', (reqid, handle, offset, len) => {
          const h = handles.get(handle.toString());
          const f = h && files.get(h.path);
          if (!f) return sftpStream.status(reqid, STATUS_CODE.FAILURE);
          if (offset >= f.data.length) return sftpStream.status(reqid, STATUS_CODE.EOF);
          sftpStream.data(reqid, f.data.subarray(offset, offset + len));
        });
        sftpStream.on('WRITE', (reqid, handle, offset, data) => {
          const h = handles.get(handle.toString());
          const f = h && files.get(h.path);
          if (!f) return sftpStream.status(reqid, STATUS_CODE.FAILURE);
          const end = offset + data.length;
          if (end > f.data.length) {
            const grown = Buffer.alloc(end);
            f.data.copy(grown);
            f.data = grown;
          }
          data.copy(f.data, offset);
          sftpStream.status(reqid, STATUS_CODE.OK);
        });
        sftpStream.on('CLOSE', (reqid, handle) => {
          handles.delete(handle.toString());
          sftpStream.status(reqid, STATUS_CODE.OK);
        });
        sftpStream.on('MKDIR', (reqid, reqPath) => {
          const p = normPath(reqPath);
          dirs.add(p);
          dirModes.set(p, 0o040755);
          sftpStream.status(reqid, STATUS_CODE.OK);
        });
        sftpStream.on('RMDIR', (reqid, reqPath) => {
          const p = normPath(reqPath);
          if (!dirs.has(p)) return sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          dirs.delete(p);
          sftpStream.status(reqid, STATUS_CODE.OK);
        });
        sftpStream.on('REMOVE', (reqid, reqPath) => {
          const p = normPath(reqPath);
          if (!files.delete(p)) return sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
          sftpStream.status(reqid, STATUS_CODE.OK);
        });
        sftpStream.on('RENAME', (reqid, oldP, newP) => {
          const from = normPath(oldP);
          const to = normPath(newP);
          if (files.has(from)) {
            files.set(to, files.get(from));
            files.delete(from);
            return sftpStream.status(reqid, STATUS_CODE.OK);
          }
          if (dirs.has(from)) {
            dirs.delete(from);
            dirs.add(to);
            return sftpStream.status(reqid, STATUS_CODE.OK);
          }
          sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
        });
        sftpStream.on('SETSTAT', (reqid, reqPath, attrs) => {
          const p = normPath(reqPath);
          if (files.has(p) && attrs.mode != null) {
            files.get(p).mode = 0o100000 | (attrs.mode & 0o7777);
            return sftpStream.status(reqid, STATUS_CODE.OK);
          }
          if (dirs.has(p) && attrs.mode != null) {
            dirModes.set(p, 0o040000 | (attrs.mode & 0o7777));
            return sftpStream.status(reqid, STATUS_CODE.OK);
          }
          sftpStream.status(reqid, STATUS_CODE.NO_SUCH_FILE);
        });
      });
    });
  });

  const port = await listen(server);
  const socket = net.connect(port, '127.0.0.1');
  const shellOutput = [];
  let ready;
  const readyDone = new Promise((resolve) => { ready = resolve; });
  const client = ssh.createClient({
    username: 'demo',
    password: 'pass',
    cols: 80,
    rows: 24,
    write: (bytes) => socket.write(bytes),
    onHostKey: () => true,
    onData: (text) => shellOutput.push(text),
    onReady: () => ready(),
    onError: (error) => ready(error),
  });
  socket.on('data', (chunk) => client.receive(chunk));
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  try {
    client.start();
    assert.equal(await readyDone, undefined);
    assert.equal(ptySeen, true);

    // Open SFTP on a multiplexed SSH channel while shell remains active
    const ch = await client.openSubsystem('sftp');
    const sftp = sftpMod.createSftp(ch);
    const info = await sftp.init();
    assert.equal(info.version, 3);
    assert.deepEqual(envSeen, { key: 'COLORTERM', val: 'truecolor' });

    const home = await sftp.realpath('.');
    assert.equal(home, '/home/demo');

    // Create nested directories & UTF-8 Chinese filename
    await sftp.mkdir('/home/demo/测试目录');
    await sftp.mkdir('/home/demo/测试目录/sub');

    // Multi-chunk binary upload (> 32KB chunk size) & download with progress
    const bigPayload = new Uint8Array(96 * 1024);
    for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = (i * 31 + 7) & 0xff;
    let uploadProgressCalls = 0;
    await sftp.writeFile('/home/demo/测试目录/sub/数据.bin', bigPayload, {
      onProgress: () => { uploadProgressCalls += 1; },
    });
    assert.ok(uploadProgressCalls >= 3, 'multi-chunk upload should report progress per chunk');

    let downloadProgressCalls = 0;
    const downloaded = await sftp.readFile('/home/demo/测试目录/sub/数据.bin', {
      onProgress: () => { downloadProgressCalls += 1; },
    });
    assert.ok(downloadProgressCalls >= 3);
    assert.equal(downloaded.length, bigPayload.length);
    assert.deepEqual(Array.from(downloaded.subarray(0, 64)), Array.from(bigPayload.subarray(0, 64)));
    assert.deepEqual(Array.from(downloaded.subarray(-64)), Array.from(bigPayload.subarray(-64)));

    // List directory & verify UTF-8 entry names and sorting (dirs before files)
    const listed = await sftp.list('/home/demo');
    assert.equal(listed[0].name, '测试目录');
    assert.equal(listed[0].isDir, true);
    assert.equal(listed[1].name, 'hello.txt');
    assert.equal(listed[1].isDir, false);

    // Chmod & stat
    await sftp.chmod('/home/demo/hello.txt', 0o755);
    const st = await sftp.stat('/home/demo/hello.txt');
    assert.equal(sftpMod.permOctal(st.permissions), '755');
    assert.equal(sftpMod.formatPerm(st.permissions), 'rwxr-xr-x');

    // Rename & read text
    await sftp.rename('/home/demo/hello.txt', '/home/demo/renamed.txt');
    const txt = sftpMod.decodeUtf8(await sftp.readFile('/home/demo/renamed.txt'));
    assert.equal(txt, 'hello world');

    // Recursive delete of non-empty folder & single file delete
    await sftp.removeRecursive('/home/demo/测试目录');
    await sftp.remove('/home/demo/renamed.txt');
    const emptyList = await sftp.list('/home/demo');
    assert.equal(emptyList.length, 0);

    // Closing SFTP must leave the interactive shell channel alive
    sftp.close();
    client.send('still-alive\r');
    const deadline = Date.now() + 1500;
    while (!shellOutput.join('').includes('still-alive')) {
      if (Date.now() > deadline) throw new Error('shell did not echo after SFTP close: ' + JSON.stringify(shellOutput));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    client.close();
    socket.destroy();
    server.close();
  }
});

test('SSH MCP run_command does not truncate output on PTY command echo', async () => {
  const mcpUrl = new URL('../plugins/com.iotserv.services.ssh.server/mcp/server.js', import.meta.url);
  const fakeSshClient = {
    createClient(opts) {
      return {
        start() {
          setImmediate(() => opts.onReady());
        },
        receive() {},
        send(text) {
          // Simulate PTY echoing the full sent command line immediately, then emitting real command output later.
          opts.onData('$ ' + text);
          setTimeout(() => {
            opts.onData('REAL_RESULT_42\n__OIH_DONE__\n');
          }, 180);
        },
        close() {},
      };
    },
  };
  const fakeWx = {
    createTCPSocket() {
      let onConn = null;
      return {
        onConnect(fn) { onConn = fn; },
        onMessage() {},
        onError() {},
        onClose() {},
        write() {},
        close() {},
        connect() { setImmediate(() => onConn && onConn()); },
      };
    },
  };
  const mod = { exports: {} };
  vm.runInThisContext(
    `(function (module, exports, require, wx) {${readFileSync(mcpUrl, 'utf8')}\n})`,
    { filename: mcpUrl.pathname },
  )(mod, mod.exports, () => fakeSshClient, fakeWx);

  const res = await mod.exports.call(
    'run_command',
    { username: 'demo', password: 'pw', command: 'echo REAL_RESULT_42', wait_ms: 2000 },
    { id: 'ssh1', host: '127.0.0.1', port: 22 },
  );
  assert.ok(res.output.includes('REAL_RESULT_42'), 'expected real command output, got: ' + JSON.stringify(res.output));
  assert.ok(!res.output.includes('__OIH_DONE__'));
});
