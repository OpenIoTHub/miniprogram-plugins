import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../libs/', import.meta.url));
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
    (request) => load(path.resolve(path.dirname(file), request)),
    module,
    module.exports,
  );
  return module.exports;
}
const hue = load(path.join(LIBS, 'protocols/hue/api.js'));

test('pairing wants the button, then returns the username', () => {
  assert.deepEqual(hue.pairResult([{ error: { type: 101, description: 'link button not pressed' } }]), { button: true });
  assert.deepEqual(hue.pairResult([{ success: { username: 'abc' } }]), { username: 'abc' });
});

test('a CLIP v2 light becomes on, a name and a brightness', () => {
  const light = hue.lightOf({ id: '1', metadata: { name: 'Lamp' }, on: { on: true }, dimming: { brightness: 40 } });
  assert.equal(light.on, true);
  assert.equal(light.brightness, 40);
  assert.deepEqual(hue.commandOf(light, 'turn_off', {}), { on: { on: false } });
  assert.deepEqual(hue.commandOf({ on: false }, 'turn_on', { brightness: 10 }), { on: { on: true }, dimming: { brightness: 10 } });
});
