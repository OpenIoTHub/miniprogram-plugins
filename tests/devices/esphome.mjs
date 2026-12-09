// A plaintext ESPHome node on TCP. It answers Hello, lists one switch,
// reports that switch's state and applies SwitchCommandRequest.
// Noise stays in tests/fixtures/esphome, which already speaks the handshake.

import { copyBytes, esphome } from './codec.mjs';
import { listenTcp } from './listen.mjs';

const { frames, messages, protobuf } = esphome;

export async function startEsphome() {
  const device = { on: false };
  const tcp = await listenTcp((socket) => {
    const plain = new frames.PlainFramer();
    socket.on('data', (chunk) => {
      let incoming;
      try {
        incoming = plain.push(new Uint8Array(chunk));
      } catch {
        socket.end();
        return;
      }
      incoming.forEach((item) => {
        const definition = messages.BY_ID[item.type];
        if (!definition) return;
        const message = protobuf.decode(definition.fields, item.payload, messages.TYPES);
        if (definition.name === 'HelloRequest') {
          send(socket, plain, 'HelloResponse', { apiVersionMajor: 1, apiVersionMinor: 19, serverInfo: 'oih-fake', name: 'kitchen' });
        } else if (definition.name === 'DeviceInfoRequest') {
          send(socket, plain, 'DeviceInfoResponse', { name: 'kitchen', macAddress: '00:11:22:33:44:55', esphomeVersion: '2026.12.0' });
        } else if (definition.name === 'ListEntitiesRequest') {
          send(socket, plain, 'ListEntitiesSwitchResponse', { objectId: 'relay', key: 1, name: 'Relay' });
          send(socket, plain, 'ListEntitiesDoneResponse', {});
        } else if (definition.name === 'SubscribeStatesRequest') {
          send(socket, plain, 'SwitchStateResponse', { key: 1, state: device.on });
        } else if (definition.name === 'SwitchCommandRequest') {
          device.on = !!message.state;
          send(socket, plain, 'SwitchStateResponse', { key: message.key, state: device.on });
        } else if (definition.name === 'PingRequest') {
          send(socket, plain, 'PingResponse', {});
        } else if (definition.name === 'DisconnectRequest') {
          send(socket, plain, 'DisconnectResponse', {});
          socket.end();
        }
      });
    });
  });
  return { port: tcp.port, device, close: tcp.close };
}

function send(socket, plain, name, fields) {
  const definition = messages.BY_NAME[name];
  const payload = protobuf.encode(definition.fields, fields, messages.TYPES);
  socket.write(copyBytes(plain.encode(definition.id, payload)));
}
