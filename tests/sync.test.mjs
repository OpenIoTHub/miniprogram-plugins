// The OpenIoTHub app keeps copies of the normative files of this repository
// (the declaration schema, the conformance cases, the reserved names) and a
// built catalog for its tests. When this repository is checked out inside the
// OIH workspace next to the app, these tests fail as soon as a copy drifts. The
// app has the same checks in test/miniprogram_standard_sync_test.dart; its
// tool/sync_miniprogram_standard.dart refreshes the copies.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { build } from '../tools/build.mjs';
import { nodeProblem } from '../tools/lib/compile.mjs';
import { repoRoot } from '../tools/lib/standard.mjs';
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

test('app copy: the conformance cases', { skip }, () =>
  same('tests/fixtures/declaration_cases.json', 'test/fixtures/declaration_cases.json'));

test('app copy: the reserved names', { skip }, () =>
  same('reserved.json', 'test/fixtures/miniprogram_reserved.json'));

test('app copy: the declaration schema', { skip }, async () => {
  const dart = await readFile(join(app, 'lib/plugins/miniprogram/declaration_schema.g.dart'), 'utf8');
  const match = /const String declarationSchemaJson = r'''\n([\s\S]*)'''; *\n/.exec(dart);
  assert.ok(match, 'declaration_schema.g.dart has the schema as a raw string');
  assert.equal(
    match[1],
    await readFile(join(repoRoot, 'schema/oih-plugin.schema.json'), 'utf8'),
    `declaration_schema.g.dart of the app differs from schema/oih-plugin.schema.json; ${HOW}`,
  );
});

test(
  'app copy: the catalog used by the tests of the app is the build of plugins/',
  { skip: skip || nodeProblem() || false },
  async (t) => {
    const fixture = join(app, 'test/fixtures/catalog');
    const out = join(await tempDir(t), 'dist');
    const expected = await build({ out });
    const actual = JSON.parse(await readFile(join(fixture, 'index.json'), 'utf8'));
    assert.equal(actual.indexVersion, expected.indexVersion, `test/fixtures/catalog is not index v2; ${HOW}`);
    // Packages are deterministic, so the same source gives the same bytes.
    assert.deepEqual(actual.plugins, expected.plugins, `test/fixtures/catalog of the app is out of date; ${HOW}`);
    for (const entry of actual.plugins) {
      for (const path of [entry.package.path, entry.icon]) {
        assert.ok(
          (await readFile(join(fixture, path))).equals(await readFile(join(out, path))),
          `${entry.declaration.id}: ${path} differs; ${HOW}`,
        );
      }
    }
  },
);
