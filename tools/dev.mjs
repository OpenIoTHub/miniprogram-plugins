#!/usr/bin/env node
// Runs a mini program in a desktop browser the way the app runs it: same
// paths, same launch context, same permissions and the same host methods.
//
//   npm run dev -- <directory> --device <host:port> [options]
//   npm run dev -- <directory> --demo [options]
//
//   --device <host:port>   the device to open the mini program for
//   --demo                 start the simulated device of this repository and use it
//   --name <text>          display name of the endpoint
//   --model <text>         `model` of its TXT record
//   --mdns-type <type>     its mDNS service type, such as _http._tcp
//   --txt <key=value>      a member of its TXT record; may be repeated
//   --protocol tcp|udp     transport protocol of the port (default tcp)
//   --match <way>          mdnsType, txt or manual; by default the way the
//                          manifest would have been matched for this endpoint
//   --locale <tag>         language of the app (default en)
//   --dark                 dark theme
//   --listen <port>        port of the development server (default 5173)
//
// The storage of the mini program is kept in .dev/storage/<id>.json.

import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { DemoDevice } from './lib/demo-device.mjs';
import { DevHost } from './lib/host.mjs';
import { readPlugin } from './lib/plugins.mjs';
import { repoRoot, txtRuleMatches, txtRules } from './lib/standard.mjs';

/** The way of the standard by which `manifest` is matched for an endpoint. */
export function matchOf(manifest, { txt, mdnsType }) {
  if (txtRules(manifest).some((rule) => txtRuleMatches(rule, txt))) return 'txt';
  if (mdnsType !== null && (manifest.match?.mdnsTypes ?? []).includes(mdnsType)) return 'mdnsType';
  return 'manual';
}

/**
 * Builds `oih.endpoint` from the command line. Returns `{ endpoint }`, or
 * `{ problems }` when an option is not acceptable.
 */
export function endpointFromOptions({ device, name, model, mdnsType, txt = [], protocol = 'tcp' }) {
  const problems = [];
  const address = /^(.+):(\d{1,5})$/.exec(device ?? '');
  const port = address ? Number(address[2]) : 0;
  if (!address || port < 1 || port > 65535) {
    problems.push('--device must be <host>:<port>, for example 192.168.1.20:80');
  }
  if (protocol !== 'tcp' && protocol !== 'udp') problems.push('--protocol must be tcp or udp');
  const record = {};
  for (const item of txt) {
    const equals = item.indexOf('=');
    if (equals < 1) {
      problems.push(`--txt ${item}: must be <key>=<value>`);
      continue;
    }
    record[item.slice(0, equals)] = item.slice(equals + 1);
  }
  if (problems.length > 0) return { problems };
  const host = address[1].replace(/^\[(.*)\]$/, '$1');
  if (model !== undefined) record.model = model;
  if (name !== undefined) record.name = name;
  return {
    endpoint: {
      id: record.id ?? record.mac ?? `${host}:${port}@local`,
      name: record.name ?? `${host}:${port}`,
      model: record.model ?? null,
      mdnsType: mdnsType ?? null,
      origin: 'lan',
      protocol,
      host,
      port,
      remoteHost: null,
      remotePort: null,
      txt: record,
    },
  };
}

function fail(problems, code) {
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  process.exit(code);
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      device: { type: 'string' },
      demo: { type: 'boolean', default: false },
      name: { type: 'string' },
      model: { type: 'string' },
      'mdns-type': { type: 'string' },
      txt: { type: 'string', multiple: true },
      protocol: { type: 'string' },
      match: { type: 'string' },
      locale: { type: 'string', default: 'en' },
      dark: { type: 'boolean', default: false },
      listen: { type: 'string', default: '5173' },
    },
    allowPositionals: true,
  });
  if (positionals.length !== 1 || (!values.device && !values.demo)) {
    console.error('usage: npm run dev -- <directory> --device <host:port> [options]');
    console.error('       npm run dev -- <directory> --demo [options]');
    process.exit(2);
  }
  if (values.match && !['mdnsType', 'txt', 'manual'].includes(values.match)) {
    fail(['--match must be mdnsType, txt or manual'], 2);
  }
  const listen = Number(values.listen);
  if (!Number.isInteger(listen) || listen < 0 || listen > 65535) {
    fail(['--listen must be a port number'], 2);
  }

  const directory = resolve(positionals[0]);
  const plugin = await readPlugin(directory);
  if (!plugin.manifest) fail(plugin.problems, 1);
  for (const problem of plugin.problems) console.warn(`  ! ${problem}`);

  let demo;
  let options = {
    device: values.device,
    name: values.name,
    model: values.model,
    mdnsType: values['mdns-type'],
    txt: values.txt,
    protocol: values.protocol,
  };
  if (values.demo) {
    demo = new DemoDevice();
    await demo.listen(0);
    const txt = demo.txt();
    options = {
      ...options,
      device: `127.0.0.1:${demo.port}`,
      txt: [...Object.entries(txt).map(([key, value]) => `${key}=${value}`), ...(values.txt ?? [])],
    };
    console.log(`Simulated device: HTTP ${demo.port}, TCP and UDP ${demo.consolePort}`);
  }
  const { endpoint, problems } = endpointFromOptions(options);
  if (problems) fail(problems, 2);

  const host = new DevHost({
    directory,
    manifest: plugin.manifest,
    endpoint,
    match: values.match ?? matchOf(plugin.manifest, endpoint),
    locale: values.locale,
    dark: values.dark,
    storageFile: join(repoRoot, '.dev', 'storage', `${plugin.manifest.id}.json`),
  });
  await host.listen(listen);
  console.log(`${plugin.manifest.id} ${plugin.manifest.version} for ${endpoint.host}:${endpoint.port}`);
  console.log(`Open ${host.shellUrl}`);

  const stop = async () => {
    await host.close();
    if (demo) await demo.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
