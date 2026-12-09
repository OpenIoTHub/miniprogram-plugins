// The main path of each simulated device, spoken by a client. `target` names
// the ports the client dials. A direct test uses the device's own ports; an
// end-to-end test uses ports that are forwarded through a gateway. Fields the
// device writes into its own packets (a LIFX service port, an SSDP LOCATION)
// stay the device's real ports: `lifxPort` and `locationPort`.

import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';

import { WebSocket } from 'ws';

import { openLibraries } from '../../tools/lib/libs.mjs';

import { broadlink, copyBytes, esphome, gree, lifx, miio, tplink } from './codec.mjs';

export async function exercise(kind, target) {
  switch (kind) {
    case 'wiz':
      return exerciseWiz(target.udp);
    case 'yeelight':
      return exerciseYeelight(target.tcp);
    case 'wled':
      return exerciseWled(target.tcp);
    case 'shelly':
      return exerciseShelly(target.tcp);
    case 'modbus':
      return exerciseModbus(target.tcp);
    case 'lifx':
      return exerciseLifx(target.udp, target.lifxPort ?? target.udp);
    case 'miio':
      return exerciseMiio(target.udp, target.token, target.deviceId);
    case 'kasa':
      return exerciseKasa(target.tcp);
    case 'deconz':
      return exerciseDeconz(target.tcp, target.key);
    case 'esphome':
      return exerciseEsphome(target.tcp);
    case 'gree':
      return exerciseGree(target.udp, target.mac, target.key);
    case 'broadlink':
      return exerciseBroadlink(target.udp, target.mac, target.devtype);
    case 'homekit':
      return exerciseHomekit(target.tcp, target.pin, target.id);
    case 'zwave':
      return exerciseZwave(target.tcp);
    case 'ssdp':
      return exerciseSsdp(target.ssdp, target.http, target.locationPort ?? target.http);
    default:
      throw new Error(`no exercise for ${kind}`);
  }
}

async function exerciseWiz(port) {
  const found = await udp(port, '{"method":"registration","params":{"phoneMac":"AAAAAAAAAAAA","register":false}}');
  assert.equal(found.result.mac, 'a8bb50c0ffee');
  const set = await udp(port, JSON.stringify({ method: 'setPilot', params: { state: true, dimming: 80, r: 0, g: 255, b: 0 } }));
  assert.equal(set.result.success, true);
  const pilot = await udp(port, '{"method":"getPilot","params":{}}');
  assert.equal(pilot.result.state, true);
  assert.equal(pilot.result.dimming, 80);
  assert.equal(pilot.result.g, 255);
}

async function exerciseYeelight(port) {
  const before = await yeelight(port, { id: 1, method: 'get_prop', params: ['power', 'bright'] });
  assert.deepEqual(before.result, ['off', '50']);
  const set = await yeelight(port, { id: 2, method: 'set_power', params: ['on', 'smooth', 300] });
  assert.deepEqual(set.result, ['ok']);
  const after = await yeelight(port, { id: 3, method: 'get_prop', params: ['power'] });
  assert.deepEqual(after.result, ['on']);
}

async function exerciseWled(port) {
  const info = await (await fetch(`http://127.0.0.1:${port}/json/info`)).json();
  assert.equal(info.mac, 'aabbccddeeff');
  const posted = await fetch(`http://127.0.0.1:${port}/json/state`, {
    method: 'POST',
    body: JSON.stringify({ on: true, bri: 10, v: true }),
  });
  assert.equal((await posted.json()).bri, 10);
  const live = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.on('error', reject);
    socket.on('message', (data) => {
      socket.close();
      resolve(JSON.parse(String(data)));
    });
  });
  assert.equal(live.state.bri, 10);
  assert.equal(live.info.name, 'WLED');
}

async function exerciseShelly(port) {
  const status = await rpc(port, 'Shelly.GetStatus');
  assert.equal(status.result['switch:0'].output, false);
  const turned = await rpc(port, 'Switch.Set', { id: 0, on: true });
  assert.equal(turned.result.was_on, false);
  const again = await rpc(port, 'Shelly.GetStatus');
  assert.equal(again.result['switch:0'].apower, 12.5);
  const pushed = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/rpc`);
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
}

async function exerciseModbus(port) {
  const read = await modbus(port, 1, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01]));
  assert.equal(read[0], 0x03);
  assert.equal(read.readUInt16BE(2), 230);
  const write = await modbus(port, 2, Buffer.from([0x06, 0x00, 0x00, 0x01, 0x2c]));
  assert.equal(write[0], 0x06);
  const again = await modbus(port, 3, Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01]));
  assert.equal(again.readUInt16BE(2), 300);
  const bad = await modbus(port, 4, Buffer.from([0x03, 0x00, 0x40, 0x00, 0x01]));
  assert.equal(bad[0], 0x83);
  assert.equal(bad[1], 2);
}

async function exerciseLifx(port, servicePort) {
  const service = await lifxUdp(port, lifx.protocol.encode({ type: lifx.protocol.TYPES.GetService, source: 1, sequence: 1 }));
  assert.equal(service.type, lifx.protocol.TYPES.StateService);
  assert.equal(lifx.protocol.parse(service).port, servicePort);
  const power = await lifxUdp(
    port,
    lifx.protocol.encode({
      type: lifx.protocol.TYPES.LightSetPower,
      source: 1,
      sequence: 2,
      ack: true,
      payload: lifx.protocol.setPowerPayload(false, 0),
    }),
  );
  assert.equal(power.type, lifx.protocol.TYPES.Acknowledgement);
}

async function exerciseMiio(port, token, deviceId) {
  const helloPacket = Buffer.alloc(32, 0xff);
  helloPacket.writeUInt16BE(0x2131, 0);
  helloPacket.writeUInt16BE(32, 2);
  const hello = miio.parseHello(await udpBytes(port, helloPacket));
  assert.equal(hello.token, token);
  assert.equal(hello.deviceId, deviceId);
  const request = miio.packet.encode(token, deviceId, hello.stamp + 1, { id: 1, method: 'get_prop', params: ['power'] });
  const answer = miio.packet.decode(token, new Uint8Array(await udpBytes(port, copyBytes(request))));
  const body = JSON.parse(Buffer.from(answer.data).toString('utf8').replace(/\0+$/, ''));
  assert.deepEqual(body.result, ['off']);
}

async function exerciseKasa(port) {
  const info = JSON.parse(await kasa(port, JSON.stringify({ system: { get_sysinfo: {} } })));
  assert.equal(info.system.get_sysinfo.model, 'HS110(EU)');
  await kasa(port, JSON.stringify({ system: { set_relay_state: { state: 1 } } }));
  const after = JSON.parse(await kasa(port, JSON.stringify({ system: { get_sysinfo: {} } })));
  assert.equal(after.system.get_sysinfo.relay_state, 1);
}

async function exerciseDeconz(port, key) {
  const config = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
  assert.equal(config.modelid, 'deCONZ');
  const paired = await (
    await fetch(`http://127.0.0.1:${port}/api`, { method: 'POST', body: JSON.stringify({ devicetype: 'oih' }) })
  ).json();
  assert.equal(paired[0].success.username, key);
  const turned = await (
    await fetch(`http://127.0.0.1:${port}/api/${key}/lights/1/state`, {
      method: 'PUT',
      body: JSON.stringify({ on: true, bri: 200 }),
    })
  ).json();
  assert.equal(turned[0].success['/lights/1/state/on'], true);
}

async function exerciseEsphome(port) {
  const hello = await esphomeCall(port, 'HelloRequest', { clientInfo: 'OpenIoTHub', apiVersionMajor: 1, apiVersionMinor: 19 });
  assert.equal(hello.name, 'HelloResponse');
  assert.equal(hello.message.name, 'kitchen');
  const turned = await esphomeCall(port, 'SwitchCommandRequest', { key: 1, state: true });
  assert.equal(turned.name, 'SwitchStateResponse');
  assert.equal(turned.message.state, true);
}

async function exerciseGree(port, mac, key) {
  const found = gree.protocol.parseScanReply(await udpBytes(port, '{"t":"scan"}'), '127.0.0.1', port);
  assert.equal(found.mac, mac);
  assert.equal(found.cipher, 1);
  const bound = gree.protocol.decode(new Uint8Array(await udpBytes(port, copyBytes(gree.protocol.bindRequest(mac, 1)))), [{ cipher: 1, key: null }]);
  assert.equal(bound.pack.key, key);
  const commanded = gree.protocol.decode(
    new Uint8Array(await udpBytes(port, copyBytes(gree.protocol.commandRequest(mac, { Pow: 1 }, 1, key)))),
    [{ cipher: 1, key }],
  );
  assert.equal(gree.protocol.parseProperties(commanded.pack).Pow, 1);
}

async function exerciseBroadlink(port, mac, devtype) {
  const hello = broadlink.parseHello(await udpBytes(port, copyBytes(broadlink.hello())), '127.0.0.1', port);
  assert.equal(hello.mac, mac);
  assert.equal(hello.devtype, devtype);
  const session = new broadlink.packet.Session(hello.devtype, hello.mac);
  const auth = session.frame(0x65, broadlink.packet.authPayload());
  const authFrame = broadlink.packet.parseFrame(new Uint8Array(await udpBytes(port, copyBytes(auth.packet))));
  assert.equal(authFrame.count, auth.count);
  assert.equal(authFrame.error, 0);
  const authPlain = session.decrypt(new Uint8Array(Buffer.from(authFrame.encrypted)));
  session.id = authPlain[0] | (authPlain[1] << 8) | (authPlain[2] << 16) | (authPlain[3] * 0x1000000);
  session.key = new Uint8Array(authPlain.subarray(4, 20));
  const off = new Uint8Array(16);
  off[0] = 1;
  const read = session.frame(0x6a, off);
  const readPlain = session.decrypt(broadlinkPayload(await udpBytes(port, copyBytes(read.packet))));
  assert.equal(readPlain[4], 0);
  const on = new Uint8Array(16);
  on[0] = 2;
  on[4] = 1;
  const set = session.frame(0x6a, on);
  await udpBytes(port, copyBytes(set.packet));
  const again = session.frame(0x6a, off);
  const againPlain = session.decrypt(broadlinkPayload(await udpBytes(port, copyBytes(again.packet))));
  assert.equal(againPlain[4], 1);
}

async function exerciseHomekit(port, pin, id) {
  const load = openLibraries({ crypto: globalThis.crypto });
  const libCrypto = load('crypto/index.js');
  const hap = load('protocols/hap/index.js');
  await libCrypto.random.ready();
  const identity = hap.pairing.createIdentity();
  const post = async (path, body) => new Uint8Array(await httpRound(port, pairingRequest(path, body)));
  const paired = await hap.pairing.pairSetup(post, { pin, identity });
  assert.equal(paired.AccessoryPairingID, id);
  const keys = await hap.pairing.pairVerify(post, paired);
  const listed = await secureRound(hap, port, keys, 'GET', '/accessories');
  const database = JSON.parse(listed.body);
  assert.equal(database.accessories[0].services[0].characteristics[0].value, false);
  const put = JSON.stringify({ characteristics: [{ aid: 1, iid: 8, value: true }] });
  const turned = await secureRound(hap, port, keys, 'PUT', '/characteristics', put);
  assert.match(turned.head, /^HTTP\/1\.1 204/);
  const after = await secureRound(hap, port, keys, 'GET', '/accessories');
  assert.equal(JSON.parse(after.body).accessories[0].services[0].characteristics[0].value, true);
}

async function exerciseZwave(port) {
  const link = zwave(port);
  try {
    const version = await link.next();
    assert.equal(version.type, 'version');
    assert.equal(version.maxSchemaVersion, 52);
    link.send({ command: 'initialize', messageId: 'initialize', schemaVersion: 52 });
    assert.equal((await link.next()).success, true);
    link.send({ command: 'start_listening', messageId: 'start-listening' });
    const listening = await link.next();
    assert.equal(listening.result.state.nodes[0].nodeId, 2);
    assert.equal(listening.result.state.nodes[0].values[0].value, false);
    link.send({
      command: 'node.set_value',
      messageId: 'set-1',
      nodeId: 2,
      valueId: { commandClass: 37, endpoint: 0, property: 'targetValue' },
      value: true,
    });
    assert.equal((await link.next()).result.status, 255);
    const event = await link.next();
    assert.equal(event.event.args.newValue, true);
    link.send({ command: 'start_listening', messageId: 'start-listening-2' });
    const again = await link.next();
    assert.equal(again.result.state.nodes[0].values[0].value, true);
  } finally {
    link.close();
  }
}

async function exerciseSsdp(ssdp, http, locationPort) {
  const answer = await udpText(ssdp, 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nST: upnp:rootdevice\r\n\r\n');
  assert.match(answer, new RegExp(`LOCATION: http://127.0.0.1:${locationPort}/description.xml`));
  const xml = await (await fetch(`http://127.0.0.1:${http}/description.xml`)).text();
  assert.match(xml, /MediaRenderer/);
}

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

function pairingRequest(path, body) {
  const payload = copyBytes(body);
  return Buffer.concat([
    Buffer.from(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/pairing+tlv8\r\nContent-Length: ${payload.length}\r\n\r\n`),
    payload,
  ]);
}

function httpRound(port, request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks = [];
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const all = Buffer.concat(chunks);
      const end = all.indexOf('\r\n\r\n');
      if (end < 0) return;
      const match = all.subarray(0, end).toString('utf8').match(/content-length:\s*(\d+)/i);
      const length = match ? Number(match[1]) : 0;
      if (all.length < end + 4 + length) return;
      socket.end();
      resolve(all.subarray(end + 4, end + 4 + length));
    });
    socket.on('error', reject);
    socket.write(request);
  });
}

function secureRound(hap, port, keys, method, path, json) {
  const encryptor = new hap.session.Encryptor(keys.writeKey);
  const decryptor = new hap.session.Decryptor(keys.readKey);
  let text = `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n`;
  if (json) text += `Content-Type: application/hap+json\r\nContent-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
  else text += '\r\n';
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let plain = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      const opened = decryptor.push(new Uint8Array(chunk));
      if (opened && opened.length) plain = Buffer.concat([plain, Buffer.from(opened)]);
      const end = plain.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = plain.subarray(0, end).toString('utf8');
      const match = head.match(/content-length:\s*(\d+)/i);
      const length = match ? Number(match[1]) : 0;
      if (plain.length < end + 4 + length) return;
      socket.end();
      resolve({ head, body: plain.subarray(end + 4, end + 4 + length).toString('utf8') });
    });
    socket.on('error', reject);
    socket.write(copyBytes(encryptor.seal(Buffer.from(text))));
  });
}

function esphomeCall(port, name, fields) {
  const definition = esphome.messages.BY_NAME[name];
  const payload = esphome.protobuf.encode(definition.fields, fields || {}, esphome.messages.TYPES);
  const frame = copyBytes(new esphome.frames.PlainFramer().encode(definition.id, payload));
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const framer = new esphome.frames.PlainFramer();
    socket.on('data', (chunk) => {
      const incoming = framer.push(new Uint8Array(chunk));
      if (!incoming.length) return;
      const answer = esphome.messages.BY_ID[incoming[0].type];
      socket.end();
      resolve({
        name: answer ? answer.name : '',
        message: answer ? esphome.protobuf.decode(answer.fields, incoming[0].payload, esphome.messages.TYPES) : null,
      });
    });
    socket.on('error', reject);
    socket.write(frame);
  });
}

function broadlinkPayload(message) {
  const parsed = broadlink.packet.parseFrame(new Uint8Array(message));
  return new Uint8Array(Buffer.from(parsed.encrypted));
}

function zwave(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const queue = [];
  const waiters = [];
  socket.on('message', (data) => {
    const message = JSON.parse(String(data));
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  return {
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve) => waiters.push(resolve))),
    send: (message) => socket.send(JSON.stringify(message)),
    close: () => socket.close(),
  };
}

function rpc(port, method, params) {
  return fetch(`http://127.0.0.1:${port}/rpc`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, method, params }),
  }).then((response) => response.json());
}

function lifxUdp(port, packet) {
  return udpBytes(port, copyBytes(packet)).then((message) => lifx.protocol.decode(message));
}

function udpBytes(port, payload) {
  const socket = dgram.createSocket('udp4');
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.once('message', (message) => {
      socket.close();
      resolve(message);
    });
    socket.send(payload, port, '127.0.0.1');
  });
}

function udpText(port, payload) {
  return udpBytes(port, payload).then((message) => message.toString('utf8'));
}

function kasa(port, text) {
  const frame = copyBytes(tplink.xor.frame(text));
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks = [];
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const answer = Buffer.concat(chunks);
      if (answer.length < 4) return;
      const length = answer.readUInt32BE(0);
      if (answer.length < 4 + length) return;
      socket.end();
      resolve(tplink.xor.decrypt(answer.subarray(4, 4 + length)));
    });
    socket.on('error', reject);
    socket.write(frame);
  });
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
    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const answer = Buffer.concat(chunks);
      if (answer.length < 6) return;
      const length = answer.readUInt16BE(4);
      if (answer.length < 6 + length) return;
      socket.end();
      resolve(answer.subarray(7, 6 + length));
    });
    socket.on('error', reject);
    socket.write(frame);
  });
}
