// Helpers and MCP tools of the ESP32 gateway mini program.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import { PNG } from 'pngjs';

function load(path, extraGlobals = {}) {
  const module = { exports: {} };
  const keys = Object.keys(extraGlobals);
  const values = keys.map((k) => extraGlobals[k]);
  const fn = vm.runInThisContext(
    `(function (module, exports${keys.length ? ', ' + keys.join(', ') : ''}) {${readFileSync(new URL(path, import.meta.url), 'utf8')}\n})`,
    { filename: path },
  );
  fn(module, module.exports, ...values);
  return module.exports;
}

const gw = load('../plugins/cloud.iothub.services.esp32-gateway/utils/gateway.js');

test('basicAuthHeader encodes admin:password as UTF-8 Base64', () => {
  assert.equal(gw.basicAuthHeader(''), '');
  assert.equal(
    gw.basicAuthHeader('secret'),
    'Basic ' + Buffer.from('admin:secret', 'utf8').toString('base64'),
  );
  assert.equal(
    gw.basicAuthHeader('密码123'),
    'Basic ' + Buffer.from('admin:密码123', 'utf8').toString('base64'),
  );
});

test('gatewayShareUrl omits default domestic host and preserves custom hosts', () => {
  assert.equal(gw.gatewayShareUrl('run-1', ''), 'https://iothub.cloud/a/g?id=run-1');
  assert.equal(
    gw.gatewayShareUrl('run-1', 'guonei.servers.iothub.cloud'),
    'https://iothub.cloud/a/g?id=run-1',
  );
  assert.equal(
    gw.gatewayShareUrl('run-1', 'gw.example.com'),
    'https://iothub.cloud/a/g?id=run-1&host=gw.example.com',
  );
  assert.equal(gw.gatewayShareUrl('', 'gw.example.com'), '');
});

test('svgQrToPngDataUrl converts /DisplayQrHandler SVG into a valid 1-bit PNG', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 12 12" shape-rendering="crispEdges">' +
    '<rect width="100%" height="100%" fill="#fff"/>' +
    '<path fill="#000" d="M4,4h1v1h-1zM5,4h1v1h-1zM4,5h1v1h-1z"/></svg>';
  const url = gw.svgQrToPngDataUrl(svg, 4);
  assert.ok(url.startsWith('data:image/png;base64,'));
  const buf = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
  const decoded = PNG.sync.read(buf);
  assert.equal(decoded.width, 48);
  assert.equal(decoded.height, 48);
  // Pixel (0, 0) -> white (border)
  assert.equal(decoded.data[0], 255);
  // Pixel (4*4, 4*4) -> black module (4,4)
  const blackIdx = (16 * decoded.width + 16) * 4;
  assert.equal(decoded.data[blackIdx], 0);
  // Pixel (5*4, 5*4) -> white (not in path)
  const whiteIdx = (20 * decoded.width + 20) * 4;
  assert.equal(decoded.data[whiteIdx], 255);

  assert.equal(gw.svgQrToPngDataUrl('no gateway login'), '');
  assert.equal(gw.svgQrToPngDataUrl(''), '');
});

test('formatters and status helpers handle normal and edge inputs', () => {
  assert.equal(gw.formatBytes(512), '512 B');
  assert.equal(gw.formatBytes(2048), '2.0 KiB');
  assert.equal(gw.formatBytes(2 * 1024 * 1024), '2.00 MiB');
  assert.equal(gw.formatUptime(90061, false), '1d 1h 1m 1s');
  assert.equal(gw.formatUptime(65, true), '1分 5秒');
  assert.equal(gw.bandOfChannel(6), '2.4GHz');
  assert.equal(gw.bandOfChannel(149), '5GHz');
  assert.equal(gw.bandOfChannel(0), '');
  assert.equal(gw.expectsLogin({ servers: [], configs: [] }), false);
  assert.equal(gw.expectsLogin({ servers: [{ run_id: 'a' }] }), true);
  assert.equal(gw.isAnyOnline({ servers: [{ online: false }], configs: [{ online: true }] }), true);
  assert.equal(gw.isRunningOtaPhase('download'), true);
  assert.equal(gw.isRunningOtaPhase('done'), false);

  const lines = gw.parseNdjsonLines('\n{"phase":"download","pct":40}\n{"phase":"done"}\n');
  assert.deepEqual(lines, [{ phase: 'download', pct: 40 }, { phase: 'done' }]);

  assert.equal(gw.translateServerMessage('已解绑', 'en-US'), 'Unbound.');
  assert.equal(gw.translateServerMessage('已解绑', 'zh-CN'), '已解绑');
  assert.equal(gw.maskId('550e8400-e29b-41d4-a716-446655440000'), '550e8400…0000');
  assert.equal(gw.maskId('short-id'), 'short-id');
  assert.equal(
    gw.maskUuids('已添加 550e8400-e29b-41d4-a716-446655440000（服务器 h:1）'),
    '已添加 550e8400…0000（服务器 h:1）',
  );
  assert.equal(
    gw.translateServerMessage('已改用 550e8400-e29b-41d4-a716-446655440000 登录', 'zh-CN'),
    '已改用 550e8400…0000 登录',
  );
});

test('parseSupportedServices filters built-in services and OTA capability', () => {
  const c3 = gw.parseSupportedServices({ target: 'esp32c3', psram_supported: false, ota: true, services: [] });
  assert.deepEqual(c3.services, []);
  assert.equal(c3.hasAny, false);
  assert.equal(c3.hasCam, false);
  assert.equal(c3.hasNas, false);
  assert.equal(c3.hasZb, false);
  assert.equal(c3.ota, true);

  const c6 = gw.parseSupportedServices({ target: 'esp32c6', psram_supported: false, ota: true, services: ['zbthread'] });
  assert.deepEqual(c6.services, ['zbthread']);
  assert.equal(c6.hasAny, true);
  assert.equal(c6.hasCam, false);
  assert.equal(c6.hasNas, false);
  assert.equal(c6.hasZb, true);

  const fromStatus = gw.parseSupportedServices({ ota: false, supported_services: ['espcam', 'nas', 'zbthread'] });
  assert.deepEqual(fromStatus.services, ['espcam', 'nas', 'zbthread']);
  assert.equal(fromStatus.hasCam, true);
  assert.equal(fromStatus.hasNas, true);
  assert.equal(fromStatus.hasZb, true);
  assert.equal(fromStatus.ota, false);

  const legacy = gw.parseSupportedServices(null);
  assert.deepEqual(legacy.services, ['espcam', 'nas', 'zbthread']);
  assert.equal(legacy.hasAny, true);
  assert.equal(legacy.ota, null);
});

test('MCP server exposes ESP32 gateway status, logs, Wi-Fi scan, firmware check and reboot', async () => {
  const calls = [];
  const mockOih = {
    http: async (req) => {
      calls.push(req);
      if (req.path === '/status') {
        return {
          status: 200,
          body: JSON.stringify({
            version: '3.6.5',
            target: 'esp32c3',
            idf: 'v5.5.3',
            uuid: 'gw-uuid-1',
            link: 'wifi',
            ip: '192.168.1.50',
            ssid: 'LabWiFi',
            rssi: -52,
            channel: 6,
            uptime: 300,
            heap_free: 120000,
            heap_min: 95000,
            tls: true,
            p2p: true,
            servers: [{ run_id: 'r1', host: 's.example.com', tcp_port: 34320, online: true }],
            configs: [],
          }),
        };
      }
      if (req.path === '/api/access-log') {
        return {
          status: 200,
          body: JSON.stringify({
            capacity: 50,
            entries: [{ time: 100, type: 'tcp', target: '192.168.1.2:80', ok: true, error: '', count: 2 }],
          }),
        };
      }
      if (req.path === '/scan') {
        return {
          status: 200,
          body: JSON.stringify([{ ssid: 'Office', rssi: -45, auth: 3, ch: 1, band: '2.4GHz' }]),
        };
      }
      if (req.path === '/api/firmware') {
        return {
          status: 200,
          body: JSON.stringify({ current: '3.6.5', latest: '3.6.6', update: true }),
        };
      }
      if (req.path === '/api/services') {
        return {
          status: 200,
          body: JSON.stringify({
            services: [
              { id: 'espcam', model: 'cloud.iothub.devices.espcam', supported: true, enabled: true, running: true, port: 8081 },
            ],
          }),
        };
      }
      if (req.path === '/reboot') {
        return { status: 200, body: '设备正在重启…' };
      }
      return { status: 404, body: 'not found' };
    },
  };

  const mcp = load('../plugins/cloud.iothub.services.esp32-gateway/mcp/server.js', { oih: mockOih });
  const ep = { id: 'ep1', host: '127.0.0.1', port: 34323 };

  const status = await mcp.call('get_status', {}, ep);
  assert.equal(status.version, '3.6.5');
  assert.equal(status.target, 'esp32c3');
  assert.equal(status.servers.length, 1);

  const logs = await mcp.call('list_access_log', { limit: 10 }, ep);
  assert.equal(logs.capacity, 50);
  assert.equal(logs.entries.length, 1);
  assert.equal(calls.find((c) => c.path === '/api/access-log').query.limit, '10');

  const wifi = await mcp.call('scan_wifi', {}, ep);
  assert.deepEqual(wifi.networks, [{ ssid: 'Office', rssi: -45, band: '2.4GHz', channel: 1, open: false }]);

  const fw = await mcp.call('check_firmware', {}, ep);
  assert.equal(fw.update_available, true);
  assert.equal(fw.latest, '3.6.6');

  const svcs = await mcp.call('get_services', {}, ep);
  assert.equal(svcs.services.length, 1);
  assert.equal(svcs.services[0].model, 'cloud.iothub.devices.espcam');

  const rb = await mcp.call('reboot', {}, ep);
  assert.equal(rb.ok, true);
  const rbCall = calls.find((c) => c.path === '/reboot');
  assert.equal(rbCall.body, undefined);
  assert.equal(rbCall.rawBody, '1');
});

test('evalFirmwareIndex matches fw_index rules and flash variants', () => {
  const idx4 = {
    version: '20261221-abcdef0',
    chips: [
      { chip: 'esp32c3', version: '20261221-abcdef0', app: { path: 'gateway-c-esp32c3-app.bin', size: 1450000 } },
    ],
  };
  const same = gw.evalFirmwareIndex(idx4, { target: 'esp32c3', flash: '4mb', version: '20261221-abcdef0' });
  assert.equal(same.ok, true);
  assert.equal(same.update, false);
  assert.equal(same.latest, '20261221-abcdef0');

  const older = gw.evalFirmwareIndex(idx4, { target: 'esp32c3', flash: '4mb', version: '20261220-1111111' });
  assert.equal(older.ok, true);
  assert.equal(older.update, true);

  const newerLocal = gw.evalFirmwareIndex(idx4, { target: 'esp32c3', flash: '4mb', version: '20261222-0000000' });
  assert.equal(newerLocal.ok, true);
  assert.equal(newerLocal.update, false);

  const idx8 = {
    version: '20261221-abcdef0',
    chips: [
      { chip: 'esp32s3', version: '20261221-abcdef0', app: { path: 'gateway-c-esp32s3-8mb-app.bin', size: 2100000 } },
    ],
  };
  const s3ok = gw.evalFirmwareIndex(idx8, { target: 'esp32s3', flash: '8mb', version: '0.1.0' });
  assert.equal(s3ok.ok, true);
  assert.equal(s3ok.update, true);

  const wrongFlash = gw.evalFirmwareIndex(idx8, { target: 'esp32s3', flash: '4mb', version: '0.1.0' });
  assert.equal(wrongFlash.ok, false);

  const missingChip = gw.evalFirmwareIndex(idx4, { target: 'esp32c6', flash: '4mb', version: '0.1.0' });
  assert.equal(missingChip.ok, false);
});

test('MCP check_firmware pre-checks index URL before hitting /api/firmware', async () => {
  const indexDoc = {
    version: '20261221-abcdef0',
    chips: [
      { chip: 'esp32c3', version: '20261221-abcdef0', app: { path: 'gateway-c-esp32c3-app.bin', size: 1450000 } },
    ],
  };
  let fwVersion = '20261221-abcdef0';
  let gwCalls = [];
  let fetchMode = 'ok';
  const mockOih = {
    http: async (req) => {
      gwCalls.push(req.path);
      if (req.path === '/api/services/supported') {
        return {
          status: 200,
          body: JSON.stringify({
            target: 'esp32c3',
            ota: true,
            fw_version: fwVersion,
            flash: '4mb',
            fw_index_url: 'https://flash-gateway.pages.dev/firmware/index.json',
            services: [],
          }),
        };
      }
      if (req.path === '/api/firmware') {
        return {
          status: 200,
          body: JSON.stringify({ current: fwVersion, latest: '20261221-abcdef0', update: true }),
        };
      }
      return { status: 404, body: '' };
    },
  };
  const mockFetch = async () => {
    if (fetchMode === 'fail') throw new Error('network offline');
    return { ok: true, status: 200, json: async () => indexDoc };
  };
  const mcp = load('../plugins/cloud.iothub.services.esp32-gateway/mcp/server.js', {
    oih: mockOih,
    fetch: mockFetch,
  });
  const ep = { id: 'ep1', host: '127.0.0.1', port: 34323 };

  // Up to date -> gateway /api/firmware must NOT be called
  const r1 = await mcp.call('check_firmware', {}, ep);
  assert.equal(r1.update_available, false);
  assert.equal(r1.latest, '20261221-abcdef0');
  assert.equal(gwCalls.includes('/api/firmware'), false);

  // Client fetch failed -> gateway /api/firmware must NOT be called
  gwCalls = [];
  fetchMode = 'fail';
  fwVersion = '20261220-1111111';
  const r2 = await mcp.call('check_firmware', {}, ep);
  assert.equal(r2.update_available, false);
  assert.equal(gwCalls.includes('/api/firmware'), false);

  // Client detected update -> gateway /api/firmware IS called
  gwCalls = [];
  fetchMode = 'ok';
  const r3 = await mcp.call('check_firmware', {}, ep);
  assert.equal(r3.update_available, true);
  assert.equal(gwCalls.includes('/api/firmware'), true);
});

test('Mini program checkFirmware pre-checks index URL via wx.request before calling /api/firmware', async () => {
  let capturedPage = null;
  let gwFirmwareCalls = 0;
  let externalIndexResult = {
    version: '20261221-abcdef0',
    chips: [
      { chip: 'esp32c3', version: '20261221-abcdef0', app: { path: 'gateway-c-esp32c3-app.bin', size: 1450000 } },
    ],
  };
  let externalShouldFail = false;

  const mockOih = {
    locale: 'zh-CN',
    localize: (m) => (typeof m === 'string' ? m : m.zh || m.en || ''),
    device: {
      json: async (path) => {
        if (path === '/api/firmware') {
          gwFirmwareCalls += 1;
          return { current: '20261220-1111111', latest: '20261221-abcdef0', update: true };
        }
        return {};
      },
    },
  };
  const mockText = {
    texts: {
      title: { en: 'ESP32 Gateway', zh: 'ESP32 网关' },
      fwLatest: { en: 'Up to date', zh: '已是最新版本' },
      fwCheckFail: { en: 'Check failed', zh: '暂时无法检查更新' },
      tabOverview: { en: 'Overview', zh: '概览' },
      tabServices: { en: 'Services', zh: '服务' },
      tabNetwork: { en: 'Network', zh: '网络' },
      tabSystem: { en: 'System', zh: '系统' },
      tabLogs: { en: 'Logs', zh: '日志' },
      linkNone: { en: 'None', zh: '无' },
      linkWifi: { en: 'Wi-Fi', zh: 'Wi-Fi' },
      linkEth: { en: 'Ethernet', zh: '以太网' },
      wifiDown: { en: 'Down', zh: '未连接' },
    },
  };
  const mockRequire = (id) => {
    if (id.endsWith('utils/oih.js')) return mockOih;
    if (id.endsWith('utils/gateway.js')) return gw;
    if (id.endsWith('utils/text.js')) return mockText;
    throw new Error('Unexpected require: ' + id);
  };
  const mockWx = {
    request: ({ url, success, fail }) => {
      assert.equal(url, 'https://flash-gateway.pages.dev/firmware/index.json');
      if (externalShouldFail) {
        fail({ errMsg: 'offline' });
      } else {
        success({ statusCode: 200, data: externalIndexResult });
      }
    },
  };
  load('../plugins/cloud.iothub.services.esp32-gateway/pages/index/index.js', {
    require: mockRequire,
    Page: (def) => {
      capturedPage = def;
    },
    wx: mockWx,
  });

  const ctx = Object.assign({}, capturedPage, {
    data: JSON.parse(JSON.stringify(capturedPage.data)),
    _t: mockText.texts,
    _stopped: false,
    _fwCheckGen: 0,
    _fwCheckTimer: null,
    _fwInfo: null,
    _fwMeta: {
      target: 'esp32c3',
      version: '20261221-abcdef0',
      flash: '4mb',
      indexUrl: 'https://flash-gateway.pages.dev/firmware/index.json',
      hasMeta: true,
    },
    setData(patch) {
      Object.assign(this.data, patch);
    },
  });
  Object.keys(ctx._t).forEach((k) => {
    ctx._t[k] = ctx._t[k].zh;
  });

  // 1. Up to date -> does not hit /api/firmware
  ctx.checkFirmware();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gwFirmwareCalls, 0);
  assert.equal(ctx.data.fwChecking, false);
  assert.equal(ctx.data.fwUpdateAvailable, false);
  assert.ok(ctx.data.fwSummary.includes('20261221-abcdef0'));

  // 2. External check fails -> does not hit /api/firmware
  externalShouldFail = true;
  ctx._fwMeta.version = '20261220-1111111';
  ctx.checkFirmware();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gwFirmwareCalls, 0);
  assert.equal(ctx.data.fwUpdateAvailable, false);

  // 3. External check detects update -> hits /api/firmware
  externalShouldFail = false;
  ctx.checkFirmware();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gwFirmwareCalls, 1);
  assert.equal(ctx.data.fwUpdateAvailable, true);
});
