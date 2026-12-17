// The MCP bundle is one script: relative require() is inlined, and the entry
// exports call.

import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';

import { bundleMcp, bundleMcpFiles } from '../tools/lib/mcp_bundle.mjs';
import { readPlugin } from '../tools/lib/plugins.mjs';
import { repoRoot } from '../tools/lib/standard.mjs';

test('a relative require is inlined and call is exported', () => {
  const bundle = bundleMcp(
    new Map([
      ['utils/device.js', 'module.exports = { on: function (status) { return status.led === "on"; } };\n'],
      [
        'mcp/server.js',
        'const device = require("../utils/device.js");\n' +
          'async function call(name, args, endpoint) {\n' +
          '  const response = await oih.http({ method: "GET", path: "/status" });\n' +
          '  return { on: device.on(JSON.parse(response.body)), id: endpoint.id };\n' +
          '}\n' +
          'module.exports = { call };\n',
      ],
    ]),
    'mcp/server.js',
  );
  const context = {
    oih: {
      http() {
        return Promise.resolve({ status: 200, body: '{"led":"on"}' });
      },
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(bundle, context);
  return context.__oihMcp.call('get_status', {}, { id: 'sw-1' }).then((result) => {
    assert.equal(JSON.stringify(result), JSON.stringify({ on: true, id: 'sw-1' }));
  });
});

test('require that leaves the package is refused', () => {
  assert.throws(
    () =>
      bundleMcp(
        new Map([['mcp/server.js', 'require("../../secret.js");\nmodule.exports = { call() {} };\n']]),
        'mcp/server.js',
      ),
    /escapes the package/,
  );
});

test('require inside comments is ignored when bundling', () => {
  const bundle = bundleMcp(
    new Map([
      [
        'mcp/server.js',
        '// Example: var x = require("./nonexistent.js");\n' +
          '/* Block: require("../../escape.js"); */\n' +
          'module.exports = { call() { return "ok"; } };\n',
      ],
    ]),
    'mcp/server.js',
  );
  assert.match(bundle, /globalThis\.__oihMcp = __load\("mcp\/server\.js"\)/);
});

test('the one-key switch service bundles', async () => {
  const plugin = await readPlugin(`${repoRoot}/plugins/com.iotserv.devices.one-key-switch`);
  assert.deepEqual(plugin.problems, []);
  const bundle = await bundleMcpFiles(plugin.files, plugin.declaration.mcp.entry);
  assert.match(bundle, /globalThis\.__oihMcp = __load\("mcp\/server\.js"\)/);
  assert.match(bundle, /function oneKeyOn/);
});
