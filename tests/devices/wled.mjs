// A small WLED: GET /json, /json/si, /json/info, /json/state, /json/eff,
// /json/pal and /presets.json; POST /json/state. With "v": true the POST
// answers with the whole state. /ws pushes { state, info } on connect and
// after every change.

import http from 'node:http';

import { WebSocketServer } from 'ws';

export async function startWled() {
  const state = { on: true, bri: 128, transition: 7, seg: [{ id: 0, start: 0, stop: 10, on: true, bri: 255, col: [[255, 0, 0, 0]] }] };
  const info = { ver: '0.14.4', name: 'WLED', mac: 'aabbccddeeff', leds: { count: 10, rgbw: false, wv: false, seglc: [0] }, fxcount: 2, palcount: 1 };
  const effects = ['Solid', 'Blink'];
  const palettes = ['Default'];
  const presets = { 0: {}, 1: { n: 'Warm' } };
  const clients = new Set();

  function push() {
    const body = JSON.stringify({ state, info });
    for (const client of clients) {
      if (client.readyState === 1) client.send(body);
    }
  }

  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (request.method === 'GET' && (url.pathname === '/json' || url.pathname === '/json/si')) {
      send(response, 200, { state, info });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/json/info') {
      send(response, 200, info);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/json/state') {
      send(response, 200, state);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/json/eff') {
      send(response, 200, effects);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/json/pal') {
      send(response, 200, palettes);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/presets.json') {
      send(response, 200, presets);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/json/state') {
      readBody(request).then((text) => {
        let body = {};
        try {
          body = JSON.parse(text || '{}');
        } catch {
          send(response, 400, { error: 'not json' });
          return;
        }
        const verbose = body.v === true;
        delete body.v;
        if (typeof body.on === 'boolean') state.on = body.on;
        if (typeof body.bri === 'number') state.bri = body.bri;
        if (Array.isArray(body.seg)) {
          for (const patch of body.seg) {
            const segment = state.seg.find((item) => item.id === patch.id) || state.seg[0];
            Object.assign(segment, patch);
          }
        }
        push();
        send(response, 200, verbose ? state : { success: true });
      });
      return;
    }
    send(response, 404, { error: 'not found' });
  });
  const sockets = new WebSocketServer({ server, path: '/ws' });
  sockets.on('connection', (client) => {
    clients.add(client);
    client.send(JSON.stringify({ state, info }));
    client.on('close', () => clients.delete(client));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    state,
    close: () =>
      new Promise((resolve) => {
        for (const client of clients) client.close();
        server.close(resolve);
      }),
  };
}

function send(response, status, body) {
  const json = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
  response.end(json);
}

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
