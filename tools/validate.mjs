#!/usr/bin/env node
// Checks every mini program in plugins/ and examples/ against the standard and
// the submission rules, and compiles it. Exits with 1 when anything is wrong.
//
//   npm run validate                      everything
//   npm run validate -- plugins/<id>      only the given directories
//   npm run validate -- --no-compile      without running the compiler

import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { buildPackage } from './lib/package.mjs';
import { crossCheck, pluginDirectories, readPlugin, readReserved } from './lib/plugins.mjs';
import { repoRoot } from './lib/standard.mjs';

/**
 * Validates the given directories (all of plugins/ and examples/ by default).
 * Returns `{ plugins, problems }` where `problems` maps a directory (relative
 * to the repository) to its list of problems.
 */
export async function validate(directories, { compile = true } = {}) {
  const all = [
    ...(await pluginDirectories(join(repoRoot, 'plugins'))),
    ...(await pluginDirectories(join(repoRoot, 'examples'))),
  ];
  const selected = directories?.length ? directories.map((d) => resolve(d)) : all;
  const reserved = await readReserved();

  // Ownership of appIds, models and mDNS types is checked across the whole
  // repository, also when only some directories were asked for.
  const everything = new Map();
  for (const directory of new Set([...all, ...selected])) {
    everything.set(directory, await readPlugin(directory));
  }
  const conflicts = crossCheck(
    [...everything.values()].filter((plugin) => plugin.declaration),
    reserved,
  );

  const problems = new Map();
  const plugins = [];
  for (const directory of selected) {
    const plugin = everything.get(directory);
    plugins.push(plugin);
    const found = [...plugin.problems, ...(conflicts.get(plugin.declaration?.id) ?? [])];
    if (found.length === 0 && compile) {
      const built = await buildPackage(plugin);
      if (built.problems) found.push(...built.problems);
    }
    if (found.length > 0) problems.set(relative(repoRoot, directory) || '.', found);
  }
  return { plugins, problems };
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { 'no-compile': { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  const { plugins, problems } = await validate(positionals, { compile: !values['no-compile'] });
  for (const [directory, found] of problems) {
    console.error(`\n${directory}`);
    for (const problem of found) console.error(`  ✗ ${problem}`);
  }
  if (problems.size > 0) {
    console.error(`\n${problems.size} of ${plugins.length} mini programs have problems.`);
    process.exit(1);
  }
  console.log(`${plugins.length} mini programs conform to the standard.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
