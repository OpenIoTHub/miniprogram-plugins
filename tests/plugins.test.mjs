// The submission rules: what a directory in plugins/ must look like, and that
// every appId, model and mDNS type has one owner.

import assert from 'node:assert/strict';
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { PNG } from 'pngjs';

import { crossCheck, entryPageOf, isPackagePath, readPlugin, readReserved } from '../tools/lib/plugins.mjs';
import { validate } from '../tools/validate.mjs';
import { makePlugin, NOTHING_RESERVED, readJson, tempDir, writeJson } from './helpers/temp.mjs';

const reserved = await readReserved();

test('everything in plugins/ and examples/ conforms and compiles', async () => {
  const { plugins, problems } = await validate();
  assert.deepEqual([...problems], []);
  assert.ok(plugins.length >= 3);
});

test('paths: plain segments of letters, digits, ".", "_" and "-", nothing hidden', () => {
  for (const path of ['app.js', 'pages/index/index.wxml', 'a_b-c/d.E.png', '_assets/x.wxss', 'main/static/x_a.png']) {
    assert.ok(isPackagePath(path), path);
  }
  for (const path of [
    '',
    '/app.js',
    '../app.js',
    'a/../b.js',
    'a//b.js',
    './a.js',
    '.hidden',
    'a/.git/config',
    'a b.js',
    'a\\b.js',
    'a?b.js',
    'café.js',
    'a/',
  ]) {
    assert.ok(!isPackagePath(path), path);
  }
  assert.ok(isPackagePath(`${'a'.repeat(252)}.js`));
  assert.ok(!isPackagePath(`${'a'.repeat(253)}.js`));
});

test('the entry page is entryPagePath or the first page', () => {
  assert.equal(entryPageOf({ pages: ['pages/a/a', 'pages/b/b'] }), 'pages/a/a');
  assert.equal(entryPageOf({ pages: ['pages/a/a'], entryPagePath: '/pages/b/b' }), 'pages/b/b');
  assert.equal(entryPageOf({ pages: [] }), null);
  assert.equal(entryPageOf({}), null);
});

test('a conforming directory has no problems and knows its appId and entry page', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.fine');
  const plugin = await readPlugin(directory);
  assert.deepEqual(plugin.problems, []);
  assert.equal(plugin.declaration.id, 'org.test.fine');
  assert.equal(plugin.appId, 'org_test_fine');
  assert.equal(plugin.entry, 'pages/index/index');
  assert.deepEqual([...plugin.files.keys()], [
    'app.js',
    'app.json',
    'app.wxss',
    'icon.png',
    'oih.plugin.json',
    'pages/index/index.js',
    'pages/index/index.json',
    'pages/index/index.wxml',
    'project.config.json',
    'utils/i18n.js',
    'utils/oih.js',
  ]);
  assert.ok(plugin.bytes > 0);
});

test('the directory is named after the id', async (t) => {
  const parent = await tempDir(t);
  const directory = await makePlugin(parent, 'org.test.named');
  await rename(directory, join(parent, 'something-else'));
  const { problems } = await readPlugin(join(parent, 'something-else'));
  assert.deepEqual(problems, [
    'the directory is named "something-else" but oih.plugin.json has id "org.test.named"',
  ]);
});

test('project.config.json names the appId', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.appid');
  await writeJson(join(directory, 'project.config.json'), { appid: 'wx1234567890' });
  assert.deepEqual((await readPlugin(directory)).problems, [
    'project.config.json: "appid" must be "org_test_appid" (the id with "_" for "."), not "wx1234567890"',
  ]);
});

test('description, license and icon are required for a submission', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.bare', (declaration) => {
    delete declaration.description;
    delete declaration.license;
    delete declaration.icon;
  });
  const { problems } = await readPlugin(directory);
  assert.deepEqual(problems, [
    'oih.plugin.json: "description" is required for a submitted mini program',
    'oih.plugin.json: "license" is required for a submitted mini program',
    'oih.plugin.json: "icon" is required for a submitted mini program',
  ]);
});

test('the entry page and the icon must be in the directory', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.missing', (declaration) => {
    declaration.icon = 'logo.png';
  });
  const app = await readJson(join(directory, 'app.json'));
  await writeJson(join(directory, 'app.json'), { ...app, pages: ['pages/main/main'] });
  const { problems } = await readPlugin(directory);
  assert.deepEqual(problems, [
    'the entry page "pages/main/main" has no pages/main/main.js',
    'the entry page "pages/main/main" has no pages/main/main.wxml',
    'the icon "logo.png" is not in the directory',
  ]);
  await writeJson(join(directory, 'app.json'), { ...app, pages: [] });
  assert.ok((await readPlugin(directory)).problems.includes('app.json: "pages" must list at least one page'));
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

test('every copy of oih.js is the helper of this repository, unchanged', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.helper');
  await writeFile(join(directory, 'utils', 'oih.js'), '// changed\n');
  await mkdir(join(directory, 'lib'));
  await writeFile(join(directory, 'lib', 'oih.js'), '');
  assert.deepEqual((await readPlugin(directory)).problems, [
    'lib/oih.js differs from sdk/oih.js; copy the current one unchanged',
    'lib/i18n.js is missing; copy sdk/i18n.js next to oih.js',
    'utils/oih.js differs from sdk/oih.js; copy the current one unchanged',
  ]);
});

test('utils/link.js and utils/device.js are the files of sdk/, unchanged', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.copies');
  await writeFile(join(directory, 'utils', 'link.js'), '// an older link client\n');
  await writeFile(join(directory, 'utils', 'device.js'), '');
  assert.deepEqual((await readPlugin(directory)).problems, [
    'utils/device.js differs from sdk/device.js; copy the current one unchanged',
    'utils/link.js differs from sdk/link.js; copy the current one unchanged',
  ]);
});

test('a declaration that does not conform is reported with the place and a hint', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.baddeclaration', (declaration) => {
    declaration.version = '1.0';
    declaration.mdnsTypes = ['_typo._tcp'];
  });
  const { declaration, problems } = await readPlugin(directory);
  assert.equal(declaration, null);
  assert.equal(problems.length, 2);
  assert.match(problems.join('\n'), /oih\.plugin\.json \/version: .*\n\s+major\.minor\.patch/);
  assert.match(problems.join('\n'), /oih\.plugin\.json \/mdnsTypes: is not a member the standard defines/);
});

test('oih.plugin.json, project.config.json and app.json must exist and be JSON', async (t) => {
  const parent = await tempDir(t);
  await mkdir(join(parent, 'org.test.empty'));
  assert.deepEqual((await readPlugin(join(parent, 'org.test.empty'))).problems, ['oih.plugin.json is missing']);

  const broken = await makePlugin(parent, 'org.test.broken');
  await writeFile(join(broken, 'oih.plugin.json'), '{ "apiLevel": 2,');
  const [problem] = (await readPlugin(broken)).problems;
  assert.match(problem, /^oih\.plugin\.json is not valid JSON/);

  const bare = await makePlugin(parent, 'org.test.noproject');
  await writeFile(join(bare, 'app.json'), '[');
  await rename(join(bare, 'project.config.json'), join(bare, 'project.json'));
  const problems = (await readPlugin(bare)).problems;
  assert.ok(problems.includes('project.config.json is missing'));
  assert.ok(problems.some((found) => found.startsWith('app.json is not valid JSON')));
});

test('links and names a package cannot hold are refused; system files are left out', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.files');
  await symlink('/etc/hosts', join(directory, 'hosts.txt'));
  await writeFile(join(directory, 'my file.js'), '');
  await writeFile(join(directory, '.DS_Store'), '');
  await writeFile(join(directory, '.env'), 'SECRET=1');
  const { files, problems } = await readPlugin(directory);
  assert.deepEqual(problems.map((problem) => problem.split(':')[0]).sort(), ['.env', 'hosts.txt', 'my file.js']);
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
      'org.test.ssh': (declaration) => {
        declaration.match = {
          mdnsTypes: ['_http._tcp', '_test-ssh._tcp'],
          txt: [{ model: 'com.iotserv.services.web' }, { model: 'com.iotserv.devices.*' }],
        };
      },
    },
    reserved,
  );
  const found = problems['org.test.ssh'].join('\n');
  assert.match(found, /model "com\.iotserv\.services\.web" already belongs to a plugin built into the app/);
  assert.match(found, /mDNS type "_http\._tcp" already belongs to a plugin built into the app/);
  assert.match(found, /TXT rule model=com\.iotserv\.devices\.\* also matches "com\.iotserv\.devices\.mqtt\.zA1"/);
  assert.doesNotMatch(found, /_test-ssh/);
});

test('the built-in type for devices of the app\'s own convention cannot be taken', async (t) => {
  const problems = await check(
    t,
    { 'org.test.all': (declaration) => { declaration.match = { mdnsTypes: ['_iotdevice._tcp'] }; } },
    reserved,
  );
  assert.equal(problems['org.test.all'].length, 1);
});

test('two mini programs cannot claim the same model or mDNS type', async (t) => {
  const problems = await check(t, {
    'org.test.first': (declaration) => {
      declaration.match = { mdnsTypes: ['_shared._tcp'], txt: [{ model: 'org.test.lamp' }] };
    },
    'org.test.second': (declaration) => {
      declaration.match = { mdnsTypes: ['_shared._tcp'], txt: [{ model: 'org.test.lamp' }, { model: 'org.test.f*' }] };
    },
  });
  assert.deepEqual(problems['org.test.first'], []);
  assert.deepEqual(problems['org.test.second'], [
    'model "org.test.lamp" already belongs to org.test.first',
    'mDNS type "_shared._tcp" already belongs to org.test.first',
    'TXT rule model=org.test.f* also matches "org.test.first", which belongs to org.test.first',
  ]);
});

test('two ids that give the same appId cannot both be submitted', async (t) => {
  const problems = await check(t, { 'org.test_x.lamp': () => {}, 'org_test.x.lamp': () => {} });
  assert.deepEqual(problems['org.test_x.lamp'], []);
  assert.deepEqual(problems['org_test.x.lamp'], [
    'appId "org_test_x_lamp" already belongs to org.test_x.lamp',
  ]);
});

test('rules that look at more than the model may overlap; the more specific one wins in the app', async (t) => {
  const problems = await check(t, {
    'org.test.v1': (declaration) => { declaration.match = { txt: [{ model: 'org.test.lamp', hw: 'v1' }] }; },
    'org.test.v2': (declaration) => { declaration.match = { txt: [{ model: 'org.test.lamp', hw: 'v2' }] }; },
  });
  assert.deepEqual(problems, { 'org.test.v1': [], 'org.test.v2': [] });
});
