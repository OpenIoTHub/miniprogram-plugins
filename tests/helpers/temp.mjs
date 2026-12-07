// Temporary directories and mini programs for the tests.

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appIdOf, DECLARATION_FILE, repoRoot } from '../../tools/lib/standard.mjs';

export const TEMPLATE = join(repoRoot, 'examples', 'com.example.template');

/** Creates a temporary directory that is removed when the test (`t`) ends. */
export async function tempDir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'oih-plugins-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Copies the template to `parent/<id>`, gives it that id (declaration and
 * project.config.json) and changes its declaration with `edit`.
 * Returns the directory.
 */
export async function makePlugin(parent, id, edit = () => {}) {
  const directory = join(parent, id);
  await mkdir(parent, { recursive: true });
  await cp(TEMPLATE, directory, { recursive: true });
  const file = join(directory, DECLARATION_FILE);
  const declaration = await readJson(file);
  declaration.id = id;
  edit(declaration);
  await writeJson(file, declaration);
  const project = join(directory, 'project.config.json');
  await writeJson(project, { ...(await readJson(project)), appid: appIdOf(id) });
  return directory;
}

export const NOTHING_RESERVED = { models: [], mdnsTypes: [] };
