#!/usr/bin/env node
// Builds the catalog that the app downloads: index.json (indexVersion 2), one
// Dimina package per mini program and its icon. Only plugins/ is published;
// examples/ is not.
//
//   npm run build -- [--out dist] [--previous <directory>]
//
// --previous is the catalog published before (a checkout of the dist branch).
// An older indexVersion (the HTML catalog, version 1) is not continued: those
// packages are not Dimina packages, so the Dimina catalog starts fresh. With a
// version-2 previous catalog, a mini program whose source changed must carry a
// higher version, an unchanged one keeps its published package, and packages of
// earlier versions stay available for apps that still hold an older index.

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { buildPackage, sourceDigest } from './lib/package.mjs';
import { crossCheck, pluginDirectories, readPlugin, readReserved } from './lib/plugins.mjs';
import { indexProblems, repoRoot, versionCodeOf } from './lib/standard.mjs';

export const INDEX_VERSION = 2;

/** The mini programs cannot be published as they are; `problems` says why. */
export class PublishError extends Error {
  constructor(problems) {
    super(problems.join('\n'));
    this.name = 'PublishError';
    this.problems = problems;
  }
}

async function readPrevious(directory, out) {
  if (!directory) return null;
  if (resolve(directory) === resolve(out)) {
    throw new Error('--previous and --out must be different directories');
  }
  const index = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8'));
  // dist still carries the pre-Dimina catalog (indexVersion 1, HTML packages).
  // Continuing it would refuse the publish, so the app keeps reading a catalog
  // it no longer accepts. Start the Dimina catalog instead of copying those
  // packages forward. A newer indexVersion is still an error: this builder
  // must not replace a catalog it does not understand.
  if (typeof index?.indexVersion === 'number' && index.indexVersion < INDEX_VERSION) {
    console.warn(
      `${directory}/index.json is indexVersion ${index.indexVersion}; ` +
        `publishing indexVersion ${INDEX_VERSION} as a new catalog`,
    );
    return null;
  }
  const problems = indexProblems(index);
  if (problems.length > 0) {
    throw new Error(`${directory}/index.json is not a catalog index: ${problems[0].message}`);
  }
  return { directory, index };
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Builds the catalog from `source` (a directory of mini programs) into `out`.
 * Throws a [PublishError] listing every problem when something cannot be published.
 */
export async function build({
  source = join(repoRoot, 'plugins'),
  out = join(repoRoot, 'dist'),
  previous: previousDirectory,
  reserved,
  now = new Date(),
} = {}) {
  reserved ??= await readReserved();
  const previous = await readPrevious(previousDirectory, out);
  const published = new Map(
    (previous?.index.plugins ?? []).map((entry) => [entry.declaration.id, entry]),
  );

  const plugins = [];
  for (const directory of await pluginDirectories(source)) {
    plugins.push(await readPlugin(directory));
  }
  const failures = [];
  for (const plugin of plugins) {
    failures.push(...plugin.problems.map((problem) => `${plugin.id}: ${problem}`));
  }
  const valid = plugins.filter((plugin) => plugin.declaration);
  for (const [id, problems] of crossCheck(valid, reserved)) {
    failures.push(...problems.map((problem) => `${id}: ${problem}`));
  }
  if (failures.length > 0) throw new PublishError(failures);

  await mkdir(join(out, 'packages'), { recursive: true });
  await mkdir(join(out, 'icons'), { recursive: true });

  const entries = [];
  for (const plugin of valid) {
    const { declaration, files, appId } = plugin;
    const { id, version } = declaration;
    const versionCode = versionCodeOf(version);
    const before = published.get(id);
    let entry;
    if (before && versionCode < before.versionCode) {
      failures.push(`${id}: version ${version} is lower than the published ${before.declaration.version}`);
      continue;
    } else if (before && versionCode === before.versionCode) {
      // Same version as published: the source must be the same, and the
      // published package stays exactly as it is.
      const digest = await sourceDigest(files);
      if (before.source?.sha256 !== digest || !isDeepStrictEqual(before.declaration, declaration)) {
        failures.push(`${id}: the files changed but the version is still ${version}; raise it`);
        continue;
      }
      const zip = await readFile(join(previous.directory, before.package.path));
      if (sha256(zip) !== before.package.sha256) {
        throw new Error(`${previous.directory}/${before.package.path} does not match its index entry`);
      }
      entry = { ...before, package: { ...before.package } };
      await writeFile(join(out, before.package.path), zip);
    } else {
      const built = await buildPackage(plugin);
      if (built.problems) {
        failures.push(...built.problems.map((problem) => `${id}: ${problem}`));
        continue;
      }
      const packagePath = `packages/${id}-${version}.zip`;
      await writeFile(join(out, packagePath), built.zip);
      entry = {
        declaration,
        appId,
        versionCode,
        package: { path: packagePath, sha256: sha256(built.zip), size: built.zip.length },
        source: { sha256: built.source },
      };
    }
    const iconPath = `icons/${id}-${version}.png`;
    await copyFile(files.get(declaration.icon), join(out, iconPath));
    entry.icon = iconPath;
    entries.push(entry);
  }
  if (failures.length > 0) throw new PublishError(failures);

  // Packages published earlier stay: an app may still hold the index that names them.
  if (previous) {
    for (const name of await readdir(join(previous.directory, 'packages'))) {
      await copyFile(join(previous.directory, 'packages', name), join(out, 'packages', name));
    }
  }

  entries.sort((a, b) => (a.declaration.id < b.declaration.id ? -1 : 1));
  const unchanged = previous && isDeepStrictEqual(previous.index.plugins, entries);
  const index = {
    indexVersion: INDEX_VERSION,
    generatedAt: unchanged ? previous.index.generatedAt : now.toISOString(),
    plugins: entries,
  };
  const problems = indexProblems(index);
  if (problems.length > 0) throw new Error(`the built index is invalid: ${problems[0].message}`);
  await writeFile(join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  return index;
}

async function main() {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, previous: { type: 'string' } },
  });
  let index;
  try {
    index = await build({ out: values.out, previous: values.previous });
  } catch (error) {
    if (!(error instanceof PublishError)) throw error;
    console.error('The catalog cannot be published:');
    for (const problem of error.problems) console.error(`  ✗ ${problem}`);
    process.exit(1);
  }
  for (const entry of index.plugins) {
    console.log(`${entry.declaration.id} ${entry.declaration.version}  ${entry.package.size} bytes`);
  }
  console.log(`${index.plugins.length} mini programs in the catalog.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
