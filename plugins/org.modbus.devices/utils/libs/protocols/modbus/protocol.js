// Modbus application PDUs and the register data types Home Assistant's
// modbus integration uses. No code of pymodbus is copied.

'use strict';

var bytes = require('../../bytes/bytes.js');

var READ = { coil: 1, discrete: 2, holding: 3, input: 4 };
var WRITE_ONE = { coil: 5, holding: 6 };
var WRITE_MANY = { coil: 15, holding: 16 };

function ModbusError(code, message) {
  var error = new Error(message || code);
  error.name = 'OihError';
  error.code = code;
  return error;
}

function u16(value) {
  return [(value >> 8) & 0xff, value & 0xff];
}

function readU16(data, offset) {
  return ((data[offset] << 8) | data[offset + 1]) >>> 0;
}

/** CRC-16 of Modbus RTU, little-endian on the wire. */
function crc16(data) {
  var crc = 0xffff;
  for (var i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (var bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

function registersOf(dataType) {
  if (dataType === 'bool' || dataType === 'uint16' || dataType === 'int16') return 1;
  if (dataType === 'uint32' || dataType === 'int32' || dataType === 'float32') return 2;
  if (dataType === 'string') return 0;
  throw ModbusError('bad_request', 'dataType is bool, uint16, int16, uint32, int32, float32 or string');
}

/**
 * One row of a register table. `inputType` is coil, discrete, holding or
 * input. `count` is the number of registers a string occupies.
 */
function normalizeRow(row) {
  if (!row || typeof row.address !== 'number' || row.address < 0 || row.address > 65535) {
    throw ModbusError('bad_request', 'a register address is 0 to 65535');
  }
  var inputType = row.inputType || 'holding';
  if (!READ[inputType]) throw ModbusError('bad_request', 'inputType is coil, discrete, holding or input');
  var dataType = inputType === 'coil' || inputType === 'discrete' ? 'bool' : row.dataType || 'uint16';
  var count = dataType === 'string' ? row.count || 1 : registersOf(dataType);
  if (count < 1 || count > 125) throw ModbusError('bad_request', 'a string uses 1 to 125 registers');
  return {
    name: typeof row.name === 'string' && row.name !== '' ? row.name : inputType + ' ' + row.address,
    address: row.address,
    inputType: inputType,
    dataType: dataType,
    count: count,
    scale: typeof row.scale === 'number' ? row.scale : 1,
    offset: typeof row.offset === 'number' ? row.offset : 0,
    unit: typeof row.unit === 'string' ? row.unit : '',
    writable: row.writable === true || (row.writable !== false && (inputType === 'coil' || inputType === 'holding')),
  };
}

/** A line `name,address,inputType,dataType,scale,unit`. */
function parseTable(text) {
  var rows = [];
  var lines = String(text || '').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line === '' || line.charAt(0) === '#') continue;
    var parts = line.split(',');
    var scale = parts[4] === undefined || parts[4].trim() === '' ? 1 : Number(parts[4]);
    rows.push(
      normalizeRow({
        name: (parts[0] || '').trim(),
        address: Number(parts[1]),
        inputType: (parts[2] || 'holding').trim(),
        dataType: (parts[3] || '').trim() || undefined,
        scale: scale,
        unit: (parts[5] || '').trim(),
        writable: (parts[6] || '').trim() === 'ro' ? false : undefined,
      }),
    );
  }
  return rows;
}

function readPdu(inputType, address, count) {
  var code = READ[inputType];
  return new Uint8Array([code].concat(u16(address), u16(count)));
}

function writePdu(row, raw) {
  if (row.inputType === 'coil') {
    return new Uint8Array([5].concat(u16(row.address), raw ? [0xff, 0x00] : [0x00, 0x00]));
  }
  var words = encodeWords(row, raw);
  if (words.length === 1) return new Uint8Array([6].concat(u16(row.address), u16(words[0])));
  var bytesOut = [];
  for (var i = 0; i < words.length; i++) bytesOut = bytesOut.concat(u16(words[i]));
  return new Uint8Array([16].concat(u16(row.address), u16(words.length), [bytesOut.length], bytesOut));
}

/** The words a value occupies, before scale is applied on the way out. */
function encodeWords(row, value) {
  var scaled = row.dataType === 'bool' ? value : Math.round((Number(value) - row.offset) / (row.scale || 1));
  if (row.dataType === 'int16') scaled = scaled < 0 ? 65536 + (scaled & 0xffff) : scaled & 0xffff;
  if (row.dataType === 'uint16' || row.dataType === 'int16') return [scaled & 0xffff];
  if (row.dataType === 'int32') scaled = scaled < 0 ? scaled + 0x100000000 : scaled;
  if (row.dataType === 'uint32' || row.dataType === 'int32') {
    scaled = scaled >>> 0;
    return [(scaled >>> 16) & 0xffff, scaled & 0xffff];
  }
  if (row.dataType === 'float32') {
    var view = new DataView(new ArrayBuffer(4));
    view.setFloat32(0, Number(value), false);
    return [view.getUint16(0, false), view.getUint16(2, false)];
  }
  throw ModbusError('unsupported', 'cannot write ' + row.dataType);
}

/** A number or boolean from the register bytes of a read response. */
function decodeValue(row, data) {
  if (row.dataType === 'bool') return data[0] === 1;
  var words = [];
  for (var i = 0; i < data.length; i += 2) words.push(readU16(data, i));
  var value;
  if (row.dataType === 'uint16') value = words[0];
  else if (row.dataType === 'int16') value = words[0] > 32767 ? words[0] - 65536 : words[0];
  else if (row.dataType === 'uint32') value = words[0] * 65536 + words[1];
  else if (row.dataType === 'int32') {
    var bits = words[0] * 65536 + words[1];
    value = bits > 2147483647 ? bits - 4294967296 : bits;
  } else if (row.dataType === 'float32') {
    var view = new DataView(new ArrayBuffer(4));
    view.setUint16(0, words[0], false);
    view.setUint16(2, words[1], false);
    value = view.getFloat32(0, false);
  } else if (row.dataType === 'string') {
    return bytes.toText(data).replace(/\u0000+$/, '');
  } else throw ModbusError('unsupported', 'cannot read ' + row.dataType);
  if (row.dataType === 'float32') return value * row.scale + row.offset;
  return value * row.scale + row.offset;
}

/** Checks a response PDU and returns its payload bytes. */
function payloadOf(pdu) {
  if (!pdu || pdu.length < 2) throw ModbusError('failed', 'the device sent an empty Modbus response');
  if (pdu[0] & 0x80) throw ModbusError('refused', 'the device refused function ' + (pdu[0] & 0x7f) + ' with exception ' + pdu[1]);
  if (pdu[0] <= 4) return pdu.subarray(2, 2 + pdu[1]);
  return pdu.subarray(1);
}

function tcpFrame(transaction, unit, pdu) {
  var length = 1 + pdu.length;
  return new Uint8Array([].concat(u16(transaction), [0, 0], u16(length), [unit & 0xff], Array.prototype.slice.call(pdu)));
}

/** The PDU inside one TCP frame, or null while the frame is incomplete. */
function tcpTake(buffer) {
  if (buffer.length < 6) return null;
  var length = readU16(buffer, 4);
  if (buffer.length < 6 + length) return null;
  return {
    transaction: readU16(buffer, 0),
    unit: buffer[6],
    pdu: buffer.subarray(7, 6 + length),
    rest: buffer.subarray(6 + length),
  };
}

function rtuFrame(unit, pdu) {
  var body = new Uint8Array([unit & 0xff].concat(Array.prototype.slice.call(pdu)));
  var crc = crc16(body);
  var out = new Uint8Array(body.length + 2);
  out.set(body);
  out[body.length] = crc & 0xff;
  out[body.length + 1] = (crc >> 8) & 0xff;
  return out;
}

/** The PDU of one RTU frame, or null while it is incomplete or the CRC fails. */
function rtuTake(buffer) {
  if (buffer.length < 4) return null;
  var code = buffer[1];
  var size = code & 0x80 ? 5 : code <= 4 ? 5 + buffer[2] : 8;
  if (buffer[1] <= 4 && buffer.length < 3) return null;
  if (buffer.length < size) return null;
  var body = buffer.subarray(0, size - 2);
  var expect = crc16(body);
  var got = buffer[size - 2] | (buffer[size - 1] << 8);
  if (expect !== got) throw ModbusError('failed', 'the Modbus RTU frame has a bad CRC');
  return { unit: buffer[0], pdu: buffer.subarray(1, size - 2), rest: buffer.subarray(size) };
}

module.exports = {
  ModbusError: ModbusError,
  READ: READ,
  WRITE_ONE: WRITE_ONE,
  WRITE_MANY: WRITE_MANY,
  crc16: crc16,
  normalizeRow: normalizeRow,
  parseTable: parseTable,
  readPdu: readPdu,
  writePdu: writePdu,
  decodeValue: decodeValue,
  payloadOf: payloadOf,
  tcpFrame: tcpFrame,
  tcpTake: tcpTake,
  rtuFrame: rtuFrame,
  rtuTake: rtuTake,
};
