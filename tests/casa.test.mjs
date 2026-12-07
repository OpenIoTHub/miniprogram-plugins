import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(path) {
  const module = { exports: {} };
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  vm.runInThisContext(
    `(function (module, exports, require) {${source}\n})`,
    { filename: path },
  )(module, module.exports, (id) => {
    if (id === './variant.js') return 'casaos';
    throw new Error('unexpected require ' + id);
  });
  return module.exports;
}

const api = load('../plugins/com.zimaspace.casaos.webpage.v1/utils/api.js');

test('login token, apps, store, files and utilization', () => {
  const login = { success: 200, data: { token: { access_token: 'tok' } } };
  assert.equal(api.loginOk(login), true);
  assert.equal(api.tokenOf(login), 'tok');
  assert.equal(api.loginOk({ success: 400, message: 'no' }), false);

  const apps = api.appsOf({ data: [{ name: 'b', status: 'exited', port: '0' }, { name: 'a', status: 'running', port: '8080' }] });
  assert.deepEqual(apps.map((item) => item.name), ['a', 'b']);
  assert.equal(apps[0].port, 8080);
  assert.equal(apps[0].running, true);

  const store = api.storeOf({ data: { installed: ['a'], list: { b: { category: 'net' }, a: { category: 'sys' } } } });
  assert.equal(store.find((item) => item.name === 'a').installed, true);
  assert.equal(store.find((item) => item.name === 'b').category, 'net');

  const files = api.filesOf({ data: { content: [{ name: 'b', path: '/b', is_dir: false }, { name: 'A', path: '/A', is_dir: true }] } }, 'casaos');
  assert.deepEqual(files.map((item) => item.name), ['A', 'b']);
  assert.equal(api.filesOf({ content: [{ name: 'x', path: '/x', is_dir: true }] }, 'zimaos')[0].name, 'x');

  const use = api.utilizationOf({ data: { cpu: { percent: 12.4 }, mem: { usedPercent: 40 }, sys_disk: { size: 100, avail: 25, health: true } } });
  assert.equal(use.cpu, 12);
  assert.equal(use.disk, 75);

  assert.equal(api.homePath('casaos'), '/DATA');
  assert.equal(api.homePath('zimaos'), '/media/ZimaOS-HD/Documents');
  assert.equal(api.kindOf('a.MKV'), 'video');
  assert.deepEqual(api.versionOf({ deviceModel: 'Z1', deviceName: 'box', hash: 'abc', osVersion: '1.5' }, 'zimaos')[0], ['deviceModel', 'Z1']);
});
