// The OpenIoTHub app keeps copies of the normative files of this repository
// (the manifest schema, the conformance cases, the SDK, the reserved names) and
// a built catalog for its tests. When this repository is checked out inside the
// OIH workspace next to the app, these tests fail as soon as a copy drifts. The app
// has the same checks in test/miniprogram_standard_sync_test.dart; its
// tool/sync_miniprogram_standard.dart refreshes the copies.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { build } from '../tools/build.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { repoRoot } from '../tools/lib/standard.mjs';
import { unzip } from '../tools/lib/zip.mjs';
import { tempDir } from './helpers/temp.mjs';

const app = join(repoRoot, '..', 'openiothub_app');
const skip = existsSync(join(app, 'pubspec.yaml'))
  ? false
  : 'the OpenIoTHub app is not next to this repository';

const HOW = 'run `dart run tool/sync_miniprogram_standard.dart` in client/openiothub_app';

async function same(repoFile, appFile) {
  assert.equal(
    await readFile(join(app, appFile), 'utf8'),
    await readFile(join(repoRoot, repoFile), 'utf8'),
    `${appFile} of the app differs from ${repoFile}; ${HOW}`,
  );
}

test('app copy: the SDK', { skip }, () => same('sdk/sdk.js', 'assets/miniprogram/sdk.js'));

test('app copy: the conformance cases', { skip }, () =>
  same('tests/fixtures/manifest_cases.json', 'test/fixtures/manifest_cases.json'));

test('app copy: the reserved names', { skip }, () =>
  same('reserved.json', 'test/fixtures/miniprogram_reserved.json'));

test('app copy: the manifest schema', { skip }, async () => {
  const dart = await readFile(join(app, 'lib/plugins/miniprogram/manifest_schema.g.dart'), 'utf8');
  const match = /const String manifestSchemaJson = r'''\n([\s\S]*)'''; *\n/.exec(dart);
  assert.ok(match, 'manifest_schema.g.dart has the schema as a raw string');
  assert.equal(
    match[1],
    await readFile(join(repoRoot, 'schema/manifest.schema.json'), 'utf8'),
    `manifest_schema.g.dart of the app differs from schema/manifest.schema.json; ${HOW}`,
  );
});

test('app copy: the catalog used by the tests of the app is the build of plugins/', { skip }, async (t) => {
  const fixture = join(app, 'test/fixtures/catalog');
  const expected = await build({ out: join(await tempDir(t), 'dist') });
  const actual = JSON.parse(await readFile(join(fixture, 'index.json'), 'utf8'));
  assert.deepEqual(
    actual.plugins.map((entry) => entry.manifest),
    expected.plugins.map((entry) => entry.manifest),
    `test/fixtures/catalog of the app is out of date; ${HOW}`,
  );
  for (const entry of actual.plugins) {
    const { id } = entry.manifest;
    const files = await unzip(await readFile(join(fixture, entry.package.path)));
    const source = join(repoRoot, 'plugins', id);
    assert.deepEqual(
      [...files.keys()],
      [...(await readPlugin(source)).files.keys()],
      `${id}: the package of the app's catalog has other files; ${HOW}`,
    );
    for (const [path, content] of files) {
      assert.ok(content.equals(await readFile(join(source, path))), `${id}: ${path} differs; ${HOW}`);
    }
    assert.ok(
      (await readFile(join(fixture, entry.icon))).equals(await readFile(join(source, entry.manifest.icon))),
      `${id}: the icon differs; ${HOW}`,
    );
  }
});
