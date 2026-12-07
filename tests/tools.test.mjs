// build (the catalog), pack (one Dimina package), new (a new mini program)
// and serve (the catalog over HTTP).

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build, PublishError } from '../tools/build.mjs';
import { packageProblems, readPackage, sourceDigest } from '../tools/lib/package.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { declarationProblems, indexProblems, repoRoot } from '../tools/lib/standard.mjs';
import { unzip } from '../tools/lib/zip.mjs';
import { scaffold } from '../tools/new.mjs';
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
