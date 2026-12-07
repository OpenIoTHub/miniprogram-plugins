// A simulated device to develop and test mini programs against: a switch with
// an HTTP API, a WebSocket that pushes its state, a TCP console and a UDP
// responder. The example mini programs and the tests of this repository use it.
//
//   HTTP       <port>      GET  /                 the device's own web page
//                          GET  /api/status       { name, model, on, brightness, uptime }
//                          POST /api/switch       { "on": true }            → status
//                          POST /api/brightness   { "value": 0..100 }       → status
//                          POST /api/session      sets the cookie "sid"
//                          GET  /api/session      { "sid": "<cookie it received>" }
//                          GET  /old-status       302 → /api/status
//   WebSocket  <port>      /events                the status, on connect and on every change
//   TCP        <port + 1>  lines: status | on | off | toggle | echo <text> | quit
//   UDP        <port + 1>  datagram "status" → the status as JSON; anything else comes back unchanged

import { createSocket } from 'node:dgram';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';

import { WebSocketServer } from 'ws';

export const DEMO_MODEL = 'com.example.demo-switch';
export const DEMO_MDNS_TYPE = '_oih-demo._tcp';
/** The port of the HTTP API when the device runs on its usual ports. */
export const DEMO_HTTP_PORT = 8266;
/** The port of the TCP console and the UDP responder on the usual ports. */
export const DEMO_CONSOLE_PORT = DEMO_HTTP_PORT + 1;

const PAGE = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Demo switch</title>
<body style="font-family: system-ui, sans-serif; margin: 2rem">
<h1>Demo switch</h1>
<p>This is the device's own page. Its API is at <a href="/api/status">/api/status</a>.</p>
</body>
`;

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function bind(socket, port, host) {
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(port, host, () => {
      socket.off('error', reject);
      resolve();
    });
  });
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 4096) return null;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body !== null && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

export class DemoDevice {
  constructor({ name = 'Demo switch' } = {}) {
    this.name = name;
    this.on = false;
    this.brightness = 60;
    this.startedAt = Date.now();
    this.nextSession = 1;

    this.http = createHttpServer((request, response) => {
      this.#handle(request, response).catch((error) => {
        response.destroy(error);
      });
    });
    this.events = new WebSocketServer({ server: this.http, path: '/events' });
    this.events.on('connection', (socket) => socket.send(JSON.stringify(this.status())));
    this.console = createTcpServer((socket) => this.#serveConsole(socket));
    this.consoleSockets = new Set();
    this.datagrams = createSocket('udp4');
    this.datagrams.on('message', (data, from) => {
      const text = data.toString('utf8').trim();
      const answer = text === 'status' ? Buffer.from(JSON.stringify(this.status())) : data;
      this.datagrams.send(answer, from.port, from.address);
    });
  }

  /**
   * Starts the device on `port` (HTTP and WebSocket) and `port + 1` (TCP and
   * UDP). With port 0 the system picks the ports; read them from [port] and
   * [consolePort].
   */
  async listen(port = DEMO_HTTP_PORT, host = '127.0.0.1') {
    await listen(this.http, port, host);
    if (port !== 0) {
      await listen(this.console, port + 1, host);
      await bind(this.datagrams, port + 1, host);
      return;
    }
    // Any free port number that is free for TCP and for UDP.
    await listen(this.console, 0, host);
    await bind(this.datagrams, this.console.address().port, host);
  }

  get port() {
    return this.http.address().port;
  }

  /** The port of the TCP console and of the UDP responder. */
  get consolePort() {
    return this.console.address().port;
  }

  async close() {
    for (const socket of this.events.clients) socket.terminate();
    for (const socket of this.consoleSockets) socket.destroy();
    this.http.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => this.http.close(resolve)),
      new Promise((resolve) => this.console.close(resolve)),
      new Promise((resolve) => this.datagrams.close(resolve)),
    ]);
  }

  status() {
    return {
      name: this.name,
      model: DEMO_MODEL,
      on: this.on,
      brightness: this.brightness,
      uptime: Math.floor((Date.now() - this.startedAt) / 1000),
    };
  }

  /** The TXT record the device advertises. */
  txt() {
    return { name: this.name, model: DEMO_MODEL, id: `demo-switch-${this.port}` };
  }

  #changed() {
    const message = JSON.stringify(this.status());
    for (const socket of this.events.clients) socket.send(message);
  }

  setOn(on) {
    if (this.on === on) return;
    this.on = on;
    this.#changed();
  }

  setBrightness(value) {
    if (this.brightness === value) return;
    this.brightness = value;
    this.#changed();
  }

  #json(response, status, body) {
    const bytes = Buffer.from(JSON.stringify(body));
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': bytes.length,
    });
    response.end(bytes);
  }

  async #handle(request, response) {
    const { pathname } = new URL(request.url, 'http://device');
    const route = `${request.method} ${pathname}`;
    switch (route) {
      case 'GET /':
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(PAGE);
        return;
      case 'GET /api/status':
        this.#json(response, 200, this.status());
        return;
      case 'GET /old-status':
        response.writeHead(302, { location: '/api/status' });
        response.end();
        return;
      case 'POST /api/switch': {
        const body = await readJson(request);
        if (typeof body?.on !== 'boolean') {
          this.#json(response, 400, { error: '"on" must be true or false' });
          return;
        }
        this.setOn(body.on);
        this.#json(response, 200, this.status());
        return;
      }
      case 'POST /api/brightness': {
        const body = await readJson(request);
        if (!Number.isInteger(body?.value) || body.value < 0 || body.value > 100) {
          this.#json(response, 400, { error: '"value" must be an integer from 0 to 100' });
          return;
        }
        this.setBrightness(body.value);
        this.#json(response, 200, this.status());
        return;
      }
      case 'POST /api/session': {
        const sid = `s${this.nextSession++}`;
        response.setHeader('set-cookie', `sid=${sid}; Path=/api; HttpOnly`);
        this.#json(response, 200, { sid });
        return;
      }
      case 'GET /api/session': {
        const cookie = /(?:^|;\s*)sid=([^;]*)/.exec(request.headers.cookie ?? '');
        this.#json(response, 200, { sid: cookie ? cookie[1] : null });
        return;
      }
    }
    this.#json(response, 404, { error: 'not found' });
  }

  #serveConsole(socket) {
    this.consoleSockets.add(socket);
    socket.on('close', () => this.consoleSockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8');
    let pending = '';
    socket.on('data', (text) => {
      pending += text;
      if (pending.length > 4096) {
        socket.destroy();
        return;
      }
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        if (line === 'quit') {
          socket.end('bye\n');
          return;
        }
        socket.write(`${this.#command(line)}\n`);
      }
    });
  }

  #command(line) {
    if (line === 'status') return JSON.stringify(this.status());
    if (line === 'on' || line === 'off') {
      this.setOn(line === 'on');
      return `ok ${line}`;
    }
    if (line === 'toggle') {
      this.setOn(!this.on);
      return `ok ${this.on ? 'on' : 'off'}`;
    }
    if (line.startsWith('echo ')) return line.slice('echo '.length);
    return 'error unknown command; try: status, on, off, toggle, echo <text>, quit';
  }
}
