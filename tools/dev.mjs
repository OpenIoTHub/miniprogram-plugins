#!/usr/bin/env node
// Runs a mini program on this computer the way the app runs it: compiled by
// dmcc, opened in the Dimina Desktop runtime at its entry page with the
// launch context the app would give it. Compiles again and reopens the window
// whenever a file changes.
//
//   npm run dev -- <directory> --device <host:port> [options]
//   npm run dev -- <directory> --demo [options]
//   npm run dev -- <directory> --setup local|cloud [options]
//   npm run dev -- <directory> --cloud --link-device <id> [options]
//
//   --device <host:port>   the device to open the mini program for
//   --demo                 start the simulated device of this repository and use it
//   --setup local|cloud    open it without a device, as "Other device" of the app
//                          does (STANDARD.md 4.1, match "setup"); cloud is the
//                          cloud route: the link reaches the internet only
//   --cloud                open the cloud device record of --link-device
//   --name <text>          display name of the endpoint
//   --model <text>         `model` of its TXT record
//   --mdns-type <type>     its mDNS service type, such as _http._tcp
//   --txt <key=value>      a member of its TXT record; may be repeated
//   --protocol tcp|udp     transport protocol of the port (default tcp)
//   --match <way>          mdnsType, txt or manual; by default the way the
//                          declaration would have been matched for this endpoint
//   --port <p>=<host:port> where port p of permissions.ports is reached; may be
//                          repeated (default: port p of the device's host)
//   --locale <tag>         language of the app (default en)
//   --dark                 dark theme
//   --runtime <path>       the Dimina Desktop executable (default: $DIMINA_RUNTIME)
//   --no-runtime           only compile, and print the launch path
//   --no-link              launch without `link`, as an app older than the link
//   --link-store <file>    where /v1/config and /v1/devices keep their values
//                          (default .dev/link/account.json)
//   --link-device <id>     `link.device`: as if opened from that device record
//   --link-log             print every request to the link
//
// The link (STANDARD.md 4.4) runs on 127.0.0.1 and hands the mini program this
// computer's network, as the app does for a device on the phone's network.
// Compiled packages and the runtime's data are kept in .dev/.

import { watch } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { runDmcc } from './lib/compile.mjs';
import { buildContext, launchPath } from './lib/context.mjs';
import { DEMO_CONSOLE_PORT, DemoDevice } from './lib/demo-device.mjs';
import { DevLink, InternetBackend } from './lib/dev-link.mjs';
import { DevAccountStore, isDeviceId } from './lib/dev-link-store.mjs';
import { DiminaDesktop, RUNTIME_VARIABLE } from './lib/dimina-desktop.mjs';
import { readPlugin } from './lib/plugins.mjs';
import { localize, matchOf, repoRoot } from './lib/standard.mjs';

const ADDRESS = /^(.+):(\d{1,5})$/;

function parseAddress(text) {
  const address = ADDRESS.exec(text ?? '');
  const port = address ? Number(address[2]) : 0;
  if (!address || port < 1 || port > 65535) return null;
  return { host: address[1].replace(/^\[(.*)\]$/, '$1'), port };
}

/**
 * Builds `endpoint` of the launch context from the command line. Returns
 * `{ endpoint }`, or `{ problems }` when an option is not acceptable.
 */
export function endpointFromOptions({ device, name, model, mdnsType, txt = [], protocol = 'tcp' }) {
  const problems = [];
  const address = parseAddress(device);
  if (!address) problems.push('--device must be <host>:<port>, for example 192.168.1.20:80');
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
  const { host, port } = address;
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

/**
 * `endpoint` of a launch without a device (match "setup"): no address, origin
 * `lan` for the route "local" and `cloud` for "cloud".
 */
export function setupEndpoint(declaration, route, locale = 'en') {
  return addressless(`setup:${declaration.id}`, localize(declaration.name, locale), route === 'cloud' ? 'cloud' : 'lan');
}

/** `endpoint` of a cloud device record, as the app opens it from the list of devices. */
export function cloudEndpoint(id, name = id) {
  return addressless(id, name, 'cloud');
}

function addressless(id, name, origin) {
  return {
    id,
    name,
    model: null,
    mdnsType: null,
    origin,
    protocol: 'tcp',
    host: '',
    port: 0,
    remoteHost: null,
    remotePort: null,
    txt: {},
  };
}

/**
 * `ports` of the launch context: every port of permissions.ports reached on
 * the device's host, unless `--port <p>=<host:port>` says otherwise. Ports
 * that are not declared cannot be given. Returns `{ ports }` or `{ problems }`.
 */
export function portsFromOptions(declaration, endpoint, options = []) {
  const declared = declaration.permissions?.ports ?? [];
  const ports = Object.fromEntries(
    declared.map((port) => [String(port), { host: endpoint.host, port }]),
  );
  const problems = [];
  for (const option of options) {
    const [devicePort, target] = option.split(/=(.*)/s);
    const address = parseAddress(target);
    if (!/^\d+$/.test(devicePort) || !address) {
      problems.push(`--port ${option}: must be <device port>=<host>:<port>`);
    } else if (!declared.includes(Number(devicePort))) {
      problems.push(`--port ${option}: port ${devicePort} is not in permissions.ports`);
    } else {
      ports[devicePort] = address;
    }
  }
  return problems.length > 0 ? { problems } : { ports };
}

/**
 * Compiles `directory` into `<packagesDir>/<appId>/`, replacing what was there
 * only when the compilation succeeds. Resolves to `{ ok, log }`.
 */
export async function compileInto(directory, packagesDir, appId) {
  await mkdir(packagesDir, { recursive: true });
  const staging = await mkdtemp(join(packagesDir, '.build-'));
  try {
    const result = await runDmcc(directory, staging);
    if (result.ok) {
      await rm(join(packagesDir, appId), { recursive: true, force: true });
      await rename(join(staging, appId), join(packagesDir, appId));
    }
    return result;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Where the link of `npm run dev` keeps config values and device records. */
export const LINK_STORE = join(repoRoot, '.dev', 'link', 'account.json');

/**
 * Starts the link of a dev session for `declaration`: the channels of its
 * permissions.network on this computer's network (or on `backend`), values
 * and device records in `storeFile`. Resolves to the DevLink.
 */
export function startLink(declaration, { storeFile = LINK_STORE, backend, onRequest } = {}) {
  return DevLink.start({
    pluginId: declaration.id,
    network: declaration.permissions?.network ?? [],
    store: new DevAccountStore(storeFile),
    backend,
    onRequest,
  });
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
      setup: { type: 'string' },
      cloud: { type: 'boolean', default: false },
      name: { type: 'string' },
      model: { type: 'string' },
      'mdns-type': { type: 'string' },
      txt: { type: 'string', multiple: true },
      protocol: { type: 'string' },
      match: { type: 'string' },
      port: { type: 'string', multiple: true },
      locale: { type: 'string', default: 'en' },
      dark: { type: 'boolean', default: false },
      runtime: { type: 'string' },
      'no-runtime': { type: 'boolean', default: false },
      'no-link': { type: 'boolean', default: false },
      'link-store': { type: 'string' },
      'link-device': { type: 'string' },
      'link-log': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const ways = [values.device !== undefined, values.demo, values.setup !== undefined, values.cloud];
  if (positionals.length !== 1 || ways.filter(Boolean).length !== 1) {
    console.error('usage: npm run dev -- <directory> --device <host:port> [options]');
    console.error('       npm run dev -- <directory> --demo [options]');
    console.error('       npm run dev -- <directory> --setup local|cloud [options]');
    console.error('       npm run dev -- <directory> --cloud --link-device <id> [options]');
    process.exit(2);
  }
  if (values.match && !['mdnsType', 'txt', 'manual'].includes(values.match)) {
    fail(['--match must be mdnsType, txt or manual'], 2);
  }
  if (values.setup !== undefined && !['local', 'cloud'].includes(values.setup)) {
    fail(['--setup must be local or cloud'], 2);
  }
  if (values['link-device'] !== undefined && !isDeviceId(values['link-device'])) {
    fail(['--link-device must be 1 to 64 letters, digits, "_" or "-"'], 2);
  }
  if (values.cloud && values['link-device'] === undefined) fail(['--cloud needs --link-device <id>'], 2);
  if ((values.setup !== undefined || values.cloud) && values['no-link']) {
    fail(['--setup and --cloud need the link'], 2);
  }
  const cloudRoute = values.setup === 'cloud' || values.cloud;
  const runtimePath = values['no-runtime'] ? null : (values.runtime ?? process.env[RUNTIME_VARIABLE]);
  if (!values['no-runtime'] && !runtimePath) {
    fail([`name the Dimina Desktop executable with --runtime or ${RUNTIME_VARIABLE}, or use --no-runtime`], 2);
  }

  const directory = resolve(positionals[0]);
  const plugin = await readPlugin(directory);
  if (!plugin.declaration || !plugin.entry) fail(plugin.problems, 1);
  for (const problem of plugin.problems) console.warn(`  ! ${problem}`);
  const { declaration, appId, entry } = plugin;

  let demo;
  const portOptions = [...(values.port ?? [])];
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
    options = {
      ...options,
      device: `127.0.0.1:${demo.port}`,
      txt: [...Object.entries(demo.txt()).map(([key, value]) => `${key}=${value}`), ...(values.txt ?? [])],
    };
    if ((declaration.permissions?.ports ?? []).includes(DEMO_CONSOLE_PORT)) {
      portOptions.unshift(`${DEMO_CONSOLE_PORT}=127.0.0.1:${demo.consolePort}`);
    }
    console.log(`Simulated device: HTTP ${demo.port}, TCP and UDP ${demo.consolePort}`);
  }
  let endpoint;
  let ports = {};
  if (values.setup !== undefined) {
    endpoint = setupEndpoint(declaration, values.setup, values.locale);
  } else if (values.cloud) {
    endpoint = cloudEndpoint(values['link-device'], values.name);
  } else {
    const built = endpointFromOptions(options);
    if (built.problems) fail(built.problems, 2);
    endpoint = built.endpoint;
    const mapped = portsFromOptions(declaration, endpoint, portOptions);
    if (mapped.problems) fail(mapped.problems, 2);
    ports = mapped.ports;
  }

  let link = null;
  if (!values['no-link']) {
    link = await startLink(declaration, {
      storeFile: values['link-store'] ? resolve(values['link-store']) : LINK_STORE,
      backend: cloudRoute ? new InternetBackend() : undefined,
      onRequest: values['link-log'] ? (line) => console.error(`link: ${line}`) : undefined,
    });
  }
  const context = buildContext({
    declaration,
    endpoint,
    match: values.setup !== undefined ? 'setup' : (values.match ?? matchOf(declaration, endpoint)),
    ports,
    link: link?.launchContext({ device: values['link-device'] ?? '' }),
    locale: values.locale,
    dark: values.dark,
  });
  const path = launchPath(entry, context);
  const packagesDir = join(repoRoot, '.dev', 'packages');
  const dataDir = join(repoRoot, '.dev', 'data');
  await mkdir(dataDir, { recursive: true });

  let runtime = null;
  const reopen = async () => {
    if (!runtime || runtime.stopped) return;
    for (const window of await runtime.windows()) {
      if (window.appId === appId) await runtime.close(window.id);
    }
    await runtime.open({ appId, path, name: localize(declaration.name, values.locale) });
  };
  const rebuild = async () => {
    const started = Date.now();
    const { ok, log } = await compileInto(directory, packagesDir, appId);
    if (!ok) {
      console.error(`✗ the Dimina compiler failed:\n${log.trim()}`);
      return false;
    }
    console.log(`✓ compiled in ${Date.now() - started} ms`);
    await reopen().catch((error) => console.error(`✗ ${error.message}`));
    return true;
  };

  const opened = values.setup !== undefined
    ? `without a device (setup, ${values.setup})`
    : values.cloud
      ? `the cloud device ${endpoint.id}`
      : `${endpoint.host}:${endpoint.port}`;
  console.log(`${declaration.id} ${declaration.version} (${appId}) for ${opened}`);
  if (link) {
    const channels = link.network.length > 0 ? link.network.join(', ') : 'none declared';
    console.log(`Link: ${link.url} (token ${link.token}, via ${link.via}), channels: ${channels}`);
    console.log(`  config values and device records in ${values['link-store'] ?? LINK_STORE}`);
  }
  if (!(await rebuild()) && !runtimePath) process.exit(1);
  if (runtimePath) {
    runtime = await DiminaDesktop.start({
      runtimePath: resolve(runtimePath),
      packagesDir,
      dataDir,
      onLog: (text) => process.stderr.write(text),
    });
    await reopen();
    console.log('Press r and Enter to reopen the window, q and Enter to quit.');
  } else {
    console.log(`Launch path:\n${path}`);
  }

  let pending = null;
  let running = Promise.resolve();
  const watcher = watch(directory, { recursive: true }, (event, file) => {
    if (file && /(^|[\\/])\./.test(file)) return;
    clearTimeout(pending);
    pending = setTimeout(() => {
      running = running.then(rebuild);
    }, 200);
  });

  const stop = async () => {
    watcher.close();
    await runtime?.dispose();
    await link?.close();
    if (demo) await demo.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  runtime?.exited.then(() => {
    console.log('The Dimina runtime has exited.');
    stop();
  });
  createInterface({ input: process.stdin }).on('line', (line) => {
    const command = line.trim().toLowerCase();
    if (command === 'q') stop();
    else if (command === 'r') reopen().catch((error) => console.error(`✗ ${error.message}`));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
