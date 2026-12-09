// The simulated devices under tests/devices. Each one speaks enough of its
// protocol for the matching mini program's main path: read the state, change
// it, read it back.

import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { test } from 'node:test';

import { WebSocket } from 'ws';

import { startModbus } from './devices/modbus.mjs';
import { startShelly } from './devices/shelly.mjs';
import { startWiz } from './devices/wiz.mjs';
import { startWled } from './devices/wled.mjs';
import { startYeelight } from './devices/yeelight.mjs';

function udp(port, payload) {
  const socket = dgram.createSocket('udp4');
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.once('message', (message) => {
      socket.close();
      resolve(JSON.parse(message.toString('utf8')));
    });
    socket.send(payload, port, '127.0.0.1');
  });
}

function yeelight(port, request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let text = '';
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8');
      if (text.includes('\n')) {
        socket.end();
        resolve(JSON.parse(text));
      }
    });
    socket.on('error', reject);
    socket.write(`${JSON.stringify(request)}\r\n`);
  });
}

test('WiZ: registration, pilot read and setPilot', async () => {
  const lamp = await startWiz();
  try {
    const found = await udp(lamp.port, '{"method":"registration","params":{"phoneMac":"AAAAAAAAAAAA","register":false}}');
    assert.equal(found.result.mac, 'a8bb50c0ffee');
    const set = await udp(lamp.port, JSON.stringify({ method: 'setPilot', params: { state: true, dimming: 80, r: 0, g: 255, b: 0 } }));
    assert.equal(set.result.success, true);
    const pilot = await udp(lamp.port, '{"method":"getPilot","params":{}}');
    assert.equal(pilot.result.dimming, 80);
    assert.equal(pilot.result.g, 255);
    assert.equal(lamp.pilot.state, true);
  } finally {
    await lamp.close();
  }
});

test('Yeelight: get_prop and set_power', async () => {
  const lamp = await startYeelight();
  try {
    const before = await yeelight(lamp.port, { id: 1, method: 'get_prop', params: ['power', 'bright'] });
    assert.deepEqual(before.result, ['off', '50']);
    const set = await yeelight(lamp.port, { id: 2, method: 'set_power', params: ['on', 'smooth', 300] });
    assert.deepEqual(set.result, ['ok']);
    assert.equal(lamp.props.power, 'on');
  } finally {
    await lamp.close();
  }
});

test('WLED: /json, a state POST and a WebSocket push', async () => {
  const lamp = await startWled();
  try {
    const info = await (await fetch(`http://127.0.0.1:${lamp.port}/json/info`)).json();
    assert.equal(info.mac, 'aabbccddeeff');
    const posted = await fetch(`http://127.0.0.1:${lamp.port}/json/state`, {
      method: 'POST',
      body: JSON.stringify({ on: true, bri: 10, v: true }),
    });
    assert.equal((await posted.json()).bri, 10);
    const live = await new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${lamp.port}/ws`);
      socket.on('error', reject);
      socket.on('message', (data) => {
        socket.close();
        resolve(JSON.parse(String(data)));
      });
    });
    assert.equal(live.state.bri, 10);
    assert.equal(live.info.name, 'WLED');
  } finally {
    await lamp.close();
  }
});

test('Shelly: GetStatus, Switch.Set and a NotifyStatus push', async () => {
  const plug = await startShelly();
  try {
    const status = await rpc(plug.port, 'Shelly.GetStatus');
    assert.equal(status.result['switch:0'].output, false);
    const turned = await rpc(plug.port, 'Switch.Set', { id: 0, on: true });
    assert.equal(turned.result.was_on, false);
    assert.equal(plug.status['switch:0'].apower, 12.5);
    const pushed = await new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${plug.port}/rpc`);
      socket.on('error', reject);
      socket.on('open', () => socket.send(JSON.stringify({ id: 7, method: 'Switch.Toggle', params: { id: 0 } })));
      socket.on('message', (data) => {
        const message = JSON.parse(String(data));
        if (message.method === 'NotifyStatus') {
          socket.close();
          resolve(message);
        }
      });
    });
    assert.equal(pushed.params['switch:0'].output, false);
  } finally {
    await plug.close();
  }
});

test('Modbus: read a holding register, write it, and refuse an address past the table', async () => {
  const slave = await startModbus();
  try {
    const read = await modbus(slave.port, 1, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01]));
    assert.equal(read[0], 0x03);
    assert.equal(read.readUInt16BE(2), 230);
    const write = await modbus(slave.port, 2, Buffer.from([0x06, 0x00, 0x00, 0x01, 0x2c]));
    assert.equal(write[0], 0x06);
    assert.equal(slave.holding[0], 300);
    const bad = await modbus(slave.port, 3, Buffer.from([0x03, 0x00, 0x40, 0x00, 0x01]));
    assert.equal(bad[0], 0x83);
    assert.equal(bad[1], 2);
  } finally {
    await slave.close();
  }
});

function rpc(port, method, params) {
  return fetch(`http://127.0.0.1:${port}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, method, params }),
  }).then((response) => response.json());
}

function modbus(port, transaction, pdu) {
  const frame = Buffer.alloc(7 + pdu.length);
  frame.writeUInt16BE(transaction, 0);
  frame.writeUInt16BE(0, 2);
  frame.writeUInt16BE(1 + pdu.length, 4);
  frame[6] = 1;
  pdu.copy(frame, 7);
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      const answer = Buffer.concat(chunks);
      const length = answer.readUInt16BE(4);
      resolve(answer.subarray(7, 6 + length));
    });
    socket.on('error', reject);
    socket.end(frame);
  });
}
