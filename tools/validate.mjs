#!/usr/bin/env node
// Checks every mini program in plugins/ and examples/ against the standard and
// the submission rules, and compiles it; checks the shared libraries in libs/
// and every copy of them. Exits with 1 when anything is wrong.
//
//   npm run validate                      everything
//   npm run validate -- plugins/<id>      only the given directories (also libs/<name>)
//   npm run validate -- --no-compile      without running the compiler

import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { copiesOf, LIBS_DIR, libsRoot, listLibraries, readLibrary } from './lib/libs.mjs';
import { buildPackage } from './lib/package.mjs';
import { crossCheck, pluginDirectories, readPlugin, readReserved } from './lib/plugins.mjs';
import { repoRoot } from './lib/standard.mjs';

/** The library a directory under libs/ stands for (`net`, `protocols/mqtt`), or null. */
function libraryNameOf(directory) {
  const path = relative(libsRoot, directory);
  if (path === '' || path.startsWith('..') || resolve(libsRoot, path) !== directory) return null;
  return path.split(sep).join('/');
}

/**
 * Validates the given directories (all of plugins/, examples/ and libs/ by
 * default). Returns `{ plugins, libraries, problems }` where `problems` maps a
 * directory (relative to the repository) to its list of problems.
 */
export async function validate(directories, { compile = true } = {}) {
  const all = [
    ...(await pluginDirectories(join(repoRoot, 'plugins'))),
    ...(await pluginDirectories(join(repoRoot, 'examples'))),
  ];
  const given = (directories ?? []).map((d) => resolve(d));
  const libraries = new Set();
  for (const directory of given) {
    if (directory === resolve(libsRoot)) {
      for (const name of await listLibraries()) libraries.add(name);
    } else if (libraryNameOf(directory) !== null) {
      libraries.add(libraryNameOf(directory));
    }
  }
  const selected = given.length
    ? given.filter((directory) => directory !== resolve(libsRoot) && libraryNameOf(directory) === null)
    : all;
  if (!given.length) for (const name of await listLibraries()) libraries.add(name);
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
    for (const name of copiesOf(plugin.files).libraries.keys()) libraries.add(name);
    const found = [...plugin.problems, ...(conflicts.get(plugin.declaration?.id) ?? [])];
    if (found.length === 0 && compile) {
      const built = await buildPackage(plugin);
      if (built.problems) found.push(...built.problems);
    }
    if (found.length > 0) problems.set(relative(repoRoot, directory) || '.', found);
  }

  const known = new Set(await listLibraries());
  for (const name of [...libraries].sort()) {
    // A copy of a library that does not exist is reported with the mini program.
    if (!known.has(name)) continue;
    const library = await readLibrary(name);
    if (library.problems.length > 0) problems.set(`${LIBS_DIR}/${name}`, library.problems);
  }
  return { plugins, libraries: [...libraries].filter((name) => known.has(name)).sort(), problems };
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { 'no-compile': { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  const { plugins, libraries, problems } = await validate(positionals, {
    compile: !values['no-compile'],
  });
  for (const [directory, found] of problems) {
    console.error(`\n${directory}`);
    for (const problem of found) console.error(`  ✗ ${problem}`);
  }
  if (problems.size > 0) {
    console.error(
      `\n${problems.size} of ${plugins.length} mini programs and ${libraries.length} libraries have problems.`,
    );
    process.exit(1);
  }
  console.log(
    `${plugins.length} mini programs conform to the standard; ${libraries.length} libraries are in order.`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
