// libs/protocols/govee: the LAN API messages, the scan of the declaration,
// turn_on plans after Home Assistant, and the hub against a simulated light
// with and without a channel on local port 4002.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const govee = requireLibrary('protocols/govee/index.js');
const entities = requireLibrary('entities/index.js');
const { protocol } = govee;
const text = (data) => Buffer.from(data).toString('utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the scan of the declaration', () => {
  const declaration = JSON.parse(readFileSync(new URL('../plugins/com.govee.lan/oih.plugin.json', import.meta.url), 'utf8'));
  const rule = declaration.match.broadcast[0];
  assert.equal(rule.address, protocol.MULTICAST);
  assert.equal(rule.port, protocol.SCAN_PORT);
  assert.equal(rule.payload, Buffer.from(protocol.scan()).toString('hex'));
});

test('messages and answers', () => {
  assert.equal(text(protocol.turn(true)), '{"msg":{"cmd":"turn","data":{"value":1}}}');
  assert.equal(text(protocol.brightness(0)), '{"msg":{"cmd":"brightness","data":{"value":1}}}');
  assert.deepEqual(JSON.parse(text(protocol.temperature(12000))).msg.data, { color: { r: 0, g: 0, b: 0 }, colorTemInKelvin: 9000 });
  const scan = protocol.parseScan(
    protocol.decode(Buffer.from('{"msg":{"cmd":"scan","data":{"ip":"192.168.1.23","device":"1F:80:C5:32:32:36:72:4E","sku":"H618E","wifiVersionSoft":"1.02.03"}}}'))
  );
  assert.deepEqual(plain(scan), { host: '192.168.1.23', id: '1F:80:C5:32:32:36:72:4E', sku: 'H618E', firmware: '1.02.03' });
  const status = protocol.parseStatus(
    protocol.decode(Buffer.from('{"msg":{"cmd":"devStatus","data":{"onOff":1,"brightness":50,"color":{"r":255,"g":0,"b":0},"colorTemInKelvin":0}}}'))
  );
  assert.deepEqual(plain(protocol.attributesOf(status)), { color_mode: 'rgb', brightness: 127, rgb_color: [255, 0, 0], color_temp_kelvin: null });
  assert.equal(protocol.decode(Buffer.from('nonsense')), null);
});

test('turn_on plans', () => {
  const off = { on: false, brightness: 100, rgb: [255, 255, 255], kelvin: 0 };
  const plan = protocol.turnOnOf({ brightness: 255, hs_color: [120, 100] }, off);
  assert.deepEqual(plain(plan.messages.map((message) => JSON.parse(text(message)).msg.cmd)), ['turn', 'brightness', 'colorwc']);
  assert.deepEqual(plain(plan.state.rgb), [0, 255, 0]);
  const warm = protocol.turnOnOf({ color_temp_kelvin: 2700 }, { ...off, on: true });
  assert.deepEqual(plain(warm.messages.map((message) => JSON.parse(text(message)).msg.cmd)), ['colorwc']);
  assert.equal(warm.state.kelvin, 2700);
  const pct = protocol.turnOnOf({ brightness_pct: 45 }, { ...off, on: true });
  assert.equal(pct.state.brightness, 45);
});

/**
 * A light at 192.168.1.23 that answers on port 4002 only when the channel is
 * there. `mode`: 'bind' (the link binds 4002), 'old' (an app that cannot bind
 * a port), 'busy' (the link can bind ports but 4002 is taken).
 */
function fakeLink(light, mode) {
  const listeners = [];
  const sent = [];
  const opened = [];
  let port;
  const channel = {
    get port() {
      return port;
    },
    send(host, toPort, data) {
      const message = protocol.decode(new Uint8Array(data));
      sent.push({ host, port: toPort, cmd: message.cmd });
      if (host !== '192.168.1.23' || toPort !== protocol.COMMAND_PORT) return;
      if (message.cmd === 'turn') light.onOff = message.data.value;
      if (message.cmd === 'brightness') light.brightness = message.data.value;
      if (message.cmd === 'colorwc') Object.assign(light, { color: message.data.color, colorTemInKelvin: message.data.colorTemInKelvin });
      if (message.cmd !== 'devStatus' || port !== protocol.REPLY_PORT) return;
      const answer = Buffer.from(JSON.stringify({ msg: { cmd: 'devStatus', data: light } }));
      setTimeout(() => listeners.forEach((listener) => listener({ host, port: protocol.REPLY_PORT, family: 4, data: answer.buffer.slice(answer.byteOffset, answer.byteOffset + answer.length) })), 1);
    },
    onMessage: (listener) => listeners.push(listener),
    onClose() {},
    close() {},
  };
  return {
    sent,
    opened,
    available: true,
    supports: (feature) => mode !== 'old' && feature === 'datagram-port',
    datagram: (options) => {
      const wanted = options && options.port;
      opened.push(wanted);
      if (wanted !== undefined && mode !== 'bind') return Promise.reject(Object.assign(new Error('port 4002 is in use'), { code: 'conflict' }));
      port = wanted === undefined ? (mode === 'old' ? undefined : 50123) : wanted;
      return Promise.resolve(channel);
    },
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast: true, multicast: true }] }),
  };
}

test('the hub reads and sets a light on port 4002', async () => {
  const light = { onOff: 0, brightness: 40, color: { r: 255, g: 0, b: 0 }, colorTemInKelvin: 0 };
  const store = entities.createStore();
  const hub = govee.createHub({ link: fakeLink(light, 'bind'), store, poll: 0 });
  const info = await hub.add({ host: '192.168.1.23', id: '1F:80:C5:32:32:36:72:4E', sku: 'H618E' });
  assert.equal(info.assumed, false);
  const id = 'light.govee_1f80c5323236724e';
  assert.equal(store.get(id).state, 'off');
  await store.call(id, 'turn_on', { color_temp_kelvin: 3000 });
  assert.equal(store.get(id).state, 'on');
  assert.equal(store.get(id).attributes.color_mode, 'color_temp');
  hub.close();
});

test('without port 4002 the hub assumes the state and refuses to scan', async () => {
  const light = { onOff: 0, brightness: 40, color: { r: 255, g: 0, b: 0 }, colorTemInKelvin: 0 };
  const link = fakeLink(light, 'old');
  const store = entities.createStore();
  const hub = govee.createHub({ link, store, poll: 0 });
  await assert.rejects(hub.discover(), { code: 'unsupported', message: /4002/ });
  assert.deepEqual(link.opened, [undefined]);
  const info = await hub.add({ host: '192.168.1.23' });
  assert.equal(info.assumed, true);
  const id = 'light.govee_192168123';
  assert.equal(store.get(id).attributes.assumed_state, true);
  await store.call(id, 'turn_on', { brightness: 128 });
  assert.equal(light.onOff, 1);
  assert.equal(light.brightness, 50);
  assert.equal(store.get(id).state, 'on');
  assert.equal(link.sent.some((item) => item.cmd === 'devStatus'), false);
  hub.close();
});

test('when port 4002 is taken the hub still sends commands from another port', async () => {
  const light = { onOff: 0, brightness: 40, color: { r: 255, g: 0, b: 0 }, colorTemInKelvin: 0 };
  const link = fakeLink(light, 'busy');
  const store = entities.createStore();
  const hub = govee.createHub({ link, store, poll: 0 });
  await assert.rejects(hub.discover(), { code: 'unsupported', message: /4002/ });
  assert.deepEqual(link.opened, [protocol.REPLY_PORT, undefined]);
  const info = await hub.add({ host: '192.168.1.23' });
  assert.equal(info.assumed, true);
  await store.call('light.govee_192168123', 'turn_off');
  assert.equal(light.onOff, 0);
  await store.call('light.govee_192168123', 'turn_on');
  assert.equal(light.onOff, 1);
  hub.close();
});
