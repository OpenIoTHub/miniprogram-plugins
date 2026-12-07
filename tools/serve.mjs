#!/usr/bin/env node
// Serves a built catalog (the output of `npm run build`) on this computer, so
// that the app on a phone or on this machine can be pointed at it:
// Profile → Mini programs → Catalog address.
//
//   npm run serve -- [directory] [--port 8000]
//
// It listens on every interface. This is a tool for development: there is no
// TLS, and whoever is on the same network can read the catalog.

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import sirv from 'sirv';

import { repoRoot } from './lib/standard.mjs';

/** Starts serving `directory`; resolves to the server once it listens. */
export function serve(directory, port, host = '0.0.0.0') {
  const files = sirv(directory, {
    dev: true,
    setHeaders: (response) => response.setHeader('cache-control', 'no-store'),
  });
  const server = createServer((request, response) => {
    files(request, response, () => {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    });
  });
  return new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => done(server));
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { port: { type: 'string', default: '8000' } },
    allowPositionals: true,
  });
  const directory = resolve(positionals[0] ?? join(repoRoot, 'dist'));
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('--port must be a port number');
    process.exit(2);
  }
  if (!existsSync(join(directory, 'index.json'))) {
    console.error(`${directory} has no index.json; run "npm run build" first`);
    process.exit(1);
  }
  await serve(directory, port);
  console.log(`Serving the catalog in ${directory}. Catalog address for the app:`);
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4') console.log(`  http://${address.address}:${port}/`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
