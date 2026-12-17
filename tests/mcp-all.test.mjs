import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'node:test';
import { join } from 'node:path';

import { bundleMcpFiles } from '../tools/lib/mcp_bundle.mjs';
import { pluginDirectories, readPlugin } from '../tools/lib/plugins.mjs';
import { repoRoot } from '../tools/lib/standard.mjs';

function makeSandbox(extra = {}) {
  const ctx = {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    oih: {
      http() {
        return Promise.reject(new Error('unexpected oih.http call'));
      },
    },
    wx: {
      createTCPSocket() {
        throw new Error('unexpected wx.createTCPSocket call');
      },
    },
    ...extra,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return ctx;
}

test('every mini program in plugins/ declares a unique MCP service and bundles cleanly into a bare JS runtime', async () => {
  const dirs = await pluginDirectories(join(repoRoot, 'plugins'));
  assert.ok(dirs.length >= 50, `expected at least 50 plugins, found ${dirs.length}`);
  const namespaces = new Set();

  for (const dir of dirs) {
    const plugin = await readPlugin(dir);
    assert.deepEqual(plugin.problems, [], `${plugin.id}: ${plugin.problems.join('; ')}`);
    const mcp = plugin.declaration.mcp;
    assert.ok(mcp, `${plugin.id} is missing mcp declaration`);
    assert.ok(!namespaces.has(mcp.namespace), `duplicate mcp namespace "${mcp.namespace}" on ${plugin.id}`);
    namespaces.add(mcp.namespace);
    for (const tool of mcp.tools) {
      const fullName = `${mcp.namespace}_${tool.name}`;
      assert.ok(fullName.length <= 64, `tool name "${fullName}" exceeds 64 chars`);
      assert.match(fullName, /^[a-z][a-z0-9_]{0,63}$/);
    }

    const bundle = await bundleMcpFiles(plugin.files, mcp.entry);
    const ctx = makeSandbox();
    vm.runInContext(bundle, ctx, { filename: `${plugin.id}/mcp/bundle.js` });
    assert.equal(typeof ctx.__oihMcp?.call, 'function', `${plugin.id} bundle did not export call()`);
    await assert.rejects(
      () => Promise.resolve(ctx.__oihMcp.call('__nonexistent_tool__', {}, { id: 'ep-1', host: '127.0.0.1', port: 80, txt: {} })),
      (err) => err && typeof err.message === 'string' && err.message.length > 0,
      `${plugin.id} should reject unknown tool names`,
    );
  }
});

test('endpoint-inspector MCP returns endpoint info and proxies HTTP requests', async () => {
  const plugin = await readPlugin(join(repoRoot, 'plugins/cloud.iothub.tools.endpoint-inspector'));
  const bundle = await bundleMcpFiles(plugin.files, plugin.declaration.mcp.entry);
  const ctx = makeSandbox({
    oih: {
      async http(req) {
        return {
          status: 201,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method: req.method, path: req.path, rawBody: req.rawBody }),
        };
      },
    },
  });
  vm.runInContext(bundle, ctx);
  const info = await ctx.__oihMcp.call(
    'get_endpoint_info',
    {},
    { id: 'e1', name: 'Demo', host: '127.0.0.1', port: 8080, remoteHost: '192.168.1.5', remotePort: 80, origin: 'tunnel', protocol: 'tcp', txt: { foo: 'bar' } },
  );
  assert.equal(info.host, '192.168.1.5');
  assert.equal(info.port, 80);
  const http = await ctx.__oihMcp.call(
    'http_request',
    { method: 'POST', path: '/api/ping', body: 'hello', content_type: 'text/plain' },
    { id: 'e1', host: '127.0.0.1', port: 8080 },
  );
  assert.equal(http.status, 201);
  assert.deepEqual(JSON.parse(http.body), { method: 'POST', path: '/api/ping', rawBody: 'hello' });
});

test('casaos and zimaos MCP authenticate and list utilization/apps/files', async () => {
  for (const id of ['com.zimaspace.casaos.webpage.v1', 'com.zimaspace.zimaos.webpage.v1']) {
    const plugin = await readPlugin(join(repoRoot, 'plugins', id));
    const bundle = await bundleMcpFiles(plugin.files, plugin.declaration.mcp.entry);
    const ctx = makeSandbox({
      oih: {
        async http(req) {
          if (req.path === '/v1/users/login') {
            return { status: 200, headers: {}, body: JSON.stringify({ success: 200, data: { token: { access_token: 'tok-xyz' } } }) };
          }
          assert.equal(req.headers.Authorization, 'tok-xyz');
          if (req.path === '/v1/sys/utilization') {
            return {
              status: 200,
              headers: {},
              body: JSON.stringify({ data: { cpu: { percent: 25.4 }, mem: { usedPercent: 51.8 }, sys_disk: { size: 1000, avail: 400, health: true } } }),
            };
          }
          if (req.path === '/v2/app_management/web/appgrid') {
            return { status: 200, headers: {}, body: JSON.stringify({ data: [{ name: 'jellyfin', status: 'running', port: 8096 }] }) };
          }
          throw new Error('unexpected path ' + req.path);
        },
      },
    });
    vm.runInContext(bundle, ctx);
    const ep = { id: 'nas-1', host: '127.0.0.1', port: 80 };
    const util = await ctx.__oihMcp.call('get_utilization', { username: 'admin', password: 'pw' }, ep);
    assert.deepEqual(JSON.parse(JSON.stringify(util)), { cpu: 25, mem: 52, disk: 60, healthy: true });
    // Session token is cached so subsequent call works without repeating credentials.
    const apps = await ctx.__oihMcp.call('list_apps', {}, ep);
    assert.equal(apps.apps.length, 1);
    assert.equal(apps.apps[0].name, 'jellyfin');
  }
});

test('unraid MCP logs in, parses containers, and sends container action', async () => {
  const plugin = await readPlugin(join(repoRoot, 'plugins/net.unraid.nas.webpage'));
  const bundle = await bundleMcpFiles(plugin.files, plugin.declaration.mcp.entry);
  let postedBody = '';
  const ctx = makeSandbox({
    oih: {
      async http(req) {
        if (req.path === '/login') {
          return { status: 302, headers: { 'set-cookie': 'unraid_sess=abc; Path=/' }, body: '' };
        }
        if (req.path === '/Main') {
          return { status: 200, headers: {}, body: '<script>var csrfToken = "CSRF123";</script>' };
        }
        if (req.path.includes('DockerContainers.php')) {
          return {
            status: 200,
            headers: {},
            body: `<script>docker.push({name:'plex',id:'cid1'});</script><span class="exec">plex</span><span class="state">started</span><span class="hand" id="cid1"></span><span class="docker_readmore">192.168.1.2:32400/TCP</span><span class="docker_readmore"></span>`,
          };
        }
        if (req.path.includes('Events.php')) {
          postedBody = req.rawBody;
          return { status: 200, headers: {}, body: 'ok' };
        }
        throw new Error('unexpected path ' + req.path);
      },
    },
  });
  vm.runInContext(bundle, ctx);
  const ep = { id: 'unraid-1', host: '127.0.0.1', port: 80 };
  const list = await ctx.__oihMcp.call('list_containers', { username: 'root', password: 'pw' }, ep);
  assert.equal(list.containers.length, 1);
  assert.equal(list.containers[0].name, 'plex');
  assert.equal(list.containers[0].port, 32400);
  const act = await ctx.__oihMcp.call('control_container', { container: 'plex', action: 'restart' }, ep);
  assert.equal(act.id, 'cid1');
  assert.match(postedBody, /action=restart/);
  assert.match(postedBody, /container=cid1/);
  assert.match(postedBody, /csrfToken=CSRF123/);
});
