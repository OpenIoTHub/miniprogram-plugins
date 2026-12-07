// A stand-in for the app while developing: serves a mini program the way the
// app's host does (same paths, same context, same permissions), so that it can
// be built and debugged in a desktop browser against a real device.

import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect, isIP } from 'node:net';
import { dirname } from 'node:path';

import httpProxy from 'http-proxy';
import sirv from 'sirv';
import { Cookie } from 'tough-cookie';
import { WebSocketServer } from 'ws';

import { isPackagePath } from './plugins.mjs';
import { API_LEVEL, localize, manifestSchema } from './standard.mjs';

/** The session token of the development host; the app uses a random one per session. */
const TOKEN = 'dev';
const ROOT = `/${TOKEN}/`;

const SHELL = new URL('../dev/shell.html', import.meta.url);
const SDK = new URL('../../sdk/sdk.js', import.meta.url);
const CONTEXT_PLACEHOLDER = '/*__OIH_CONTEXT__*/null';

/** Close codes of the TCP and UDP bridges. */
export const CLOSE_CONNECT_FAILED = 4500;
export const CLOSE_CONNECTION_ERROR = 4501;

const STORAGE_MAX_BYTES = 1 << 20;
const API_MAX_BYTES = 2 << 20;
const BRIDGE_HIGH_WATER = 1 << 20;

/** Colours close to the app's light and dark themes. */
const THEMES = {
  light: {
    dark: false,
    primary: '#00639b',
    onPrimary: '#ffffff',
    primaryContainer: '#cee5ff',
    onPrimaryContainer: '#001d33',
    secondaryContainer: '#d5e4f7',
    onSecondaryContainer: '#0e1d2a',
    background: '#fcfcff',
    surface: '#f6f9fe',
    surfaceVariant: '#dee3eb',
    onSurface: '#1a1c1e',
    onSurfaceVariant: '#42474e',
    outline: '#c2c7cf',
    error: '#ba1a1a',
    onError: '#ffffff',
  },
  dark: {
    dark: true,
    primary: '#96ccff',
    onPrimary: '#003353',
    primaryContainer: '#004a76',
    onPrimaryContainer: '#cee5ff',
    secondaryContainer: '#3a4857',
    onSecondaryContainer: '#d5e4f7',
    background: '#1a1c1e',
    surface: '#1e2022',
    surfaceVariant: '#42474e',
    onSurface: '#e2e2e5',
    onSurfaceVariant: '#c2c7cf',
    outline: '#42474e',
    error: '#ffb4ab',
    onError: '#690005',
  },
};

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const targetPattern = /^(http|https|ws|wss|tcp|udp)(?:@(\d{1,5}))?$/;

/**
 * The development host for one mini program and one endpoint.
 *
 * `endpoint` has the members of `oih.endpoint`; `host` and `port` are the
 * address of the device to develop against.
 */
export class DevHost {
  constructor({
    directory,
    manifest,
    endpoint,
    match = 'manual',
    locale = 'en',
    dark = false,
    storageFile,
    appVersion = '0.0.0',
  }) {
    this.directory = directory;
    this.manifest = manifest;
    this.endpoint = endpoint;
    this.match = match;
    this.locale = locale;
    this.dark = dark;
    this.storageFile = storageFile;
    this.appVersion = appVersion;

    this.files = sirv(directory, { dev: true, setHeaders: (response) => this.#secure(response) });
    this.proxy = httpProxy.createProxyServer({ secure: false, changeOrigin: true });
    this.proxy.on('proxyRes', (upstream, request) => this.#rewriteResponse(upstream, request));
    this.proxy.on('error', (error, request, response) => {
      // The device did not answer, or went away in the middle of a response.
      if (response.writeHead && !response.headersSent) {
        this.#apiError(response, new ApiError('unreachable', `the device did not answer: ${error.message}`, 502));
      } else {
        response.destroy();
      }
    });
    this.bridges = new WebSocketServer({
      noServer: true,
      handleProtocols: (protocols) => (protocols.has('binary') ? 'binary' : [...protocols][0]),
    });
    this.server = createServer((request, response) => {
      this.#handle(request, response).catch((error) => {
        if (response.headersSent) {
          response.destroy();
          return;
        }
        this.#apiError(response, this.#known(error));
      });
    });
    this.server.on('upgrade', (request, socket, head) => {
      this.#upgrade(request, socket, head).catch((error) => {
        const { status, code } = this.#known(error);
        socket.end(`HTTP/1.1 ${status} ${code}\r\nconnection: close\r\n\r\n`);
      });
    });
    this.shells = new Set();
    this.questions = new Map();
    this.nextQuestion = 1;
    this.storageWrites = Promise.resolve();
  }

  /** Starts listening on the loopback address; resolves when ready. */
  listen(port = 5173) {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  get port() {
    return this.server.address().port;
  }

  /** The page to open in a browser: the mini program inside a frame that stands in for the app. */
  get shellUrl() {
    return `http://127.0.0.1:${this.port}/`;
  }

  /** `oih.context.baseUrl`. */
  get baseUrl() {
    return `http://127.0.0.1:${this.port}${ROOT}`;
  }

  get entry() {
    return this.manifest.entry ?? manifestSchema.properties.entry.default;
  }

  async close() {
    for (const shell of this.shells) shell.end();
    for (const client of this.bridges.clients) client.terminate();
    this.proxy.close();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
    await this.storageWrites;
  }

  // ---------------------------------------------------------------- context

  get permissions() {
    return {
      ports: this.manifest.permissions?.ports ?? false,
      internet: this.manifest.permissions?.internet ?? [],
    };
  }

  context() {
    return {
      apiLevel: API_LEVEL,
      baseUrl: this.baseUrl,
      plugin: { id: this.manifest.id, version: this.manifest.version },
      match: this.match,
      endpoint: this.endpoint,
      permissions: this.permissions,
      app: {
        name: 'openiothub-dev',
        version: this.appVersion,
        platform: 'dev',
        locale: this.locale,
      },
      theme: this.dark ? THEMES.dark : THEMES.light,
    };
  }

  /** The policy every response carries; the same as in the app. */
  get contentSecurityPolicy() {
    const { host, port } = this.endpoint;
    const literalV6 = host.includes(':');
    const deviceWeb = literalV6 ? '' : ` http://${host}:${port} https://${host}:${port}`;
    const device = literalV6 ? '' : `${deviceWeb} ws://${host}:${port} wss://${host}:${port}`;
    const internet = this.permissions.internet.map((origin) => ` ${origin}`).join('');
    return [
      "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:",
      `connect-src 'self' ws://127.0.0.1:${this.port}${device}${internet}`,
      `img-src 'self' data: blob:${deviceWeb}${internet}`,
      `media-src 'self' data: blob:${deviceWeb}${internet}`,
      `frame-src 'self'${deviceWeb}`,
      "form-action 'self'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ');
  }

  #secure(response) {
    response.setHeader('content-security-policy', this.contentSecurityPolicy);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('cache-control', 'no-store');
  }

  #json(response, status, body) {
    const bytes = Buffer.from(JSON.stringify(body));
    this.#secure(response);
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': bytes.length,
    });
    response.end(bytes);
  }

  /** An error of the host itself is reported like the app does: as `failed`. */
  #known(error) {
    if (error instanceof ApiError) return error;
    console.error(error);
    return new ApiError('failed', String(error?.message ?? error), 500);
  }

  /**
   * Only the pages of this session may talk to it: the host name is the
   * loopback address (a name that merely resolves to it is refused), and a
   * browser that says where the request comes from must name this server.
   */
  #guard(request) {
    const host = request.headers.host ?? '';
    const hostname = host.replace(/:\d+$/, '');
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
      throw new ApiError('not_found', 'not found', 404);
    }
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) {
      throw new ApiError('permission_denied', 'requests from other origins are not accepted', 403);
    }
  }

  #apiError(response, error) {
    this.#json(response, error.status, {
      ok: false,
      error: { code: error.code, message: error.message },
    });
  }

  // ---------------------------------------------------------------- shell

  /** Tells the shell page (the stand-in for the app's own interface) about something. */
  #publish(event) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const shell of this.shells) shell.write(data);
  }

  /** Asks the shell page a question and waits for the answer. */
  #ask(event) {
    const id = this.nextQuestion++;
    return new Promise((resolve) => {
      this.questions.set(id, resolve);
      this.#publish({ ...event, question: id });
    });
  }

  async #handleShell(request, response, path) {
    if (path === '/' && request.method === 'GET') {
      const page = await readFile(SHELL);
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(page);
    } else if (path === '/__shell/state' && request.method === 'GET') {
      this.#json(response, 200, this.#shellState());
    } else if (path === '/__shell/events' && request.method === 'GET') {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      response.write('\n');
      this.shells.add(response);
      request.on('close', () => this.shells.delete(response));
    } else if (path === '/__shell/answer' && request.method === 'POST') {
      const { question, answer } = await readJsonBody(request);
      const resolve = this.questions.get(question);
      if (!resolve) throw new ApiError('bad_request', 'no such question');
      this.questions.delete(question);
      resolve(answer);
      this.#json(response, 200, { ok: true });
    } else if (path === '/__shell/settings' && request.method === 'POST') {
      const settings = await readJsonBody(request);
      if (typeof settings.dark === 'boolean') this.dark = settings.dark;
      if (typeof settings.locale === 'string' && settings.locale) this.locale = settings.locale;
      this.#json(response, 200, this.#shellState());
    } else {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    }
  }

  #shellState() {
    return {
      entryUrl: `${ROOT}${this.entry}`,
      name: localize(this.manifest.name, this.locale),
      context: this.context(),
      contentSecurityPolicy: this.contentSecurityPolicy,
    };
  }

  // ---------------------------------------------------------------- requests

  async #handle(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    this.#guard(request);
    if (!url.pathname.startsWith(ROOT)) {
      await this.#handleShell(request, response, url.pathname);
      return;
    }
    const rest = url.pathname.slice(ROOT.length);
    if (rest !== '_oih' && !rest.startsWith('_oih/')) {
      const notFound = () => {
        this.#secure(response);
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('not found');
      };
      // Only what a package can contain is served: the app has nothing else either.
      if (rest !== '' && !isPackagePath(rest.replace(/\/$/, ''))) {
        notFound();
        return;
      }
      request.url = `/${rest}${url.search}`;
      this.files(request, response, notFound);
      return;
    }
    const [head, ...tail] = rest.slice('_oih/'.length).split('/');
    if (head === 'sdk.js') {
      const sdk = (await readFile(SDK, 'utf8')).replace(
        CONTEXT_PLACEHOLDER,
        JSON.stringify(this.context()),
      );
      this.#secure(response);
      response.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      response.end(sdk);
    } else if (head === 'context') {
      this.#json(response, 200, this.context());
    } else if (head === 'api') {
      await this.#handleApi(request, response, tail.join('/'));
    } else {
      const target = this.#parseTarget(head);
      if (!target || (target.kind !== 'http' && target.kind !== 'https')) {
        if (target) throw new ApiError('bad_request', 'this path only accepts WebSocket connections');
        this.#secure(response);
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('not found');
        return;
      }
      const address = this.#address(target.port);
      request.oihPrefix = `${ROOT}_oih/${head}`;
      request.oihTarget = `${target.kind}://${authority(address)}`;
      request.url = `/${tail.join('/')}${url.search}`;
      // The device would see the address of this host in them and may refuse the request.
      delete request.headers.origin;
      delete request.headers.referer;
      this.proxy.web(request, response, { target: request.oihTarget });
    }
  }

  #parseTarget(head) {
    const match = targetPattern.exec(head);
    if (!match) return null;
    const port = match[2] === undefined ? null : Number(match[2]);
    if (port !== null && (port < 1 || port > 65535)) throw new ApiError('bad_request', 'invalid port');
    return { kind: match[1], port };
  }

  /** The address of the device's `port`; null is the endpoint itself. */
  #address(port) {
    const { host, port: main } = this.endpoint;
    if (port === null || port === main) return { host, port: main };
    if (!this.permissions.ports) {
      throw new ApiError(
        'permission_denied',
        'reaching other ports of the device needs "permissions": {"ports": true}',
        403,
      );
    }
    return { host, port };
  }

  /** Makes what the device answered fit under the proxy path. */
  #rewriteResponse(upstream, request) {
    const prefix = request.oihPrefix;
    const headers = upstream.headers;
    delete headers['content-security-policy'];
    delete headers['content-security-policy-report-only'];
    delete headers['x-frame-options'];
    headers['content-security-policy'] = this.contentSecurityPolicy;
    headers['x-content-type-options'] = 'nosniff';
    headers['referrer-policy'] = 'no-referrer';
    headers['cache-control'] = 'no-store';

    // Cookies of the device stay under this session's proxy path.
    if (headers['set-cookie']) {
      headers['set-cookie'] = headers['set-cookie'].map((value) => {
        const cookie = Cookie.parse(value);
        cookie.path = `${prefix}${cookie.path?.startsWith('/') ? cookie.path : '/'}`;
        cookie.domain = null;
        cookie.secure = false;
        cookie.sameSite = undefined;
        return cookie.toString();
      });
    }
    // A redirect to the device itself becomes a redirect to the proxy path.
    const location = headers.location;
    if (location) {
      if (location.startsWith('/') && !location.startsWith('//')) {
        headers.location = `${prefix}${location}`;
      } else if (URL.canParse(location)) {
        const to = new URL(location);
        if (to.origin === new URL(request.oihTarget).origin) {
          headers.location = `${prefix}${to.pathname}${to.search}${to.hash}`;
        }
      }
    }
  }

  // ---------------------------------------------------------------- WebSocket

  async #upgrade(request, socket, head) {
    const url = new URL(request.url, 'http://127.0.0.1');
    this.#guard(request);
    const rest = url.pathname.startsWith(`${ROOT}_oih/`)
      ? url.pathname.slice(`${ROOT}_oih/`.length)
      : null;
    const [first, ...tail] = (rest ?? '').split('/');
    const target = rest === null ? null : this.#parseTarget(first);
    if (!target || target.kind === 'http' || target.kind === 'https') {
      throw new ApiError('not_found', 'not found', 404);
    }
    if (target.kind === 'ws' || target.kind === 'wss') {
      const address = this.#address(target.port);
      request.url = `/${tail.join('/')}${url.search}`;
      delete request.headers.origin;
      this.proxy.ws(request, socket, head, {
        target: `${target.kind}://${authority(address)}`,
      });
      return;
    }
    const address = this.#address(target.port);
    if (target.kind === 'tcp') {
      this.bridges.handleUpgrade(request, socket, head, (ws) => this.#bridgeTcp(ws, address));
    } else {
      const resolved = isIP(address.host)
        ? address.host
        : (await lookup(address.host).catch((error) => {
            throw new ApiError('unreachable', `could not resolve ${address.host}: ${error.message}`, 502);
          })).address;
      this.bridges.handleUpgrade(request, socket, head, (ws) =>
        this.#bridgeUdp(ws, { host: resolved, port: address.port }),
      );
    }
  }

  /** WebSocket ⇄ TCP: messages are written to the connection, received bytes come back as messages. */
  #bridgeTcp(ws, address) {
    const tcp = connect({ host: address.host, port: address.port, noDelay: true });
    let connected = false;
    tcp.setTimeout(10000, () => {
      if (!connected) tcp.destroy(new Error('timed out'));
    });
    tcp.on('connect', () => {
      connected = true;
      tcp.setTimeout(0);
    });
    tcp.on('data', (chunk) => {
      ws.send(chunk, { binary: true }, () => {
        if (ws.bufferedAmount < BRIDGE_HIGH_WATER) tcp.resume();
      });
      if (ws.bufferedAmount >= BRIDGE_HIGH_WATER) tcp.pause();
    });
    tcp.on('error', (error) => {
      ws.close(
        connected ? CLOSE_CONNECTION_ERROR : CLOSE_CONNECT_FAILED,
        closeReason(`${connected ? '' : 'connect failed: '}${error.message}`),
      );
    });
    tcp.on('end', () => ws.close(1000, 'closed by the device'));
    ws.on('message', (data) => {
      if (!tcp.write(data)) {
        ws.pause();
        tcp.once('drain', () => ws.resume());
      }
    });
    ws.on('close', () => tcp.destroy());
  }

  /** WebSocket ⇄ UDP: one message is one datagram; only the device's own answers come back. */
  #bridgeUdp(ws, address) {
    const udp = createSocket(isIP(address.host) === 6 ? 'udp6' : 'udp4');
    udp.on('message', (data, from) => {
      if (from.port === address.port && from.address === address.host) {
        ws.send(data, { binary: true });
      }
    });
    udp.on('error', (error) => ws.close(CLOSE_CONNECTION_ERROR, closeReason(error.message)));
    ws.on('message', (data) => udp.send(data, address.port, address.host));
    ws.on('close', () => udp.close());
  }

  // ---------------------------------------------------------------- host methods

  async #handleApi(request, response, method) {
    if (request.method !== 'POST') {
      throw new ApiError('bad_request', 'host methods are called with POST', 405);
    }
    const args = await readJsonBody(request);
    let result;
    let failure;
    try {
      result = await this.call(method, args);
    } catch (error) {
      failure = this.#known(error);
    }
    this.#publish({
      type: 'call',
      method,
      args,
      ...(failure ? { error: { code: failure.code, message: failure.message } } : { result }),
    });
    if (failure) throw failure;
    this.#json(response, 200, { ok: true, result: result ?? null });
  }

  #storagePrefix(args) {
    if (args.scope === undefined || args.scope === 'plugin') return 'p:';
    if (args.scope === 'device') return `d:${this.endpoint.id}:`;
    throw new ApiError('bad_request', '"scope" must be "plugin" or "device"');
  }

  async #loadStorage() {
    if (!this.storage) {
      const text = await readFile(this.storageFile, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return '{}';
        throw error;
      });
      this.storage = JSON.parse(text);
    }
    return this.storage;
  }

  #saveStorage(data) {
    this.storage = data;
    const text = JSON.stringify(data);
    this.storageWrites = this.storageWrites.then(async () => {
      await mkdir(dirname(this.storageFile), { recursive: true });
      await writeFile(`${this.storageFile}.tmp`, text);
      await rename(`${this.storageFile}.tmp`, this.storageFile);
    });
    return this.storageWrites;
  }

  /** Runs a host method: what `POST _oih/api/<method>` does. */
  async call(method, args) {
    switch (method) {
      case 'ui.setTitle':
        this.#publish({ type: 'title', title: string(args, 'title', 80) });
        return null;
      case 'ui.toast':
        this.#publish({
          type: 'toast',
          message: string(args, 'message', 300),
          error: args.error === true,
        });
        return null;
      case 'ui.close':
        this.#publish({ type: 'close' });
        return null;
      case 'ui.copy':
        this.#publish({ type: 'copy', text: string(args, 'text', 100000, true) });
        return null;
      case 'ui.showDeviceInfo':
        this.#publish({ type: 'deviceInfo' });
        return null;
      case 'ui.openExternal': {
        const url = string(args, 'url');
        if (!URL.canParse(url) || !['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(url).protocol)) {
          throw new ApiError('bad_request', '"url" must be an http, https, mailto or tel link');
        }
        // Without a shell page there is nobody to ask, as in the app after the page is gone.
        const opened = this.shells.size > 0 && (await this.#ask({ type: 'openExternal', url })) === true;
        return { opened };
      }

      case 'device.rename': {
        const name = string(args, 'name', 60).trim();
        if (!name) throw new ApiError('bad_request', '"name" must not be blank');
        this.endpoint = { ...this.endpoint, name };
        this.#publish({ type: 'title', title: name });
        return { name };
      }
      case 'device.reach': {
        const port = args.port;
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new ApiError('bad_request', '"port" must be a port number');
        }
        this.#address(port);
        return { port };
      }

      case 'storage.get': {
        const prefix = this.#storagePrefix(args);
        const data = await this.#loadStorage();
        return { value: data[`${prefix}${string(args, 'key', 120)}`] ?? null };
      }
      case 'storage.set': {
        const prefix = this.#storagePrefix(args);
        const key = string(args, 'key', 120);
        if (!Object.hasOwn(args, 'value')) throw new ApiError('bad_request', '"value" is required');
        const next = { ...(await this.#loadStorage()), [`${prefix}${key}`]: args.value };
        if (Buffer.byteLength(JSON.stringify(next)) > STORAGE_MAX_BYTES) {
          throw new ApiError('quota_exceeded', 'the mini program stores more than 1 MiB', 507);
        }
        await this.#saveStorage(next);
        return null;
      }
      case 'storage.remove': {
        const prefix = this.#storagePrefix(args);
        const next = { ...(await this.#loadStorage()) };
        delete next[`${prefix}${string(args, 'key', 120)}`];
        await this.#saveStorage(next);
        return null;
      }
      case 'storage.keys': {
        const prefix = this.#storagePrefix(args);
        const data = await this.#loadStorage();
        return {
          keys: Object.keys(data)
            .filter((key) => key.startsWith(prefix))
            .map((key) => key.slice(prefix.length)),
        };
      }
      case 'storage.clear': {
        const prefix = this.#storagePrefix(args);
        const data = await this.#loadStorage();
        await this.#saveStorage(
          Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith(prefix))),
        );
        return null;
      }
    }
    throw new ApiError('unknown_method', `no such method: ${method}`, 404);
  }
}

function authority({ host, port }) {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

/** A close reason holds at most 123 bytes. */
function closeReason(text) {
  return Buffer.from(text).subarray(0, 120).toString();
}

function string(args, name, max = 2000, allowEmpty = false) {
  const value = args[name];
  if (typeof value !== 'string' || (!allowEmpty && value === '')) {
    throw new ApiError('bad_request', `"${name}" must be a string`);
  }
  if (value.length > max) throw new ApiError('bad_request', `"${name}" is too long`);
  return value;
}

async function readJsonBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > API_MAX_BYTES) throw new ApiError('bad_request', 'request body too large', 413);
    chunks.push(chunk);
  }
  if (length === 0) return {};
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError('bad_request', 'body is not JSON');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError('bad_request', 'body must be a JSON object');
  }
  return body;
}
