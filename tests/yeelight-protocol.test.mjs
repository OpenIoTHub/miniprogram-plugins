// libs/protocols/yeelight: the search answer, the multicast search on a fake
// link datagram channel, and the line protocol and driver against a simulated
// lamp on a fake libs/net connection.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const yeelight = requireLibrary('protocols/yeelight/index.js');
const entities = requireLibrary('entities/index.js');
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (data) => new TextDecoder().decode(data);

const ANSWER = [
  'HTTP/1.1 200 OK',
  'Cache-Control: max-age=3600',
  'Location: yeelight://192.168.1.30:55443',
  'Server: POSIX UPnP/1.0 YGLC/1',
  'id: 0x000000000015243f',
  'model: color',
  'fw_ver: 18',
  'support: get_prop set_default set_power toggle set_bright start_cf stop_cf set_scene cron_add set_ct_abx set_rgb set_hsv set_name',
  'power: on',
  'bright: 100',
  'color_mode: 2',
  'ct: 4000',
  'rgb: 16711680',
  'hue: 100',
  'sat: 35',
  'name: desk',
  '',
].join('\r\n');

test('a search answer', () => {
  const lamp = yeelight.parseAnswer(ANSWER);
  assert.equal(lamp.id, '0x000000000015243f');
  assert.equal(lamp.host, '192.168.1.30');
  assert.equal(lamp.port, 55443);
  assert.equal(lamp.model, 'color');
  assert.ok(lamp.support.includes('set_ct_abx'));
  assert.equal(lamp.ct, 4000);
  assert.equal(lamp.name, 'desk');
  assert.equal(yeelight.parseAnswer(Buffer.from(ANSWER).toString('hex')).id, lamp.id);
  assert.equal(yeelight.parseAnswer('HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\n'), null);
});

test('the search goes to 239.255.255.250:1982 with ST wifi_bulb', async () => {
  const sent = [];
  const listeners = [];
  const channel = {
    send(host, port, data) {
      sent.push({ host, port, text: text(new Uint8Array(data)) });
      setTimeout(() => listeners.forEach((listener) => listener({ host: '192.168.1.30', port: 1982, family: 4, data: new TextEncoder().encode(ANSWER).buffer })), 1);
    },
    onMessage: (listener) => listeners.push(listener),
    onClose() {},
    close() {},
  };
  const link = {
    available: true,
    has: () => true,
    datagram: () => Promise.resolve(channel),
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast: true, multicast: true }] }),
  };
  const udp = await yeelight.open(link);
  const lamps = await yeelight.search(udp, { timeout: 1200 });
  assert.equal(lamps.length, 1);
  assert.equal(sent[0].host, '239.255.255.250');
  assert.equal(sent[0].port, 1982);
  assert.match(sent[0].text, /^M-SEARCH \* HTTP\/1\.1\r\n/);
  assert.match(sent[0].text, /\r\nST: wifi_bulb\r\n/);
  udp.multicast = false;
  await assert.rejects(yeelight.search(udp), { code: 'unsupported' });
});

/** A simulated lamp behind a fake net.create(link): answers commands and pushes props. */
function fakeNet(lamp) {
  const commands = [];
  let push = null;
  const net = {
    commands,
    push: (params) => push && push(params),
    tcp() {
      const listeners = { connect: [], data: [], close: [] };
      const emit = (name, value) => listeners[name].slice().forEach((listener) => listener(value));
      const connection = {
        state: 'connecting',
        on(name, listener) {
          listeners[name].push(listener);
          return () => {};
        },
        opened() {
          return new Promise((resolve) => setTimeout(() => resolve(connection), 1));
        },
        write(data) {
          for (const line of text(data).split('\r\n').filter(Boolean)) {
            const command = JSON.parse(line);
            commands.push(command);
            let result = ['ok'];
            if (command.method === 'get_prop') result = command.params.map((name) => (lamp[name] === undefined ? '' : String(lamp[name])));
            else if (command.method === 'set_power') lamp.power = command.params[0];
            else if (command.method === 'set_bright') lamp.bright = command.params[0];
            else if (command.method === 'set_ct_abx') Object.assign(lamp, { ct: command.params[0], color_mode: 2 });
            else if (command.method === 'set_hsv') Object.assign(lamp, { hue: command.params[0], sat: command.params[1], color_mode: 3 });
            setTimeout(() => emit('data', new TextEncoder().encode(JSON.stringify({ id: command.id, result }) + '\r\n')), 1);
          }
        },
        close() {
          connection.state = 'closed';
          emit('close', { error: null });
        },
      };
      setTimeout(() => {
        connection.state = 'open';
        emit('connect', {});
      }, 0);
      push = (params) => emit('data', new TextEncoder().encode(JSON.stringify({ method: 'props', params }) + '\r\n'));
      return connection;
    },
  };
  return net;
}

test('the driver: main light, background light and pushes', async () => {
  const lamp = { power: 'on', bright: 50, ct: 4000, rgb: 16711680, hue: 0, sat: 0, color_mode: 2, flowing: 0, bg_power: 'off', bg_bright: 20, bg_ct: 3000, bg_lmode: 2, active_mode: 0, nl_br: 1 };
  const net = fakeNet(lamp);
  const store = entities.createStore({ optimistic: true });
  const support = ['get_prop', 'set_power', 'set_bright', 'set_ct_abx', 'set_rgb', 'set_hsv', 'start_cf', 'stop_cf', 'bg_set_power'];
  const driver = yeelight.attach({ net, store, host: '192.168.1.30', id: '0x15243f', model: 'ceiling4', support, interval: 100000 });
  await tick(50);
  const main = store.get('light.yeelight_0x15243f');
  assert.equal(main.state, 'on');
  assert.equal(main.attributes.color_mode, 'color_temp');
  assert.equal(main.attributes.color_temp_kelvin, 4000);
  assert.equal(main.attributes.brightness, 128);
  assert.ok(store.get('light.yeelight_0x15243f_background'));
  assert.ok(store.get('switch.yeelight_0x15243f_night_light'));

  await store.call('light.yeelight_0x15243f', 'turn_on', { brightness: 255, color_temp_kelvin: 3000, transition: 1 });
  const sent = net.commands.slice(-2);
  assert.deepEqual(sent[0], { id: sent[0].id, method: 'set_bright', params: [100, 'smooth', 1000] });
  assert.deepEqual(sent[1].params, [3000, 'smooth', 1000]);

  net.push({ power: 'off' });
  await tick();
  assert.equal(store.get('light.yeelight_0x15243f').state, 'off');

  await store.call('switch.yeelight_0x15243f_night_light', 'turn_on', {});
  assert.deepEqual(net.commands.at(-1).params, ['on', 'smooth', 350, 5]);

  await store.call('light.yeelight_0x15243f', 'turn_on', { effect: 'Pulse' });
  assert.equal(net.commands.at(-1).method, 'start_cf');
  driver.close();
});

test('capabilities without a support list come from get_prop', () => {
  const caps = yeelight.capabilities('mono1', [], { ct: '2700', rgb: '', bg_power: '', nl_br: '', active_mode: '' });
  assert.equal(caps.ct, false);
  assert.equal(caps.color, false);
  assert.equal(caps.background, false);
  const color = yeelight.capabilities('color4', [], { ct: '4000', rgb: '255', bg_power: '', nl_br: '', active_mode: '' });
  assert.deepEqual({ ...color.range }, { min: 1700, max: 6500 });
});
