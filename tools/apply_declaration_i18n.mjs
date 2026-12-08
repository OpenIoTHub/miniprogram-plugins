// Fills plugin names from sdk/i18n.js and bumps the patch version.
// Descriptions are filled from description_i18n.mjs when that table has the id.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = readFileSync(join(root, 'sdk/i18n.js'), 'utf8');
const module = { exports: {} };
vm.runInNewContext(source, { module, exports: module.exports });
const catalog = module.exports;

const { DESCRIPTIONS } = await import('./description_i18n.mjs');

function bump(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

for (const id of readdirSync(join(root, 'plugins')).sort()) {
  const path = join(root, 'plugins', id, 'oih.plugin.json');
  const declaration = JSON.parse(readFileSync(path, 'utf8'));
  const name = { ...declaration.name };
  const english = name.en;
  if (typeof english === 'string' && catalog[english]) {
    for (const [tag, text] of Object.entries(catalog[english])) {
      if (name[tag] === undefined) name[tag] = text;
    }
  }
  declaration.name = name;
  const extra = DESCRIPTIONS[id];
  if (extra) {
    const description = { ...declaration.description };
    for (const [tag, text] of Object.entries(extra)) {
      if (description[tag] === undefined) description[tag] = text;
      if (text.length > 500) throw new Error(`${id} ${tag} description is ${text.length} characters`);
    }
    declaration.description = description;
  }
  declaration.version = bump(declaration.version);
  for (const [tag, text] of Object.entries(declaration.name)) {
    if (text.length > 60) throw new Error(`${id} name ${tag} is ${text.length} characters: ${text}`);
  }
  writeFileSync(path, `${JSON.stringify(declaration, null, 2)}\n`);
  console.log(id, declaration.version);
}
