// Temporary directories and mini programs for the tests.

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { repoRoot } from '../../tools/lib/standard.mjs';

export const TEMPLATE = join(repoRoot, 'examples', 'com.example.template');

/** Creates a temporary directory that is removed when the test (`t`) ends. */
export async function tempDir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'oih-plugins-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/**
 * Copies the template to `parent/<id>` and changes its manifest with `edit`.
 * Returns the directory.
 */
export async function makePlugin(parent, id, edit = () => {}) {
  const directory = join(parent, id);
  await mkdir(parent, { recursive: true });
  await cp(TEMPLATE, directory, { recursive: true });
  const file = join(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.id = id;
  edit(manifest);
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return directory;
}

export const NOTHING_RESERVED = { models: [], mdnsTypes: [] };
