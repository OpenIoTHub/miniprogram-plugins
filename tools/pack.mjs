#!/usr/bin/env node
// Compiles one mini program and packs it into the Dimina package that the app
// installs with "Install from file" (Profile → Mini programs).
//
//   npm run pack -- <directory> [--out <file.zip>]

import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { buildPackage } from './lib/package.mjs';
import { crossCheck, readPlugin, readReserved } from './lib/plugins.mjs';

/**
 * Checks, compiles and zips the mini program in `directory`. Resolves to
 * `{ declaration, zip, config }`, or `{ problems }` when it does not conform.
 */
export async function pack(directory) {
  const plugin = await readPlugin(resolve(directory));
  const problems = [...plugin.problems];
  if (plugin.declaration) {
    problems.push(...crossCheck([plugin], await readReserved()).get(plugin.declaration.id));
  }
  if (problems.length > 0) return { problems };
  const built = await buildPackage(plugin);
  if (built.problems) return built;
  return { declaration: plugin.declaration, zip: built.zip, config: built.config };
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
  const out = values.out ?? `${result.declaration.id}-${result.declaration.version}.zip`;
  await writeFile(out, result.zip);
  console.log(`${out}  ${result.config.appId} ${result.config.versionName}  ${result.zip.length} bytes`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
