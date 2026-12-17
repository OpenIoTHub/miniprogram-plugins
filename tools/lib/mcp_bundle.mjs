// Bundles a mini program's MCP service into one script the host can evaluate.
//
// mcp/server.js (or whichever file oih.plugin.json names) may require() other
// files in the mini program with a relative path. The bundle inlines those
// files as CommonJS modules and sets globalThis.__oihMcp to the entry's exports.
// The host injects globalThis.oih before the first call; the bundle does not
// talk to the network itself.

import { readFile } from 'node:fs/promises';

/** Same shape as a package path: no `..`, no hidden segment. */
function isPackagePath(path) {
  return (
    path.length <= 255 &&
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(path)
  );
}

const requireCall = /(?:^|[^\w$.])require\(\s*(['"])(\.[^'"]+)\1\s*\)/g;

/** Removes JS line and block comments while preserving string literals. */
function stripComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i = Math.min(n, i + 2);
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Relative require specifiers in a CommonJS source, in source order. */
export function requiresOf(source) {
  return [...stripComments(source).matchAll(requireCall)].map((match) => match[2]);
}

/** Resolves a relative require from `from` (a package path) to another package path. */
export function resolveRequire(from, spec) {
  if (!spec.startsWith('.')) {
    throw new Error(`only a relative require is allowed (${spec} from ${from})`);
  }
  const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
  const parts = [];
  for (const part of `${dir}/${spec}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) {
        throw new Error(`require escapes the package (${spec} from ${from})`);
      }
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  let path = parts.join('/');
  if (!path.endsWith('.js')) path += '.js';
  if (!isPackagePath(path)) throw new Error(`require path is not allowed (${path})`);
  return path;
}

/**
 * Bundles `sources` (`Map<path, string>`). `entry` must be one of the keys.
 * Dependencies are defined before the modules that require them.
 */
export function bundleMcp(sources, entry) {
  const order = [];
  const visiting = new Set();
  function visit(path) {
    if (order.includes(path)) return;
    if (visiting.has(path)) throw new Error(`mcp bundle cycle at ${path}`);
    visiting.add(path);
    const source = sources.get(path);
    if (typeof source !== 'string') throw new Error(`${path} is missing`);
    for (const spec of requiresOf(source)) visit(resolveRequire(path, spec));
    visiting.delete(path);
    order.push(path);
  }
  visit(entry);

  const lines = [
    "'use strict';",
    'var __modules = Object.create(null);',
    'var __cache = Object.create(null);',
    'function __resolve(from, spec) {',
    '  if (spec.charAt(0) !== ".") return spec;',
    '  var slash = from.lastIndexOf("/");',
    '  var dir = slash >= 0 ? from.slice(0, slash) : "";',
    '  var parts = [];',
    '  var bits = (dir + "/" + spec).split("/");',
    '  for (var i = 0; i < bits.length; i++) {',
    '    var part = bits[i];',
    '    if (part === "" || part === ".") continue;',
    '    if (part === "..") { parts.pop(); continue; }',
    '    parts.push(part);',
    '  }',
    '  var path = parts.join("/");',
    '  if (path.slice(-3) !== ".js") path += ".js";',
    '  return path;',
    '}',
    'function __load(id) {',
    '  if (Object.prototype.hasOwnProperty.call(__cache, id)) return __cache[id].exports;',
    '  var factory = __modules[id];',
    '  if (!factory) throw new Error("Cannot find module " + id);',
    '  var module = { exports: {} };',
    '  __cache[id] = module;',
    '  factory(module, module.exports, function (spec) { return __load(__resolve(id, spec)); });',
    '  return module.exports;',
    '}',
  ];
  for (const path of order) {
    lines.push(`__modules[${JSON.stringify(path)}] = function (module, exports, require) {`);
    lines.push(sources.get(path));
    if (!sources.get(path).endsWith('\n')) lines.push('');
    lines.push('};');
  }
  lines.push(`globalThis.__oihMcp = __load(${JSON.stringify(entry)});`);
  lines.push(
    'if (!globalThis.__oihMcp || typeof globalThis.__oihMcp.call !== "function") throw new Error("mcp service must export call");',
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Reads the entry and everything it requires out of `files`
 * (`Map<path, absolute path>`) and bundles them.
 */
export async function bundleMcpFiles(files, entry) {
  const sources = new Map();
  async function load(path) {
    if (sources.has(path)) return;
    const absolute = files.get(path);
    if (!absolute) throw new Error(`${path} is missing`);
    sources.set(path, await readFile(absolute, 'utf8'));
    for (const spec of requiresOf(sources.get(path))) {
      await load(resolveRequire(path, spec));
    }
  }
  await load(entry);
  return bundleMcp(sources, entry);
}
