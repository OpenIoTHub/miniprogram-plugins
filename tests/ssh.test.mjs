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

test('the cursor line is the last line a tap edits', () => {
  const screen = term.createTerm(8, 4);
  screen.write('ready\r\n$ ');
  const snap = screen.snapshot();
  assert.deepEqual(snap.above, ['ready']);
  assert.deepEqual(snap.below, []);
  assert.equal(snap.before + snap.after, '$ ');
  assert.equal(term.present(snap, '').prompt, '$ ');
  assert.equal(term.present(snap, 'ls').prompt, '$ ');
  screen.write('l');
  assert.equal(term.present(screen.snapshot(), 'ls').prompt, '$ ');
  assert.equal(term.peelEcho('Password:', 'secret'), 'Password:');
  assert.equal(term.peelEcho('$ ls', 'ls'), '$ ');
});

test('text below the cursor stays on the screen', () => {
  const screen = term.createTerm(4, 3);
  screen.write('ab\r\ncd\x1b[A');
  const snap = screen.snapshot();
  assert.equal(snap.before, 'ab');
  assert.deepEqual(snap.below, ['cd']);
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
