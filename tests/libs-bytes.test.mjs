// libs/bytes against Node's Buffer.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const bytes = requireLibrary('bytes/bytes.js');
const hex = (value) => Buffer.from(value).toString('hex');

test('of takes strings, buffers, views and arrays; toArrayBuffer is exact', () => {
  const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
  assert.equal(hex(bytes.of(buffer)), '01020304');
  assert.equal(hex(bytes.of(new Uint8Array(buffer, 1, 2))), '0203');
  assert.equal(hex(bytes.of(new DataView(buffer, 2))), '0304');
  assert.equal(hex(bytes.of([255, 0])), 'ff00');
  assert.equal(hex(bytes.of('é')), 'c3a9');
  assert.equal(bytes.of(null).length, 0);
  assert.throws(() => bytes.of(42), { code: 'bad_request' });
  const exact = bytes.toArrayBuffer(new Uint8Array(buffer, 1, 2));
  assert.equal(exact.byteLength, 2);
  assert.equal(hex(new Uint8Array(exact)), '0203');
});

test('concat, equal and indexOf', () => {
  assert.equal(hex(bytes.concat([1], 'a', new Uint8Array([2]))), '016102');
  assert.equal(hex(bytes.concat([[1], [2, 3]])), '010203');
  assert.ok(bytes.equal([1, 2], new Uint8Array([1, 2])));
  assert.ok(!bytes.equal([1, 2], [1, 3]));
  assert.equal(bytes.indexOf('hello\r\n\r\nbody', '\r\n\r\n'), 5);
  assert.equal(bytes.indexOf('abcabc', 'c', 3), 5);
  assert.equal(bytes.indexOf('abc', 'x'), -1);
  assert.equal(bytes.random(16).length, 16);
});

test('UTF-8 both ways, strict and lenient', () => {
  for (const text of ['', 'abc', 'é', '插座', '😀', 'a\u0000b', '\u07ff\u0800\uffff']) {
    assert.equal(hex(bytes.fromText(text)), Buffer.from(text, 'utf8').toString('hex'), text);
    assert.equal(bytes.toText(Buffer.from(text, 'utf8')), text);
  }
  assert.equal(hex(bytes.fromText('\ud800')), 'efbfbd');
  for (const invalid of [[0x80], [0xc3], [0xc0, 0x80], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xff]]) {
    assert.equal(bytes.toText(new Uint8Array(invalid)), null, hex(invalid));
  }
  assert.equal(bytes.decodeText(new Uint8Array([0x61, 0xff, 0x62])), 'a\ufffdb');
  assert.equal(bytes.describe(Buffer.from('ok\r\n')), 'ok\r\n');
  assert.equal(bytes.describe(new Uint8Array([1, 0x41])), '01 41');
});

test('hex', () => {
  assert.equal(bytes.toHex(new Uint8Array([0, 15, 255])), '000fff');
  assert.equal(bytes.toHex(new Uint8Array([0, 15, 255]), ' '), '00 0f ff');
  for (const text of ['48656C6C6F', '48 65 6c 6c 6f', '0x48,0x65,0x6c,0x6c,0x6f', '48:65-6c 6c\n6f']) {
    assert.equal(hex(bytes.fromHex(text)), '48656c6c6f', text);
  }
  assert.equal(bytes.fromHex('').length, 0);
  for (const text of ['4', '486', 'zz', 'hello']) assert.equal(bytes.fromHex(text), null, text);
});

test('base64 and base64url', () => {
  for (let length = 0; length < 40; length++) {
    const data = Buffer.from(Array.from({ length }, (_, i) => (i * 37 + 11) & 255));
    assert.equal(bytes.toBase64(data), data.toString('base64'));
    assert.equal(bytes.toBase64Url(data), data.toString('base64url'));
    assert.equal(hex(bytes.fromBase64(data.toString('base64'))), data.toString('hex'));
    assert.equal(hex(bytes.fromBase64(data.toString('base64url'))), data.toString('hex'));
  }
  assert.equal(hex(bytes.fromBase64('aGk=\n')), '6869');
  assert.equal(hex(bytes.fromBase64('aGk')), '6869');
  for (const text of ['a', 'a===', 'aGk==', 'a*b=']) assert.equal(bytes.fromBase64(text), null, text);
});

test('numbers in both byte orders', () => {
  const data = Buffer.alloc(16);
  bytes.setUint16(data, 0, 0xbeef, false);
  bytes.setUint16(data, 2, 0xbeef, true);
  bytes.setUint32(data, 4, 0xdeadbeef, false);
  bytes.setInt32(data, 8, -2, true);
  bytes.setUint24(data, 12, 0x123456, true);
  assert.equal(data.readUInt16BE(0), 0xbeef);
  assert.equal(data.readUInt16LE(2), 0xbeef);
  assert.equal(data.readUInt32BE(4), 0xdeadbeef);
  assert.equal(data.readInt32LE(8), -2);
  assert.equal(bytes.getUint24(data, 12, true), 0x123456);
  assert.equal(bytes.getInt16(data, 0, false), data.readInt16BE(0));
  assert.equal(bytes.getInt8(new Uint8Array([0xff]), 0), -1);

  const wide = Buffer.alloc(8);
  bytes.setUint64(wide, 0, 2 ** 53 - 1, true);
  assert.equal(wide.readBigUInt64LE(0), BigInt(2 ** 53 - 1));
  assert.equal(bytes.getUint64(wide, 0, true), 2 ** 53 - 1);
  bytes.setUint64(wide, 0, -5, false);
  assert.equal(wide.readBigInt64BE(0), -5n);
  assert.equal(bytes.getInt64(wide, 0, false), -5);
  wide.writeBigUInt64BE(2n ** 60n);
  assert.throws(() => bytes.getUint64(wide, 0, false), { code: 'range' });

  const floats = Buffer.alloc(12);
  bytes.setFloat32(floats, 0, 1.5, true);
  bytes.setFloat64(floats, 4, Math.PI, false);
  assert.equal(floats.readFloatLE(0), 1.5);
  assert.equal(floats.readDoubleBE(4), Math.PI);
  assert.throws(() => bytes.getUint32(new Uint8Array(3), 0), { code: 'short' });
});

test('varints, zigzag, Reader and Writer', () => {
  for (const [value, encoded] of [[0, '00'], [127, '7f'], [128, '8001'], [300, 'ac02'], [268435455, 'ffffff7f']]) {
    assert.equal(hex(bytes.encodeVarint(value)), encoded);
    assert.deepEqual({ ...bytes.decodeVarint(Buffer.from(encoded, 'hex'), 0) }, { value, length: encoded.length / 2 });
  }
  assert.equal(bytes.decodeVarint(new Uint8Array([0x80]), 0), null);
  assert.throws(() => bytes.decodeVarint(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x01]), 0, 4), { code: 'range' });
  assert.equal(bytes.zigzagEncode(-1), 1);
  assert.equal(bytes.zigzagEncode(1), 2);
  assert.equal(bytes.zigzagDecode(3), -2);

  const written = new bytes.Writer().u8(1).u16(0x0203).u32(0x04050607).varint(300).text('hi').i8(-1).f32(0.5).finish();
  assert.equal(hex(written), '01020304050607ac026869ff3f000000');
  const reader = new bytes.Reader(written);
  assert.equal(reader.u8(), 1);
  assert.equal(reader.u16(), 0x0203);
  assert.equal(reader.u32(), 0x04050607);
  assert.equal(reader.varint(), 300);
  assert.equal(reader.text(2), 'hi');
  assert.equal(reader.i8(), -1);
  assert.equal(reader.f32(), 0.5);
  assert.ok(reader.eof());
  assert.throws(() => reader.u8(), { code: 'short' });

  const little = new bytes.Writer(true).u16(1).u32(2).finish();
  assert.equal(hex(little), '010002000000');
  const big = new bytes.Writer();
  for (let i = 0; i < 1000; i++) big.u8(i & 255);
  assert.equal(big.finish().length, 1000);
});
