// build (the catalog), pack (one package) and new (a new mini program).

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { build, PublishError } from '../tools/build.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { indexProblems, manifestProblems, repoRoot } from '../tools/lib/standard.mjs';
import { unzip } from '../tools/lib/zip.mjs';
import { scaffold } from '../tools/new.mjs';
import { pack } from '../tools/pack.mjs';
import { serve } from '../tools/serve.mjs';
import { makePlugin, NOTHING_RESERVED, tempDir } from './helpers/temp.mjs';

const run = promisify(execFile);

async function setUp(t) {
  const root = await tempDir(t);
  const source = join(root, 'plugins');
  await makePlugin(source, 'org.test.lamp', (manifest) => { manifest.version = '1.0.0'; });
  await makePlugin(source, 'org.test.fan', (manifest) => { manifest.version = '2.1.0'; });
  return { root, source };
}

const options = (extra) => ({ reserved: NOTHING_RESERVED, ...extra });

test('build: index.json lists every mini program with its manifest, package and icon', async (t) => {
  const { root, source } = await setUp(t);
  const out = join(root, 'dist');
  const index = await build(options({ source, out, now: new Date('2026-03-04T05:06:07Z') }));

  assert.deepEqual(JSON.parse(await readFile(join(out, 'index.json'), 'utf8')), index);
  assert.deepEqual(indexProblems(index), []);
  assert.equal(index.indexVersion, 1);
  assert.equal(index.generatedAt, '2026-03-04T05:06:07.000Z');
  assert.deepEqual(index.plugins.map((entry) => entry.manifest.id), ['org.test.fan', 'org.test.lamp']);

  for (const entry of index.plugins) {
    const { id, version } = entry.manifest;
    assert.equal(entry.package.path, `packages/${id}-${version}.zip`);
    assert.equal(entry.icon, `icons/${id}-${version}.png`);
    const zip = await readFile(join(out, entry.package.path));
    assert.equal(entry.package.size, zip.length);
    assert.equal(entry.package.sha256, createHash('sha256').update(zip).digest('hex'));

    // The package holds exactly the files of the directory, manifest.json at its root.
    const files = await unzip(zip);
    const plugin = await readPlugin(join(source, id));
    assert.deepEqual([...files.keys()], [...plugin.files.keys()]);
    for (const [path, absolute] of plugin.files) {
      assert.ok(files.get(path).equals(await readFile(absolute)), path);
    }
    assert.deepEqual(JSON.parse(files.get('manifest.json').toString('utf8')), entry.manifest);
    assert.ok((await readFile(join(out, entry.icon))).equals(files.get('icon.png')));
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
  await makePlugin(source, 'org.test.broken', (manifest) => { manifest.version = 'one'; });
  await assert.rejects(
    build(options({ source, out: join(root, 'dist') })),
    (error) => error instanceof PublishError && error.problems.some((p) => p.startsWith('org.test.broken: ')),
  );
  await assert.rejects(readdir(join(root, 'dist')), { code: 'ENOENT' });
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
  await writeFile(join(source, 'org.test.lamp', 'app.js'), '// changed\n');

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

  await writeFile(join(source, 'org.test.lamp', 'app.js'), '// changed\n');
  const file = join(source, 'org.test.lamp', 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...manifest, version: '1.1.0' }));
  const index = await build(
    options({ source, out: second, previous: first, now: new Date('2026-02-02T00:00:00Z') }),
  );

  assert.equal(index.generatedAt, '2026-02-02T00:00:00.000Z');
  const lamp = index.plugins.find((entry) => entry.manifest.id === 'org.test.lamp');
  assert.equal(lamp.package.path, 'packages/org.test.lamp-1.1.0.zip');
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
  const file = join(source, 'org.test.fan', 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...manifest, version: '2.0.9' }));
  await assert.rejects(
    build(options({ source, out: join(root, 'second'), previous: first })),
    (error) =>
      error instanceof PublishError &&
      error.problems.includes('org.test.fan: version 2.0.9 is lower than the published 2.1.0'),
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
  assert.match(stdout, /cloud\.iothub\.tools\.endpoint-inspector 1\.\d+\.\d+ {2}\d+ bytes/);
  const index = JSON.parse(await readFile(join(out, 'index.json'), 'utf8'));
  assert.deepEqual(indexProblems(index), []);
  // Examples are not published.
  assert.ok(index.plugins.every((entry) => !entry.manifest.id.startsWith('com.example.')));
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
  assert.equal(createHash('sha256').update(zip).digest('hex'), entry.package.sha256);
  assert.equal((await fetch(`${base}${entry.icon}`)).headers.get('content-type'), 'image/png');
  assert.equal((await fetch(`${base}packages/missing.zip`)).status, 404);
});

test('pack: a conforming directory becomes a zip with manifest.json at its root', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.packed');
  const { manifest, zip, problems } = await pack(directory);
  assert.equal(problems, undefined);
  assert.equal(manifest.id, 'org.test.packed');
  const files = await unzip(zip);
  assert.deepEqual([...files.keys()], ['app.js', 'icon.png', 'index.html', 'manifest.json', 'style.css']);
});

test('pack: problems are reported instead of a package', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.unpackable', (manifest) => {
    manifest.match = { mdnsTypes: ['_http._tcp'] };
    manifest.entry = 'missing.html';
  });
  const { zip, problems } = await pack(directory);
  assert.equal(zip, undefined);
  assert.deepEqual(problems, [
    'the entry page "missing.html" is not in the directory',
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
  assert.match(stdout, /switch\.zip {2}\d+ bytes/);
  assert.ok((await unzip(await readFile(out))).has('manifest.json'));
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
  assert.equal(plugin.manifest.id, 'io.github.someone.devices.lamp');
  assert.equal(plugin.manifest.version, '0.1.0');
  assert.equal(plugin.manifest.name, 'My lamp');
  assert.deepEqual(plugin.manifest.author, { name: 'Someone' });
  assert.deepEqual(manifestProblems(plugin.manifest, { closed: true }), []);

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
