// The shared libraries (libs/) and the check of their copies in mini
// programs (docs/LIBS.md 1 and 2).

import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  addLibraries,
  allLibraryProblems,
  copiedLibraries,
  libraryCopyProblems,
  listLibraries,
  readLibrary,
  libsRoot,
} from '../tools/lib/libs.mjs';
import { listFiles, readPlugin } from '../tools/lib/plugins.mjs';
import { validate } from '../tools/validate.mjs';
import { makePlugin, tempDir, writeJson } from './helpers/temp.mjs';

async function library(root, name, meta, files = { 'index.js': "'use strict';\n" }) {
  const directory = join(root, ...name.split('/'));
  await mkdir(directory, { recursive: true });
  if (meta !== null) await writeJson(join(directory, 'lib.json'), meta);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  return directory;
}

test('every library of the repository is in order', async () => {
  assert.deepEqual([...(await allLibraryProblems())], []);
  const names = await listLibraries();
  for (const name of ['bytes', 'net', 'entities']) assert.ok(names.includes(name), name);
  const net = await readLibrary('net');
  assert.deepEqual(net.meta.requires, ['bytes']);
  assert.ok(net.files.has('lib.json'));
});

test('exact copies of a library and what it requires conform', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.libs');
  assert.deepEqual(await addLibraries(directory, ['net']), ['net', 'bytes']);
  assert.deepEqual((await readPlugin(directory)).problems, []);
  assert.deepEqual((await copiedLibraries(directory)).sort(), ['bytes', 'net']);
});

test('a copy changed by one byte is reported', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.onebyte');
  await addLibraries(directory, ['bytes']);
  const file = join(directory, 'utils', 'libs', 'bytes', 'bytes.js');
  const content = await readFile(file);
  content[content.length - 2] ^= 0x01;
  await writeFile(file, content);
  assert.deepEqual((await readPlugin(directory)).problems, [
    'utils/libs/bytes/bytes.js differs from libs/bytes/bytes.js; copy it unchanged',
  ]);
});

test('missing and extra files, other versions and libraries that do not exist', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.copies');
  await addLibraries(directory, ['net']);
  await rm(join(directory, 'utils', 'libs', 'net', 'framing.js'));
  await writeFile(join(directory, 'utils', 'libs', 'net', 'mine.js'), '');
  await mkdir(join(directory, 'utils', 'libs', 'nothing'), { recursive: true });
  await writeFile(join(directory, 'utils', 'libs', 'nothing', 'a.js'), '');
  await writeFile(join(directory, 'utils', 'libs', 'loose.js'), '');
  assert.deepEqual((await readPlugin(directory)).problems, [
    'utils/libs/loose.js: utils/libs/ only holds copies of libraries, each in its own directory',
    'utils/libs/net/framing.js is missing; copy libs/net whole',
    'utils/libs/net/mine.js is not part of libs/net; keep your own files outside utils/libs/',
    'utils/libs/nothing is not a library of this repository (there is no libs/nothing)',
  ]);

  const stale = join(directory, 'utils', 'libs', 'bytes', 'lib.json');
  const meta = JSON.parse(await readFile(stale, 'utf8'));
  await writeJson(stale, { ...meta, version: '0.9.0' });
  const problems = (await readPlugin(directory)).problems;
  assert.ok(
    problems.includes(
      `utils/libs/bytes is version 0.9.0, libs/bytes is ${meta.version}: copy the whole directory again`,
    ),
    problems.join('\n'),
  );
  assert.ok(!problems.some((problem) => problem.startsWith('utils/libs/bytes/')));
});

test('the libraries a library requires must be copied too', async (t) => {
  const directory = await makePlugin(await tempDir(t), 'org.test.requires');
  await addLibraries(directory, ['net']);
  await rm(join(directory, 'utils', 'libs', 'bytes'), { recursive: true });
  assert.deepEqual((await readPlugin(directory)).problems, [
    'utils/libs/net requires utils/libs/bytes; copy libs/bytes too',
  ]);
});

test('lib.json: name, version, description and requires', async (t) => {
  const root = await tempDir(t);
  await library(root, 'good', { name: 'good', version: '1.2.3', description: 'Fine.' });
  await library(root, 'protocols/fam', { name: 'fam', version: '0.1.0', description: 'A family.', requires: ['good'] });
  await library(root, 'bad', { name: 'other', version: '1.0', description: '', requires: ['missing', 'bad'] });
  await library(root, 'bare', null);
  await library(root, 'clash', { name: 'clash', version: '1.0.0', description: 'x' }, { 'oih.js': '' });
  assert.deepEqual(await listLibraries(root), ['bad', 'bare', 'clash', 'good', 'protocols/fam']);
  assert.deepEqual([...(await allLibraryProblems(root))], [
    [
      'libs/bad',
      [
        'lib.json: "name" must be "bad", the name of the directory',
        'lib.json: "version" must be major.minor.patch, each part 0 to 999',
        'lib.json: "description" is a text of 1 to 500 characters',
        'lib.json: requires "missing", which is not in libs/',
        'lib.json: a library does not require itself',
      ],
    ],
    ['libs/bare', ['lib.json is missing']],
    ['libs/clash', ['oih.js: oih.js is the name of a file of sdk/; choose another name']],
  ]);
});

test('a BigInt literal in a library is reported, one in a comment or a string is not', async (t) => {
  const root = await tempDir(t);
  await library(root, 'big', { name: 'big', version: '1.0.0', description: 'x' }, {
    'index.js': "'use strict';\n// 1n in a comment\nvar text = '2n';\nvar a = BigInt(3);\nvar b = 0n;\nvar c = 0xffn + 1e3;\n",
    'ok.js': "var d = BigInt('0x' + 'ff'); /* 4n */ var e = `5n`; var f = x1n;\n",
  });
  assert.deepEqual([...(await allLibraryProblems(root))], [
    [
      'libs/big',
      ['index.js: BigInt literal on line 5, 6; make the number with BigInt() so the file still loads without BigInt'],
    ],
  ]);
});

test('protocol families are copied to utils/libs/protocols/<name>/', async (t) => {
  const root = await tempDir(t);
  await library(root, 'good', { name: 'good', version: '1.0.0', description: 'Fine.' });
  await library(root, 'protocols/fam', { name: 'fam', version: '1.0.0', description: 'A family.', requires: ['good'] });
  const parent = await tempDir(t);
  const directory = await makePlugin(parent, 'org.test.family');
  assert.deepEqual(await addLibraries(directory, ['protocols/fam'], root), ['protocols/fam', 'good']);
  const { files } = await listFiles(directory);
  assert.ok(files.has('utils/libs/protocols/fam/index.js'));
  assert.ok(files.has('utils/libs/good/lib.json'));
  assert.deepEqual(await libraryCopyProblems(files, root), []);
  await writeFile(join(directory, 'utils', 'libs', 'protocols', 'stray.js'), '');
  const { files: more } = await listFiles(directory);
  assert.deepEqual(await libraryCopyProblems(more, root), [
    'utils/libs/protocols/stray.js: utils/libs/ only holds copies of libraries, each in its own directory',
  ]);
});

test('validate checks the libraries named on the command line', async () => {
  const { plugins, libraries, problems } = await validate([join(libsRoot, 'bytes')], { compile: false });
  assert.deepEqual(plugins, []);
  assert.deepEqual(libraries, ['bytes']);
  assert.deepEqual([...problems], []);
});
