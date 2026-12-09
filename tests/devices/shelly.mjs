// A Shelly Plus switch: HTTP POST /rpc and WebSocket /rpc, both JSON-RPC 2.0.
// Shelly.GetDeviceInfo, GetConfig and GetStatus, plus Switch.Set. A change
// is also pushed as NotifyStatus to open WebSockets.

import http from 'node:http';

import { WebSocketServer } from 'ws';

export async function startShelly() {
  const info = { id: 'shellyplus1pm-aabbccddeeff', app: 'Plus1PM', model: 'SNSW-001P16EU', ver: '1.4.0', auth_en: false, auth_domain: 'shellyplus1pm-aabbccddeeff' };
  const config = { sys: { device: { name: 'Kitchen' } } };
  const status = { sys: { mac: 'AABBCCDDEEFF' }, 'switch:0': { id: 0, output: false, apower: 0 } };
  const clients = new Set();

  function notify() {
    const frame = JSON.stringify({ src: info.id, dst: 'oih', method: 'NotifyStatus', params: { 'switch:0': status['switch:0'] } });
    for (const client of clients) {
      if (client.readyState === 1) client.send(frame);
    }
  }

  function answer(request) {
    const method = request.method;
    const params = request.params || {};
    if (method === 'Shelly.GetDeviceInfo') return info;
    if (method === 'Shelly.GetConfig') return config;
    if (method === 'Shelly.GetStatus') return status;
    if (method === 'Switch.Set' || method === 'Switch.Toggle') {
      const output = method === 'Switch.Toggle' ? !status['switch:0'].output : params.on === true;
      status['switch:0'] = { ...status['switch:0'], output, apower: output ? 12.5 : 0 };
      notify();
      return { was_on: !output };
    }
    return { error: { code: -1, message: 'unknown method' } };
  }

  function rpcResult(request) {
    const result = answer(request);
    if (result && result.error) return { id: request.id, src: info.id, error: result.error };
    return { id: request.id, src: info.id, result };
  }

  const server = http.createServer((request, response) => {
    if (request.method !== 'POST' || new URL(request.url || '/', 'http://127.0.0.1').pathname !== '/rpc') {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        response.writeHead(400);
        response.end();
        return;
      }
      const json = JSON.stringify(rpcResult(body));
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
      response.end(json);
    });
  });
  const sockets = new WebSocketServer({ server, path: '/rpc' });
  sockets.on('connection', (client) => {
    clients.add(client);
    client.on('message', (data) => {
      let request;
      try {
        request = JSON.parse(String(data));
      } catch {
        return;
      }
      client.send(JSON.stringify(rpcResult(request)));
    });
    client.on('close', () => clients.delete(client));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    status,
    close: () =>
      new Promise((resolve) => {
        for (const client of clients) client.close();
        server.close(resolve);
      }),
  };
}
