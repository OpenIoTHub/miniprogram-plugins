// Reads mini program source directories and checks them against the standard
// and the submission rules.

import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { PNG } from 'pngjs';

import { libraryCopyProblems } from './libs.mjs';
import { bundleMcpFiles } from './mcp_bundle.mjs';
import {
  appIdOf,
  DECLARATION_FILE,
  declarationProblems,
  declarationSchema,
  formatProblem,
  globMatch,
  repoRoot,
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

/** The helper of this repository; every copy in a mini program must equal it. */
export const HELPER_FILE = 'oih.js';
export const HELPER_PATH = join(repoRoot, 'sdk', HELPER_FILE);
export const I18N_FILE = 'i18n.js';
export const I18N_PATH = join(repoRoot, 'sdk', I18N_FILE);

/** Shared HTTP device protocol. A mini program that ships it must copy this file. */
export const DEVICE_FILE = 'device.js';
export const DEVICE_PATH = join(repoRoot, 'sdk', DEVICE_FILE);

/** The link client. A mini program that ships it must copy this file. */
export const LINK_FILE = 'link.js';
export const LINK_PATH = join(repoRoot, 'sdk', LINK_FILE);

/** Files that tools leave behind and that never belong in a mini program. */
const JUNK = new Set(['.DS_Store', 'Thumbs.db']);

const pathPattern = new RegExp(declarationSchema.$defs.sourcePath.pattern);
const MAX_PATH = declarationSchema.$defs.sourcePath.maxLength;

/** Whether `path` may be the path of a file in a mini program or a package. */
export function isPackagePath(path) {
  return path.length <= MAX_PATH && pathPattern.test(path);
}

/**
 * Lists the files of a directory as `Map<path, absolute path>`, sorted by
 * path. Reports links and names a package cannot contain.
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
          `${path}: file names use letters, digits, ".", "_" and "-" and do not start with a dot`,
        );
      } else {
        files.set(path, target);
      }
    }
  }
  await walk(directory, '');
  return { files, problems };
}

/** Reads a JSON file of the mini program; reports why it cannot. */
async function readJson(files, path, problems) {
  if (!files.has(path)) {
    problems.push(`${path} is missing`);
    return null;
  }
  try {
    return JSON.parse(await readFile(files.get(path), 'utf8'));
  } catch (error) {
    problems.push(`${path} is not valid JSON: ${error.message}`);
    return null;
  }
}

/** The entry page of app.json: `entryPagePath`, else the first page. */
export function entryPageOf(app) {
  if (typeof app?.entryPagePath === 'string' && app.entryPagePath !== '') {
    return app.entryPagePath.replace(/^\//, '');
  }
  const first = Array.isArray(app?.pages) ? app.pages[0] : undefined;
  return typeof first === 'string' && first !== '' ? first.replace(/^\//, '') : null;
}

/**
 * Reads one mini program directory and checks it on its own: the declaration
 * against the standard, project.config.json and app.json against the
 * declaration, and the files against the submission rules.
 *
 * Returns `{ directory, id, declaration, declarationBytes, appId, entry,
 * files, bytes, problems }`; `declaration` is null when it could not be read.
 */
export async function readPlugin(directory) {
  const id = basename(directory);
  const { files, problems } = await listFiles(directory);
  const result = {
    directory,
    id,
    declaration: null,
    declarationBytes: null,
    appId: null,
    entry: null,
    files,
    bytes: 0,
    problems,
  };

  for (const absolute of files.values()) result.bytes += (await lstat(absolute)).size;
  if (files.size > SUBMISSION_MAX_FILES) {
    problems.push(`${files.size} files; a submitted mini program has at most ${SUBMISSION_MAX_FILES}`);
  }
  if (result.bytes > SUBMISSION_MAX_BYTES) {
    problems.push(
      `${result.bytes} bytes; a submitted mini program has at most ${SUBMISSION_MAX_BYTES}`,
    );
  }

  const declaration = await readJson(files, DECLARATION_FILE, problems);
  if (!declaration) return result;
  const found = declarationProblems(declaration, { closed: true });
  if (found.length > 0) {
    problems.push(...found.map((problem) => `${DECLARATION_FILE} ${formatProblem(problem)}`));
    return result;
  }
  result.declaration = declaration;
  result.declarationBytes = await readFile(files.get(DECLARATION_FILE));
  result.appId = appIdOf(declaration.id);

  if (declaration.id !== id) {
    problems.push(`the directory is named "${id}" but ${DECLARATION_FILE} has id "${declaration.id}"`);
  }
  for (const member of ['description', 'license', 'icon']) {
    if (declaration[member] === undefined) {
      problems.push(`${DECLARATION_FILE}: "${member}" is required for a submitted mini program`);
    }
  }

  const project = await readJson(files, 'project.config.json', problems);
  if (project && project.appid !== result.appId) {
    problems.push(
      `project.config.json: "appid" must be "${result.appId}" (the id with "_" for "."), not ${JSON.stringify(project.appid)}`,
    );
  }

  const app = await readJson(files, 'app.json', problems);
  if (app) {
    result.entry = entryPageOf(app);
    if (!result.entry) {
      problems.push('app.json: "pages" must list at least one page');
    } else {
      for (const extension of ['js', 'wxml']) {
        if (!files.has(`${result.entry}.${extension}`)) {
          problems.push(`the entry page "${result.entry}" has no ${result.entry}.${extension}`);
        }
      }
    }
  }

  if (declaration.icon !== undefined) {
    if (!files.has(declaration.icon)) {
      problems.push(`the icon "${declaration.icon}" is not in the directory`);
    } else {
      problems.push(...(await iconProblems(files.get(declaration.icon), declaration.icon)));
    }
  }
  problems.push(...(await helperProblems(files)));
  problems.push(...(await libraryCopyProblems(files)));
  if (declaration.mcp) problems.push(...(await mcpProblems(files, declaration.mcp)));
  return result;
}

/** The MCP entry exists, is JavaScript, and bundles with the modules it requires. */
async function mcpProblems(files, mcp) {
  const entry = mcp.entry;
  if (typeof entry !== 'string' || !entry.endsWith('.js')) {
    return ['oih.plugin.json: mcp.entry must be a .js file in the mini program'];
  }
  if (!files.has(entry)) return [`mcp entry "${entry}" is not in the directory`];
  const names = new Set();
  for (const [index, tool] of (mcp.tools ?? []).entries()) {
    if (names.has(tool.name)) return [`oih.plugin.json: mcp.tools[${index}] repeats "${tool.name}"`];
    names.add(tool.name);
    const params = new Set();
    for (const [p, param] of (tool.params ?? []).entries()) {
      if (params.has(param.name)) {
        return [`oih.plugin.json: mcp.tools[${index}].params[${p}] repeats "${param.name}"`];
      }
      params.add(param.name);
      if (param.name === 'device') {
        return [`oih.plugin.json: mcp tool "${tool.name}" must not declare a device parameter`];
      }
    }
  }
  try {
    await bundleMcpFiles(files, entry);
  } catch (error) {
    return [`mcp bundle: ${error.message}`];
  }
  return [];
}

/** Every file named oih.js must be the helper of this repository, unchanged. */
async function helperProblems(files) {
  const helper = await readFile(HELPER_PATH);
  const catalog = await readFile(I18N_PATH);
  const problems = [];
  for (const [path, absolute] of files) {
    if (basename(path) !== HELPER_FILE) continue;
    if (!(await readFile(absolute)).equals(helper)) {
      problems.push(`${path} differs from sdk/${HELPER_FILE}; copy the current one unchanged`);
    }
    const dir = dirname(path);
    const sibling = dir === '.' ? I18N_FILE : `${dir}/${I18N_FILE}`;
    const catalogCopy = files.get(sibling);
    if (!catalogCopy) {
      problems.push(`${sibling} is missing; copy sdk/${I18N_FILE} next to ${HELPER_FILE}`);
    } else if (!(await readFile(catalogCopy)).equals(catalog)) {
      problems.push(`${sibling} differs from sdk/${I18N_FILE}; copy the current one unchanged`);
    }
  }
  for (const [name, original] of [
    [DEVICE_FILE, DEVICE_PATH],
    [LINK_FILE, LINK_PATH],
  ]) {
    const copy = files.get(`utils/${name}`);
    if (copy && !(await readFile(copy)).equals(await readFile(original))) {
      problems.push(`utils/${name} differs from sdk/${name}; copy the current one unchanged`);
    }
  }
  return problems;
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

/** The models a declaration claims by name: its id and every rule that is exactly one model. */
function exactModels(declaration) {
  return txtRules(declaration)
    .filter((rule) => Object.keys(rule).length === 1 && rule.model && !rule.model.includes('*'))
    .map((rule) => rule.model);
}

/**
 * Checks the mini programs against each other and against the plugins built
 * into the app: every appId, every model and every mDNS type has one owner.
 *
 * `plugins` are results of [readPlugin] with a declaration. Returns
 * `Map<id, string[]>` with the problems of each mini program.
 */
export function crossCheck(plugins, reserved) {
  const problems = new Map(plugins.map((plugin) => [plugin.declaration.id, []]));
  const report = (id, message) => problems.get(id).push(message);

  const modelOwner = new Map(reserved.models.map((model) => [model, null]));
  const typeOwner = new Map(reserved.mdnsTypes.map((type) => [type, null]));
  const appIdOwner = new Map();
  const namespaceOwner = new Map();
  const owner = (id) => (id === null ? 'a plugin built into the app' : id);

  for (const { declaration } of plugins) {
    const appId = appIdOf(declaration.id);
    if (appIdOwner.has(appId) && appIdOwner.get(appId) !== declaration.id) {
      report(declaration.id, `appId "${appId}" already belongs to ${appIdOwner.get(appId)}`);
    } else {
      appIdOwner.set(appId, declaration.id);
    }
    if (declaration.mcp?.namespace) {
      const ns = declaration.mcp.namespace;
      if (namespaceOwner.has(ns) && namespaceOwner.get(ns) !== declaration.id) {
        report(declaration.id, `mcp.namespace "${ns}" already belongs to ${namespaceOwner.get(ns)}`);
      } else {
        namespaceOwner.set(ns, declaration.id);
      }
    }
    for (const model of new Set(exactModels(declaration))) {
      if (modelOwner.has(model)) {
        report(declaration.id, `model "${model}" already belongs to ${owner(modelOwner.get(model))}`);
      } else {
        modelOwner.set(model, declaration.id);
      }
    }
    for (const type of declaration.match?.mdnsTypes ?? []) {
      if (typeOwner.has(type)) {
        report(declaration.id, `mDNS type "${type}" already belongs to ${owner(typeOwner.get(type))}`);
      } else {
        typeOwner.set(type, declaration.id);
      }
    }
  }

  // A rule that only looks at the model must not reach into models owned by others.
  for (const { declaration } of plugins) {
    for (const rule of declaration.match?.txt ?? []) {
      if (Object.keys(rule).length !== 1 || !rule.model?.includes('*')) continue;
      for (const [model, id] of modelOwner) {
        if (id !== declaration.id && globMatch(rule.model, model)) {
          report(
            declaration.id,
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

/** reserved.json: the models and mDNS types of the plugins built into the app. */
export async function readReserved() {
  return JSON.parse(await readFile(join(repoRoot, 'reserved.json'), 'utf8'));
}
