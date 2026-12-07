// Zips of the tools: the same files give the same bytes on every machine.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';

import { unzip, zipFiles } from '../tools/lib/zip.mjs';

const run = promisify(execFile);

/** Zips two fixed files in a new Node.js process in time zone `tz`; resolves to the zip as hex. */
async function zipIn(tz) {
  const script = `
    import { zipFiles } from ${JSON.stringify(new URL('../tools/lib/zip.mjs', import.meta.url).href)};
    const files = new Map([
      ['main/app-config.json', Buffer.from('{}')],
      ['main/logic.js', Buffer.from('console.log(1);')],
    ]);
    process.stdout.write((await zipFiles(files)).toString('hex'));
  `;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: tz },
  });
  return stdout;
}

test('zip: the bytes do not depend on the time zone', async () => {
  const utc = await zipIn('UTC');
  assert.ok(utc.length > 0);
  assert.equal(await zipIn('Asia/Shanghai'), utc);
  assert.equal(await zipIn('America/Los_Angeles'), utc);
});

test('zip: the files come back as they went in, in the given order', async () => {
  const files = new Map([
    ['b.txt', Buffer.from('second')],
    ['a/c.txt', Buffer.from('first')],
  ]);
  const back = await unzip(await zipFiles(files));
  assert.deepEqual([...back.keys()], ['b.txt', 'a/c.txt']);
  assert.equal(back.get('b.txt').toString(), 'second');
  assert.equal(back.get('a/c.txt').toString(), 'first');
});
