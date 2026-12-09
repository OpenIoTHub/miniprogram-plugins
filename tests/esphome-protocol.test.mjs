// libs/protocols/esphome: the protobuf codec, the plaintext framing and the
// Noise framing against a responder of libs/crypto, with vectors worked out
// from api.proto (aioesphomeapi 46.30.0).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { loadEsphome } from './fixtures/esphome/load.mjs';

const lib = loadEsphome();
const { frames, protobuf, messages, noise, bytes, esphome } = lib;

const hex = (data) => Buffer.from(data).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
const encode = (name, fields) => protobuf.encode(messages.BY_NAME[name].fields, fields, messages.TYPES);
const decode = (name, data) => protobuf.decode(messages.BY_NAME[name].fields, data, messages.TYPES);

test('HelloRequest encodes as api.proto says and omits proto3 defaults', () => {
  assert.equal(hex(encode('HelloRequest', { clientInfo: 'a', apiVersionMajor: 1, apiVersionMinor: 19 })), '0a01611001' + '1813');
  assert.equal(hex(encode('HelloRequest', { clientInfo: '', apiVersionMajor: 0, outgoingConnectionTarget: false })), '');
});

test('scalars: negative int32 as ten bytes, zigzag sint32, fixed32, float, uint64', () => {
  const fan = encode('FanCommandRequest', { key: 0x12345678, hasSpeedLevel: true, speedLevel: -1 });
  assert.equal(hex(fan), '0d78563412' + '5001' + '58ffffffffffffffffff01');
  assert.equal(decode('FanCommandRequest', fan).speedLevel, -1);
  const adv = decode('BluetoothLERawAdvertisementsResponse', unhex('0a 0f 08 ff dd f7 e6 bc d7 2a 10 4f 18 01 22 01 02'));
  assert.equal(adv.advertisements.length, 1);
  assert.equal(adv.advertisements[0].address, 0xaabbccddeeff);
  assert.equal(adv.advertisements[0].rssi, -40);
  assert.equal(adv.advertisements[0].addressType, 1);
  assert.equal(hex(adv.advertisements[0].data), '02');
  assert.equal(esphome.macOf(adv.advertisements[0].address), 'AA:BB:CC:DD:EE:FF');
  const number = encode('NumberCommandRequest', { key: 1, state: 1 });
  assert.equal(hex(number), '0d01000000' + '150000803f');
});

test('repeated fields decode packed and unpacked, and defaults are filled in', () => {
  const packed = decode('ListEntitiesLightResponse', unhex('62 02 01 23'));
  const unpacked = decode('ListEntitiesLightResponse', unhex('60 01 60 23'));
  assert.deepEqual(packed.supportedColorModes, [1, 35]);
  assert.deepEqual(unpacked.supportedColorModes, [1, 35]);
  assert.equal(packed.name, '');
  assert.deepEqual(packed.effects, []);
  assert.equal(packed.minMireds, 0);
  const info = decode('DeviceInfoResponse', new Uint8Array(0));
  assert.equal(info.area, null);
  assert.deepEqual(info.devices, []);
});

test('unknown fields are skipped', () => {
  const message = decode('SwitchStateResponse', unhex('0d 07000000 10 01 f8 07 05 2a 03 616263'));
  assert.equal(message.key, 7);
  assert.equal(message.state, true);
});

test('plaintext frames split and joined across chunks', () => {
  const framer = new frames.PlainFramer();
  const payload = encode('HelloRequest', { clientInfo: 'a', apiVersionMajor: 1, apiVersionMinor: 19 });
  const frame = framer.encode(1, payload);
  assert.equal(hex(frame), '000701' + hex(payload));
  const twice = bytes.concat(frame, frame);
  const reader = new frames.PlainFramer();
  assert.deepEqual(reader.push(twice.subarray(0, 2)), []);
  const first = reader.push(twice.subarray(2, 12));
  assert.equal(first.length, 1);
  assert.equal(first[0].type, 1);
  assert.equal(hex(first[0].payload), hex(payload));
  assert.equal(reader.push(twice.subarray(12)).length, 1);
});

test('a plaintext reader that sees the encrypted marker asks for the key', () => {
  const reader = new frames.PlainFramer();
  assert.throws(() => reader.push(unhex('01 00 01 01')), { code: 'requires_encryption' });
  assert.throws(() => new frames.PlainFramer().push(unhex('02 00 00')), { code: 'protocol' });
});

function responder(psk) {
  return noise.handshake({ pattern: 'NNpsk0', initiator: false, psk: noise.decodePsk(psk), prologue: noise.ESPHOME_PROLOGUE });
}

function noiseFrame(body) {
  return bytes.concat(new Uint8Array([0x01, body.length >> 8, body.length & 0xff]), body);
}

test('Noise: ClientHello, ServerHello with name and MAC, handshake, then encrypted messages', () => {
  const psk = Buffer.from(randomBytes(32)).toString('base64');
  const framer = new frames.NoiseFramer(psk);
  const start = framer.start();
  assert.equal(hex(start.subarray(0, 3)), '010000');
  assert.equal(start[3], 0x01);
  const length = (start[4] << 8) | start[5];
  assert.equal(length, 49, 'one byte 0, then 32 bytes of key and the 16-byte tag');
  assert.equal(start[6], 0x00);
  const device = responder(psk);
  device.readMessage(start.subarray(7));
  const hello = noiseFrame(bytes.concat(new Uint8Array([0x01]), bytes.fromText('kitchen\0aabbccddeeff\0')));
  const answer = noiseFrame(bytes.concat(new Uint8Array([0x00]), device.writeMessage()));
  assert.deepEqual(framer.push(bytes.concat(hello, answer.subarray(0, 10))), []);
  assert.equal(framer.serverName, 'kitchen');
  assert.equal(framer.serverMac, 'aabbccddeeff');
  assert.equal(framer.ready, false);
  assert.deepEqual(framer.push(answer.subarray(10)), []);
  assert.equal(framer.ready, true);
  const session = device.split();
  const sealed = framer.encode(7, new Uint8Array(0));
  const plain = session.receive.decrypt(sealed.subarray(3));
  assert.equal(hex(plain), '00070000');
  const reply = session.send.encrypt(unhex('0008 0000'));
  const got = framer.push(noiseFrame(reply));
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 8);
  assert.equal(got[0].payload.length, 0);
});

test('Noise: the device refuses the key with "Handshake MAC failure"', () => {
  const framer = new frames.NoiseFramer(Buffer.from(randomBytes(32)).toString('base64'));
  framer.start();
  framer.push(noiseFrame(bytes.concat(new Uint8Array([0x01]), bytes.fromText('kitchen\0\0'))));
  const refusal = noiseFrame(bytes.concat(new Uint8Array([0x01]), bytes.fromText('Handshake MAC failure')));
  assert.throws(() => framer.push(refusal), { code: 'invalid_key' });
});

test('Noise: a plaintext answer, a bad key, an unknown protocol', () => {
  const psk = Buffer.from(randomBytes(32)).toString('base64');
  assert.throws(() => new frames.NoiseFramer(psk).push(unhex('00 00 00')), { code: 'plaintext' });
  assert.throws(() => new frames.NoiseFramer('not a key'), { code: 'bad_key' });
  const framer = new frames.NoiseFramer(psk);
  framer.start();
  assert.throws(() => framer.push(noiseFrame(new Uint8Array([0x02]))), { code: 'handshake' });
});

test('validKey and describe()', () => {
  assert.equal(esphome.validKey(Buffer.from(randomBytes(32)).toString('base64')), true);
  assert.equal(esphome.validKey(Buffer.from(randomBytes(31)).toString('base64')), false);
  assert.equal(esphome.validKey('x'.repeat(44)), false);
  const found = esphome.describe({
    name: 'kitchen._esphomelib._tcp.local.',
    hostname: 'kitchen.local.',
    port: 6053,
    text: ['mac=aabbccddeeff', 'friendly_name=Kitchen', 'api_encryption=Noise_NNpsk0_25519_ChaChaPoly_SHA256'],
    addripv4: ['192.168.1.50'],
  });
  assert.deepEqual(
    { name: found.name, host: found.host, port: found.port, mac: found.mac, friendlyName: found.friendlyName, encrypted: found.encrypted },
    { name: 'kitchen', host: '192.168.1.50', port: 6053, mac: 'aabbccddeeff', friendlyName: 'Kitchen', encrypted: true },
  );
  assert.equal(esphome.describe({ name: 'x', host: '127.0.0.1', port: 40000, txt: {} }).encrypted, false);
});
