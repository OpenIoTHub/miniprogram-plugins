#!/usr/bin/env node
// Packs one mini program directory into a zip that the app installs with
// "Install from file" (Profile → Mini programs).
//
//   npm run pack -- <directory> [--out <file.zip>]

import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { crossCheck, MAX_PACKAGE_BYTES, readPlugin } from './lib/plugins.mjs';
import { repoRoot } from './lib/standard.mjs';
import { zipFiles } from './lib/zip.mjs';

/**
 * Checks and zips the mini program in `directory`. Returns
 * `{ manifest, zip }`, or `{ problems }` when it does not conform.
 */
export async function pack(directory) {
  const plugin = await readPlugin(resolve(directory));
  const problems = [...plugin.problems];
  if (plugin.manifest) {
    const reserved = JSON.parse(await readFile(join(repoRoot, 'reserved.json'), 'utf8'));
    problems.push(...crossCheck([plugin], reserved).get(plugin.manifest.id));
  }
  if (problems.length > 0) return { problems };
  const zip = await zipFiles(plugin.files);
  if (zip.length > MAX_PACKAGE_BYTES) {
    return { problems: [`the package is ${zip.length} bytes; the limit is ${MAX_PACKAGE_BYTES}`] };
  }
  return { manifest: plugin.manifest, zip };
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { out: { type: 'string' } },
    allowPositionals: true,
  });
  if (positionals.length !== 1) {
    console.error('usage: npm run pack -- <directory> [--out <file.zip>]');
    process.exit(2);
  }
  const result = await pack(positionals[0]);
  if (result.problems) {
    for (const problem of result.problems) console.error(`  ✗ ${problem}`);
    process.exit(1);
  }
  const out = values.out ?? `${result.manifest.id}-${result.manifest.version}.zip`;
  await writeFile(out, result.zip);
  console.log(`${out}  ${result.zip.length} bytes`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
