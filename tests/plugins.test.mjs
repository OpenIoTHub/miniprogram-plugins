// The submission rules: what a directory in plugins/ must look like, and that
// every model and mDNS type has one owner.

import assert from 'node:assert/strict';
import { mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { PNG } from 'pngjs';

import { crossCheck, isPackagePath, readPlugin } from '../tools/lib/plugins.mjs';
import { repoRoot } from '../tools/lib/standard.mjs';
import { validate } from '../tools/validate.mjs';
import { makePlugin, NOTHING_RESERVED, tempDir } from './helpers/temp.mjs';

const reserved = JSON.parse(await readFile(join(repoRoot, 'reserved.json'), 'utf8'));

test('everything in plugins/ and examples/ conforms', async () => {
  const { plugins, problems } = await validate();
  assert.deepEqual([...problems], []);
  assert.ok(plugins.length >= 3);
});

test('package paths: plain segments, no hidden files, _oih is the host', () => {
  for (const path of ['index.html', 'js/app.min.js', 'a_b-c/d.E.png', '_assets/x.css']) {
    assert.ok(isPackagePath(path), path);
  }
  for (const path of [
    '',
    '/index.html',
    '../index.html',
    'a/../b.html',
    'a//b.html',
    './a.html',
    '.hidden',
    'a/.git/config',
    'a b.html',
    'a\\b.html',
    'a?b.html',
    '_oih/sdk.js',
    'app/_oih/x.js',
    'café.html',
    'a/',
  ]) {
    assert.ok(!isPackagePath(path), path);
  }
  assert.ok(isPackagePath(`${'a'.repeat(250)}.html`));
  assert.ok(!isPackagePath(`${'a'.repeat(251)}.html`));
});

test('a conforming directory has no problems and lists its files in order', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.fine');
  const plugin = await readPlugin(directory);
  assert.deepEqual(plugin.problems, []);
  assert.equal(plugin.manifest.id, 'org.test.fine');
  assert.deepEqual([...plugin.files.keys()], ['app.js', 'icon.png', 'index.html', 'manifest.json', 'style.css']);
  assert.ok(plugin.bytes > 0);
});

test('the directory is named after the id', async (t) => {
  const parent = await tempDir(t);
  const directory = await makePlugin(parent, 'org.test.named');
  await rename(directory, join(parent, 'something-else'));
  const { problems } = await readPlugin(join(parent, 'something-else'));
  assert.deepEqual(problems, [
    'the directory is named "something-else" but manifest.json has id "org.test.named"',
  ]);
});

test('description, license and icon are required for a submission', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.bare', (manifest) => {
    delete manifest.description;
    delete manifest.license;
    delete manifest.icon;
  });
  const { problems } = await readPlugin(directory);
  assert.deepEqual(problems, [
    'manifest.json: "description" is required for a submitted mini program',
    'manifest.json: "license" is required for a submitted mini program',
    'manifest.json: "icon" is required for a submitted mini program',
  ]);
});

test('the entry page and the icon must be in the directory', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.missing', (manifest) => {
    manifest.entry = 'app/main.html';
    manifest.icon = 'logo.png';
  });
  const { problems } = await readPlugin(directory);
  assert.deepEqual(problems, [
    'the entry page "app/main.html" is not in the directory',
    'the icon "logo.png" is not in the directory',
  ]);
});

test('the icon is a square PNG of a reasonable size', async (t) => {
  const parent = await tempDir(t);
  const wide = await makePlugin(parent, 'org.test.wide');
  await writeFile(join(wide, 'icon.png'), PNG.sync.write(new PNG({ width: 200, height: 100 })));
  assert.deepEqual((await readPlugin(wide)).problems, ['icon.png: 200×100; the icon must be square']);

  const small = await makePlugin(parent, 'org.test.small');
  await writeFile(join(small, 'icon.png'), PNG.sync.write(new PNG({ width: 32, height: 32 })));
  assert.deepEqual((await readPlugin(small)).problems, [
    'icon.png: 32 pixels wide; the icon is 96 to 512 pixels',
  ]);

  const fake = await makePlugin(parent, 'org.test.fake');
  await writeFile(join(fake, 'icon.png'), 'not an image');
  const [problem] = (await readPlugin(fake)).problems;
  assert.match(problem, /^icon\.png: not a PNG image/);
});

test('a manifest that does not conform is reported with the place and a hint', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.badmanifest', (manifest) => {
    manifest.version = '1.0';
    manifest.mdnsTypes = ['_typo._tcp'];
  });
  const { manifest, problems } = await readPlugin(directory);
  assert.equal(manifest, null);
  assert.equal(problems.length, 2);
  assert.match(problems.join('\n'), /manifest\.json \/version: .*\n\s+major\.minor\.patch/);
  assert.match(problems.join('\n'), /manifest\.json \/mdnsTypes: is not a member the standard defines/);
});

test('manifest.json must exist and be JSON', async (t) => {
  const parent = await tempDir(t);
  await mkdir(join(parent, 'org.test.empty'));
  assert.deepEqual((await readPlugin(join(parent, 'org.test.empty'))).problems, ['manifest.json is missing']);

  const broken = await makePlugin(parent, 'org.test.broken');
  await writeFile(join(broken, 'manifest.json'), '{ "apiLevel": 1,');
  const [problem] = (await readPlugin(broken)).problems;
  assert.match(problem, /^manifest\.json is not valid JSON/);
});

test('links and names a package cannot hold are refused; system files are left out', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.files');
  await symlink('/etc/hosts', join(directory, 'hosts.txt'));
  await writeFile(join(directory, 'my file.js'), '');
  await mkdir(join(directory, '_oih'));
  await writeFile(join(directory, '_oih', 'sdk.js'), '');
  await writeFile(join(directory, '.DS_Store'), '');
  await writeFile(join(directory, '.env'), 'SECRET=1');
  const { files, problems } = await readPlugin(directory);
  assert.deepEqual(problems.map((problem) => problem.split(':')[0]).sort(), [
    '.env',
    '_oih/sdk.js',
    'hosts.txt',
    'my file.js',
  ]);
  assert.match(problems.find((problem) => problem.startsWith('hosts.txt')), /symbolic links/);
  assert.ok(!files.has('.DS_Store'));
  assert.ok(!files.has('hosts.txt'));
});

async function check(t, edits, reservedNames = NOTHING_RESERVED) {
  const parent = await tempDir(t);
  const plugins = [];
  for (const [id, edit] of Object.entries(edits)) {
    plugins.push(await readPlugin(await makePlugin(parent, id, edit)));
  }
  for (const plugin of plugins) assert.deepEqual(plugin.problems, [], plugin.id);
  return Object.fromEntries(crossCheck(plugins, reservedNames));
}

test('a mini program cannot claim what a built-in plugin handles', async (t) => {
  const problems = await check(
    t,
    {
      'org.test.ssh': (manifest) => {
        manifest.match = {
          mdnsTypes: ['_ssh._tcp', '_test-ssh._tcp'],
          txt: [{ model: 'com.iotserv.services.web' }, { model: 'com.iotserv.devices.*' }],
        };
      },
    },
    reserved,
  );
  const found = problems['org.test.ssh'].join('\n');
  assert.match(found, /model "com\.iotserv\.services\.web" already belongs to a plugin built into the app/);
  assert.match(found, /mDNS type "_ssh\._tcp" already belongs to a plugin built into the app/);
  assert.match(found, /TXT rule model=com\.iotserv\.devices\.\* also matches "com\.iotserv\.devices\.dht"/);
  assert.doesNotMatch(found, /_test-ssh/);
});

test('the built-in type for devices of the app\'s own convention cannot be taken', async (t) => {
  const problems = await check(
    t,
    { 'org.test.all': (manifest) => { manifest.match = { mdnsTypes: ['_iotdevice._tcp'] }; } },
    reserved,
  );
  assert.equal(problems['org.test.all'].length, 1);
});

test('two mini programs cannot claim the same model or mDNS type', async (t) => {
  const problems = await check(t, {
    'org.test.first': (manifest) => {
      manifest.match = { mdnsTypes: ['_shared._tcp'], txt: [{ model: 'org.test.lamp' }] };
    },
    'org.test.second': (manifest) => {
      manifest.match = { mdnsTypes: ['_shared._tcp'], txt: [{ model: 'org.test.lamp' }, { model: 'org.test.f*' }] };
    },
  });
  assert.deepEqual(problems['org.test.first'], []);
  assert.deepEqual(problems['org.test.second'], [
    'model "org.test.lamp" already belongs to org.test.first',
    'mDNS type "_shared._tcp" already belongs to org.test.first',
    'TXT rule model=org.test.f* also matches "org.test.first", which belongs to org.test.first',
  ]);
});

test('rules that look at more than the model may overlap; the more specific one wins in the app', async (t) => {
  const problems = await check(t, {
    'org.test.v1': (manifest) => { manifest.match = { txt: [{ model: 'org.test.lamp', hw: 'v1' }] }; },
    'org.test.v2': (manifest) => { manifest.match = { txt: [{ model: 'org.test.lamp', hw: 'v2' }] }; },
  });
  assert.deepEqual(problems, { 'org.test.v1': [], 'org.test.v2': [] });
});
