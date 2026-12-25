// /v1/authorize of the development link (STANDARD.md 4.4): an account login
// in the system browser. The browser opens the vendor's page; when the mini
// program gives a loopback redirect, this computer waits on that port for the
// browser to come back and hands the full address to the mini program. It
// follows the app's link_authorize.dart; where the two differ, the app is
// right.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

import { LinkError } from './dev-link-store.mjs';

export const MAX_URL_LENGTH = 4096;
export const DEFAULT_TIMEOUT_MS = 5 * 60_000;
export const MAX_TIMEOUT_MS = 15 * 60_000;
export const MAX_POLL_WAIT_MS = 20_000;
/** Authorizations kept until their result is read, finished ones included. */
const KEEP = 4;

const DONE_PAGE =
  '<!doctype html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>OpenIoTHub</title></head>' +
  '<body style="font-family: sans-serif; text-align: center; padding-top: 20vh">' +
  '<p>授权完成，可以回到应用。</p>' +
  '<p>Authorization finished. You can return to the app.</p>' +
  '</body></html>';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/**
 * Checks the body of POST /v1/authorize. Returns { url, redirect, timeoutMs };
 * throws a LinkError of 400 otherwise.
 */
export function parseAuthorize(body) {
  if (!isObject(body)) throw new LinkError(400, 'body must be a JSON object');
  const url = typeof body.url === 'string' && body.url.length <= MAX_URL_LENGTH ? parseUrl(body.url) : null;
  if (!url || url.protocol !== 'https:' || url.hostname === '' || body.url.includes('#')) {
    throw new LinkError(
      400,
      `"url" must be an https address of at most ${MAX_URL_LENGTH} characters without a fragment`,
    );
  }
  let redirect = null;
  if (body.redirect !== undefined && body.redirect !== null) {
    const text = body.redirect;
    redirect = typeof text === 'string' && text.length <= MAX_URL_LENGTH ? parseUrl(text) : null;
    const port = redirect ? Number(redirect.port) : 0;
    if (
      !redirect ||
      redirect.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost'].includes(redirect.hostname) ||
      redirect.port === '' ||
      port < 1024 ||
      port > 65535 ||
      text.includes('?') ||
      text.includes('#')
    ) {
      throw new LinkError(
        400,
        '"redirect" must be http://127.0.0.1:<port>/<path> or http://localhost:<port>/<path> ' +
          'with a port from 1024 to 65535',
      );
    }
  }
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (body.timeout !== undefined && body.timeout !== null) {
    if (!Number.isInteger(body.timeout) || body.timeout < 1 || body.timeout > MAX_TIMEOUT_MS) {
      throw new LinkError(400, `"timeout" must be from 1 to ${MAX_TIMEOUT_MS} ms`);
    }
    timeoutMs = body.timeout;
  }
  return { url, redirect, timeoutMs };
}

/**
 * Opens `url` in this computer's browser. Resolves to true when the command
 * started; the address is also printed, for a machine without a browser.
 */
export function openSystemBrowser(url) {
  const text = String(url);
  console.error(`link: open this address to sign in: ${text}`);
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [text]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', text]]
        : ['xdg-open', [text]];
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true });
      child.once('error', () => resolve(true));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(true);
    }
  });
}

class Authorization {
  constructor(id, redirect) {
    this.id = id;
    this.redirect = redirect;
    this.servers = [];
    this.listened = false;
    this.timer = null;
    this.result = undefined;
    this.waiters = [];
  }

  get finished() {
    return this.result !== undefined;
  }

  /** The redirect URL, or null when it expired, was replaced or cancelled. */
  finish(url) {
    if (this.finished) return;
    this.result = url;
    clearTimeout(this.timer);
    for (const server of this.servers) {
      server.closeAllConnections?.();
      server.close();
    }
    this.servers = [];
    for (const wake of this.waiters.splice(0)) wake();
  }

  /** Resolves when finished or after `ms`. */
  settle(ms) {
    if (this.finished) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

/** The authorizations of one launch: one waits at a time, a new one expires the old. */
export class DevAuthorizations {
  #open;
  #pollWaitMs;
  #items = new Map();
  #active = null;
  #closed = false;

  constructor(openBrowser, { pollWaitMs = MAX_POLL_WAIT_MS } = {}) {
    this.#open = openBrowser;
    this.#pollWaitMs = pollWaitMs;
  }

  /** POST: listens first (`listening` false when it cannot), then opens the browser. */
  async start({ url, redirect, timeoutMs }) {
    if (this.#closed) throw new LinkError(501, 'the link is closed');
    this.#active?.finish(null);
    const item = new Authorization(randomBytes(16).toString('hex'), redirect);
    this.#active = item;
    if (redirect) await this.#listen(item, redirect);
    this.#checkStarting(item);
    let opened;
    try {
      opened = await this.#open(url);
    } catch {
      opened = false;
    }
    this.#checkStarting(item);
    if (!opened) {
      item.finish(null);
      if (this.#active === item) this.#active = null;
      throw new LinkError(501, 'the app cannot open a browser here');
    }
    if (!item.finished) {
      if (item.servers.length === 0) item.finish(null);
      else item.timer = setTimeout(() => item.finish(null), timeoutMs);
    }
    this.#items.set(item.id, item);
    while (this.#items.size > KEEP) {
      const [oldest] = this.#items.keys();
      this.#items.get(oldest).finish(null);
      this.#items.delete(oldest);
    }
    return { id: item.id, listening: item.listened };
  }

  #checkStarting(item) {
    if (this.#closed) {
      item.finish(null);
      throw new LinkError(501, 'the link is closed');
    }
    if (this.#active !== item) {
      item.finish(null);
      throw new LinkError(409, 'a newer authorization replaced this one');
    }
  }

  /** GET: waits up to the poll time; null when there is no such authorization (404). */
  async poll(id) {
    const item = this.#items.get(id);
    if (!item) return null;
    await item.settle(this.#pollWaitMs);
    if (!item.finished) return { state: 'waiting' };
    if (!this.#items.delete(id)) return null;
    if (this.#active === item) this.#active = null;
    return item.result === null ? { state: 'expired' } : { state: 'done', url: item.result };
  }

  /** DELETE; false when there is no such authorization. */
  cancel(id) {
    const item = this.#items.get(id);
    if (!item) return false;
    this.#items.delete(id);
    if (this.#active === item) this.#active = null;
    item.finish(null);
    return true;
  }

  close() {
    this.#closed = true;
    for (const item of this.#items.values()) item.finish(null);
    this.#items.clear();
    this.#active = null;
  }

  async #listen(item, redirect) {
    // a browser may resolve localhost to ::1 first: listen on both loopbacks
    const hosts = redirect.hostname === 'localhost' ? ['127.0.0.1', '::1'] : ['127.0.0.1'];
    for (const host of hosts) {
      const server = createServer((request, response) => this.#answer(item, redirect, request, response));
      const listening = await new Promise((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(Number(redirect.port), host, () => resolve(true));
      });
      if (listening) {
        if (item.finished || this.#closed) {
          server.closeAllConnections?.();
          server.close();
          return;
        }
        item.servers.push(server);
        item.listened = true;
      }
    }
  }

  #answer(item, redirect, request, response) {
    const path = redirect.pathname || '/';
    const target = new URL(request.url, 'http://127.0.0.1');
    if (request.method !== 'GET' || target.pathname !== path) {
      response.writeHead(404).end();
      return;
    }
    const query = target.search;
    const url = `${redirect.protocol}//${redirect.host}${path}${query === '?' ? '' : query}`;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(DONE_PAGE, () => item.finish(url));
  }
}
