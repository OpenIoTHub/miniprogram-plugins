import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../libs/', import.meta.url));
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const source = readFileSync(file, 'utf8');
  vm.runInThisContext(`(function (require, module, exports) {${source}\n})`, { filename: file })(
    (request) => load(path.resolve(path.dirname(file), request)),
    module,
    module.exports,
  );
  return module.exports;
}
const modbus = load(path.join(LIBS, 'protocols/modbus/protocol.js'));
const knx = load(path.join(LIBS, 'protocols/knx/protocol.js'));

test('modbus TCP frame round trip and a signed register', () => {
  const pdu = modbus.readPdu('holding', 100, 1);
  const frame = modbus.tcpFrame(7, 1, pdu);
  const taken = modbus.tcpTake(frame);
  assert.equal(taken.transaction, 7);
  assert.equal(taken.unit, 1);
  assert.deepEqual(Array.from(taken.pdu), Array.from(pdu));
  assert.equal(modbus.decodeValue(modbus.normalizeRow({ address: 100, dataType: 'int16', scale: 0.1 }), new Uint8Array([0xff, 0x9c])), -10);
});

test('modbus RTU checks the CRC and a coil write', () => {
  const row = modbus.normalizeRow({ address: 3, inputType: 'coil' });
  const frame = modbus.rtuFrame(1, modbus.writePdu(row, true));
  const taken = modbus.rtuTake(frame);
  assert.equal(taken.unit, 1);
  assert.equal(taken.pdu[0], 5);
  assert.throws(() => modbus.rtuTake(new Uint8Array([1, 5, 0, 0, 0xff, 0x00, 0, 0])));
});

test('modbus table lines become rows', () => {
  const rows = modbus.parseTable('Temperature,100,input,int16,0.1,°C\nPump,0,coil');
  assert.equal(rows[0].scale, 0.1);
  assert.equal(rows[0].writable, false);
  assert.equal(rows[1].dataType, 'bool');
  assert.equal(rows[1].writable, true);
});

test('KNX group addresses and temperature data points', () => {
  assert.equal(knx.formatGroup(knx.parseGroup('1/2/3')), '1/2/3');
  const encoded = knx.encodeDpt('9.001', 21.5);
  assert.equal(Math.round(knx.decodeDpt('9.001', encoded) * 10) / 10, 21.5);
  assert.equal(knx.decodeDpt('1.001', knx.encodeDpt('1.001', true)), true);
  assert.equal(knx.decodeDpt('5.001', knx.encodeDpt('5.001', 100)), 100);
});

test('KNX connect response names the channel and the data endpoint', () => {
  const request = knx.connectRequest();
  assert.equal(knx.serviceOf(request), knx.CONNECT);
  const response = new Uint8Array([
    0x06, 0x10, 0x02, 0x06, 0x00, 0x14,
    0x03, 0x00,
    0x08, 0x01, 192, 168, 1, 2, 0x0e, 0x57,
    0x04, 0x04, 0x02, 0x00,
  ]);
  const result = knx.connectResult(response);
  assert.equal(result.channel, 3);
  assert.equal(result.host, '192.168.1.2');
  assert.equal(result.port, 3671);
});
