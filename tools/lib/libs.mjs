#!/usr/bin/env node
// The shared libraries of this repository (libs/) and their copies in mini
// programs. A library is a directory libs/<name>/ (a protocol family:
// libs/protocols/<name>/) with a lib.json; a mini program that uses it copies
// the whole directory, unchanged, to utils/libs/<name>/ (utils/libs/protocols/
// <name>/) and requires its files by a relative path. docs/LIBS.md.
//
//   node tools/lib/libs.mjs list                          the libraries and their versions
//   node tools/lib/libs.mjs add <directory> <name>...     copy libraries (and what they require) into one mini program
//   node tools/lib/libs.mjs update <directory>            copy the current version of every library it already has

import { readFileSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { declarationSchema, repoRoot } from './standard.mjs';

/** Where the libraries are, relative to the repository. */
export const LIBS_DIR = 'libs';
/** Where a mini program keeps its copies, relative to its directory. */
export const COPIES_DIR = 'utils/libs';
/** The directory of the protocol families inside LIBS_DIR and COPIES_DIR. */
export const PROTOCOLS = 'protocols';
/** The description of a library, at the root of its directory. */
export const LIB_FILE = 'lib.json';

/** Names a library file cannot have: the validator checks these as copies of sdk/. */
const SDK_NAMES = new Set(['oih.js', 'i18n.js']);
const JUNK = new Set(['.DS_Store', 'Thumbs.db']);
const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const VERSION = new RegExp(declarationSchema.properties.version.pattern);
const pathPattern = new RegExp(declarationSchema.$defs.sourcePath.pattern);
const MAX_PATH = declarationSchema.$defs.sourcePath.maxLength;

export const libsRoot = join(repoRoot, LIBS_DIR);

/** `net` → libs/net; `protocols/mqtt` → libs/protocols/mqtt. */
export function libraryDirectory(name, root = libsRoot) {
  return join(root, ...name.split('/'));
}

/** Whether `name` is the name of a library: `net`, or `protocols/<name>` for a protocol family. */
export function isLibraryName(name) {
  const parts = String(name).split('/');
  if (parts.length === 1) return NAME.test(parts[0]) && parts[0] !== PROTOCOLS;
  return parts.length === 2 && parts[0] === PROTOCOLS && NAME.test(parts[1]);
}

/** The files of a directory as `Map<path, absolute path>`, and what a package cannot hold. */
async function walk(directory) {
  const files = new Map();
  const problems = [];
  async function visit(absolute, relative) {
    const entries = await readdir(absolute, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (JUNK.has(entry.name)) continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const target = join(absolute, entry.name);
      if (entry.isSymbolicLink()) {
        problems.push(`${path}: symbolic links cannot be packaged`);
      } else if (entry.isDirectory()) {
        await visit(target, path);
      } else if (!entry.isFile()) {
        problems.push(`${path}: not a regular file`);
      } else {
        files.set(path, target);
      }
    }
  }
  await visit(directory, '');
  return { files, problems };
}

/**
 * The lines of a JavaScript source that hold a BigInt literal (`0n`, `0xffn`).
 * Comments, strings and template literals are skipped. A runtime without
 * BigInt cannot even parse such a file, so libraries make BigInts only through
 * `BigInt()` calls (docs/LIBS.md 2).
 */
export function bigIntLiteralLines(source) {
  const lines = [];
  let line = 1;
  let i = 0;
  const text = String(source);
  const skipQuoted = (quote) => {
    i++;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\') i++;
      else if (text[i] === '\n') line++;
      i++;
    }
    i++;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') {
      line++;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') line++;
        i++;
      }
      i += 2;
    } else if (c === "'" || c === '"' || c === '`') {
      skipQuoted(c);
    } else if (/[A-Za-z_$]/.test(c)) {
      while (i < text.length && /[\w$]/.test(text[i])) i++;
    } else if (/[0-9]/.test(c)) {
      const match = /^(?:0[xXoObB][0-9a-fA-F_]+|[0-9][0-9_]*)(n?)/.exec(text.slice(i, i + 64));
      if (match[1] === 'n' && !/[\w$]/.test(text[i + match[0].length] ?? '') && !lines.includes(line)) {
        lines.push(line);
      }
      i += match[0].length;
      while (i < text.length && /[\w$.]/.test(text[i])) i++;
    } else {
      i++;
    }
  }
  return lines;
}

/** The names of all libraries of the repository, sorted: `bytes`, `net`, …, `protocols/mqtt`, … */
export async function listLibraries(root = libsRoot) {
  const names = [];
  const directories = async (directory) => {
    try {
      return (await readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  };
  for (const name of await directories(root)) {
    if (name !== PROTOCOLS) names.push(name);
  }
  for (const name of await directories(join(root, PROTOCOLS))) names.push(`${PROTOCOLS}/${name}`);
  return names;
}

/**
 * Reads one library of the repository and checks it: lib.json, the file
 * names. Returns `{ name, directory, files, meta, problems }`; `files` is
 * `Map<path, absolute path>` and `meta` the parsed lib.json (or null).
 */
export async function readLibrary(name, root = libsRoot) {
  const directory = libraryDirectory(name, root);
  const result = { name, directory, files: new Map(), meta: null, problems: [] };
  if (!isLibraryName(name)) {
    result.problems.push(`"${name}" is not a library name: lower-case letters, digits and "-"`);
  }
  let listed;
  try {
    listed = await walk(directory);
  } catch (error) {
    result.problems.push(`${LIBS_DIR}/${name} cannot be read (${error.code ?? error.message})`);
    return result;
  }
  result.files = listed.files;
  result.problems.push(...listed.problems);
  for (const path of listed.files.keys()) {
    const copied = `${COPIES_DIR}/${name}/${path}`;
    if (path.length > MAX_PATH || !pathPattern.test(path) || copied.length > MAX_PATH) {
      result.problems.push(
        `${path}: file names use letters, digits, ".", "_" and "-", do not start with a dot, and fit into a package path`,
      );
    }
    const base = path.slice(path.lastIndexOf('/') + 1);
    if (SDK_NAMES.has(base)) {
      result.problems.push(`${path}: ${base} is the name of a file of sdk/; choose another name`);
    }
    if (path.endsWith('.js')) {
      const found = bigIntLiteralLines(await readFile(listed.files.get(path), 'utf8'));
      if (found.length > 0) {
        result.problems.push(
          `${path}: BigInt literal on line ${found.join(', ')}; make the number with BigInt() so the file still loads without BigInt`,
        );
      }
    }
  }

  if (!listed.files.has(LIB_FILE)) {
    result.problems.push(`${LIB_FILE} is missing`);
    return result;
  }
  let meta;
  try {
    meta = JSON.parse(await readFile(listed.files.get(LIB_FILE), 'utf8'));
  } catch (error) {
    result.problems.push(`${LIB_FILE} is not valid JSON: ${error.message}`);
    return result;
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    result.problems.push(`${LIB_FILE} must be a JSON object`);
    return result;
  }
  const own = name.split('/').at(-1);
  if (meta.name !== own) {
    result.problems.push(`${LIB_FILE}: "name" must be "${own}", the name of the directory`);
  }
  if (typeof meta.version !== 'string' || !VERSION.test(meta.version)) {
    result.problems.push(`${LIB_FILE}: "version" must be major.minor.patch, each part 0 to 999`);
  }
  if (typeof meta.description !== 'string' || meta.description.trim() === '' || meta.description.length > 500) {
    result.problems.push(`${LIB_FILE}: "description" is a text of 1 to 500 characters`);
  }
  if (meta.requires !== undefined) {
    if (!Array.isArray(meta.requires) || !meta.requires.every((item) => isLibraryName(item))) {
      result.problems.push(`${LIB_FILE}: "requires" lists names of libraries`);
    } else {
      const known = new Set(await listLibraries(root));
      for (const required of meta.requires) {
        if (required === name) result.problems.push(`${LIB_FILE}: a library does not require itself`);
        else if (!known.has(required)) {
          result.problems.push(`${LIB_FILE}: requires "${required}", which is not in ${LIBS_DIR}/`);
        }
      }
    }
  }
  result.meta = meta;
  return result;
}

/** The libraries a library needs, itself included, in the order to copy them. */
async function withRequired(names, root) {
  const order = [];
  const visit = async (name) => {
    if (order.includes(name)) return;
    order.push(name);
    const { meta } = await readLibrary(name, root);
    for (const required of Array.isArray(meta?.requires) ? meta.requires : []) await visit(required);
  };
  for (const name of names) await visit(name);
  return order;
}

/**
 * The copies of libraries among the files of a mini program (`Map<path,
 * absolute path>`): `{ libraries: Map<name, Map<path in the library,
 * absolute path>>, problems }`. Files right under utils/libs/ (or
 * utils/libs/protocols/) belong to no library and are problems.
 */
export function copiesOf(files) {
  const libraries = new Map();
  const problems = [];
  const prefix = `${COPIES_DIR}/`;
  for (const [path, absolute] of files) {
    if (!path.startsWith(prefix)) continue;
    const parts = path.slice(prefix.length).split('/');
    const depth = parts[0] === PROTOCOLS ? 2 : 1;
    if (parts.length <= depth) {
      problems.push(`${path}: ${COPIES_DIR}/ only holds copies of libraries, each in its own directory`);
      continue;
    }
    const name = parts.slice(0, depth).join('/');
    if (!libraries.has(name)) libraries.set(name, new Map());
    libraries.get(name).set(parts.slice(depth).join('/'), absolute);
  }
  return { libraries, problems };
}

/**
 * Problems of the library copies of a mini program: every directory under
 * utils/libs/ is a library of this repository, copied whole and unchanged,
 * and the libraries it requires are copied too. A mini program without
 * utils/libs/ has none.
 */
export async function libraryCopyProblems(files, root = libsRoot) {
  const { libraries, problems } = copiesOf(files);
  if (libraries.size === 0) return problems;
  const known = new Set(await listLibraries(root));
  for (const [name, copy] of libraries) {
    const where = `${COPIES_DIR}/${name}`;
    if (!known.has(name)) {
      problems.push(`${where} is not a library of this repository (there is no ${LIBS_DIR}/${name})`);
      continue;
    }
    const library = await readLibrary(name, root);
    const version = library.meta?.version;
    const copied = copy.has(LIB_FILE) ? await readJsonOrNull(copy.get(LIB_FILE)) : null;
    if (version && copied?.version !== version) {
      problems.push(
        `${where} is version ${copied?.version ?? '(none)'}, ${LIBS_DIR}/${name} is ${version}: copy the whole directory again`,
      );
    } else {
      const paths = [...new Set([...library.files.keys(), ...copy.keys()])].sort();
      for (const path of paths) {
        if (!copy.has(path)) {
          problems.push(`${where}/${path} is missing; copy ${LIBS_DIR}/${name} whole`);
        } else if (!library.files.has(path)) {
          problems.push(`${where}/${path} is not part of ${LIBS_DIR}/${name}; keep your own files outside ${COPIES_DIR}/`);
        } else if (!(await readFile(copy.get(path))).equals(await readFile(library.files.get(path)))) {
          problems.push(`${where}/${path} differs from ${LIBS_DIR}/${name}/${path}; copy it unchanged`);
        }
      }
    }
    for (const required of Array.isArray(library.meta?.requires) ? library.meta.requires : []) {
      if (!libraries.has(required)) {
        problems.push(`${where} requires ${COPIES_DIR}/${required}; copy ${LIBS_DIR}/${required} too`);
      }
    }
  }
  return problems;
}

async function readJsonOrNull(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Problems of every library of the repository: `Map<"libs/<name>", string[]>`, only those with problems. */
export async function allLibraryProblems(root = libsRoot) {
  const problems = new Map();
  for (const name of await listLibraries(root)) {
    const library = await readLibrary(name, root);
    if (library.problems.length > 0) problems.set(`${LIBS_DIR}/${name}`, library.problems);
  }
  return problems;
}

/**
 * Copies libraries, and the libraries they require, into the mini program in
 * `directory`, replacing the copies it has. Returns the names copied.
 */
export async function addLibraries(directory, names, root = libsRoot) {
  const known = new Set(await listLibraries(root));
  for (const name of names) {
    if (!known.has(name)) throw new Error(`there is no library ${LIBS_DIR}/${name}`);
  }
  const all = await withRequired(names, root);
  for (const name of all) {
    const target = join(directory, ...COPIES_DIR.split('/'), ...name.split('/'));
    await rm(target, { recursive: true, force: true });
    await mkdir(dirname(target), { recursive: true });
    const { files } = await walk(libraryDirectory(name, root));
    for (const [path, absolute] of files) {
      const destination = join(target, ...path.split('/'));
      await mkdir(dirname(destination), { recursive: true });
      await cp(absolute, destination);
    }
  }
  return all;
}

/** The libraries a mini program has copies of. */
export async function copiedLibraries(directory) {
  const base = join(directory, ...COPIES_DIR.split('/'));
  try {
    await lstat(base);
  } catch {
    return [];
  }
  const { files } = await walk(base);
  const prefixed = new Map([...files].map(([path, absolute]) => [`${COPIES_DIR}/${path}`, absolute]));
  return [...copiesOf(prefixed).libraries.keys()];
}

/**
 * One mini-program context. Relative requires share its module cache, so a
 * test can reach the same module a protocol required. `globals` become
 * globals of the module (`wx`).
 */
export function openLibraries(globals = {}, root = libsRoot) {
  const cache = new Map();
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Uint8Array,
    ArrayBuffer,
    DataView,
    ...globals,
  });
  function load(absolute) {
    if (cache.has(absolute)) return cache.get(absolute).exports;
    const module = { exports: {} };
    cache.set(absolute, module);
    const source = readFileSync(absolute, 'utf8');
    const wrapper = vm.runInContext(`(function (module, exports, require) {${source}\n})`, context, {
      filename: absolute,
    });
    wrapper(module, module.exports, (spec) => {
      if (!spec.startsWith('.')) throw new Error(`only relative requires: ${spec} in ${absolute}`);
      let target = resolve(dirname(absolute), spec);
      if (!target.endsWith('.js')) target += '.js';
      return load(target);
    });
    return module.exports;
  }
  return (path) => load(resolve(root, path));
}

/**
 * Loads a module of a library the way a mini program does (CommonJS, relative
 * requires inside libs/) for tests and tools. `path` is relative to libs/,
 * such as `net/index.js`.
 */
export function requireLibrary(path, globals = {}, root = libsRoot) {
  return openLibraries(globals, root)(path);
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'list') {
    for (const name of await listLibraries()) {
      const library = await readLibrary(name);
      const mark = library.problems.length > 0 ? `  ✗ ${library.problems.join('; ')}` : '';
      console.log(`${name} ${library.meta?.version ?? '?'}  ${library.meta?.description ?? ''}${mark}`);
    }
    return 0;
  }
  if (command === 'add' && rest.length >= 2) {
    const [directory, ...names] = rest;
    const copied = await addLibraries(resolve(directory), names);
    console.log(`Copied ${copied.map((name) => `${LIBS_DIR}/${name}`).join(', ')} to ${directory}/${COPIES_DIR}/`);
    return 0;
  }
  if (command === 'update' && rest.length === 1) {
    const names = await copiedLibraries(resolve(rest[0]));
    if (names.length === 0) {
      console.log(`${rest[0]} has no copies of libraries`);
      return 0;
    }
    const copied = await addLibraries(resolve(rest[0]), names);
    console.log(`Copied ${copied.map((name) => `${LIBS_DIR}/${name}`).join(', ')} to ${rest[0]}/${COPIES_DIR}/`);
    return 0;
  }
  console.error('usage: node tools/lib/libs.mjs list');
  console.error('       node tools/lib/libs.mjs add <mini program directory> <library>...');
  console.error('       node tools/lib/libs.mjs update <mini program directory>');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
