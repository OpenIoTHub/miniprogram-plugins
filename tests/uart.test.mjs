import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(filename, requireMap) {
  const module = { exports: {} };
  const require = (id) => {
    if (!Object.prototype.hasOwnProperty.call(requireMap, id)) throw new Error(`missing ${id}`);
    return requireMap[id];
  };
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(new URL(filename, import.meta.url), 'utf8')}\n})`,
    { filename },
  )(module, module.exports, require);
  return module.exports;
}

const device = load('../sdk/device.js', {});
const frame = load('../plugins/com.iotserv.devices.uart2tcp/utils/frame.js', { './device.js': device });

test('UART text is UTF-8 on the wire and broken bytes stay visible', () => {
  assert.deepEqual([...frame.payload('开关')], [...device.encodeUtf8('开关')]);
  assert.equal(frame.textOf(frame.payload('hi')), 'hi');
  assert.equal(frame.textOf(Uint8Array.from([0xff, 0x41])), '\ufffdA');
  assert.equal(frame.payload('').length, 0);
});
