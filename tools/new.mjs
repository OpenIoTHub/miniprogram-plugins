#!/usr/bin/env node
// Starts a new mini program in plugins/<id> from examples/com.example.template.
//
//   npm run new -- <id> [--name <display name>] [--author <your name>]

import { existsSync } from 'node:fs';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  appIdOf,
  DECLARATION_FILE,
  declarationProblems,
  formatProblem,
  repoRoot,
} from './lib/standard.mjs';

export const TEMPLATE = join(repoRoot, 'examples', 'com.example.template');

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

/**
 * Copies the template to `parent/<id>` and fills in the declaration,
 * project.config.json and the title of app.json. Returns `{ directory }`, or
 * `{ problems }` when the id or name is not acceptable.
 */
export async function scaffold({ id, name, author, parent = join(repoRoot, 'plugins') }) {
  const declaration = await readJson(join(TEMPLATE, DECLARATION_FILE));
  declaration.id = id;
  declaration.version = '0.1.0';
  declaration.name = name ?? id.split('.').at(-1);
  declaration.author = { name: author };
  const problems = declarationProblems(declaration, { closed: true });
  if (problems.length > 0) return { problems: problems.map(formatProblem) };

  const directory = join(parent, id);
  if (existsSync(directory)) return { problems: [`${directory} already exists`] };
  await cp(TEMPLATE, directory, { recursive: true });
  await writeJson(join(directory, DECLARATION_FILE), declaration);

  const project = await readJson(join(directory, 'project.config.json'));
  project.appid = appIdOf(id);
  project.projectname = id;
  await writeJson(join(directory, 'project.config.json'), project);

  const app = await readJson(join(directory, 'app.json'));
  app.window = { ...app.window, navigationBarTitleText: declaration.name };
  await writeJson(join(directory, 'app.json'), app);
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
