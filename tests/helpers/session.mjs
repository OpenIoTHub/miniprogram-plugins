// A development host in front of the simulated device, for the tests.

import { once } from 'node:events';
import { request } from 'node:http';
import { join, resolve } from 'node:path';

import { WebSocket } from 'ws';

import { DemoDevice } from '../../tools/lib/demo-device.mjs';
import { DevHost } from '../../tools/lib/host.mjs';
import { readPlugin } from '../../tools/lib/plugins.mjs';
import { repoRoot } from '../../tools/lib/standard.mjs';
import { tempDir } from './temp.mjs';

/**
 * Starts the simulated device and a development host that opens the mini
 * program in `directory` (absolute, or relative to the repository) for it. Both are closed
 * when the test ends.
 */
export async function startSession(t, directory, options = {}) {
  const device = new DemoDevice();
  await device.listen(0);
  const plugin = await readPlugin(resolve(repoRoot, directory));
  const storageFile = options.storageFile ?? join(await tempDir(t), 'storage.json');
  const host = new DevHost({
    directory: plugin.directory,
    manifest: plugin.manifest,
    endpoint: {
      id: 'demo-1',
      name: 'Demo switch',
      model: 'com.example.demo-switch',
      mdnsType: '_iotdevice._tcp',
      origin: 'lan',
      protocol: 'tcp',
      host: '127.0.0.1',
      port: device.port,
      remoteHost: null,
      remotePort: null,
      txt: device.txt(),
    },
    match: 'txt',
    storageFile,
    ...options,
  });
  await host.listen(0);
  t.after(async () => {
    await host.close();
    await device.close();
  });
  return { device, host, base: host.baseUrl, storageFile };
}

/** Calls a host method the way the SDK does. Returns `{ status, body }`. */
export async function callHost(base, method, args = {}) {
  const response = await fetch(`${base}_oih/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return { status: response.status, body: await response.json() };
}

/**
 * A request with the path and headers exactly as given (fetch would tidy the
 * path and refuses to set some headers). Returns `{ status, headers, text }`.
 */
export function rawRequest(base, path, { method = 'GET', headers = {} } = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const outgoing = request({ hostname, port, path, method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

/** Opens a WebSocket below the session and waits until it is open. */
export async function openSocket(base, path, protocols, options) {
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}${path}`, protocols, options);
  await once(socket, 'open');
  return socket;
}

/** The next message of a WebSocket as a Buffer. */
export async function nextMessage(socket) {
  const [data] = await once(socket, 'message');
  return Buffer.from(data);
}

/** Waits for a WebSocket to close; returns `{ code, reason }`. */
export async function closed(socket) {
  const [code, reason] = await once(socket, 'close');
  return { code, reason: reason.toString('utf8') };
}
