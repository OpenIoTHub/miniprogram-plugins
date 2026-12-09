// A link on the cloud route for tests of libs/cloud and cloud mini programs:
// the records and configuration of records-link.mjs, plus tcp() that reaches
// a local HTTP server by the vendor's host name (the app would make and
// verify the TLS; the mini program only sends plain HTTP on the connection),
// random() and authorize().

import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';

import { recordsLink } from './records-link.mjs';

/** A wx TCPSocket on node:net, with the events of the container. */
export function netSocket() {
  const listeners = { connect: [], message: [], error: [], close: [] };
  const emit = (name, value) => listeners[name].slice().forEach((listener) => listener(value));
  let connection = null;
  return {
    onConnect: (listener) => listeners.connect.push(listener),
    onMessage: (listener) => listeners.message.push(listener),
    onError: (listener) => listeners.error.push(listener),
    onClose: (listener) => listeners.close.push(listener),
    connect(target) {
      connection = createConnection(target.port, target.address, () => emit('connect', target.tls ? { tls: target.tls } : {}));
      connection.on('data', (data) => {
        emit('message', { message: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) });
      });
      connection.on('error', (error) => emit('error', { errMsg: error.message }));
      connection.on('close', () => emit('close', {}));
    },
    fail(code, message) {
      emit('error', { code, errMsg: message });
    },
    write(data) {
      connection?.write(Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)));
    },
    close() {
      connection?.destroy();
    },
  };
}

/**
 * `servers` maps host names to local ports. `tls` is whether the app
 * supports('tls'); `authorize(options)` (optional) answers link.authorize.
 * Other options go to recordsLink (via defaults to 'cloud'). `connections`
 * lists every tcp() as { host, port, tls }.
 */
export function cloudLink({ servers = {}, tls = true, authorize = null, ...rest } = {}) {
  const link = recordsLink({ via: 'cloud', ...rest });
  const connections = [];
  Object.assign(link, {
    connections,
    features: ['link-cloud', ...(tls ? ['link-tls'] : []), ...(authorize ? ['link-authorize'] : [])],
    has: (channel) => channel === 'tcp',
    supports(feature) {
      const name = String(feature).replace(/^link-/, '');
      if (name === 'tls') return tls;
      if (name === 'authorize') return !!authorize;
      return name === 'link' || name === 'cloud';
    },
    tcp(host, port, options) {
      connections.push({ host, port, tls: options?.tls ?? null });
      const socket = netSocket();
      setTimeout(() => {
        if (servers[host]) socket.connect({ address: '127.0.0.1', port: servers[host], tls: options?.tls ? { peerCertificate: new ArrayBuffer(0), alpn: null } : null });
        else socket.fail('unreachable', `cannot connect to ${host}:${port}`);
      }, 0);
      return socket;
    },
    random: async (n) => new Uint8Array(randomBytes(n)),
    authorize: authorize ? async (options) => authorize(options) : undefined,
  });
  return link;
}

/**
 * A local HTTP server standing in for a vendor's API. `handler(request)`
 * gets { method, path, query, headers, body (text), json (parsed or null),
 * form (parsed urlencoded or null) } and returns { status, json, body,
 * headers } (status 200 by default). `requests` lists what arrived.
 */
export async function cloudServer(t, handler) {
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(request.url, 'http://local');
      const type = String(request.headers['content-type'] ?? '');
      let json = null;
      if (type.startsWith('application/json') && body !== '') json = JSON.parse(body);
      const form = type.startsWith('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body)) : null;
      const seen = { method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: request.headers, body, json, form };
      requests.push(seen);
      let answer;
      try {
        answer = (await handler(seen)) ?? {};
      } catch (error) {
        answer = { status: 500, json: { message: error.message } };
      }
      const payload = answer.json !== undefined ? JSON.stringify(answer.json) : (answer.body ?? '');
      const bytes = Buffer.isBuffer(payload) || payload instanceof Uint8Array ? Buffer.from(payload) : Buffer.from(String(payload));
      response.writeHead(answer.status ?? 200, {
        'content-type': answer.json !== undefined ? 'application/json' : 'text/plain',
        'content-length': bytes.length,
        ...(answer.headers ?? {}),
      });
      response.end(bytes);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port: server.address().port, requests };
}
