// A miIO plug on UDP. A 32-byte hello is answered with the device id, a
// stamp and the token. Later packets are decrypted with that token:
// miIO.info and get_prop.

import { copyBytes, miio } from './codec.mjs';
import { listenUdp } from './listen.mjs';

export const MIIO_TOKEN = '00112233445566778899aabbccddeeff';
const DEVICE_ID = 0x12345678;

export async function startMiio() {
  const props = { power: 'off', temperature: 21 };
  let stamp = 1;
  const socket = await listenUdp((udp, message, remote) => {
    const header = miio.packet.parseHeader(message);
    if (!header) return;
    if (header.length === 32) {
      const answer = Buffer.alloc(32, 0);
      answer.writeUInt16BE(0x2131, 0);
      answer.writeUInt16BE(32, 2);
      answer.writeUInt32BE(DEVICE_ID, 8);
      answer.writeUInt32BE(stamp, 12);
      Buffer.from(MIIO_TOKEN, 'hex').copy(answer, 16);
      udp.send(answer, remote.port, remote.address);
      return;
    }
    // A fresh copy: the library runs in a vm, and a Node Buffer's own
    // ArrayBuffer is not a safe view for its checksum check.
    const incoming = new Uint8Array(message);
    let decoded;
    try {
      decoded = miio.packet.decode(MIIO_TOKEN, incoming);
    } catch {
      return;
    }
    const text = Buffer.from(decoded.data).toString('utf8').replace(/\0+$/, '');
    let request;
    try {
      request = JSON.parse(text);
    } catch {
      return;
    }
    stamp = Math.max(stamp, header.stamp) + 1;
    let result = ['ok'];
    if (request.method === 'miIO.info') result = { model: 'chuangmi.plug.m1', fw_ver: '1.2.4', mac: '00:11:22:33:44:55' };
    else if (request.method === 'get_prop') result = (request.params || []).map((name) => props[name]);
    else if (request.method === 'set_power') props.power = request.params && request.params[0] === 'on' ? 'on' : 'off';
    const packet = miio.packet.encode(MIIO_TOKEN, DEVICE_ID, stamp, { id: request.id, result });
    udp.send(copyBytes(packet), remote.port, remote.address);
  });
  return { port: socket.port, token: MIIO_TOKEN, deviceId: DEVICE_ID, props, close: socket.close };
}
