// A Gree air conditioner on UDP, cipher 1 (AES-ECB). A scan is answered
// with the generic key; bind hands out the device key; status and commands
// after that use the device key.

import { copyBytes, gree } from './codec.mjs';
import { listenUdp } from './listen.mjs';

const MAC = 'aabbccddeeff';
const KEY = '0123456789abcdef';

export async function startGree() {
  const state = { Pow: 0, Mod: 0, SetTem: 25, WdSpd: 0, SwUpDn: 0, Lig: 0 };
  const socket = await listenUdp((udp, message, remote) => {
    const text = message.toString('utf8');
    if (text.includes('"t":"scan"') || text.includes('"t": "scan"')) {
      udp.send(copyBytes(sealed('dev', { name: 'Hall', brand: 'gree', model: 'air', ver: '1', mid: '1' }, null)), remote.port, remote.address);
      return;
    }
    const opened = gree.protocol.decode(new Uint8Array(message), [
      { cipher: 1, key: null },
      { cipher: 1, key: KEY },
    ]);
    if (!opened) return;
    const pack = opened.pack;
    const kind = String(pack.t || '').toLowerCase();
    if (kind === 'bind') {
      udp.send(copyBytes(sealed('bindok', { key: KEY }, null)), remote.port, remote.address);
      return;
    }
    if (kind === 'status' && Array.isArray(pack.cols)) {
      udp.send(copyBytes(sealed('dat', { cols: pack.cols, dat: pack.cols.map((name) => state[name]) }, KEY)), remote.port, remote.address);
      return;
    }
    if (kind === 'cmd' && Array.isArray(pack.opt) && Array.isArray(pack.p)) {
      pack.opt.forEach((name, index) => {
        state[name] = pack.p[index];
      });
      udp.send(copyBytes(sealed('res', { opt: pack.opt, p: pack.p, val: pack.p }, KEY)), remote.port, remote.address);
    }
  });
  return { port: socket.port, mac: MAC, key: KEY, cipher: 1, state, close: socket.close };
}

function sealed(command, fields, key) {
  return gree.protocol.encode(gree.protocol.envelope(command, MAC, fields, key === null), 1, key);
}
