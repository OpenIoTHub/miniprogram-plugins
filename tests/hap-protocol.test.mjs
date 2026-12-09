// libs/protocols/hap: TLV8, setup codes, the encrypted frames (against
// node's ChaCha20-Poly1305), the HTTP/EVENT parser, TXT records and value
// coercion.

import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const hap = requireLibrary('protocols/hap/index.js', { crypto: globalThis.crypto });
const { tlv8, session, discovery, model, pairing } = hap;

const text = (bytes) => Buffer.from(bytes).toString('utf8');
const u8 = (value) => new Uint8Array(Buffer.from(value));

test('TLV8: short and long values, numbers, separators, joining fragments', () => {
  const long = new Uint8Array(600).map((_, i) => i & 0xff);
  const encoded = tlv8.encode([
    [tlv8.TYPE.state, 1],
    [tlv8.TYPE.method, 0],
    [tlv8.TYPE.publicKey, long],
    [tlv8.TYPE.identifier, 'abc'],
    [tlv8.TYPE.separator],
    [tlv8.TYPE.permissions, 0x0102],
  ]);
  assert.deepEqual([...encoded.subarray(0, 6)], [6, 1, 1, 0, 1, 0]);
  // 600 bytes: 255 + 255 + 90.
  assert.equal(encoded[6], 3);
  assert.equal(encoded[7], 255);
  assert.equal(encoded[6 + 257], 3);
  assert.equal(encoded[6 + 514 + 1], 90);
  const items = tlv8.decode(encoded);
  const map = tlv8.toMap(items);
  assert.equal(tlv8.toNumber(map[tlv8.TYPE.state]), 1);
  assert.deepEqual([...map[tlv8.TYPE.publicKey]], [...long]);
  assert.equal(text(map[tlv8.TYPE.identifier]), 'abc');
  assert.equal(tlv8.toNumber(map[tlv8.TYPE.permissions]), 0x0102);
  assert.ok(items.some(([type]) => type === tlv8.TYPE.separator));
});

test('TLV8: errors carry the HAP error and the retry delay', () => {
  const map = tlv8.toMap(tlv8.decode(tlv8.encode([[tlv8.TYPE.state, 2], [tlv8.TYPE.error, 3], [tlv8.TYPE.retryDelay, 30]])));
  const error = tlv8.errorOf(map, 'pair-setup M2');
  assert.equal(error.code, 'backoff');
  assert.equal(error.retryDelay, 30);
  assert.throws(() => tlv8.decode(new Uint8Array([1])), { code: 'protocol' });
  assert.throws(() => tlv8.decode(new Uint8Array([1, 5, 0])), { code: 'protocol' });
});

test('setup codes: formats, trivial codes refused unless allowed', () => {
  assert.equal(pairing.setupCode('51808582'), '518-08-582');
  assert.equal(pairing.setupCode('518-08-582'), '518-08-582');
  assert.equal(pairing.setupCode(' 5180 8582 '), '518-08-582');
  assert.throws(() => pairing.setupCode('1234567'), { code: 'bad_code' });
  assert.throws(() => pairing.setupCode('111-11-111'), { code: 'insecure_code' });
  assert.throws(() => pairing.setupCode('12345678'), { code: 'insecure_code' });
  assert.equal(pairing.setupCode('111-11-111', true), '111-11-111');
  assert.equal(pairing.setupCode('12345678', true), '123-45-678');
});

function nodeSeal(key, counter, plain) {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64LE(BigInt(counter), 4);
  const length = Buffer.alloc(2);
  length.writeUInt16LE(plain.length);
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  cipher.setAAD(length);
  return Buffer.concat([length, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

test('frames: Encryptor matches ChaCha20-Poly1305 with counter nonces; Decryptor splits and joins', () => {
  const key = randomBytes(32);
  const plain = randomBytes(2500);
  const sealed = Buffer.from(new session.Encryptor(new Uint8Array(key)).seal(new Uint8Array(plain)));
  const expected = Buffer.concat([
    nodeSeal(key, 0, plain.subarray(0, 1024)),
    nodeSeal(key, 1, plain.subarray(1024, 2048)),
    nodeSeal(key, 2, plain.subarray(2048)),
  ]);
  assert.equal(sealed.toString('hex'), expected.toString('hex'));
  const decryptor = new session.Decryptor(new Uint8Array(key));
  const parts = [];
  for (let i = 0; i < sealed.length; i += 333) parts.push(Buffer.from(decryptor.push(new Uint8Array(sealed.subarray(i, i + 333)))));
  assert.equal(Buffer.concat(parts).toString('hex'), plain.toString('hex'));
  const bad = Buffer.from(nodeSeal(key, 0, Buffer.from('x')));
  bad[3] ^= 1;
  assert.throws(() => new session.Decryptor(new Uint8Array(key)).push(new Uint8Array(bad)), { code: 'decrypt' });
});

test('messages: HTTP with Content-Length, chunked bodies, EVENT/1.0, split anywhere', () => {
  const stream = u8(
    'HTTP/1.1 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: 2\r\n\r\n{}' +
      'EVENT/1.0 200 OK\r\nContent-Type: application/hap+json\r\nContent-Length: 50\r\n\r\n{"characteristics":[{"aid":1,"iid":10,"value":1}]}' +
      'HTTP/1.1 207 Multi-Status\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n' +
      'HTTP/1.1 204 No Content\r\n\r\n'
  );
  for (const step of [1, 7, stream.length]) {
    const parser = new session.MessageParser();
    const messages = [];
    for (let i = 0; i < stream.length; i += step) messages.push(...parser.push(stream.subarray(i, i + step)));
    assert.equal(messages.length, 4, `step ${step}`);
    assert.equal(messages[0].status, 200);
    assert.equal(text(messages[0].body), '{}');
    assert.equal(messages[1].protocol, 'EVENT');
    assert.equal(JSON.parse(text(messages[1].body)).characteristics[0].value, 1);
    assert.equal(messages[2].status, 207);
    assert.equal(text(messages[2].body), 'hello');
    assert.equal(messages[3].status, 204);
    assert.equal(messages[3].body.length, 0);
  }
});

test('TXT records: id, flags, category, from link.mdns and oih.endpoint', () => {
  const found = discovery.fromService({
    name: 'Eve Energy 1A2B',
    type: '_hap._tcp',
    hostname: 'Eve-Energy.local.',
    port: 51826,
    text: ['c#=3', 'ff=1', 'id=AA:BB:CC:DD:EE:FF', 'md=Eve Energy', 'pv=1.1', 's#=1', 'sf=1', 'ci=7', 'sh=abc='],
    addripv4: ['192.168.1.20'],
  });
  assert.equal(found.id, 'aa:bb:cc:dd:ee:ff');
  assert.equal(found.paired, false);
  assert.equal(found.categoryName, 'outlet');
  assert.equal(found.host, '192.168.1.20');
  assert.equal(found.port, 51826);
  assert.equal(discovery.pairWithAuth(found.featureFlags), true);
  assert.equal(discovery.fromService({ text: ['md=x'] }), null);
  const fromEndpoint = discovery.fromEndpoint({
    host: '127.0.0.1',
    port: 40001,
    txt: { id: 'AA:BB:CC:00:11:22', sf: '0', ci: '5', 'ha.host': '192.168.1.30', 'ha.port': '8080', 'ha.name': 'Lamp' },
  });
  assert.equal(fromEndpoint.host, '192.168.1.30');
  assert.equal(fromEndpoint.port, 8080);
  assert.equal(fromEndpoint.paired, true);
  assert.equal(fromEndpoint.name, 'Lamp');
});

test('model: short types, coercion to format, range and step', () => {
  const db = model.parse([
    {
      aid: 1,
      services: [
        {
          iid: 1,
          type: '0000003E-0000-1000-8000-0026BB765291',
          characteristics: [{ iid: 2, type: '23', format: 'string', value: 'Lamp', perms: ['pr'] }],
        },
        {
          iid: 7,
          type: '43',
          characteristics: [
            { iid: 8, type: '00000025-0000-1000-8000-0026BB765291', format: 'bool', value: 0, perms: ['pr', 'pw', 'ev'] },
            { iid: 9, type: '8', format: 'int', value: 50, minValue: 0, maxValue: 100, minStep: 1, perms: ['pr', 'pw', 'ev'] },
            { iid: 10, type: '35', format: 'float', value: 20, minValue: 10, maxValue: 38, minStep: 0.5, perms: ['pr', 'pw'] },
          ],
        },
      ],
    },
  ]);
  assert.equal(db.accessories[0].info.name, 'Lamp');
  const light = db.accessories[0].service('43');
  assert.equal(light.get('25').key, '1.8');
  assert.equal(db.characteristics['1.8'].coerce(1), true);
  assert.equal(db.characteristics['1.9'].coerce(120.4), 100);
  assert.equal(db.characteristics['1.9'].coerce(33.6), 34);
  assert.equal(db.characteristics['1.10'].coerce(21.3), 21.5);
  assert.equal(db.characteristics['1.10'].coerce(5), 10);
  assert.equal(db.characteristics['1.10'].can('ev'), false);
});
