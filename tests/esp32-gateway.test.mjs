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
});
