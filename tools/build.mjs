#!/usr/bin/env node
// Builds the catalog that the app downloads: index.json, one zip per mini
// program and its icon. Only plugins/ is published; examples/ is not.
//
//   npm run build -- [--out dist] [--previous <directory>]
//
// --previous is the catalog published before (a checkout of the dist branch).
// With it, a mini program whose files changed must carry a higher version, an
// unchanged one keeps its published zip, and zips of earlier versions stay
// available for apps that still hold an older index.

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import semver from 'semver';

import { crossCheck, MAX_PACKAGE_BYTES, pluginDirectories, readPlugin } from './lib/plugins.mjs';
import { indexProblems, repoRoot } from './lib/standard.mjs';
import { unzip, zipFiles } from './lib/zip.mjs';

export const INDEX_VERSION = 1;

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
  const problems = indexProblems(index);
  if (problems.length > 0) {
    throw new Error(`${directory}/index.json is not a catalog index: ${problems[0].message}`);
  }
  return { directory, index };
}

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
  reserved ??= JSON.parse(await readFile(join(repoRoot, 'reserved.json'), 'utf8'));
  const previous = await readPrevious(previousDirectory, out);
  const published = new Map(
    (previous?.index.plugins ?? []).map((entry) => [entry.manifest.id, entry]),
  );

  const plugins = [];
  for (const directory of await pluginDirectories(source)) {
    plugins.push(await readPlugin(directory));
  }
  const failures = [];
  for (const plugin of plugins) {
    failures.push(...plugin.problems.map((problem) => `${plugin.id}: ${problem}`));
  }
  const valid = plugins.filter((plugin) => plugin.manifest);
  for (const [id, problems] of crossCheck(valid, reserved)) {
    failures.push(...problems.map((problem) => `${id}: ${problem}`));
  }
  if (failures.length > 0) throw new PublishError(failures);

  await mkdir(join(out, 'packages'), { recursive: true });
  await mkdir(join(out, 'icons'), { recursive: true });

  const entries = [];
  for (const { manifest, files } of valid) {
    const { id, version } = manifest;
    const packagePath = `packages/${id}-${version}.zip`;
    const before = published.get(id);
    let zip;
    if (before && semver.lt(version, before.manifest.version)) {
      failures.push(`${id}: version ${version} is lower than the published ${before.manifest.version}`);
      continue;
    } else if (before && before.manifest.version === version) {
      // Same version as published: the files must be the same too.
      zip = await readFile(join(previous.directory, before.package.path));
      const publishedFiles = await unzip(zip);
      const same =
        publishedFiles.size === files.size &&
        (await Promise.all(
          [...files].map(async ([path, absolute]) =>
            publishedFiles.get(path)?.equals(await readFile(absolute)),
          ),
        )).every(Boolean);
      if (!same) {
        failures.push(`${id}: the files changed but the version is still ${version}; raise it`);
        continue;
      }
    } else {
      zip = await zipFiles(files);
    }
    if (zip.length > MAX_PACKAGE_BYTES) {
      failures.push(`${id}: the package is ${zip.length} bytes; the limit is ${MAX_PACKAGE_BYTES}`);
      continue;
    }
    await writeFile(join(out, packagePath), zip);
    const iconPath = `icons/${id}-${version}.png`;
    await copyFile(files.get(manifest.icon), join(out, iconPath));
    entries.push({
      manifest,
      package: {
        path: packagePath,
        sha256: createHash('sha256').update(zip).digest('hex'),
        size: zip.length,
      },
      icon: iconPath,
    });
  }
  if (failures.length > 0) throw new PublishError(failures);

  // Packages published earlier stay: an app may still hold the index that names them.
  if (previous) {
    for (const name of await readdir(join(previous.directory, 'packages'))) {
      await copyFile(join(previous.directory, 'packages', name), join(out, 'packages', name));
    }
  }

  entries.sort((a, b) => (a.manifest.id < b.manifest.id ? -1 : 1));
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
    console.log(`${entry.manifest.id} ${entry.manifest.version}  ${entry.package.size} bytes`);
  }
  console.log(`${index.plugins.length} mini programs in the catalog.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
