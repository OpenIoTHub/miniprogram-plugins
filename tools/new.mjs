#!/usr/bin/env node
// Starts a new mini program in plugins/<id> from examples/com.example.template.
//
//   npm run new -- <id> [--name <display name>] [--author <your name>]

import { existsSync } from 'node:fs';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { manifestProblems, formatProblem, repoRoot } from './lib/standard.mjs';

export const TEMPLATE = join(repoRoot, 'examples', 'com.example.template');

/**
 * Copies the template to `parent/<id>` and fills in the manifest.
 * Returns the new directory, or `{ problems }` when the id or name is not acceptable.
 */
export async function scaffold({ id, name, author, parent = join(repoRoot, 'plugins') }) {
  const manifest = JSON.parse(await readFile(join(TEMPLATE, 'manifest.json'), 'utf8'));
  manifest.id = id;
  manifest.version = '0.1.0';
  manifest.name = name ?? id.split('.').at(-1);
  manifest.author = { name: author };
  const problems = manifestProblems(manifest, { closed: true });
  if (problems.length > 0) return { problems: problems.map(formatProblem) };

  const directory = join(parent, id);
  if (existsSync(directory)) return { problems: [`${directory} already exists`] };
  await cp(TEMPLATE, directory, { recursive: true });
  await writeFile(join(directory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { directory };
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { name: { type: 'string' }, author: { type: 'string' } },
    allowPositionals: true,
  });
  if (positionals.length !== 1 || !values.author) {
    console.error('usage: npm run new -- <id> --author <your name> [--name <display name>]');
    console.error('  <id> is a reverse-domain name under a domain you control,');
    console.error('  for example io.github.yourname.devices.lamp');
    process.exit(2);
  }
  const result = await scaffold({ id: positionals[0], name: values.name, author: values.author });
  if (result.problems) {
    for (const problem of result.problems) console.error(`  ✗ ${problem}`);
    process.exit(1);
  }
  console.log(`Created ${result.directory}`);
  console.log(`Next: npm run dev -- ${result.directory} --device <host:port of your device>`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
