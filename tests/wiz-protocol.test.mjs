// libs/protocols/wiz: messages, bulb types, the pilot of light calls, and the
// hub against a simulated bulb on a fake link datagram channel.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const wiz = requireLibrary('protocols/wiz/index.js');
const entities = requireLibrary('entities/index.js');
const { protocol } = wiz;
const plain = (value) => JSON.parse(JSON.stringify(value));
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (data) => new TextDecoder().decode(data);

/** A link whose datagram channel is answered by `devices[host](message) → reply object | null`. */
function fakeLink(devices, { broadcast = true } = {}) {
  const sent = [];
  const listeners = { message: [], close: [] };
  const channel = {
    send(host, port, data) {
      const message = JSON.parse(text(data));
      sent.push({ host, port, message });
      const targets = host === '255.255.255.255' ? Object.keys(devices) : [host];
      for (const target of targets) {
        const reply = devices[target] && devices[target](message);
        if (!reply) continue;
        const bytes = new TextEncoder().encode(JSON.stringify(reply));
        setTimeout(() => listeners.message.forEach((listener) => listener({ host: target, port: 38899, family: 4, data: bytes.buffer })), 1);
      }
    },
    onMessage: (listener) => listeners.message.push(listener),
    onClose: (listener) => listeners.close.push(listener),
    close() {},
  };
  return {
    sent,
    available: true,
    datagram: () => Promise.resolve(channel),
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast }] }),
  };
}

function rgbBulb(state) {
  return (message) => {
    switch (message.method) {
      case 'registration':
        return { method: 'registration', env: 'pro', result: { mac: 'a8bb50818e7c', success: true } };
      case 'getSystemConfig':
        return { method: 'getSystemConfig', env: 'pro', result: { mac: 'a8bb50818e7c', moduleName: 'ESP01_SHRGB1C_31', fwVersion: '1.25.0', drvConf: [20, 2] } };
      case 'getModelConfig':
        return { method: 'getModelConfig', env: 'pro', error: { code: -32601, message: 'Method not found' } };
      case 'getUserConfig':
        return { method: 'getUserConfig', env: 'pro', result: { extRange: [2200, 6500] } };
      case 'getPilot':
        return { method: 'getPilot', env: 'pro', result: { mac: 'a8bb50818e7c', rssi: -55, ...state } };
      case 'setPilot':
        Object.assign(state, message.params);
        return { method: 'setPilot', env: 'pro', result: { success: true } };
      default:
        return null;
    }
  };
}

test('the registration probe is the one in the declaration', async () => {
  const declaration = JSON.parse(
    await (await import('node:fs/promises')).readFile(new URL('../plugins/com.wizconnected.light/oih.plugin.json', import.meta.url), 'utf8'),
  );
  assert.equal(declaration.match.broadcast[0].port, 38899);
  assert.equal(Buffer.from(declaration.match.broadcast[0].payload, 'hex').toString(), protocol.REGISTRATION);
  assert.equal(protocol.registrationMac(protocol.decode(new TextEncoder().encode('{"method":"registration","result":{"mac":"A8BB50818E7C"}}'))), 'a8bb50818e7c');
});

test('bulb types from the module name, the model and the user config', () => {
  const rgb = protocol.bulbType({ moduleName: 'ESP01_SHRGB1C_31', drvConf: [20, 1] }, null, { extRange: [2200, 6500] });
  assert.equal(rgb.kind, 'RGB');
  assert.equal(rgb.whiteChannels, 1);
  assert.deepEqual(plain(protocol.colorModesOf(rgb)), ['rgbw', 'color_temp']);
  const tw = protocol.bulbType({ moduleName: 'ESP56_SHTW3_01' }, { cctRange: [2700, 2700, 6500, 6500] }, null);
  assert.equal(tw.kind, 'TW');
  assert.deepEqual(plain(tw.kelvin), { min: 2700, max: 6500 });
  assert.equal(protocol.scenesOf(tw).length, 14);
  assert.equal(protocol.bulbType({ moduleName: 'ESP10_SOCKET_06' }).kind, 'SOCKET');
  assert.equal(protocol.bulbType({ moduleName: 'ESP01_SHDW1_31' }).kind, 'DW');
});

test('pilots of light calls', () => {
  const type = protocol.bulbType({ moduleName: 'ESP01_SHRGB1C_31' });
  assert.deepEqual(plain(protocol.pilotOf({ brightness: 255 }, type)), { state: true, dimming: 100 });
  assert.deepEqual(plain(protocol.pilotOf({ brightness: 1 }, type)), { state: true, dimming: 10 });
  assert.deepEqual(plain(protocol.pilotOf({ hs_color: [0, 100] }, type)), { state: true, r: 255, g: 0, b: 0, c: 0, w: 0 });
  assert.deepEqual(plain(protocol.pilotOf({ color_temp_kelvin: 9000 }, type)), { state: true, temp: 6500 });
  assert.deepEqual(plain(protocol.pilotOf({ effect: 'Ocean' }, type)), { state: true, sceneId: 1 });
  assert.deepEqual(plain(protocol.pilotOf({ effect: 'Rhythm' }, type)), { state: true });
});

test('light attributes: colour temperature first, a scene shows as brightness', () => {
  const type = protocol.bulbType({ moduleName: 'ESP01_SHRGB1C_31' });
  const modes = protocol.colorModesOf(type);
  const temp = protocol.lightAttributes({ state: true, dimming: 50, temp: 3000 }, type, modes);
  assert.equal(temp.color_mode, 'color_temp');
  assert.equal(temp.brightness, 128);
  const color = protocol.lightAttributes({ state: true, dimming: 100, r: 0, g: 0, b: 255, c: 0, w: 0 }, type, modes);
  assert.equal(color.color_mode, 'rgbww');
  assert.deepEqual(plain(color.hs_color), [240, 100]);
  const scene = protocol.lightAttributes({ state: true, dimming: 100, sceneId: 4 }, type, modes);
  assert.equal(scene.effect, 'Party');
  assert.equal(scene.color_mode, 'brightness');
});

test('the hub discovers, adds and controls a bulb', async () => {
  const state = { state: false, dimming: 40, temp: 2700, sceneId: 0 };
  const link = fakeLink({ '192.168.1.40': rgbBulb(state) });
  const store = entities.createStore();
  const hub = wiz.createHub({ link, store, poll: 0 });
  const found = await hub.discover({ timeout: 100 });
  assert.deepEqual(plain(found), [{ host: '192.168.1.40', mac: 'a8bb50818e7c' }]);
  const device = await hub.add(found[0]);
  assert.equal(device.id, 'wiz_a8bb50818e7c');
  const light = store.get('light.wiz_a8bb50818e7c');
  assert.equal(light.state, 'off');
  assert.deepEqual(plain(light.attributes.supported_color_modes), ['rgbww', 'color_temp']);
  assert.equal(store.get('sensor.wiz_a8bb50818e7c_rssi').state, -55);

  await store.call('light.wiz_a8bb50818e7c', 'turn_on', { hs_color: [120, 100], brightness: 255 });
  const set = link.sent.filter((item) => item.message.method === 'setPilot').at(-1);
  assert.deepEqual(set.message.params, { state: true, dimming: 100, r: 0, g: 255, b: 0, c: 0, w: 0 });
  assert.equal(store.get('light.wiz_a8bb50818e7c').state, 'on');
  await store.call('light.wiz_a8bb50818e7c', 'turn_off', {});
  assert.equal(store.get('light.wiz_a8bb50818e7c').state, 'off');
  await store.call('light.wiz_a8bb50818e7c', 'turn_on', { brightness: 128 });
  assert.equal(store.get('light.wiz_a8bb50818e7c').state, 'on');
  await store.call('light.wiz_a8bb50818e7c', 'turn_on', { brightness: 0 });
  assert.equal(store.get('light.wiz_a8bb50818e7c').state, 'off');
  hub.close();
});

test('a bulb that does not answer becomes unavailable', async () => {
  const link = fakeLink({ '192.168.1.40': rgbBulb({ state: true, dimming: 100 }) });
  const store = entities.createStore();
  const hub = wiz.createHub({ link, store, poll: 0, timeout: 200 });
  await assert.rejects(hub.add({ host: '192.168.1.99' }), { code: 'timeout' });
  await hub.add({ host: '192.168.1.40' });
  await tick();
  hub.close();
});

test('discovery needs a gateway that broadcasts', async () => {
  const hub = wiz.createHub({ link: fakeLink({}, { broadcast: false }), store: entities.createStore(), poll: 0 });
  await assert.rejects(hub.discover({ timeout: 50 }), { code: 'unsupported' });
  hub.close();
});
