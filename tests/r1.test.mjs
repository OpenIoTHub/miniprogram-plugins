import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(path) {
  const module = { exports: {} };
  vm.runInThisContext(
    `(function (module, exports) {${readFileSync(new URL(path, import.meta.url), 'utf8')}\n})`,
    { filename: path },
  )(module, module.exports);
  return module.exports;
}

const api = load('../plugins/com.iotserv.devices.phicomm-r1-controler/utils/api.js');
const device = load('../sdk/device.js');

test('R1 key, shell and adb queries match the previous page', () => {
  assert.equal(device.withQuery(api.keyCommand(24).path, api.keyCommand(24).query), '/input-keyevent?key=24');
  assert.equal(
    device.withQuery(api.shellCommand('svc bluetooth enable').path, api.shellCommand('svc bluetooth enable').query),
    '/do-cmd?cmd=svc+bluetooth+enable',
  );
  assert.equal(
    device.withQuery(api.adbCommand('kill-server').path, api.adbCommand('kill-server').query),
    '/do-adb-cmd?cmd=kill-server',
  );
  assert.equal(
    device.withQuery(api.uninstallCommand('com.example.app').path, api.uninstallCommand('com.example.app').query),
    '/do-cmd?cmd=%2Fsystem%2Fbin%2Fpm+uninstall+com.example.app',
  );
});

test('media keys are the same codes as the previous page', () => {
  assert.deepEqual(
    api.MEDIA.map((item) => item.key),
    [88, 89, 126, 127, 86, 90, 87, 128, 129, 130],
  );
});
