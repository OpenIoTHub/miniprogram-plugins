// utils/bytes.js of the endpoint inspector and the demo switch example: the
// conversions between typed text and bytes on the wire.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const INSPECTOR = '../plugins/cloud.iothub.tools.endpoint-inspector/utils/bytes.js';
const DEMO = '../examples/com.example.demo-switch/utils/bytes.js';

/** The CommonJS module as a mini program loads it (this package is ESM). */
function load(path) {
  const module = { exports: {} };
  vm.runInThisContext(`(function (module, exports) {${readFileSync(new URL(path, import.meta.url), 'utf8')}\n})`, {
    filename: path,
  })(module, module.exports);
  return module.exports;
}

const bytes = load(INSPECTOR);

const hex = (value) => Buffer.from(value).toString('hex');

test('the copies in the mini programs are the same file', () => {
  assert.equal(
    readFileSync(new URL(DEMO, import.meta.url), 'utf8'),
    readFileSync(new URL(INSPECTOR, import.meta.url), 'utf8'),
  );
});

test('fromText is UTF-8 for one to four byte characters', () => {
  for (const text of ['', 'abc', 'é', '插座', '😀', 'a\u0000b', '\u07ff\u0800\uffff']) {
    assert.equal(hex(bytes.fromText(text)), Buffer.from(text, 'utf8').toString('hex'), text);
  }
});

test('toText reads valid UTF-8 and refuses the rest', () => {
  assert.equal(bytes.toText(Buffer.from('héllo 插座 😀')), 'héllo 插座 😀');
  assert.equal(bytes.toText(new Uint8Array(0)), '');
  for (const invalid of [
    [0x80], // continuation without a lead
    [0xc3], // truncated
    [0xc0, 0x80], // overlong
    [0xe0, 0x80, 0x80], // overlong
    [0xed, 0xa0, 0x80], // surrogate
    [0xf4, 0x90, 0x80, 0x80], // above U+10FFFF
    [0xff],
    [0xc3, 0x41], // bad continuation
  ]) {
    assert.equal(bytes.toText(new Uint8Array(invalid)), null, hex(invalid));
  }
});

test('fromHex takes the usual spellings and refuses the rest', () => {
  for (const text of ['48 65 6c 6c 6f', '48656C6C6F', '0x48,0x65,0x6c,0x6c,0x6f', '48:65-6c 6c\n6f']) {
    assert.equal(hex(bytes.fromHex(text)), '48656c6c6f', text);
  }
  for (const text of ['', '4', '486', 'zz', '0x', 'hello']) {
    assert.equal(bytes.fromHex(text), null, text);
  }
  assert.equal(bytes.toHex(new Uint8Array([0, 15, 255])), '00 0f ff');
});

test('of takes an ArrayBuffer, a view or a string; toArrayBuffer is exact', () => {
  const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
  assert.equal(hex(bytes.of(buffer)), '01020304');
  assert.equal(hex(bytes.of(new Uint8Array(buffer, 1, 2))), '0203');
  assert.equal(hex(bytes.of(new DataView(buffer, 2))), '0304');
  assert.equal(hex(bytes.of('é')), 'c3a9');
  assert.equal(bytes.of(42).length, 0);
  const exact = bytes.toArrayBuffer(new Uint8Array(buffer, 1, 2));
  assert.equal(exact.byteLength, 2);
  assert.equal(hex(new Uint8Array(exact)), '0203');
});

test('describe shows printable text as text and anything else as hex', () => {
  assert.equal(bytes.describe(Buffer.from('ok\r\n\tdone')), 'ok\r\n\tdone');
  assert.equal(bytes.describe(Buffer.from('插座')), '插座');
  assert.equal(bytes.describe(new Uint8Array([0x01, 0x41])), '01 41');
  assert.equal(bytes.describe(new Uint8Array([0xff, 0xfe])), 'ff fe');
});
