// A small deCONZ gateway: GET /api/config, POST /api for a key while it is
// unlocked, GET /api/<key> and PUT of a light's state.

import http from 'node:http';

const KEY = '00112233445566778899AABB';

export async function startDeconz({ unlocked = true } = {}) {
  const light = { name: 'Hall', state: { on: false, bri: 1 } };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/api/config') {
      json(response, 200, { name: 'Phoscon-GW', bridgeid: '00212EFFFF000001', modelid: 'deCONZ', swversion: '2.28.0', websocketport: 0 });
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api') {
      if (!unlocked) {
        json(response, 403, [{ error: { type: 101, address: '/', description: 'link button not pressed' } }]);
        return;
      }
      json(response, 200, [{ success: { username: KEY } }]);
      return;
    }
    if (request.method === 'GET' && url.pathname === `/api/${KEY}`) {
      json(response, 200, { lights: { 1: light }, groups: {}, sensors: {} });
      return;
    }
    if (request.method === 'PUT' && url.pathname === `/api/${KEY}/lights/1/state`) {
      readJson(request).then((body) => {
        Object.assign(light.state, body);
        json(response, 200, [{ success: { '/lights/1/state/on': light.state.on } }]);
      });
      return;
    }
    if (!url.pathname.startsWith(`/api/${KEY}`)) {
      json(response, 403, [{ error: { type: 1, address: url.pathname, description: 'unauthorized user' } }]);
      return;
    }
    json(response, 404, [{ error: { type: 3, address: url.pathname, description: 'resource not available' } }]);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, key: KEY, light, close: () => new Promise((resolve) => server.close(resolve)) };
}

function json(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  response.end(text);
}

function readJson(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}
