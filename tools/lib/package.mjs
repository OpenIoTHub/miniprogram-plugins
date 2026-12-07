// The Dimina package of a mini program (STANDARD.md 3.3): config.json, the
// declaration, the icon and the output of dmcc, zipped the same way every time.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { compile } from './compile.mjs';
import { bundleMcpFiles } from './mcp_bundle.mjs';
import {
  isPackagePath,
  listFiles,
  MAX_FILES,
  MAX_PACKAGE_BYTES,
  MAX_UNPACKED_BYTES,
} from './plugins.mjs';
import { DECLARATION_FILE, localize, versionCodeOf } from './standard.mjs';
import { unzip, zipFiles } from './zip.mjs';

/** Name of the Dimina configuration at the root of a package. */
export const CONFIG_FILE = 'config.json';
/** Name of the icon at the root of a package. */
export const ICON_FILE = 'oih.icon.png';
/** Files dmcc must have written for the main package. */
export const REQUIRED_OUTPUT = ['main/app-config.json', 'main/logic.js'];

/** The bundled MCP service, present when the declaration has `mcp`. */
export const MCP_BUNDLE = 'mcp/bundle.js';

/** The config.json Dimina reads to install a package. */
export function diminaConfig({ declaration, appId, entry }) {
  return {
    appId,
    name: localize(declaration.name, 'en'),
    path: entry,
    versionCode: versionCodeOf(declaration.version),
    versionName: declaration.version,
  };
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Digest of the source files of a mini program (`Map<path, absolute path>`):
 * SHA-256 of one line `<path>\0<SHA-256 of the file>\n` per file, in path
 * order. The catalog keeps it to tell a changed source from an unchanged one,
 * whatever the compiler makes of it.
 */
export async function sourceDigest(files) {
  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    hash.update(`${path}\0${sha256(await readFile(files.get(path)))}\n`);
  }
  return hash.digest('hex');
}

/**
 * Problems of a package's files (`Map<path, Buffer>`) against the rules a host
 * applies: paths, limits, config.json and the output of the main package.
 */
export function packageProblems(files, { appId, versionCode } = {}) {
  const problems = [];
  let unpacked = 0;
  for (const [path, bytes] of files) {
    unpacked += bytes.length;
    if (!isPackagePath(path)) problems.push(`${path}: not a valid path in a package`);
  }
  if (files.size > MAX_FILES) problems.push(`${files.size} files; a package has at most ${MAX_FILES}`);
  if (unpacked > MAX_UNPACKED_BYTES) {
    problems.push(`${unpacked} bytes unpacked; a package has at most ${MAX_UNPACKED_BYTES}`);
  }
  for (const path of REQUIRED_OUTPUT) {
    if (!files.has(path)) problems.push(`${path} is missing: the compiler did not build the main package`);
  }
  let config = null;
  try {
    config = JSON.parse(files.get(CONFIG_FILE)?.toString('utf8') ?? 'null');
  } catch {
    // reported below
  }
  if (config === null || typeof config !== 'object') {
    problems.push(`${CONFIG_FILE} is missing or not a JSON object`);
  } else {
    if (appId !== undefined && config.appId !== appId) {
      problems.push(`${CONFIG_FILE}: appId is ${JSON.stringify(config.appId)}, expected "${appId}"`);
    }
    if (versionCode !== undefined && config.versionCode !== versionCode) {
      problems.push(`${CONFIG_FILE}: versionCode is ${config.versionCode}, expected ${versionCode}`);
    }
  }
  return problems;
}

/**
 * Compiles a mini program read by [readPlugin] (it must have a declaration,
 * an appId and an entry page) and zips its package.
 *
 * Resolves to `{ zip, files, config, source }` (`files` is `Map<path, Buffer>`
 * of the package, `source` the [sourceDigest]), or `{ problems }`.
 */
export async function buildPackage(plugin) {
  const { declaration, declarationBytes, appId, entry } = plugin;
  const compiled = await compile(plugin.directory, appId);
  try {
    if (!compiled.ok) {
      return { problems: [`the Dimina compiler failed:\n${indent(compiled.log)}`] };
    }
    const output = await listFiles(compiled.output).catch((error) => ({
      files: new Map(),
      problems: [`the compiler wrote no output for "${appId}" (${error.code ?? error.message})`],
    }));
    if (output.problems.length > 0) return { problems: output.problems };

    const config = diminaConfig({ declaration, appId, entry });
    const files = new Map([
      [CONFIG_FILE, Buffer.from(`${JSON.stringify(config, null, 2)}\n`)],
      [DECLARATION_FILE, declarationBytes],
    ]);
    if (declaration.icon !== undefined) {
      files.set(ICON_FILE, await readFile(plugin.files.get(declaration.icon)));
    }
    if (declaration.mcp) {
      files.set(
        MCP_BUNDLE,
        Buffer.from(await bundleMcpFiles(plugin.files, declaration.mcp.entry)),
      );
    }
    for (const [path, absolute] of output.files) {
      if (files.has(path)) {
        return { problems: [`the compiler wrote ${path}, which a package keeps for the host`] };
      }
      files.set(path, await readFile(absolute));
    }

    const problems = packageProblems(files, { appId, versionCode: config.versionCode });
    if (problems.length > 0) return { problems };
    const zip = await zipFiles(files);
    if (zip.length > MAX_PACKAGE_BYTES) {
      return { problems: [`the package is ${zip.length} bytes; the limit is ${MAX_PACKAGE_BYTES}`] };
    }
    return { zip, files, config, source: await sourceDigest(plugin.files) };
  } finally {
    await compiled.dispose();
  }
}

/** Reads a package zip and checks it like a host does. */
export async function readPackage(zip) {
  const files = await unzip(zip);
  return { files, problems: packageProblems(files) };
}

function indent(text) {
  return (text || '(no output)')
    .split('\n')
    .map((line) => `      ${line}`)
    .join('\n');
}
