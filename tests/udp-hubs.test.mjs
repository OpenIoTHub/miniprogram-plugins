// The UDP hubs of Broadlink, Gree and Midea: a broadcast scan asks the
// gateway first, and a Broadlink answer counts only with its request's counter.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openLibraries, requireLibrary } from '../tools/lib/libs.mjs';

const load = openLibraries();
const broadlink = load('protocols/broadlink/index.js');
const gree = load('protocols/gree/index.js');
const midea = load('protocols/midea/index.js');
const entities = requireLibrary('entities/index.js');

const MAC = 'b4430d112233';
const DEVTYPE = 0x2719;

/** A link whose gateway reports `broadcast`; its channel records what is sent. */
function fakeLink(broadcast) {
  const sent = [];
  return {
    sent,
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast }] }),
    datagram: () =>
      Promise.resolve({
        send: (host, port) => sent.push({ host, port }),
        onMessage() {},
        close() {},
      }),
  };
}

for (const [name, lib] of [
  ['Broadlink', broadlink],
  ['Gree', gree],
  ['Midea', midea],
]) {
  test(`${name}: a broadcast scan needs a gateway that broadcasts`, async () => {
    const quiet = fakeLink(false);
    const hub = lib.createHub({ link: quiet, store: entities.createStore() });
    await assert.rejects(hub.discover({ timeout: 20 }), { code: 'unsupported' });
    assert.equal(quiet.sent.length, 0);
    await hub.discover({ address: '192.168.1.40', timeout: 20 });
    assert.ok(quiet.sent.length > 0);
    assert.ok(quiet.sent.every((item) => item.host === '192.168.1.40'));

    const loud = fakeLink(true);
    const other = lib.createHub({ link: loud, store: entities.createStore() });
    assert.equal((await other.discover({ timeout: 20 })).length, 0);
    assert.ok(loud.sent.some((item) => item.host === '255.255.255.255'));
  });
}

test('Broadlink: an answer with another counter is not the answer', async () => {
  const deviceSession = new broadlink.packet.Session(DEVTYPE, MAC);
  const listeners = [];
  const answer = (count, key) => {
    const payload = new Uint8Array(0x20);
    payload[0] = 0x78;
    payload.set(key, 4);
    deviceSession.key = broadlink.packet.INITIAL_KEY;
    deviceSession.count = (count - 1) & 0xffff;
    const framed = deviceSession.frame(0x65, payload).packet;
    const data = framed.buffer.slice(framed.byteOffset, framed.byteOffset + framed.length);
    listeners.forEach((listener) => listener({ host: '192.168.1.40', port: 80, data }));
  };
  const stale = new Uint8Array(16).fill(0xaa);
  const fresh = new Uint8Array(16).fill(0x55);
  const channel = {
    send(host, port, data) {
      const frame = broadlink.packet.parseFrame(new Uint8Array(data));
      setTimeout(() => {
        answer((frame.count - 1) & 0xffff, stale);
        answer(frame.count, fresh);
      }, 1);
    },
    onMessage: (listener) => listeners.push(listener),
  };
  const device = new broadlink.BroadlinkDevice({ udp: channel, host: '192.168.1.40', devtype: DEVTYPE, mac: MAC, timeout: 1000 });
  await device.auth();
  assert.deepEqual([...device.session.key], [...fresh]);
});

test('Gree: Fahrenheit currentTemperature does not shift with target TemRec bit', () => {
  const ac = new gree.AirConditioner({ mac: 'aabbcc112233' });
  ac.apply({ TemUn: 1, TemSen: 62, SetTem: 22, TemRec: 0 });
  const t0 = ac.currentTemperature();
  ac.apply({ TemUn: 1, TemSen: 62, SetTem: 22, TemRec: 1 });
  const t1 = ac.currentTemperature();
  assert.equal(t0, t1, 'room temperature must not depend on target setpoint TemRec bit');
});

test('Z-Wave JS climate preserves min_temp 0 and rejects unknown preset_mode', async () => {
  const zwPlatforms = load('protocols/zwavejs/platforms.js');
  const node = {
    values: {
      mode: { value: 1, metadata: { states: { '0': 'Off', '1': 'Heat', '11': 'Energy heat' } } },
      spHeat: { value: 20, metadata: { min: 0, max: 35, unit: '°F' } },
    },
  };
  const info = {
    kind: 'climate',
    entityId: 'climate.zw_1',
    values: { mode: 'mode' },
    setpoints: { 1: 'spHeat' },
  };
  const rendered = zwPlatforms.render(info, node);
  assert.equal(rendered.attributes.min_temp, 0);
  await assert.rejects(
    () => zwPlatforms.call(info, node, { service: 'set_preset_mode', data: { preset_mode: 'nonexistent' } }, () => Promise.resolve()),
    /nonexistent/,
  );
});

test('Broadlink: A1 negative temperature uses signed8 and hub toggle uses pre-optimistic call.entity', async () => {
  const dev = new broadlink.BroadlinkDevice({
    udp: { send() {}, onMessage() {}, onClose() {}, close() {} },
    host: '192.168.1.41',
    devtype: 0x2714,
    mac: 'aabbccddeeff',
  });
  dev.request = () => Promise.resolve(Uint8Array.from([0, 0, 0, 0, 0xfb, 0xfc, 45, 5, 2, 0, 1, 0, 0, 0]));
  const reading = await dev.a1Sensors();
  assert.equal(reading.temperature, -5.4);
  assert.equal(reading.humidity, 45.5);

  const store = entities.createStore({ optimistic: true });
  const hub = broadlink.createHub({ udp: { send() {}, onMessage() {}, onClose() {}, close() {} }, store, interval: 0 });
  const sent = [];
  const entry = {
    mac: 'aabbccddeeff',
    host: '192.168.1.42',
    info: { name: 'Plug' },
    codes: {},
    toggles: {},
    device: {
      type: { kind: 'switch', model: 'SP2', manufacturer: 'Broadlink', read: true },
      setState(change) {
        sent.push(change);
        return Promise.resolve(change);
      },
      close() {},
    },
  };
  hub.entries[entry.mac] = entry;
  hub.build(entry);
  hub.show(entry, { pwr: 1 });
  assert.equal(store.get('switch.broadlink_aabbccddeeff').state, 'on');
  await store.call('switch.broadlink_aabbccddeeff', 'toggle', {});
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ pwr: false }]);
  hub.close();
});
