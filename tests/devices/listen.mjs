// Shared listeners for the simulated devices. Each one binds an ephemeral
// port on 127.0.0.1 so the tests do not depend on a free well-known port.

import dgram from 'node:dgram';
import net from 'node:net';

export function listenUdp(onMessage) {
  const socket = dgram.createSocket('udp4');
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.on('message', (message, remote) => onMessage(socket, message, remote));
    socket.bind(0, '127.0.0.1', () => {
      socket.removeListener('error', reject);
      resolve({
        port: socket.address().port,
        close: () => new Promise((done) => socket.close(done)),
      });
    });
  });
}

export function listenTcp(onConnection) {
  const server = net.createServer((socket) => {
    // A forwarded connection can reset when the proxy closes. That is the
    // peer going away, not a failure of the device.
    socket.on('error', () => {});
    onConnection(socket);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
