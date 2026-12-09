// A Broadlink SP2 plug on UDP. A 0x30-byte hello is answered with the
// device type and MAC. Authentication (0x65) hands out a session id and
// key; a later 0x6a reads or sets the relay.

import { broadlink, bytes, copyBytes } from './codec.mjs';
import { listenUdp } from './listen.mjs';

const MAC = 'b4430d112233';
const DEVTYPE = 0x2719;
const SESSION_ID = 0x12345678;
const SESSION_KEY = '00112233445566778899aabbccddeeff';

export async function startBroadlink() {
  const device = { power: 0 };
  const session = new broadlink.packet.Session(DEVTYPE, MAC);
  const initialKey = session.key;
  const socket = await listenUdp((udp, message, remote) => {
    if (message.length === 0x30) {
      udp.send(helloAnswer(), remote.port, remote.address);
      return;
    }
    const parsed = broadlink.packet.parseFrame(new Uint8Array(message));
    if (!parsed) return;
    const type = message[0x26] | (message[0x27] << 8);
    if (type === 0x65) {
      session.key = initialKey;
      session.id = 0;
    }
    let plain;
    try {
      plain = session.decrypt(new Uint8Array(Buffer.from(parsed.encrypted)));
    } catch {
      return;
    }
    session.count = (parsed.count - 1) & 0xffff;
    if (type === 0x65) {
      const payload = new Uint8Array(0x20);
      payload[0] = SESSION_ID & 0xff;
      payload[1] = (SESSION_ID >>> 8) & 0xff;
      payload[2] = (SESSION_ID >>> 16) & 0xff;
      payload[3] = (SESSION_ID >>> 24) & 0xff;
      payload.set(bytes.fromHex(SESSION_KEY), 4);
      const framed = session.frame(0x65, payload);
      session.id = SESSION_ID;
      session.key = bytes.fromHex(SESSION_KEY);
      udp.send(copyBytes(framed.packet), remote.port, remote.address);
      return;
    }
    if (type !== 0x6a) return;
    if (plain[0] === 2) device.power = plain[4] & 1;
    const payload = new Uint8Array(16);
    payload[0] = plain[0];
    payload[4] = device.power;
    const framed = session.frame(0x6a, payload);
    udp.send(copyBytes(framed.packet), remote.port, remote.address);
  });
  return { port: socket.port, mac: MAC, devtype: DEVTYPE, device, close: socket.close };
}

function helloAnswer() {
  const answer = Buffer.alloc(0x80);
  answer.writeUInt16LE(DEVTYPE, 0x34);
  const mac = Buffer.from(MAC, 'hex');
  for (let i = 0; i < 6; i += 1) answer[0x3f - i] = mac[i];
  answer.write('plug', 0x40);
  return answer;
}
