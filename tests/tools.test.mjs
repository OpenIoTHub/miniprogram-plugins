// build (the catalog), pack (one Dimina package), new (a new mini program,
// also after a Home Assistant integration) and serve (the catalog over HTTP).

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build, PublishError } from '../tools/build.mjs';
import {
  categoryOf,
  discoveryRules,
  fnmatchToGlob,
  gitRevision,
  networkOf,
  parseRequirement,
} from '../tools/lib/ha-manifest.mjs';
import { packageProblems, readPackage, sourceDigest } from '../tools/lib/package.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { declarationProblems, indexProblems, repoRoot } from '../tools/lib/standard.mjs';
import { unzip } from '../tools/lib/zip.mjs';
import { haDefaultId, scaffold, scaffoldFromHa } from '../tools/new.mjs';
import { pack } from '../tools/pack.mjs';
import { serve } from '../tools/serve.mjs';
import { makePlugin, NOTHING_RESERVED, readJson, tempDir, writeJson } from './helpers/temp.mjs';

const run = promisify(execFile);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function setUp(t) {
  const root = await tempDir(t);
  const source = join(root, 'plugins');
  await makePlugin(source, 'org.test.lamp', (declaration) => { declaration.version = '1.0.0'; });
  await makePlugin(source, 'org.test.fan', (declaration) => { declaration.version = '2.1.0'; });
  return { root, source };
}

async function setVersion(directory, version) {
  const file = join(directory, 'oih.plugin.json');
  await writeJson(file, { ...(await readJson(file)), version });
}

const options = (extra) => ({ reserved: NOTHING_RESERVED, ...extra });

test('build: index.json lists every mini program with its declaration, package, source and icon', async (t) => {
  const { root, source } = await setUp(t);
  const out = join(root, 'dist');
  const index = await build(options({ source, out, now: new Date('2026-03-04T05:06:07Z') }));

  assert.deepEqual(JSON.parse(await readFile(join(out, 'index.json'), 'utf8')), index);
  assert.deepEqual(indexProblems(index), []);
  assert.equal(index.indexVersion, 2);
  assert.equal(index.generatedAt, '2026-03-04T05:06:07.000Z');
  assert.deepEqual(index.plugins.map((entry) => entry.declaration.id), ['org.test.fan', 'org.test.lamp']);
  assert.deepEqual(index.plugins.map((entry) => [entry.appId, entry.versionCode]), [
    ['org_test_fan', 2_001_000],
    ['org_test_lamp', 1_000_000],
  ]);

  for (const entry of index.plugins) {
    const { id, version } = entry.declaration;
    assert.equal(entry.package.path, `packages/${id}-${version}.zip`);
    assert.equal(entry.icon, `icons/${id}-${version}.png`);
    const zip = await readFile(join(out, entry.package.path));
    assert.equal(entry.package.size, zip.length);
    assert.equal(entry.package.sha256, sha256(zip));

    // A Dimina package: config.json, the declaration, the icon, the compiled main package.
    const { files, problems } = await readPackage(zip);
    assert.deepEqual(problems, []);
    assert.deepEqual(JSON.parse(files.get('config.json').toString('utf8')), {
      appId: entry.appId,
      name: 'Template',
      path: 'pages/index/index',
      versionCode: entry.versionCode,
      versionName: version,
    });
    const plugin = await readPlugin(join(source, id));
    assert.ok(files.get('oih.plugin.json').equals(await readFile(plugin.files.get('oih.plugin.json'))));
    assert.ok(files.get('oih.icon.png').equals(await readFile(join(out, entry.icon))));
    assert.ok(files.has('main/logic.js'));
    assert.ok(files.has('main/app-config.json'));
    assert.ok(![...files.keys()].some((path) => path.endsWith('.wxml')), 'sources are compiled');
    assert.equal(entry.source.sha256, await sourceDigest(plugin.files));
  }
});

test('build: the same files give the same packages', async (t) => {
  const { root, source } = await setUp(t);
  const first = await build(options({ source, out: join(root, 'a') }));
  const second = await build(options({ source, out: join(root, 'b') }));
  assert.deepEqual(first.plugins, second.plugins);
});

test('build: nothing is written when a mini program does not conform', async (t) => {
  const { root, source } = await setUp(t);
  await makePlugin(source, 'org.test.broken', (declaration) => { declaration.version = 'one'; });
  await assert.rejects(
    build(options({ source, out: join(root, 'dist') })),
    (error) => error instanceof PublishError && error.problems.some((p) => p.startsWith('org.test.broken: ')),
  );
  await assert.rejects(readdir(join(root, 'dist')), { code: 'ENOENT' });
});

test('build: a mini program the compiler refuses is reported with what it printed', async (t) => {
  const { root, source } = await setUp(t);
  await writeFile(join(source, 'org.test.lamp', 'pages', 'index', 'index.js'), 'Page({ data: { ');
  await assert.rejects(
    build(options({ source, out: join(root, 'dist') })),
    (error) =>
      error instanceof PublishError &&
      error.problems.some((p) => p.startsWith('org.test.lamp: the Dimina compiler failed')),
  );
});

test('build --previous: an unchanged catalog stays byte for byte the same', async (t) => {
  const { root, source } = await setUp(t);
  const first = join(root, 'first');
  const second = join(root, 'second');
  await build(options({ source, out: first, now: new Date('2026-01-01T00:00:00Z') }));
  await build(options({ source, out: second, previous: first, now: new Date('2026-02-02T00:00:00Z') }));
  assert.equal(
    await readFile(join(second, 'index.json'), 'utf8'),
    await readFile(join(first, 'index.json'), 'utf8'),
  );
  assert.deepEqual(await readdir(join(second, 'packages')), await readdir(join(first, 'packages')));
});

test('build --previous: changed files need a higher version', async (t) => {
  const { root, source } = await setUp(t);
  const first = join(root, 'first');
  await build(options({ source, out: first }));
  await writeFile(join(source, 'org.test.lamp', 'app.wxss'), '/* changed */\n');

  await assert.rejects(
    build(options({ source, out: join(root, 'second'), previous: first })),
    (error) =>
      error instanceof PublishError &&
      error.problems.includes('org.test.lamp: the files changed but the version is still 1.0.0; raise it'),
  );
});

test('build --previous: a new version is published and the old package stays', async (t) => {
  const { root, source } = await setUp(t);
  const first = join(root, 'first');
  const second = join(root, 'second');
  await build(options({ source, out: first, now: new Date('2026-01-01T00:00:00Z') }));

  await writeFile(join(source, 'org.test.lamp', 'app.wxss'), '/* changed */\n');
  await setVersion(join(source, 'org.test.lamp'), '1.1.0');
  const index = await build(
    options({ source, out: second, previous: first, now: new Date('2026-02-02T00:00:00Z') }),
  );

  assert.equal(index.generatedAt, '2026-02-02T00:00:00.000Z');
  const lamp = index.plugins.find((entry) => entry.declaration.id === 'org.test.lamp');
  assert.equal(lamp.package.path, 'packages/org.test.lamp-1.1.0.zip');
  assert.equal(lamp.versionCode, 1_001_000);
  assert.deepEqual(await readdir(join(second, 'packages')), [
    'org.test.fan-2.1.0.zip',
    'org.test.lamp-1.0.0.zip',
    'org.test.lamp-1.1.0.zip',
  ]);
  // The unchanged mini program keeps the package that was published.
  assert.ok(
    (await readFile(join(second, 'packages', 'org.test.fan-2.1.0.zip'))).equals(
      await readFile(join(first, 'packages', 'org.test.fan-2.1.0.zip')),
    ),
  );
});

test('build --previous: a version lower than the published one is refused', async (t) => {
  const { root, source } = await setUp(t);
  const first = join(root, 'first');
  await build(options({ source, out: first }));
  await setVersion(join(source, 'org.test.fan'), '2.0.9');
  await assert.rejects(
    build(options({ source, out: join(root, 'second'), previous: first })),
    (error) =>
      error instanceof PublishError &&
      error.problems.includes('org.test.fan: version 2.0.9 is lower than the published 2.1.0'),
  );
});

test('build --previous: an index from before Dimina is replaced, not continued', async (t) => {
  const { root, source } = await setUp(t);
  const previous = join(root, 'previous');
  await mkdir(join(previous, 'packages'), { recursive: true });
  await writeFile(join(previous, 'packages', 'legacy.zip'), 'not a dimina package');
  await writeJson(join(previous, 'index.json'), {
    indexVersion: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    plugins: [
      {
        manifest: { apiLevel: 1, id: 'org.test.lamp', version: '1.0.0', entry: 'index.html' },
        package: { path: 'packages/legacy.zip', sha256: 'a'.repeat(64), size: 22 },
      },
    ],
  });

  const out = join(root, 'dist');
  const index = await build(
    options({ source, out, previous, now: new Date('2026-03-04T05:06:07Z') }),
  );

  assert.equal(index.indexVersion, 2);
  assert.equal(index.generatedAt, '2026-03-04T05:06:07.000Z');
  assert.deepEqual(indexProblems(index), []);
  const names = await readdir(join(out, 'packages'));
  assert.equal(names.includes('legacy.zip'), false);
  assert.equal(names.includes('org.test.lamp-1.0.0.zip'), true);
});

test('build --previous: a newer index version is refused', async (t) => {
  const { root, source } = await setUp(t);
  const previous = join(root, 'previous');
  await mkdir(previous, { recursive: true });
  await writeJson(join(previous, 'index.json'), {
    indexVersion: 3,
    generatedAt: '2026-01-01T00:00:00.000Z',
    plugins: [],
  });
  await assert.rejects(
    build(options({ source, out: join(root, 'dist'), previous })),
    /is not a catalog index/,
  );
});

test('build: --previous and --out cannot be the same directory', async (t) => {
  const { root, source } = await setUp(t);
  const out = join(root, 'dist');
  await build(options({ source, out }));
  await assert.rejects(build(options({ source, out, previous: out })), /must be different directories/);
});

test('build: the command line builds the catalog of this repository', async (t) => {
  const out = join(await tempDir(t), 'dist');
  const { stdout } = await run(process.execPath, [join(repoRoot, 'tools/build.mjs'), '--out', out]);
  assert.match(stdout, /cloud\.iothub\.tools\.endpoint-inspector \d+\.\d+\.\d+ {2}\d+ bytes/);
  const index = JSON.parse(await readFile(join(out, 'index.json'), 'utf8'));
  assert.deepEqual(indexProblems(index), []);
  // Examples are not published.
  assert.ok(index.plugins.every((entry) => !entry.declaration.id.startsWith('com.example.')));
});

test('serve: the built catalog can be fetched over HTTP', async (t) => {
  const { root, source } = await setUp(t);
  const out = join(root, 'dist');
  const index = await build(options({ source, out }));
  const server = await serve(out, 0, '127.0.0.1');
  t.after(() => new Promise((done) => server.close(done)));
  const base = `http://127.0.0.1:${server.address().port}/`;

  const fetched = await fetch(`${base}index.json`);
  assert.equal(fetched.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await fetched.json(), index);
  const entry = index.plugins[0];
  const zip = Buffer.from(await (await fetch(`${base}${entry.package.path}`)).arrayBuffer());
  assert.equal(sha256(zip), entry.package.sha256);
  assert.equal((await fetch(`${base}${entry.icon}`)).headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${base}packages/missing.zip`)).status, 404);
});

test('pack: a conforming directory becomes a Dimina package', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.packed');
  const { declaration, zip, config, problems } = await pack(directory);
  assert.equal(problems, undefined);
  assert.equal(declaration.id, 'org.test.packed');
  assert.equal(config.appId, 'org_test_packed');
  const files = await unzip(zip);
  assert.deepEqual([...files.keys()].slice(0, 3), ['config.json', 'oih.plugin.json', 'oih.icon.png']);
  assert.ok([...files.keys()].slice(3).every((path) => path.startsWith('main/')));
});

test('pack: problems are reported instead of a package', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.unpackable', (declaration) => {
    declaration.match = { mdnsTypes: ['_http._tcp'] };
  });
  await writeJson(join(directory, 'project.config.json'), { appid: 'other' });
  const { zip, problems } = await pack(directory);
  assert.equal(zip, undefined);
  assert.deepEqual(problems, [
    'project.config.json: "appid" must be "org_test_unpackable" (the id with "_" for "."), not "other"',
    'mDNS type "_http._tcp" already belongs to a plugin built into the app',
  ]);
});

test('pack: the command line writes the zip', async (t) => {
  const out = join(await tempDir(t), 'switch.zip');
  const { stdout } = await run(process.execPath, [
    join(repoRoot, 'tools/pack.mjs'),
    join(repoRoot, 'examples/com.example.demo-switch'),
    '--out',
    out,
  ]);
  assert.match(stdout, /switch\.zip {2}com_example_demo-switch \d+\.\d+\.\d+ {2}\d+ bytes/);
  assert.deepEqual((await readPackage(await readFile(out))).problems, []);
});

test('package rules: paths, limits, config.json and the main package', () => {
  const config = Buffer.from(JSON.stringify({ appId: 'a_b', versionCode: 1 }));
  const fine = new Map([
    ['config.json', config],
    ['main/app-config.json', Buffer.from('{}')],
    ['main/logic.js', Buffer.from('')],
  ]);
  assert.deepEqual(packageProblems(fine, { appId: 'a_b', versionCode: 1 }), []);
  assert.deepEqual(packageProblems(fine, { appId: 'c_d', versionCode: 2 }), [
    'config.json: appId is "a_b", expected "c_d"',
    'config.json: versionCode is 1, expected 2',
  ]);
  assert.deepEqual(packageProblems(new Map([...fine, ['../x', Buffer.from('')]])), [
    '../x: not a valid path in a package',
  ]);
  assert.deepEqual(packageProblems(new Map([['config.json', Buffer.from('[')]])), [
    'main/app-config.json is missing: the compiler did not build the main package',
    'main/logic.js is missing: the compiler did not build the main package',
    'config.json is missing or not a JSON object',
  ]);
});

test('new: creates a conforming mini program from the template', async (t) => {
  const parent = await tempDir(t);
  const { directory, problems } = await scaffold({
    id: 'io.github.someone.devices.lamp',
    name: 'My lamp',
    author: 'Someone',
    parent,
  });
  assert.equal(problems, undefined);
  assert.equal(directory, join(parent, 'io.github.someone.devices.lamp'));
  const plugin = await readPlugin(directory);
  assert.deepEqual(plugin.problems, []);
  assert.equal(plugin.declaration.id, 'io.github.someone.devices.lamp');
  assert.equal(plugin.declaration.version, '0.1.0');
  assert.equal(plugin.declaration.name, 'My lamp');
  assert.deepEqual(plugin.declaration.author, { name: 'Someone' });
  assert.deepEqual(declarationProblems(plugin.declaration, { closed: true }), []);
  assert.equal((await readJson(join(directory, 'project.config.json'))).appid, 'io_github_someone_devices_lamp');
  assert.equal((await readJson(join(directory, 'app.json'))).window.navigationBarTitleText, 'My lamp');

  // It does not overwrite.
  const again = await scaffold({ id: 'io.github.someone.devices.lamp', author: 'Someone', parent });
  assert.match(again.problems[0], /already exists$/);
});

test('new: an id that is not a reverse-domain name is refused with the reason', async (t) => {
  const parent = await tempDir(t);
  const { problems } = await scaffold({ id: 'MyLamp', author: 'Someone', parent });
  assert.match(problems[0], /^\/id: /);
  assert.deepEqual(await readdir(parent), []);
});

// ---------------------------------------------------- new --from-ha

const HA_COMMIT = 'a1b2c3d4'.repeat(5);

/** An integration with every kind of matcher, some of which the standard cannot hold. */
const ACME_LAMP = {
  domain: 'acme_lamp',
  name: 'Acme Lamp',
  bluetooth: [
    { local_name: 'Acme*' },
    { manufacturer_id: 2985, manufacturer_data_start: [6, 255] },
    { connectable: false, service_data_uuid: '0000FD3D-0000-1000-8000-00805F9B34FB' },
  ],
  categories: ['lighting.bulbs_lamps'],
  codeowners: ['@someone'],
  config_flow: true,
  connectivity: ['network', 'bluetooth'],
  dhcp: [{ hostname: 'acme-*' }],
  documentation: 'https://www.home-assistant.io/integrations/acme_lamp',
  homekit: { models: ['AL1'] },
  integration_type: 'device',
  iot_class: 'local_push',
  mqtt: ['acme/discovery/#'],
  requirements: ['acme-lamp==1.2.3', 'helper[fast]>=2', 'git+https://example.com/x.git'],
  ssdp: [
    { manufacturer: 'Acme', deviceType: 'urn:schemas-upnp-org:device:Basic:1', serialNumber: 'AL1-*' },
    { manufacturerURL: 'http://acme.example' },
    { serialNumber: 'AL1-*' },
  ],
  usb: [{ vid: '10C4', pid: 'EA60', description: '*acme*', known_devices: ['Acme stick'] }, { vid: '10BF' }],
  zeroconf: [
    '_acme._tcp.local.',
    { type: '_http._tcp.local.', name: 'acme-[0-9a-f][0-9a-f]*', properties: { Vendor: 'acme', model: 'al*' } },
    { type: '_hap._udp.local.', manufacturer: 'Acme' },
    { type: '_bad.type._tcp.local.' },
    '_acme_gw._tcp.local.',
  ],
};

/** A Home Assistant checkout with a few integrations and a .git whose HEAD is packed. */
async function fakeHomeAssistant(t) {
  const root = join(await tempDir(t), 'core');
  const integration = async (domain, manifest, files = {}) => {
    const directory = join(root, 'homeassistant', 'components', domain);
    await mkdir(directory, { recursive: true });
    await writeJson(join(directory, 'manifest.json'), manifest);
    for (const [name, text] of Object.entries(files)) await writeFile(join(directory, name), text);
  };
  await integration('acme_lamp', ACME_LAMP, {
    '__init__.py': '"""Acme lamps."""\n',
    'discovery.py': 'addresses = await network.async_get_ipv4_broadcast_addresses(hass)\n',
  });
  await integration('acme_brand', {
    domain: 'acme_brand',
    name: 'Acme Brand',
    integration_type: 'virtual',
    supported_by: 'acme_lamp',
  });
  const plain = { codeowners: [], documentation: 'https://www.home-assistant.io/integrations/x', requirements: [] };
  await integration('acme_hub', {
    ...plain,
    domain: 'acme_hub',
    name: 'Acme Hub',
    integration_type: 'hub',
    iot_class: 'local_polling',
    connectivity: ['network'],
  });
  await integration('acme_plug', {
    ...plain,
    domain: 'acme_plug',
    name: 'Acme Plug',
    iot_class: 'local_polling',
    connectivity: ['network'],
    dhcp: [{ hostname: 'plug-*' }],
  });
  await mkdir(join(root, '.git'), { recursive: true });
  await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/dev\n');
  await writeFile(join(root, '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${HA_COMMIT} refs/heads/dev\n`);
  return root;
}

test('new --from-ha: discovery rules, channels and UPSTREAM.md from the manifest', async (t) => {
  const ha = await fakeHomeAssistant(t);
  const parent = await tempDir(t);
  const result = await scaffoldFromHa({ domain: 'acme_lamp', ha, id: 'io.acme.lamp', parent });
  assert.equal(result.problems, undefined);
  assert.equal(result.directory, join(parent, 'io.acme.lamp'));
  assert.equal(result.revision, HA_COMMIT);

  const plugin = await readPlugin(result.directory);
  assert.deepEqual(plugin.problems, []);
  const { declaration } = plugin;
  assert.deepEqual(declarationProblems(declaration, { closed: true }), []);
  assert.equal(declaration.name, 'Acme Lamp');
  assert.deepEqual(declaration.author, { name: 'OpenIoTHub' });
  assert.equal(declaration.category, 'device');
  assert.deepEqual(declaration.requires, { host: ['link'] });
  assert.deepEqual(declaration.permissions, { network: ['tcp', 'datagram', 'ble', 'serial', 'mdns'] });
  assert.deepEqual(declaration.match, {
    zeroconf: [
      { type: '_acme._tcp' },
      { type: '_http._tcp', name: 'acme-*', txt: { vendor: 'acme', model: 'al*' } },
      { type: '_hap._udp', txt: { manufacturer: 'acme' } },
      { type: '_acme_gw._tcp' },
    ],
    ssdp: [
      { manufacturer: 'Acme', deviceType: 'urn:schemas-upnp-org:device:Basic:1' },
      { manufacturerURL: 'http://acme.example' },
    ],
    ble: [
      { localName: 'Acme*', connectable: true },
      { manufacturerId: 2985, manufacturerData: '06ff', connectable: true },
      { serviceDataUuid: '0000fd3d-0000-1000-8000-00805f9b34fb' },
    ],
    serial: [{ vid: '10c4', pid: 'ea60', description: '*acme*' }],
  });

  assert.equal(result.notes.changed.length, 2, result.notes.changed.join('\n'));
  assert.match(result.notes.changed[0], /acme-\[0-9a-f\]\[0-9a-f\]\*` became `acme-\*`/);
  assert.match(result.notes.changed[1], /serialNumber=AL1-\*` left out/);
  assert.equal(result.notes.skipped.length, 3, result.notes.skipped.join('\n'));
  assert.match(result.notes.skipped.join('\n'), /_bad\.type\._tcp\.local\./);
  assert.match(result.notes.skipped.join('\n'), /no member the standard has/);
  assert.match(result.notes.skipped.join('\n'), /needs both vid and pid/);
  assert.equal(result.broadcast.length, 1);
  assert.match(result.broadcast[0], /`discovery\.py`/);

  const upstream = await readFile(join(result.directory, 'UPSTREAM.md'), 'utf8');
  for (const expected of [
    `at \`${HA_COMMIT}\``,
    `/tree/${HA_COMMIT}/homeassistant/components/acme_lamp)`,
    '| `acme-lamp` | `1.2.3` | [PyPI](https://pypi.org/project/acme-lamp/1.2.3/) |',
    '| `helper[fast]` | >=2 | [PyPI](https://pypi.org/project/helper/) |',
    '| `git+https://example.com/x.git` | | not on PyPI |',
    '- hostname=`acme-*`',
    '- `acme/discovery/#`',
    '`AL1`',
    '| `10C4:EA60` | `*acme*` | Acme stick |',
    '### Broadcast probe',
    '`match.broadcast`',
  ]) {
    assert.ok(upstream.includes(expected), `UPSTREAM.md should contain ${expected}\n${upstream}`);
  }
  assert.ok(
    (await readFile(join(result.directory, 'utils', 'link.js'))).equals(await readFile(join(repoRoot, 'sdk', 'link.js'))),
  );
  assert.equal((await readJson(join(result.directory, 'project.config.json'))).appid, 'io_acme_lamp');
  assert.equal((await readJson(join(result.directory, 'app.json'))).window.navigationBarTitleText, 'Acme Lamp');
});

test('new --from-ha: an integration without matchers is opened by hand; DHCP alone hints at a broadcast', async (t) => {
  const ha = await fakeHomeAssistant(t);
  const parent = await tempDir(t);
  const hub = await scaffoldFromHa({ domain: 'acme_hub', ha, parent, author: 'Someone' });
  assert.equal(hub.directory, join(parent, haDefaultId('acme_hub')));
  assert.equal(hub.declaration.id, 'cloud.iothub.ha.acme-hub');
  assert.deepEqual(hub.declaration.author, { name: 'Someone' });
  assert.deepEqual(hub.declaration.match, { openWith: {} });
  assert.deepEqual(hub.declaration.permissions, { network: ['tcp'] });
  assert.deepEqual(hub.broadcast, []);
  const upstream = await readFile(join(hub.directory, 'UPSTREAM.md'), 'utf8');
  assert.match(upstream, /pins no library/);
  assert.doesNotMatch(upstream, /Broadcast probe/);

  const plug = await scaffoldFromHa({ domain: 'acme_plug', ha, parent });
  assert.deepEqual(plug.declaration.permissions, { network: ['tcp', 'datagram'] });
  assert.match(plug.broadcast[0], /DHCP alone/);
});

test('new --from-ha: virtual integrations, unknown domains and existing directories are refused', async (t) => {
  const ha = await fakeHomeAssistant(t);
  const parent = await tempDir(t);
  const virtual = await scaffoldFromHa({ domain: 'acme_brand', ha, parent });
  assert.match(virtual.problems[0], /virtual integration.*--from-ha acme_lamp/);
  assert.match((await scaffoldFromHa({ domain: 'nothing', ha, parent })).problems[0], /no homeassistant\/components\/nothing/);
  assert.match((await scaffoldFromHa({ domain: 'Acme', ha, parent })).problems[0], /not a Home Assistant domain/);
  assert.match((await scaffoldFromHa({ domain: 'acme_hub', ha: undefined, parent })).problems[0], /--ha/);
  assert.match((await scaffoldFromHa({ domain: 'acme_hub', ha, parent, id: 'Bad' })).problems[0], /^\/id: /);
  assert.deepEqual(await readdir(parent), []);

  // The checkout may also be named by its homeassistant/ or components/ directory.
  assert.equal((await scaffoldFromHa({ domain: 'acme_hub', ha: join(ha, 'homeassistant'), parent })).revision, HA_COMMIT);
  const again = await scaffoldFromHa({ domain: 'acme_hub', ha: join(ha, 'homeassistant', 'components'), parent });
  assert.match(again.problems[0], /already exists$/);
});

test('new --from-ha: the command line', async (t) => {
  const ha = await fakeHomeAssistant(t);
  const parent = await tempDir(t);
  const { stdout } = await run(process.execPath, [
    join(repoRoot, 'tools/new.mjs'),
    '--from-ha',
    'acme_hub',
    '--ha',
    ha,
    '--parent',
    parent,
  ]);
  assert.match(stdout, /after the Home Assistant integration acme_hub at a1b2c3d4/);
  assert.match(stdout, /the id cloud\.iothub\.ha\.acme-hub is a placeholder/);
  assert.match(stdout, /no discovery rule; listed under Open with/);
  assert.match(stdout, /permissions\.network tcp; requires\.host link/);
  assert.deepEqual(await readdir(parent), ['cloud.iothub.ha.acme-hub']);
  await assert.rejects(
    run(process.execPath, [join(repoRoot, 'tools/new.mjs'), '--from-ha', 'acme_hub', '--parent', parent]),
    (error) => error.code === 2,
  );
});

test('ha manifest: fnmatch patterns, requirements, categories and channels', () => {
  assert.deepEqual(fnmatchToGlob('shelly*'), { glob: 'shelly*', exact: true });
  assert.deepEqual(fnmatchToGlob('duco [[][0-9a-f][0-9a-f][]].*'), { glob: 'duco [*].*', exact: false });
  assert.deepEqual(fnmatchToGlob('a?b'), { glob: 'a*b', exact: false });
  assert.deepEqual(fnmatchToGlob('[abc'), { glob: '[abc', exact: true });

  assert.deepEqual(parseRequirement('aioshelly==14.8.0'), {
    name: 'aioshelly',
    extras: '',
    operator: '==',
    version: '14.8.0',
    text: 'aioshelly==14.8.0',
  });
  assert.equal(parseRequirement('zigpy[deconz]>=0.1').extras, '[deconz]');
  assert.equal(parseRequirement('git+https://example.com/x.git').name, null);

  assert.equal(categoryOf({ categories: ['weather_alerts.forecasts'] }), 'service');
  assert.equal(categoryOf({ categories: ['helpers'] }), 'tool');
  assert.equal(categoryOf({ categories: ['helpers', 'lighting'] }), 'device');
  assert.equal(categoryOf({ integration_type: 'service' }), 'service');
  assert.equal(categoryOf({ iot_class: 'local_push' }), 'device');
  assert.equal(categoryOf({ iot_class: 'cloud_polling' }), 'service');

  assert.deepEqual(networkOf({ bluetooth: [{}], connectivity: ['bluetooth'], iot_class: 'local_push' }), ['ble']);
  assert.deepEqual(networkOf({ iot_class: 'cloud_polling', connectivity: ['cloud'] }), []);
  assert.deepEqual(networkOf({ zeroconf: ['_miio._udp.local.'], iot_class: 'local_polling' }), ['datagram', 'mdns']);

  const many = { bluetooth: Array.from({ length: 40 }, (_, id) => ({ manufacturer_id: id, connectable: false })) };
  const { match, notes } = discoveryRules(many);
  assert.equal(match.ble.length, 32);
  assert.match(notes.changed[0], /40 rules, the standard allows 32/);
});

test('ha manifest: the commit of a checkout, a worktree and an unknown one', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'plain', '.git'), { recursive: true });
  await writeFile(join(root, 'plain', '.git', 'HEAD'), `${HA_COMMIT}\n`);
  assert.equal(await gitRevision(join(root, 'plain')), HA_COMMIT);

  await mkdir(join(root, 'main', '.git', 'worktrees', 'w', ''), { recursive: true });
  await mkdir(join(root, 'main', '.git', 'refs', 'heads'), { recursive: true });
  await writeFile(join(root, 'main', '.git', 'refs', 'heads', 'dev'), `${HA_COMMIT}\n`);
  await writeFile(join(root, 'main', '.git', 'worktrees', 'w', 'HEAD'), 'ref: refs/heads/dev\n');
  await writeFile(join(root, 'main', '.git', 'worktrees', 'w', 'commondir'), '../..\n');
  await mkdir(join(root, 'w'), { recursive: true });
  await writeFile(join(root, 'w', '.git'), `gitdir: ${join(root, 'main', '.git', 'worktrees', 'w')}\n`);
  assert.equal(await gitRevision(join(root, 'w')), HA_COMMIT);

  assert.equal(await gitRevision(join(root, 'nothing')), null);
});
