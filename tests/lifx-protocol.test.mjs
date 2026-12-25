// libs/protocols/lifx: the header, the probe of the declaration, state
// payloads, HSBK changes after Home Assistant, and the hub against a
// simulated light on a fake link datagram channel.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const lifx = requireLibrary('protocols/lifx/index.js');
const entities = requireLibrary('entities/index.js');
const { protocol } = lifx;
const { TYPES } = protocol;
const hex = (data) => Buffer.from(data).toString('hex');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the probe of the declaration is a tagged GetService', () => {
  const declaration = JSON.parse(readFileSync(new URL('../plugins/com.lifx.lan/oih.plugin.json', import.meta.url), 'utf8'));
  assert.equal(declaration.match.broadcast[0].payload, hex(protocol.probe()));
  const message = protocol.decode(protocol.probe());
  assert.equal(message.tagged, true);
  assert.equal(message.type, TYPES.GetService);
  assert.equal(message.source, protocol.PROBE_SOURCE);
  assert.equal(message.size, 36);
});

test('a targeted message and its answers', () => {
  const target = Uint8Array.from([0xd0, 0x73, 0xd5, 1, 2, 3]);
  const message = protocol.encode({ type: TYPES.LightGet, source: 1234, target, sequence: 7, res: true });
  const decoded = protocol.decode(message);
  assert.equal(decoded.tagged, false);
  assert.equal(decoded.serial, 'd073d5010203');
  assert.equal(decoded.sequence, 7);
  assert.equal(message[22], 1);
  const payload = new Uint8Array(52);
  new DataView(payload.buffer).setUint16(0, 21845, true);
  new DataView(payload.buffer).setUint16(2, 65535, true);
  new DataView(payload.buffer).setUint16(4, 32768, true);
  new DataView(payload.buffer).setUint16(6, 3500, true);
  new DataView(payload.buffer).setUint16(10, 65535, true);
  payload.set(new TextEncoder().encode('Desk'), 12);
  const state = protocol.parse(protocol.decode(protocol.encode({ type: TYPES.LightState, source: 1, target, payload })));
  assert.equal(state.label, 'Desk');
  const attributes = protocol.attributesOf(state, protocol.productOf(1, 27));
  assert.equal(attributes.color_mode, 'hs');
  assert.deepEqual(plain(attributes.hs_color), [120, 100]);
  assert.equal(attributes.brightness, 128);
  assert.equal(protocol.rssiOf(0.0001), -40);
});

test('HSBK changes after parse_hsbk_changes', () => {
  const current = { hue: 0, saturation: 0, brightness: 65535, kelvin: 2700 };
  const color = protocol.productOf(1, 27);
  const red = protocol.hsbkOf({ hs_color: [0, 100] }, current, color);
  assert.equal(red.saturation, 65535);
  assert.equal(red.kelvin, 3500);
  const warm = protocol.hsbkOf({ color_temp_kelvin: 2000 }, { ...current, saturation: 65535 }, color);
  assert.equal(warm.saturation, 0);
  assert.equal(warm.kelvin, 2500);
  assert.equal(protocol.hsbkOf({}, current, color), null);
  const white = protocol.productOf(1, 51);
  assert.deepEqual(plain(protocol.colorModesOf(white)), ['brightness']);
  assert.equal(protocol.productOf(1, 70).relays, true);
});

/** A light that answers GetService, GetVersion, LightGet and the Set messages. */
function fakeLink(light) {
  const listeners = [];
  const serial = Uint8Array.from([0xd0, 0x73, 0xd5, 0xaa, 0xbb, 0xcc]);
  const reply = (request, type, payload) => {
    const bytes = protocol.encode({ type, source: request.source, target: serial, sequence: request.sequence, payload });
    setTimeout(() => listeners.forEach((listener) => listener({ host: '192.168.1.60', port: 56700, family: 4, data: bytes.buffer })), 1);
  };
  const channel = {
    send(host, port, data) {
      if (host !== '192.168.1.60' && host !== '255.255.255.255') return;
      const request = protocol.decode(new Uint8Array(data));
      const view = new DataView(request.payload.buffer, request.payload.byteOffset, request.payload.byteLength);
      switch (request.type) {
        case TYPES.GetService:
          return reply(request, TYPES.StateService, Uint8Array.from([1, 0x7c, 0xdd, 0, 0]));
        case TYPES.GetVersion:
          return reply(request, TYPES.StateVersion, Uint8Array.from([1, 0, 0, 0, 27, 0, 0, 0, 0, 0, 0, 0]));
        case TYPES.LightGet: {
          const payload = new Uint8Array(52);
          const out = new DataView(payload.buffer);
          out.setUint16(0, light.hue, true);
          out.setUint16(2, light.saturation, true);
          out.setUint16(4, light.brightness, true);
          out.setUint16(6, light.kelvin, true);
          out.setUint16(10, light.power, true);
          payload.set(new TextEncoder().encode('Kitchen'), 12);
          return reply(request, TYPES.LightState, payload);
        }
        case TYPES.LightSetColor:
          light.hue = view.getUint16(1, true);
          light.saturation = view.getUint16(3, true);
          light.brightness = view.getUint16(5, true);
          light.kelvin = view.getUint16(7, true);
          return reply(request, TYPES.Acknowledgement);
        case TYPES.LightSetPower:
          light.power = view.getUint16(0, true);
          return reply(request, TYPES.Acknowledgement);
        default:
          return undefined;
      }
    },
    onMessage: (listener) => listeners.push(listener),
    onClose() {},
    close() {},
  };
  return {
    available: true,
    datagram: () => Promise.resolve(channel),
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast: true }] }),
  };
}

test('the hub discovers, adds and controls a light', async () => {
  const light = { hue: 0, saturation: 0, brightness: 65535, kelvin: 3500, power: 0 };
  const store = entities.createStore();
  const hub = lifx.createHub({ link: fakeLink(light), store, poll: 0 });
  const found = await hub.discover({ timeout: 100 });
  assert.equal(found[0].serial, 'd073d5aabbcc');
  const info = await hub.add(found[0]);
  assert.equal(info.name, 'Kitchen');
  const id = 'light.lifx_d073d5aabbcc';
  assert.equal(store.get(id).state, 'off');
  await store.call(id, 'turn_on', { hs_color: [240, 50], brightness: 255 });
  assert.equal(light.power, 65535);
  assert.equal(store.get(id).attributes.color_mode, 'hs');
  await store.call(id, 'turn_off', { transition: 2 });
  assert.equal(store.get(id).state, 'off');
  await store.call(id, 'turn_on', { brightness: 128 });
  assert.equal(light.power, 65535);
  await store.call(id, 'turn_on', { brightness: 0 });
  assert.equal(light.power, 0);
  hub.close();
});
