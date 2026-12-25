// libs/protocols/fluxled: checksums, commands, the state answer, discovery
// answers, turn-on commands per colour mode, and the hub against a simulated
// controller on a fake link (TCP and datagram).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const fluxled = requireLibrary('protocols/fluxled/index.js');
const entities = requireLibrary('entities/index.js');
const { protocol } = fluxled;
const hex = (data) => Buffer.from(data).toString('hex');
const plain = (value) => JSON.parse(JSON.stringify(value));

function stateBytes({ model = 0x33, on = true, pattern = 0x61, delay = 0x10, r = 255, g = 0, b = 0, warm = 0, version = 9, cool = 0 } = {}) {
  return protocol.frame([0x81, model, on ? 0x23 : 0x24, pattern, 0x01, delay, r, g, b, warm, version, cool, 0xf0]);
}

test('commands carry the checksum', () => {
  assert.equal(hex(protocol.query()), '818a8b96');
  assert.equal(hex(protocol.power(true)), '71230fa3');
  assert.equal(hex(protocol.power(false)), '71240fa4');
  const rgb = protocol.modelOf(0x33);
  assert.equal(hex(protocol.levels(rgb, 255, 0, 0, 0, 0, protocol.WRITE.ALL)), '31ff000000000f3f');
  const rgbcw = protocol.modelOf(0x07);
  assert.equal(protocol.levels(rgbcw, 1, 2, 3, 4, 5, 0).length, 9);
  assert.equal(hex(protocol.pattern('colorloop', 100)), '6125010f96');
  assert.equal(protocol.delayOf(0), 31);
});

test('the state answer and discovery answers', () => {
  const state = protocol.parseState(stateBytes({ pattern: 0x26 }));
  assert.equal(state.model, 0x33);
  assert.equal(state.on, true);
  assert.equal(state.effect, 'red_fade');
  const broken = stateBytes();
  broken[13] ^= 1;
  assert.equal(protocol.parseState(broken), null);
  assert.deepEqual(plain(protocol.parseDiscovery(new TextEncoder().encode('192.168.1.50,ACCF23123456,AK001-ZJ200'))), {
    host: '192.168.1.50',
    mac: 'accf23123456',
    model: 'AK001-ZJ200',
  });
  assert.equal(protocol.parseDiscovery(new TextEncoder().encode('+ok')), null);
  assert.equal(protocol.measure(new Uint8Array([0x81, 1, 2])), -1);
  assert.equal(protocol.measure(new Uint8Array([0x0f, 0x71, 0x23, 0xa3])), 4);
  assert.equal(protocol.measure(new Uint8Array([0x55])), 1);
});

test('turn-on commands per colour mode', () => {
  const rgb = protocol.modelOf(0x33);
  const off = protocol.parseState(stateBytes({ on: false }));
  const commands = protocol.commandsOf({ hs_color: [120, 100], brightness: 128 }, rgb, off);
  assert.equal(hex(commands[0]), '71230fa3');
  assert.equal(hex(commands[1]).slice(0, 8), '31008000');
  const cct = protocol.modelOf(0x35);
  const warm = protocol.commandsOf({ color_temp_kelvin: 2700, brightness: 255 }, cct, protocol.parseState(stateBytes({ model: 0x35 })));
  assert.equal(hex(warm[0]).slice(0, 14), '31000000ff000f');
  const dim = protocol.modelOf(0x21);
  const level = protocol.commandsOf({ brightness: 100 }, dim, protocol.parseState(stateBytes({ model: 0x21, r: 0, warm: 200 })));
  assert.equal(level[0][4], 100);
  const effect = protocol.commandsOf({ effect: 'colorjump' }, rgb, protocol.parseState(stateBytes()));
  assert.equal(effect[0][1], 0x38);
  const rgbwModel = protocol.modelOf(0x06);
  const scaledRgbw = protocol.commandsOf({ rgbw_color: [255, 0, 0, 255], brightness_pct: 50 }, rgbwModel, protocol.parseState(stateBytes({ model: 0x06 })));
  assert.equal(scaledRgbw[0][1], 128);
  assert.equal(scaledRgbw[0][4], 128);
});

test('attributes of a state', () => {
  const rgbw = protocol.modelOf(0x06);
  const attributes = protocol.attributesOf(protocol.parseState(stateBytes({ model: 0x06, r: 0, g: 0, b: 255, warm: 10 })), rgbw);
  assert.equal(attributes.color_mode, 'rgbw');
  assert.deepEqual(plain(attributes.rgbw_color), [0, 0, 255, 10]);
  const bulb = protocol.modelOf(0x44);
  const white = protocol.attributesOf(protocol.parseState(stateBytes({ model: 0x44, r: 0, warm: 77 })), bulb);
  assert.equal(white.color_mode, 'white');
  assert.equal(white.brightness, 77);
});

/** A link whose tcp() reaches a simulated controller and whose datagram channel answers discovery. */
function fakeLink(controller) {
  const written = [];
  return {
    written,
    available: true,
    has: () => true,
    tcp(host, port) {
      const listeners = { connect: [], message: [], error: [], close: [] };
      const emit = (name, value) => listeners[name].forEach((listener) => listener(value));
      setTimeout(() => emit('connect', {}), 1);
      return {
        onConnect: (listener) => listeners.connect.push(listener),
        onMessage: (listener) => listeners.message.push(listener),
        onError: (listener) => listeners.error.push(listener),
        onClose: (listener) => listeners.close.push(listener),
        write(data) {
          const bytes = new Uint8Array(data);
          written.push(hex(bytes));
          const reply = controller(bytes);
          if (reply) setTimeout(() => emit('message', { message: reply.buffer.slice(0) }), 1);
        },
        close: () => emit('close', {}),
      };
    },
    datagram() {
      const listeners = [];
      return Promise.resolve({
        send(host, port, data) {
          if (new TextDecoder().decode(data) !== protocol.PROBE) return;
          const answer = new TextEncoder().encode('192.168.1.50,ACCF23123456,AK001-ZJ200');
          setTimeout(() => listeners.forEach((listener) => listener({ host: '192.168.1.50', port: 48899, family: 4, data: answer.buffer })), 1);
        },
        onMessage: (listener) => listeners.push(listener),
        onClose() {},
        close() {},
      });
    },
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast: true }] }),
  };
}

test('the hub adds and controls a controller', async () => {
  const device = { on: false, r: 255, g: 0, b: 0 };
  const link = fakeLink((bytes) => {
    if (bytes[0] === 0x71) device.on = bytes[1] === 0x23;
    if (bytes[0] === 0x31) Object.assign(device, { r: bytes[1], g: bytes[2], b: bytes[3] });
    if (bytes[0] === 0x81) return stateBytes({ model: 0x33, ...device });
    return null;
  });
  const store = entities.createStore();
  const hub = fluxled.createHub({ link, store, poll: 0 });
  const found = await hub.discover({ timeout: 100 });
  assert.equal(found[0].mac, 'accf23123456');
  const info = await hub.add(found[0]);
  assert.equal(info.id, 'fluxled_accf23123456');
  const id = 'light.fluxled_accf23123456';
  assert.equal(store.get(id).state, 'off');
  assert.deepEqual(plain(store.get(id).attributes.supported_color_modes), ['rgb']);
  await store.call(id, 'turn_on', { rgb_color: [0, 0, 255] });
  assert.equal(store.get(id).state, 'on');
  assert.deepEqual(plain(store.get(id).attributes.rgb_color), [0, 0, 255]);
  await store.call(id, 'turn_off', {});
  assert.equal(store.get(id).state, 'off');
  hub.close();
});
