// libs/net inside a fake mini program container (wx.createTCPSocket on
// node:net) against local HTTP, WebSocket and raw TCP servers.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { test } from 'node:test';

import { WebSocketServer } from 'ws';

import { requireLibrary } from '../tools/lib/libs.mjs';

/** A wx TCPSocket on node:net with the events of the container. */
function netSocket(log) {
  const listeners = { connect: [], message: [], error: [], close: [] };
  const emit = (name, value) => listeners[name].slice().forEach((listener) => listener(value));
  let connection = null;
  return {
    onConnect: (listener) => listeners.connect.push(listener),
    onMessage: (listener) => listeners.message.push(listener),
    onError: (listener) => listeners.error.push(listener),
    onClose: (listener) => listeners.close.push(listener),
    connect(target) {
      log?.push(`${target.address}:${target.port}`);
      connection = createConnection(target.port, target.address, () => emit('connect', {}));
      connection.on('data', (data) => {
        emit('message', { message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) });
      });
      connection.on('error', (error) => emit('error', { errMsg: error.message }));
      connection.on('close', () => emit('close', {}));
    },
    write(data) {
      connection?.write(Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)));
    },
    close() {
      connection?.destroy();
    },
  };
}

function load() {
  const direct = [];
  const wx = {
    createTCPSocket: () => netSocket(direct),
    getSystemInfoSync: () => ({ platform: 'devtools' }),
  };
  const net = requireLibrary('net/index.js', { wx });
  return { net, direct };
}

/** A link whose tcp() goes to `port` on this machine whatever the host, and records the calls. */
function fakeLink(port) {
  const calls = [];
  return {
    calls,
    available: true,
    has: (channel) => channel === 'tcp',
    tcp(host, target) {
      calls.push(`${host}:${target}`);
      const socket = netSocket();
      setTimeout(() => socket.connect({ address: '127.0.0.1', port }), 0);
      return socket;
    },
  };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function httpServer(t, handler) {
  const server = createHttpServer(handler);
  const connections = [];
  server.on('connection', (socket) => connections.push(socket));
  const port = await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port, connections };
}

async function rawServer(t, onConnection) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    onConnection(socket);
  });
  const port = await listen(server);
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return port;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test('GET with Content-Length, query and headers; JSON helper', async (t) => {
  const { net } = load();
  const { port } = await httpServer(t, (request, response) => {
    const body = JSON.stringify({ url: request.url, host: request.headers.host, token: request.headers['x-token'] });
    response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
    response.end(body);
  });
  const client = net.create(null);
  t.after(() => client.close());
  const response = await client.request({ host: '127.0.0.1', port, path: '/a', query: { b: 'x y', c: [1, 2] }, headers: { 'X-Token': 't' } });
  assert.equal(response.status, 200);
  assert.ok(response.ok);
  assert.deepEqual(plain(response.json()), { url: '/a?b=x%20y&c=1&c=2', host: `127.0.0.1:${port}`, token: 't' });
  assert.deepEqual(plain(await client.json({ host: '127.0.0.1', port, path: '/z' })).url, '/z');
});

test('POST bodies: JSON, form and bytes', async (t) => {
  const { net } = load();
  const { port } = await httpServer(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.end(JSON.stringify({ type: request.headers['content-type'] ?? null, length: request.headers['content-length'], body: Buffer.concat(chunks).toString('hex') }));
  });
  const client = net.create(null);
  t.after(() => client.close());
  const json = plain(await client.json({ host: '127.0.0.1', port, method: 'POST', json: { on: true } }));
  assert.equal(json.type, 'application/json');
  assert.equal(Buffer.from(json.body, 'hex').toString(), '{"on":true}');
  const form = plain(await client.json({ host: '127.0.0.1', port, method: 'POST', form: { turn: 'on', a: 'b&c' } }));
  assert.equal(form.type, 'application/x-www-form-urlencoded');
  assert.equal(Buffer.from(form.body, 'hex').toString(), 'turn=on&a=b%26c');
  const raw = plain(await client.json({ host: '127.0.0.1', port, method: 'PUT', body: new Uint8Array([0, 1, 255]) }));
  assert.deepEqual([raw.type, raw.length, raw.body], [null, '3', '0001ff']);
  const empty = plain(await client.json({ host: '127.0.0.1', port, method: 'POST' }));
  assert.equal(empty.length, '0');
});

test('chunked bodies and keep-alive on one connection', async (t) => {
  const { net } = load();
  const { port, connections } = await httpServer(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.write('hello ');
    setTimeout(() => {
      response.write('chunked ');
      response.end('world');
    }, 5);
  });
  const client = net.create(null);
  t.after(() => client.close());
  for (let i = 0; i < 3; i++) {
    const response = await client.request({ host: '127.0.0.1', port });
    assert.equal(response.headers['transfer-encoding'], 'chunked');
    assert.equal(response.text(), 'hello chunked world');
  }
  assert.equal(connections.length, 1);
});

test('a kept connection closed by the server: GET is sent again, POST is not', async (t) => {
  const { net } = load();
  const seen = [];
  let connectionCount = 0;
  const port = await rawServer(t, (socket) => {
    const number = ++connectionCount;
    let requests = 0;
    socket.on('data', (data) => {
      requests += 1;
      seen.push(`${number}:${data.toString().split(' ')[0]}`);
      // The first connection answers once, then drops the next request unanswered.
      if (number === 1 && requests > 1) socket.destroy();
      else socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok');
    });
  });
  const client = net.create(null, { maxSockets: 1 });
  t.after(() => client.close());
  assert.equal((await client.request({ host: '127.0.0.1', port })).text(), 'ok');
  assert.equal((await client.request({ host: '127.0.0.1', port })).text(), 'ok');
  assert.deepEqual(seen, ['1:GET', '1:GET', '2:GET']);

  connectionCount = 0;
  seen.length = 0;
  const other = net.create(null, { maxSockets: 1 });
  t.after(() => other.close());
  assert.equal((await other.request({ host: '127.0.0.1', port })).text(), 'ok');
  await assert.rejects(other.request({ host: '127.0.0.1', port, method: 'POST', json: { on: true } }), { code: 'closed' });
  assert.deepEqual(seen, ['1:GET', '1:POST']);
});

test('at most maxSockets connections per host; the others wait', async (t) => {
  const { net } = load();
  const { port, connections } = await httpServer(t, (request, response) => {
    setTimeout(() => response.end(request.url), 20);
  });
  const client = net.create(null, { maxSockets: 2 });
  t.after(() => client.close());
  const answers = await Promise.all(
    [1, 2, 3, 4, 5].map((n) => client.request({ host: '127.0.0.1', port, path: `/${n}` }).then((r) => r.text())),
  );
  assert.deepEqual(answers, ['/1', '/2', '/3', '/4', '/5']);
  assert.equal(connections.length, 2);
});

test('a body until close, interim 100 answers, HEAD and 204', async (t) => {
  const { net } = load();
  const port = await rawServer(t, (socket) => {
    socket.once('data', (data) => {
      const line = data.toString().split('\r\n')[0];
      if (line.startsWith('GET /close')) {
        socket.end('HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\n\r\nuntil the end');
      } else if (line.startsWith('GET /continue')) {
        socket.end('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
      } else if (line.startsWith('HEAD')) {
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 999\r\nConnection: close\r\n\r\n');
      } else {
        socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
      }
    });
  });
  const client = net.create(null);
  t.after(() => client.close());
  assert.equal((await client.request({ host: '127.0.0.1', port, path: '/close' })).text(), 'until the end');
  assert.equal((await client.request({ host: '127.0.0.1', port, path: '/continue' })).text(), 'ok');
  const head = await client.request({ host: '127.0.0.1', port, method: 'HEAD' });
  assert.deepEqual([head.status, head.body.length], [200, 0]);
  const none = await client.request({ host: '127.0.0.1', port, method: 'DELETE' });
  assert.deepEqual([none.status, none.body.length], [204, 0]);
});

test('a kept connection the server dropped is retried on a new one', async (t) => {
  const { net } = load();
  let accepted = 0;
  const port = await rawServer(t, (socket) => {
    accepted += 1;
    let requests = 0;
    socket.on('data', () => {
      requests += 1;
      if (requests === 1) socket.write('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nfirst');
      else socket.destroy();
    });
  });
  const client = net.create(null);
  t.after(() => client.close());
  assert.equal((await client.request({ host: '127.0.0.1', port })).text(), 'first');
  assert.equal((await client.request({ host: '127.0.0.1', port, method: 'DELETE' })).text(), 'first');
  assert.equal(accepted, 2);
});

test('errors: refused, timeout, cut answers, not HTTP, too large, json status', async (t) => {
  const { net } = load();
  const client = net.create(null, { timeout: 300 });
  t.after(() => client.close());
  const silent = await rawServer(t, () => {});
  await assert.rejects(client.request({ host: '127.0.0.1', port: silent }), { code: 'timeout' });

  const gone = createServer();
  const gonePort = await listen(gone);
  await new Promise((resolve) => gone.close(resolve));
  await assert.rejects(client.request({ host: '127.0.0.1', port: gonePort }), { code: 'unreachable' });

  const cut = await rawServer(t, (socket) => {
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc'));
  });
  await assert.rejects(client.request({ host: '127.0.0.1', port: cut }), { code: 'closed' });

  const garbage = await rawServer(t, (socket) => socket.once('data', () => socket.end('SSH-2.0-OpenSSH\r\n\r\n')));
  await assert.rejects(client.request({ host: '127.0.0.1', port: garbage }), { code: 'protocol' });

  const big = await rawServer(t, (socket) => {
    socket.once('data', () => socket.end(`HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n${'x'.repeat(100)}`));
  });
  await assert.rejects(client.request({ host: '127.0.0.1', port: big, maxBytes: 10 }), { code: 'too_large' });

  const { port } = await httpServer(t, (request, response) => {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{"error":"none"}');
  });
  await assert.rejects(client.json({ host: '127.0.0.1', port }), (error) => {
    assert.equal(error.code, 'http_404');
    assert.equal(error.status, 404);
    assert.deepEqual(plain(error.response.json()), { error: 'none' });
    return true;
  });
  await assert.rejects(client.request({ host: '127.0.0.1', port: 0 }), { code: 'bad_request' });
  await assert.rejects(client.request({ host: 'a b', port: 80 }), { code: 'bad_request' });
});

function digestServer(t, { algorithm, qop = 'auth', user = 'admin', password = 'secret' }) {
  const realm = 'device';
  const H = (text) => createHash(algorithm === 'SHA-256' ? 'sha256' : 'md5').update(text).digest('hex');
  const nonces = new Set();
  return httpServer(t, (request, response) => {
    const header = request.headers.authorization ?? '';
    const params = Object.fromEntries(
      [...header.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)].map((m) => [m[1], m[2] ?? m[3]]),
    );
    if (header.startsWith('Digest ') && nonces.has(params.nonce)) {
      const ha1 = H(`${user}:${realm}:${password}`);
      const ha2 = H(`${request.method}:${params.uri}`);
      const expected = qop
        ? H(`${ha1}:${params.nonce}:${params.nc}:${params.cnonce}:${params.qop}:${ha2}`)
        : H(`${ha1}:${params.nonce}:${ha2}`);
      if (params.response === expected && params.uri === request.url && params.username === user) {
        response.end(`welcome ${params.nc ?? ''}`);
        return;
      }
    }
    const nonce = randomBytes(8).toString('hex');
    nonces.add(nonce);
    response.writeHead(401, {
      'www-authenticate': `Digest realm="${realm}", ${qop ? `qop="${qop}", ` : ''}nonce="${nonce}", algorithm=${algorithm}, opaque="o"`,
    });
    response.end();
  });
}

test('Digest authentication with MD5, SHA-256 and without qop; the nonce is reused', async (t) => {
  const { net } = load();
  for (const options of [{ algorithm: 'MD5' }, { algorithm: 'SHA-256' }, { algorithm: 'MD5', qop: null }]) {
    const { port } = await digestServer(t, options);
    const client = net.create(null, { auth: { username: 'admin', password: 'secret' } });
    const first = await client.request({ host: '127.0.0.1', port, path: '/rpc?id=1' });
    assert.equal(first.status, 200, JSON.stringify(options));
    const second = await client.request({ host: '127.0.0.1', port, path: '/rpc?id=2' });
    assert.equal(second.text(), options.qop === null ? 'welcome ' : 'welcome 00000002');
    const wrong = await client.request({ host: '127.0.0.1', port, auth: { username: 'admin', password: 'nope' } });
    assert.equal(wrong.status, 401);
    client.close();
  }
});

test('Basic authentication after a challenge, or right away', async (t) => {
  const { net } = load();
  const seen = [];
  const { port } = await httpServer(t, (request, response) => {
    seen.push(request.headers.authorization ?? null);
    if (request.headers.authorization === `Basic ${Buffer.from('u:p').toString('base64')}`) {
      response.end('in');
      return;
    }
    response.writeHead(401, { 'www-authenticate': 'Basic realm="x"' });
    response.end();
  });
  const client = net.create(null);
  t.after(() => client.close());
  assert.equal((await client.request({ host: '127.0.0.1', port, auth: { username: 'u', password: 'p' } })).text(), 'in');
  assert.equal(seen.length, 2);
  assert.equal(seen[0], null);
  seen.length = 0;
  const other = net.create(null);
  t.after(() => other.close());
  await other.request({ host: '127.0.0.1', port, auth: { username: 'u', password: 'p', basic: true } });
  assert.equal(seen.length, 1);
});

test('the link carries connections to other hosts; loopback addresses stay direct', async (t) => {
  const { net, direct } = load();
  const { port } = await httpServer(t, (request, response) => response.end(request.headers.host));
  const link = fakeLink(port);
  const client = net.create(link);
  t.after(() => client.close());
  assert.equal(client.route('192.168.1.20'), 'link');
  assert.equal(client.route('127.0.0.1'), 'direct');
  assert.equal((await client.request({ host: '192.168.1.20', port: 8080 })).text(), '192.168.1.20:8080');
  assert.deepEqual(link.calls, ['192.168.1.20:8080']);
  assert.equal((await client.request({ host: '127.0.0.1', port })).text(), `127.0.0.1:${port}`);
  assert.deepEqual(direct, [`127.0.0.1:${port}`]);

  const noTcp = { available: true, has: () => false, tcp: () => assert.fail('not allowed') };
  assert.equal(net.routeOf(noTcp, '192.168.1.20'), 'direct');
  assert.throws(() => net.routeOf(noTcp, '192.168.1.20', 'link'), { code: 'forbidden' });
  assert.throws(() => net.routeOf({ available: false }, '192.168.1.20', 'link'), { code: 'unsupported' });
});

async function wsServer(t, options = {}) {
  const server = createHttpServer();
  const wss = new WebSocketServer({ server, ...options });
  const port = await listen(server);
  t.after(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
  });
  return { port, wss };
}

function events(socket) {
  const seen = { open: null, messages: [], errors: [], close: null };
  const opened = new Promise((resolve) => socket.onOpen((event) => resolve((seen.open = event))));
  const closed = new Promise((resolve) => socket.onClose((event) => resolve((seen.close = event))));
  socket.onMessage((event) => seen.messages.push(event.data));
  socket.onError((event) => seen.errors.push(event));
  return { seen, opened, closed };
}

test('WebSocket: text, binary, fragments both ways, ping and a close with a code', async (t) => {
  const { net } = load();
  const { port, wss } = await wsServer(t, { handleProtocols: (protocols) => (protocols.has('v2') ? 'v2' : false) });
  const received = [];
  let pong = false;
  wss.on('connection', (socket, request) => {
    socket.on('message', (data, binary) => {
      received.push(binary ? Buffer.from(data).toString('hex') : data.toString());
      if (!binary && data.toString() === 'bye') socket.close(4001, 'done');
    });
    socket.on('pong', () => (pong = true));
    socket.send(`hello ${request.headers.authorization}`);
    socket.send(Buffer.from([1, 2, 3]));
    socket.send('frag', { fin: false });
    socket.send('mented', { fin: true });
    socket.ping('p');
  });
  const socket = net.webSocket(null, {
    host: '127.0.0.1',
    port,
    path: '/events',
    protocols: ['v1', 'v2'],
    headers: { Authorization: 'Bearer x' },
    fragmentSize: 3,
  });
  const { seen, opened, closed } = events(socket);
  const open = await opened;
  assert.equal(open.protocol, 'v2');
  assert.equal(socket.protocol, 'v2');
  assert.equal(socket.readyState, 1);
  while (seen.messages.length < 3) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(seen.messages[0], 'hello Bearer x');
  assert.equal(Buffer.from(seen.messages[1]).toString('hex'), '010203');
  assert.equal(seen.messages[2], 'fragmented');
  socket.send({ data: 'a longer text' });
  socket.send(new Uint8Array([9, 8, 7, 6]));
  socket.send('bye');
  const close = await closed;
  assert.deepEqual(plain(close), { code: 4001, reason: 'done' });
  assert.deepEqual(received, ['a longer text', '09080706', 'bye']);
  // The pong may still be on its way when the client reports the close.
  for (const deadline = Date.now() + 1000; !pong && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(pong);
  assert.deepEqual(seen.errors, []);
  assert.equal(socket.readyState, 3);
});

test('WebSocket: the client closes with its code; the server sees it', async (t) => {
  const { net } = load();
  const { port, wss } = await wsServer(t);
  const codes = [];
  wss.on('connection', (socket) => socket.on('close', (code, reason) => codes.push([code, reason.toString()])));
  const socket = net.webSocket(null, { host: '127.0.0.1', port });
  const { opened, closed } = events(socket);
  await opened;
  socket.close({ code: 4000, reason: 'leaving' });
  assert.equal(socket.readyState, 2);
  assert.deepEqual(plain(await closed), { code: 4000, reason: 'leaving' });
  while (codes.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(codes, [[4000, 'leaving']]);
  const refused = [];
  socket.send({ data: 'late', fail: (result) => refused.push(result.errMsg) });
  assert.equal(refused.length, 1);
});

test('WebSocket: after answering the close of the server, the client leaves TCP for the server to close', async (t) => {
  const { net } = load();
  const order = [];
  const port = await rawServer(t, (socket) => {
    socket.once('data', (data) => {
      const key = /Sec-WebSocket-Key: (\S+)/i.exec(data.toString())[1];
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      // Close 4001, unmasked as a server sends it.
      socket.write(Buffer.from([0x88, 0x02, 0x0f, 0xa1]));
      socket.on('data', (frame) => {
        if ((frame[0] & 0x0f) === 8) order.push('close frame');
      });
      socket.on('end', () => order.push('client ended'));
      setTimeout(() => {
        order.push('server closes');
        socket.end();
      }, 100);
    });
  });
  const socket = net.webSocket(null, { host: '127.0.0.1', port });
  const { closed } = events(socket);
  assert.equal((await closed).code, 4001);
  while (order.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(order.slice(0, 2), ['close frame', 'server closes']);
});

test('WebSocket: a wrong handshake fails with an error and close 1006', async (t) => {
  const { net } = load();
  const port = await rawServer(t, (socket) => {
    socket.once('data', () => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: wrong\r\n\r\n');
    });
  });
  const socket = net.webSocket(null, { host: '127.0.0.1', port });
  const { seen, closed } = events(socket);
  assert.equal((await closed).code, 1006);
  assert.equal(seen.errors[0].code, 'protocol');

  const refusing = await rawServer(t, (socket) => socket.once('data', () => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')));
  const second = net.webSocket(null, { host: '127.0.0.1', port: refusing });
  const more = events(second);
  await more.closed;
  assert.equal(more.seen.errors[0].code, 'http_403');
});

test('framing: lines, delimiters, length fields and varints across chunks', () => {
  const { net } = load();
  const { framing } = net;
  const lines = framing.lines();
  assert.deepEqual(plain(lines.push('{"id":1}\r\n{"id"')), ['{"id":1}']);
  assert.deepEqual(plain(lines.push(':2}\n\n')), ['{"id":2}', '']);
  const skipping = framing.lines({ skipEmpty: true });
  assert.deepEqual(plain(skipping.push('a\n\nb\n')), ['a', 'b']);

  const zero = framing.delimited([0]);
  assert.deepEqual(plain(zero.push([1, 2, 0, 3]).map((m) => [...m])), [[1, 2]]);
  assert.equal(zero.pending(), 1);

  const length = framing.lengthPrefixed({ size: 2, payload: true });
  assert.deepEqual(plain(length.push([0, 3, 0x61]).map((m) => [...m])), []);
  assert.deepEqual(plain(length.push([0x62, 0x63, 0, 1, 0x64]).map((m) => [...m])), [[0x61, 0x62, 0x63], [0x64]]);

  const inclusive = framing.lengthPrefixed({ size: 2, littleEndian: true, offset: 1, inclusive: true });
  assert.deepEqual(plain(inclusive.push([0xaa, 5, 0, 1, 2, 0xbb]).map((m) => [...m])), [[0xaa, 5, 0, 1, 2]]);

  // MQTT: PUBLISH 0x30, remaining length 130 as the varint 0x82 0x01.
  const mqtt = framing.varintPrefixed({ offset: 1, maxBytes: 4 });
  const packet = [0x30, 0x82, 0x01, ...new Array(130).fill(7)];
  assert.deepEqual(plain(mqtt.push(packet.slice(0, 2))), []);
  const [whole] = mqtt.push(packet.slice(2));
  assert.equal(whole.length, 133);

  const capped = framing.lines({ maxLength: 4 });
  assert.throws(() => capped.push('abcdef'), { code: 'too_large' });
});

test('hashes match node:crypto', () => {
  const { net } = load();
  for (const length of [0, 1, 55, 56, 63, 64, 65, 200]) {
    const data = randomBytes(length);
    for (const [name, fn] of [['md5', net.hash.md5], ['sha1', net.hash.sha1], ['sha256', net.hash.sha256]]) {
      assert.equal(Buffer.from(fn(data)).toString('hex'), createHash(name).update(data).digest('hex'), `${name} ${length}`);
    }
  }
});

test('WWW-Authenticate parsing and the choice of a challenge', () => {
  const { net } = load();
  const challenges = plain(
    net.auth.parseChallenges(['Digest realm="a, b", qop="auth,auth-int", nonce="n1", algorithm=MD5, Basic realm="x"', 'Digest realm="a", nonce="n2", algorithm=SHA-256']),
  );
  assert.deepEqual(challenges, [
    { scheme: 'digest', params: { realm: 'a, b', qop: 'auth,auth-int', nonce: 'n1', algorithm: 'MD5' } },
    { scheme: 'basic', params: { realm: 'x' } },
    { scheme: 'digest', params: { realm: 'a', nonce: 'n2', algorithm: 'SHA-256' } },
  ]);
  const chosen = net.auth.choose(net.auth.parseChallenges(['Basic realm="x"', 'Digest realm="a", nonce="n", algorithm=SHA-256']), { username: 'u', password: 'p' });
  assert.equal(chosen.scheme, 'digest');
  assert.equal(chosen.algorithm, 'SHA-256');
  const header = chosen.authorize('GET', '/x', null);
  assert.match(header, /^Digest username="u", realm="a", nonce="n", uri="\/x", algorithm=SHA-256, response="[0-9a-f]{64}"$/);
});

test('HTTP pool keys keep distinct TLS modes and SNI separate', () => {
  const { net } = load();
  const client = new net.Client(null);
  const a = client.prepare({ host: '192.168.1.2', port: 443, tls: 'insecure' });
  const b = client.prepare({ host: '192.168.1.2', port: 443, tls: 'verify' });
  const c = client.prepare({ host: '192.168.1.2', port: 443, tls: { mode: 'verify', serverName: 'a.example' } });
  const d = client.prepare({ host: '192.168.1.2', port: 443, tls: { mode: 'verify', serverName: 'b.example' } });
  assert.notEqual(a.target.key, b.target.key);
  assert.notEqual(c.target.key, d.target.key);
  assert.notEqual(b.target.key, c.target.key);
});
