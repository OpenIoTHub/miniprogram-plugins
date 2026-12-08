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
