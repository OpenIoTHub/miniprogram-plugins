// A WiZ bulb on UDP 38899 (an ephemeral port here): registration, the three
// config reads, getPilot and setPilot. Replies go back to the sender.

import { listenUdp } from './listen.mjs';

export async function startWiz() {
  const pilot = { mac: 'a8bb50c0ffee', state: true, dimming: 40, r: 0, g: 0, b: 0, temp: 2700, sceneId: 0 };
  const socket = await listenUdp((udp, message, remote) => {
    let request;
    try {
      request = JSON.parse(message.toString('utf8'));
    } catch {
      return;
    }
    if (!request || typeof request.method !== 'string') return;
    let result;
    if (request.method === 'registration') result = { mac: pilot.mac };
    else if (request.method === 'getSystemConfig') result = { moduleName: 'ESP01_SHRGB_01', fwVersion: '1.29.0' };
    else if (request.method === 'getModelConfig') result = { whiteChannels: 2, tempRange: [2200, 6500] };
    else if (request.method === 'getUserConfig') result = {};
    else if (request.method === 'getPilot') {
      result = { state: pilot.state, dimming: pilot.dimming, r: pilot.r, g: pilot.g, b: pilot.b, temp: pilot.temp, sceneId: pilot.sceneId };
    } else if (request.method === 'setPilot') {
      Object.assign(pilot, request.params || {});
      result = { success: true };
    } else {
      udp.send(JSON.stringify({ method: request.method, error: { code: -1, message: 'unknown method' } }), remote.port, remote.address);
      return;
    }
    udp.send(JSON.stringify({ method: request.method, env: 'pro', result }), remote.port, remote.address);
  });
  return { port: socket.port, pilot, close: socket.close };
}
