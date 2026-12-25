// Protocol of the official HTTP device mini programs, without a device or a container.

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

const device = load('../sdk/device.js');

function fakeOih(handler) {
  const calls = [];
  return {
    calls,
    device: {
      request(path, init) {
        calls.push({ path, init });
        return Promise.resolve(handler(path, init));
      },
      rename(name) {
        calls.push({ rename: name });
        return Promise.resolve(name);
      },
    },
  };
}

test('one-key switch reads led and toggles /led', () => {
  assert.equal(device.oneKeyOn({ led: 'on' }), true);
  assert.equal(device.oneKeyOn({ led: 'off' }), false);
  assert.equal(device.oneKeyOn({}), false);
  assert.deepEqual(device.oneKeyCommand(true), { path: '/led', query: { status: 'on' } });
  assert.deepEqual(device.oneKeyCommand(false), { path: '/led', query: { status: 'off' } });
  assert.equal(device.withQuery('/led', { status: 'on' }), '/led?status=on');
  assert.equal(device.withQuery('/do-cmd', { cmd: 'a b' }), '/do-cmd?cmd=a+b');
});

test('DC1 switches are 1 or 0 and the query uses on or off', () => {
  const status = { logLed: 1, wifiLed: 0, plugin7: 1, plugin6: 0, plugin5: 1, plugin4: 0, Voltage: 220.5 };
  assert.deepEqual(device.dc1Switches(status), {
    logLed: true,
    wifiLed: false,
    plugin7: true,
    plugin6: false,
    plugin5: true,
    plugin4: false,
  });
  assert.equal(device.dc1Readings(status).Voltage, 220.5);
  assert.deepEqual(device.dc1Command('plugin7', false), { path: '/switch', query: { off: 'plugin7' } });
  assert.deepEqual(device.dc1Command('logLed', true), { path: '/switch', query: { on: 'logLed' } });
  assert.throws(() => device.dc1Command('nope', true));
});

test('TC1 writes every socket, not only the one that changed', () => {
  const slots = device.tc1Slots({ slot0: 1, slot1: 0, slot2: 1, slot3: 0, slot4: 0, slot5: 1, power: 12 });
  assert.deepEqual(slots, [true, false, true, false, false, true]);
  assert.equal(device.tc1Power({ power: 12 }), 12);
  const next = slots.slice();
  next[1] = true;
  const command = device.tc1Command(next);
  assert.equal(command.path, '/switch');
  assert.deepEqual(command.query, {
    slot0: '1',
    slot1: '1',
    slot2: '1',
    slot3: '0',
    slot4: '0',
    slot5: '1',
  });
  assert.equal(Object.keys(command.query).length, 6);
  assert.throws(() => device.tc1Command([true, false]));
  assert.equal(
    device.withQuery(command.path, command.query),
    '/switch?slot0=1&slot1=1&slot2=1&slot3=0&slot4=0&slot5=1',
  );
});

test('the 315/433 remote keeps the firmware path botton', () => {
  assert.deepEqual(device.rfCommand('up'), { path: '/botton', query: { status: 'up' } });
  assert.deepEqual(device.rfCommand('down'), { path: '/botton', query: { status: 'down' } });
  assert.throws(() => device.rfCommand('left'));
});

test('RGB color is unpadded hex and queued changes keep only the latest', () => {
  assert.equal(device.colorParam(0, 0, 0), '0');
  assert.equal(device.colorParam(255, 255, 255), 'ffffff');
  assert.equal(device.colorParam(16, 32, 48), '102030');
  assert.deepEqual(device.rgbaColorQuery(255, 0, 0, 10), { path: '/set', query: { c: 'ff0000', b: '10' } });
  assert.deepEqual(device.rgbaPowerQuery(false), { path: '/set', query: { b: '0' } });
  assert.deepEqual(device.rgbaEffectQuery(0), { path: '/set', query: { m: '0' } });
  assert.equal(device.rgbaEffectQuery(device.EFFECTS.indexOf('Rainbow')).query.m, String(device.EFFECTS.indexOf('Rainbow')));
  assert.deepEqual(device.rgbaSpeedQuery('faster'), { path: '/set', query: { s: '+' } });
  assert.deepEqual(device.rgbaSpeedQuery('slower'), { path: '/set', query: { s: '-' } });

  const state = { inflight: false, queued: null };
  const first = device.enqueueColor(state, { red: 1, green: 2, blue: 3, brightness: 4 });
  assert.deepEqual(first, { red: 1, green: 2, blue: 3, brightness: 4 });
  assert.equal(device.enqueueColor(state, { red: 5, green: 6, blue: 7, brightness: 8 }), null);
  assert.equal(device.enqueueColor(state, { red: 9, green: 0, blue: 1, brightness: 2 }), null);
  assert.deepEqual(device.finishColor(state), { red: 9, green: 0, blue: 1, brightness: 2 });
  assert.equal(device.finishColor(state), null);
  assert.equal(state.inflight, false);
});

test('readings keep integers and do not invent a unit', () => {
  assert.equal(device.formatReading(null), '—');
  assert.equal(device.formatReading(12), '12');
  assert.equal(device.formatReading(12.5, 2), '12.50');
  assert.equal(device.formatReading(12.0, 1), '12');
  assert.equal(device.formatReading('n/a'), 'n/a');
});

test('a firmware URL is http or https, and the upload field is update', () => {
  assert.equal(device.firmwareUrlOk('http://192.168.0.2/ota.bin'), true);
  assert.equal(device.firmwareUrlOk('https://example.com/a.bin'), true);
  assert.equal(device.firmwareUrlOk('ftp://example.com/a.bin'), false);
  assert.equal(device.firmwareUrlOk('not a url'), false);
  const built = device.multipartUpdate(Uint8Array.from([1, 2, 3]), 'edge');
  assert.equal(built.contentType, 'multipart/form-data; boundary=edge');
  const text = device.decodeUtf8(built.body);
  assert.match(text, /name="update"/);
  assert.match(text, /filename="ota.bin"/);
  assert.ok(built.body.includes(1) && built.body.includes(2) && built.body.includes(3));
});

test('rename hits the firmware before the app, and a missing bridge still counts', async () => {
  const oih = fakeOih(() => ({ statusCode: 200, data: 'ok' }));
  assert.equal(await device.renameDevice(oih, '  Lamp  '), 'Lamp');
  assert.deepEqual(oih.calls[0], {
    path: '/rename?name=Lamp',
    init: { method: 'GET', timeout: 2000, dataType: 'text' },
  });
  assert.deepEqual(oih.calls[1], { rename: 'Lamp' });

  const broken = fakeOih(() => ({ statusCode: 200, data: '' }));
  broken.device.rename = () => Promise.reject(Object.assign(new Error('no module'), { code: 'unsupported' }));
  assert.equal(await device.renameDevice(broken, 'Lamp'), 'Lamp');
  await assert.rejects(device.renameDevice(broken, '   '), /empty/);
});

test('status JSON is an object and a non-2xx response fails', async () => {
  const oih = fakeOih((path) => {
    if (path === '/status') return { statusCode: 200, data: '{"led":"on"}' };
    return { statusCode: 500, data: '' };
  });
  assert.deepEqual(await device.readJson(oih, '/status', 2000), { led: 'on' });
  await assert.rejects(device.requestDevice(oih, '/led', { status: 'on' }), /HTTP 500/);
});

test('firmware upload accepts a text body and rejects a non-zero code', async () => {
  const oih = fakeOih(() => ({ statusCode: 200, data: 'ok' }));
  await device.uploadFirmware(oih, Uint8Array.from([9]));
  assert.equal(oih.calls[0].init.method, 'POST');
  assert.equal(oih.calls[0].path, '/update');
  assert.match(oih.calls[0].init.header['content-type'], /multipart\/form-data/);

  const coded = fakeOih(() => ({ statusCode: 200, data: '{"code":1}' }));
  await assert.rejects(device.uploadFirmware(coded, Uint8Array.from([9])), /\/update/);
  const zero = fakeOih(() => ({ statusCode: 200, data: '{"code":0}' }));
  await device.uploadFirmware(zero, Uint8Array.from([9]));
});

test('UTF-8 round trip keeps text and replaces a broken byte', () => {
  const bytes = device.encodeUtf8('开关');
  assert.equal(device.decodeUtf8(bytes), '开关');
  assert.equal(device.decodeUtf8(Uint8Array.from([0xff, 0x41])), '\ufffdA');
});

test('TC1 MCP server rejects out-of-range socket numbers', async () => {
  const mcpUrl = new URL('../plugins/com.iotserv.devices.phicomm_tc1_a1/mcp/server.js', import.meta.url);
  const mod = { exports: {} };
  const req = (spec) => load(new URL(spec, mcpUrl).href);
  const mockOih = {
    http: async () => ({ status: 200, body: JSON.stringify({ slot0: 0, slot1: 0, slot2: 0, slot3: 0, slot4: 0, slot5: 0 }) }),
  };
  vm.runInThisContext(
    `(function (module, exports, require, oih) {${readFileSync(mcpUrl, 'utf8')}\n})`,
    { filename: mcpUrl.pathname },
  )(mod, mod.exports, req, mockOih);
  const ep = { id: 'tc1', host: '127.0.0.1', port: 80 };
  await assert.rejects(() => mod.exports.call('set_socket', { socket: 0, on: true }, ep), /1 and 6/);
  await assert.rejects(() => mod.exports.call('set_socket', { socket: 7, on: true }, ep), /1 and 6/);
  await assert.rejects(() => mod.exports.call('set_socket', { socket: 1.5, on: true }, ep), /1 and 6/);
  const ok = await mod.exports.call('set_socket', { socket: 2, on: true }, ep);
  assert.deepEqual(ok, { socket: 2, on: true });
});
