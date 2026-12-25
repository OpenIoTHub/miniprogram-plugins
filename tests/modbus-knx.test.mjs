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

test('modbus float32 writes undo the scale and offset that reads apply', () => {
  const row = modbus.normalizeRow({ address: 10, dataType: 'float32', scale: 0.1, offset: 2 });
  const pdu = modbus.writePdu(row, 23.5);
  assert.equal(pdu[0], 16);
  assert.ok(Math.abs(modbus.decodeValue(row, pdu.subarray(6, 10)) - 23.5) < 1e-4);
});

test('modbus client skips a late TCP answer in the same chunk and recovers after a bad RTU CRC', async () => {
  const { Client } = load(path.join(LIBS, 'protocols/modbus/client.js'));
  const read = modbus.readPdu('holding', 0, 1);
  const tcp = new Client({ link: {}, host: '10.0.0.9' });
  tcp.connection = { write() {} };
  const answer = tcp.pdu(read);
  const stale = modbus.tcpFrame(0, 1, Uint8Array.from([3, 2, 0, 1]));
  const fresh = modbus.tcpFrame(1, 1, Uint8Array.from([3, 2, 0, 7]));
  const both = new Uint8Array(stale.length + fresh.length);
  both.set(stale);
  both.set(fresh, stale.length);
  tcp.onBytes(both);
  assert.deepEqual(Array.from(await answer), [3, 2, 0, 7]);

  const rtu = new Client({ link: {}, serial: '/dev/ttyUSB0' });
  rtu.connection = { write() {} };
  const broken = rtu.pdu(read);
  rtu.onBytes(Uint8Array.from([1, 3, 2, 0, 7, 0, 0]));
  await assert.rejects(broken, /bad CRC/);
  const next = rtu.pdu(read);
  rtu.onBytes(modbus.rtuFrame(1, Uint8Array.from([3, 2, 0, 9])));
  assert.deepEqual(Array.from(await next), [3, 2, 0, 9]);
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
  assert.deepEqual(Array.from(knx.encodeDpt('9.001', -1)), [0x87, 0x9c]);
  assert.equal(knx.decodeDpt('9.001', knx.encodeDpt('9.001', -1)), -1);
  for (const value of [-30, -0.5, 0, 0.01, 25.6, 100, -273]) {
    assert.ok(Math.abs(knx.decodeDpt('9.001', knx.encodeDpt('9.001', value)) - value) <= Math.abs(value) * 0.001 + 0.01, String(value));
  }
  assert.throws(() => knx.encodeDpt('9.001', 1e7));
  assert.equal(knx.decodeDpt('1.001', knx.encodeDpt('1.001', true)), true);
  assert.equal(knx.decodeDpt('5.001', knx.encodeDpt('5.001', 100)), 100);
});

test('KNX tunnel ACKs a confirmation and answers a write only with its own tunnelling ACK', async () => {
  const { Tunnel } = load(path.join(LIBS, 'protocols/knx/client.js'));
  const sent = [];
  let deliver = null;
  const socket = {
    onMessage(fn) {
      deliver = (bytes) => fn({ data: Uint8Array.from(bytes).buffer });
    },
    send(host, port, bytes) {
      sent.push(Array.from(bytes));
    },
    close() {},
  };
  const tunnel = new Tunnel({ datagram: async () => socket }, '10.0.0.5');
  const opened = tunnel.open();
  await new Promise((resolve) => setImmediate(resolve));
  deliver([0x06, 0x10, 0x02, 0x06, 0x00, 0x14, 0x03, 0x00, 0x08, 0x01, 0, 0, 0, 0, 0x0e, 0x57, 0x04, 0x04, 0x02, 0x00]);
  await opened;
  let done = false;
  const written = tunnel.write(knx.parseGroup('1/2/3'), knx.encodeDpt('9.001', -1)).then(() => {
    done = true;
  });
  deliver([0x06, 0x10, 0x02, 0x08, 0x00, 0x08, 0x03, 0x00]);
  const confirmation = [0x06, 0x10, 0x04, 0x20, 0x00, 0x15, 0x04, 0x03, 0x07, 0x00, 0x2e, 0x00, 0xbc, 0xe0, 0x11, 0x01, 0x0a, 0x03, 0x03, 0x00, 0x80];
  deliver(confirmation);
  assert.deepEqual(sent.at(-1), Array.from(knx.tunnelAck(3, 7)));
  deliver([0x06, 0x10, 0x04, 0x21, 0x00, 0x0a, 0x04, 0x03, 0x05, 0x00]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(done, false);
  deliver([0x06, 0x10, 0x04, 0x21, 0x00, 0x0a, 0x04, 0x03, 0x00, 0x00]);
  await written;
  assert.equal(done, true);
  tunnel.close();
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

test('KNX cEMI tunnelRequest and telegramOf include TPCI byte and keep DPT 5.001 as 1-byte APDU', () => {
  const grp = knx.parseGroup('1/2/3');
  // DPT 1.001 short write (true): NPDU len=1, TPCI=0x00, APCI+data=0x81
  const swFrame = knx.tunnelRequest(3, 1, grp, knx.encodeDpt('1.001', true), false, true);
  assert.deepEqual(Array.from(swFrame.subarray(18)), [0x01, 0x00, 0x81]);
  const swTel = knx.telegramOf(swFrame);
  assert.equal(swTel.write, true);
  assert.equal(swTel.group, grp);
  assert.equal(knx.decodeDpt('1.001', swTel.data), true);

  // DPT 5.001 low percentage (10% -> byte 26 < 64): MUST stay long APDU (NPDU len=2, TPCI=0x00, APCI=0x80, val=26)
  const pctFrame = knx.tunnelRequest(3, 2, grp, knx.encodeDpt('5.001', 10), false, false);
  assert.deepEqual(Array.from(pctFrame.subarray(18)), [0x02, 0x00, 0x80, 26]);
  const pctTel = knx.telegramOf(pctFrame);
  assert.equal(pctTel.write, true);
  assert.equal(knx.decodeDpt('5.001', pctTel.data), 10);

  // DPT 9.001 2-byte temperature: NPDU len=3, TPCI=0x00, APCI=0x80, b0, b1
  const tmpFrame = knx.tunnelRequest(3, 3, grp, knx.encodeDpt('9.001', 21.5), false, false);
  assert.equal(tmpFrame[18], 3);
  assert.equal(tmpFrame[19], 0x00);
  assert.equal(tmpFrame[20], 0x80);
  const tmpTel = knx.telegramOf(tmpFrame);
  assert.equal(tmpTel.write, true);
  assert.equal(Math.round(knx.decodeDpt('9.001', tmpTel.data) * 10) / 10, 21.5);

  // Modbus string register tolerates non-UTF-8 bytes instead of throwing
  const strRow = modbus.normalizeRow({ address: 0, inputType: 'holding', dataType: 'string', count: 2 });
  assert.equal(typeof modbus.decodeValue(strRow, new Uint8Array([0x41, 0xff, 0x00, 0x00])), 'string');
});
