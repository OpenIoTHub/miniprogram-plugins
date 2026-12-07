// Reads mini program directories and checks them against the submission rules.

import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { PNG } from 'pngjs';

import {
  API_LEVEL,
  formatProblem,
  globMatch,
  manifestProblems,
  manifestSchema,
  txtRules,
} from './standard.mjs';

/** Limits of the standard: a host refuses packages beyond them. */
export const MAX_PACKAGE_BYTES = 16 << 20;
export const MAX_UNPACKED_BYTES = 64 << 20;
export const MAX_FILES = 2000;

/** Limits for mini programs submitted to this repository. */
export const SUBMISSION_MAX_BYTES = 8 << 20;
export const SUBMISSION_MAX_FILES = 500;
export const ICON_MIN_SIDE = 96;
export const ICON_MAX_SIDE = 512;
export const ICON_MAX_BYTES = 100 << 10;

/** Files that tools leave behind and that never belong in a package. */
const JUNK = new Set(['.DS_Store', 'Thumbs.db']);

const packagePathPattern = new RegExp(manifestSchema.$defs.packagePath.allOf[0].pattern);
const hostPrefixPattern = new RegExp(manifestSchema.$defs.packagePath.allOf[1].not.pattern);

/** Whether `path` may be the path of a file inside a package. */
export function isPackagePath(path) {
  return path.length <= 255 && packagePathPattern.test(path) && !hostPrefixPattern.test(path);
}

/**
 * Lists the files of a mini program directory as `Map<path, absolute path>`,
 * sorted by path. Reports links and names a package cannot contain.
 */
export async function listFiles(directory) {
  const files = new Map();
  const problems = [];
  async function walk(absolute, relative) {
    const entries = await readdir(absolute, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (JUNK.has(entry.name)) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const target = join(absolute, entry.name);
      if (entry.isSymbolicLink()) {
        problems.push(`${path}: symbolic links cannot be packaged`);
      } else if (entry.isDirectory()) {
        await walk(target, path);
      } else if (!entry.isFile()) {
        problems.push(`${path}: not a regular file`);
      } else if (!isPackagePath(path)) {
        problems.push(
          `${path}: file names use letters, digits, ".", "_" and "-", do not start with a dot, and "_oih" is reserved`,
        );
      } else {
        files.set(path, target);
      }
    }
  }
  await walk(directory, '');
  return { files, problems };
}

/**
 * Reads one mini program directory and checks it on its own:
 * the manifest against the standard, and the package against the submission rules.
 *
 * Returns `{ directory, id, manifest, files, bytes, problems }`; `manifest` is
 * null when it could not be read.
 */
export async function readPlugin(directory) {
  const id = basename(directory);
  const { files, problems } = await listFiles(directory);
  const result = { directory, id, manifest: null, files, bytes: 0, problems };

  for (const absolute of files.values()) result.bytes += (await lstat(absolute)).size;
  if (files.size > SUBMISSION_MAX_FILES) {
    problems.push(`${files.size} files; a submitted mini program has at most ${SUBMISSION_MAX_FILES}`);
  }
  if (result.bytes > SUBMISSION_MAX_BYTES) {
    problems.push(
      `${result.bytes} bytes; a submitted mini program has at most ${SUBMISSION_MAX_BYTES}`,
    );
  }

  if (!files.has('manifest.json')) {
    problems.push('manifest.json is missing');
    return result;
  }
  let manifest;
  try {
    manifest = JSON.parse(await readFile(files.get('manifest.json'), 'utf8'));
  } catch (error) {
    problems.push(`manifest.json is not valid JSON: ${error.message}`);
    return result;
  }
  const found = manifestProblems(manifest, { closed: true });
  if (found.length > 0) {
    problems.push(...found.map((problem) => `manifest.json ${formatProblem(problem)}`));
    return result;
  }
  result.manifest = manifest;

  if (manifest.id !== id) {
    problems.push(`the directory is named "${id}" but manifest.json has id "${manifest.id}"`);
  }
  if (manifest.apiLevel > API_LEVEL) {
    problems.push(`apiLevel ${manifest.apiLevel} is newer than this repository (${API_LEVEL})`);
  }
  for (const member of ['description', 'license', 'icon']) {
    if (manifest[member] === undefined) {
      problems.push(`manifest.json: "${member}" is required for a submitted mini program`);
    }
  }
  const entry = manifest.entry ?? manifestSchema.properties.entry.default;
  if (!files.has(entry)) problems.push(`the entry page "${entry}" is not in the directory`);
  if (manifest.icon !== undefined) {
    if (!files.has(manifest.icon)) {
      problems.push(`the icon "${manifest.icon}" is not in the directory`);
    } else {
      problems.push(...(await iconProblems(files.get(manifest.icon), manifest.icon)));
    }
  }
  return result;
}

async function iconProblems(absolute, path) {
  const bytes = await readFile(absolute);
  let image;
  try {
    image = PNG.sync.read(bytes);
  } catch (error) {
    return [`${path}: not a PNG image (${error.message})`];
  }
  const problems = [];
  if (image.width !== image.height) {
    problems.push(`${path}: ${image.width}×${image.height}; the icon must be square`);
  }
  if (image.width < ICON_MIN_SIDE || image.width > ICON_MAX_SIDE) {
    problems.push(
      `${path}: ${image.width} pixels wide; the icon is ${ICON_MIN_SIDE} to ${ICON_MAX_SIDE} pixels`,
    );
  }
  if (bytes.length > ICON_MAX_BYTES) {
    problems.push(`${path}: ${bytes.length} bytes; the icon is at most ${ICON_MAX_BYTES} bytes`);
  }
  return problems;
}

/** The models a manifest claims by name: its id and every rule that is exactly one model. */
function exactModels(manifest) {
  return txtRules(manifest)
    .filter((rule) => Object.keys(rule).length === 1 && rule.model && !rule.model.includes('*'))
    .map((rule) => rule.model);
}

/**
 * Checks the mini programs against each other and against the plugins built
 * into the app: every model and every mDNS type has one owner.
 *
 * `plugins` are results of [readPlugin] with a manifest. Returns
 * `Map<id, string[]>` with the problems of each mini program.
 */
export function crossCheck(plugins, reserved) {
  const problems = new Map(plugins.map((plugin) => [plugin.manifest.id, []]));
  const report = (id, message) => problems.get(id).push(message);

  const modelOwner = new Map(reserved.models.map((model) => [model, null]));
  const typeOwner = new Map(reserved.mdnsTypes.map((type) => [type, null]));
  const owner = (id) => (id === null ? 'a plugin built into the app' : id);

  for (const { manifest } of plugins) {
    for (const model of new Set(exactModels(manifest))) {
      if (modelOwner.has(model)) {
        report(manifest.id, `model "${model}" already belongs to ${owner(modelOwner.get(model))}`);
      } else {
        modelOwner.set(model, manifest.id);
      }
    }
    for (const type of manifest.match?.mdnsTypes ?? []) {
      if (typeOwner.has(type)) {
        report(manifest.id, `mDNS type "${type}" already belongs to ${owner(typeOwner.get(type))}`);
      } else {
        typeOwner.set(type, manifest.id);
      }
    }
  }

  // A rule that only looks at the model must not reach into models owned by others.
  for (const { manifest } of plugins) {
    for (const rule of manifest.match?.txt ?? []) {
      if (Object.keys(rule).length !== 1 || !rule.model?.includes('*')) continue;
      for (const [model, id] of modelOwner) {
        if (id !== manifest.id && globMatch(rule.model, model)) {
          report(
            manifest.id,
            `TXT rule model=${rule.model} also matches "${model}", which belongs to ${owner(id)}`,
          );
        }
      }
    }
  }
  return problems;
}

/** The mini program directories directly under `parent`, sorted by name. */
export async function pluginDirectories(parent) {
  const entries = await readdir(parent, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => join(parent, entry.name))
    .sort();
}
