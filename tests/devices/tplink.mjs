// A legacy Kasa plug: UDP 9999 carries the XOR ciphertext, TCP 9999 a
// 4-byte length and then the ciphertext. get_sysinfo and set_relay_state.

import { copyBytes, tplink } from './codec.mjs';
import { listenTcp, listenUdp } from './listen.mjs';

export async function startKasa() {
  const sysinfo = {
    type: 'IOT.SMARTPLUGSWITCH',
    model: 'HS110(EU)',
    mac: '50:C7:BF:00:11:22',
    alias: 'Kettle',
    feature: 'TIM:ENE',
    relay_state: 0,
    rssi: -40,
    sw_ver: '1.5.4',
  };
  function reply(text) {
    let request;
    try {
      request = JSON.parse(text);
    } catch {
      return null;
    }
    const system = request.system || {};
    const answer = {};
    if (system.get_sysinfo) answer.system = { get_sysinfo: { ...sysinfo, err_code: 0 } };
    if (system.set_relay_state) {
      sysinfo.relay_state = system.set_relay_state.state ? 1 : 0;
      answer.system = { set_relay_state: { err_code: 0 } };
    }
    if (!answer.system) return null;
    return JSON.stringify(answer);
  }
  const udp = await listenUdp((socket, message, remote) => {
    const text = tplink.xor.decrypt(message);
    const body = text && reply(text);
    if (body) socket.send(copyBytes(tplink.xor.encrypt(body)), remote.port, remote.address);
  });
  const tcp = await listenTcp((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (buffer.length < 4 + length) return;
        const body = reply(tplink.xor.decrypt(buffer.subarray(4, 4 + length)));
        buffer = buffer.subarray(4 + length);
        if (body) socket.write(copyBytes(tplink.xor.frame(body)));
      }
    });
  });
  return { udp: udp.port, tcp: tcp.port, sysinfo, close: () => Promise.all([udp.close(), tcp.close()]) };
}
