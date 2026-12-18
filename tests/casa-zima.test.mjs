// CasaOS and ZimaOS are one program with a variant word. Shared source must match.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('../plugins/', import.meta.url);
const casa = new URL('com.zimaspace.casaos.webpage.v1/', root);
const zima = new URL('com.zimaspace.zimaos.webpage.v1/', root);
function skipped(name) {
  return (
    name.endsWith('.json') ||
    name === 'icon.png' ||
    name === 'utils/variant.js' ||
    name === 'mcp/server.js'
  );
}

async function files(dir, prefix = '') {
  const out = [];
  for (const name of await readdir(new URL(prefix, dir), { withFileTypes: true })) {
    const rel = prefix + name.name;
    if (name.isDirectory()) out.push(...await files(dir, rel + '/'));
    else out.push(rel);
  }
  return out.sort();
}

test('CasaOS and ZimaOS share every file except identity and the variant word', async () => {
  const left = (await files(casa)).filter((name) => !skipped(name));
  const right = (await files(zima)).filter((name) => !skipped(name));
  assert.deepEqual(left, right);
  for (const name of left) {
    assert.equal(
      await readFile(new URL(name, zima), 'utf8'),
      await readFile(new URL(name, casa), 'utf8'),
      name,
    );
  }
  assert.match(await readFile(new URL('utils/variant.js', casa), 'utf8'), /module\.exports = 'casaos';/);
  assert.match(await readFile(new URL('utils/variant.js', zima), 'utf8'), /module\.exports = 'zimaos';/);
});
