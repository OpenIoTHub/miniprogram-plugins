// A colour LIFX bulb on UDP. GetService, GetVersion, GetHostFirmware,
// LightGet, LightSetColor and LightSetPower. An ack request gets an
// Acknowledgement; a state request gets the matching state message.

import { copyBytes, lifx } from './codec.mjs';
import { listenUdp } from './listen.mjs';

const { protocol } = lifx;
const TARGET = Uint8Array.from([0xd0, 0x73, 0xd5, 0x12, 0x34, 0x56]);

export async function startLifx() {
  const lamp = { hue: 0, saturation: 0, brightness: 32768, kelvin: 3500, power: 65535 };
  const socket = await listenUdp((udp, message, remote) => {
    const request = protocol.decode(message);
    if (!request) return;
    let type = protocol.TYPES.Acknowledgement;
    let payload = new Uint8Array(0);
    if (request.type === protocol.TYPES.GetService) {
      type = protocol.TYPES.StateService;
      payload = Buffer.alloc(5);
      payload[0] = 1;
      payload.writeUInt32LE(socket.port, 1);
    } else if (request.type === protocol.TYPES.GetVersion) {
      type = protocol.TYPES.StateVersion;
      payload = Buffer.alloc(12);
      payload.writeUInt32LE(1, 0);
      payload.writeUInt32LE(1, 4);
    } else if (request.type === protocol.TYPES.GetHostFirmware) {
      type = protocol.TYPES.StateHostFirmware;
      payload = Buffer.alloc(20);
      payload.writeUInt16LE(0, 16);
      payload.writeUInt16LE(3, 18);
    } else if (request.type === protocol.TYPES.LightGet) {
      type = protocol.TYPES.LightState;
      payload = lightState(lamp);
    } else if (request.type === protocol.TYPES.LightSetPower) {
      lamp.power = payloadUint16(request.payload, 0);
    } else if (request.type === protocol.TYPES.LightSetColor) {
      lamp.hue = payloadUint16(request.payload, 1);
      lamp.saturation = payloadUint16(request.payload, 3);
      lamp.brightness = payloadUint16(request.payload, 5);
      lamp.kelvin = payloadUint16(request.payload, 7);
      lamp.power = 65535;
    } else {
      return;
    }
    const answer = protocol.encode({
      type,
      source: request.source,
      target: TARGET,
      sequence: request.sequence,
      payload,
    });
    udp.send(copyBytes(answer), remote.port, remote.address);
  });
  return { port: socket.port, lamp, target: TARGET, close: socket.close };
}

function lightState(lamp) {
  const out = Buffer.alloc(44);
  out.writeUInt16LE(lamp.hue, 0);
  out.writeUInt16LE(lamp.saturation, 2);
  out.writeUInt16LE(lamp.brightness, 4);
  out.writeUInt16LE(lamp.kelvin, 6);
  out.writeUInt16LE(lamp.power, 10);
  out.write('LIFX', 12);
  return out;
}

function payloadUint16(payload, offset) {
  return payload[offset] | (payload[offset + 1] << 8);
}
