// A Modbus TCP slave: holding registers and coils. Functions 1, 3, 5, 6, 15
// and 16. An address past the table is exception 2. The unit id is 1.

import { listenTcp } from './listen.mjs';

const HOLDING = 64;
const COILS = 64;

export async function startModbus() {
  const holding = new Uint16Array(HOLDING);
  const coils = new Uint8Array(COILS);
  holding[0] = 230;
  const server = await listenTcp((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 8) {
        const length = buffer.readUInt16BE(4);
        if (buffer.length < 6 + length) return;
        const transaction = buffer.readUInt16BE(0);
        const unit = buffer[6];
        const pdu = buffer.subarray(7, 6 + length);
        buffer = buffer.subarray(6 + length);
        const reply = answer(pdu, holding, coils);
        const frame = Buffer.alloc(7 + reply.length);
        frame.writeUInt16BE(transaction, 0);
        frame.writeUInt16BE(0, 2);
        frame.writeUInt16BE(1 + reply.length, 4);
        frame[6] = unit;
        reply.copy(frame, 7);
        socket.write(frame);
      }
    });
  });
  return { port: server.port, holding, coils, close: server.close };
}

function answer(pdu, holding, coils) {
  const code = pdu[0];
  const address = pdu.length >= 3 ? pdu.readUInt16BE(1) : 0;
  if (code === 3 || code === 1) {
    const count = pdu.readUInt16BE(3);
    const table = code === 3 ? holding : coils;
    if (address + count > table.length) return exception(code, 2);
    if (code === 3) {
      const out = Buffer.alloc(2 + count * 2);
      out[0] = 3;
      out[1] = count * 2;
      for (let i = 0; i < count; i++) out.writeUInt16BE(holding[address + i], 2 + i * 2);
      return out;
    }
    const bytes = Math.ceil(count / 8);
    const out = Buffer.alloc(2 + bytes);
    out[0] = 1;
    out[1] = bytes;
    for (let i = 0; i < count; i++) if (coils[address + i]) out[2 + (i >> 3)] |= 1 << (i & 7);
    return out;
  }
  if (code === 6) {
    if (address >= holding.length) return exception(code, 2);
    holding[address] = pdu.readUInt16BE(3);
    return Buffer.from(pdu.subarray(0, 5));
  }
  if (code === 5) {
    if (address >= coils.length) return exception(code, 2);
    coils[address] = pdu.readUInt16BE(3) === 0xff00 ? 1 : 0;
    return Buffer.from(pdu.subarray(0, 5));
  }
  if (code === 16) {
    const count = pdu.readUInt16BE(3);
    if (address + count > holding.length) return exception(code, 2);
    for (let i = 0; i < count; i++) holding[address + i] = pdu.readUInt16BE(6 + i * 2);
    const out = Buffer.alloc(5);
    out[0] = 16;
    out.writeUInt16BE(address, 1);
    out.writeUInt16BE(count, 3);
    return out;
  }
  if (code === 15) {
    const count = pdu.readUInt16BE(3);
    if (address + count > coils.length) return exception(code, 2);
    for (let i = 0; i < count; i++) coils[address + i] = (pdu[6 + (i >> 3)] >> (i & 7)) & 1;
    const out = Buffer.alloc(5);
    out[0] = 15;
    out.writeUInt16BE(address, 1);
    out.writeUInt16BE(count, 3);
    return out;
  }
  return exception(code, 1);
}

function exception(code, number) {
  return Buffer.from([code | 0x80, number]);
}
