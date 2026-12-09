// A DLNA media renderer that answers an SSDP M-SEARCH and serves a short
// device description. The description names AVTransport so a controller can
// see that this is a renderer.

import http from 'node:http';

import { listenUdp } from './listen.mjs';

const DESCRIPTION = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
    <friendlyName>OIH Renderer</friendlyName>
    <manufacturer>OpenIoTHub</manufacturer>
    <modelName>renderer</modelName>
    <UDN>uuid:oih-renderer</UDN>
  </device>
</root>
`;

export async function startRenderer() {
  const httpServer = http.createServer((request, response) => {
    if (request.url === '/description.xml') {
      response.writeHead(200, { 'content-type': 'text/xml', 'content-length': Buffer.byteLength(DESCRIPTION) });
      response.end(DESCRIPTION);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const httpPort = httpServer.address().port;
  const udp = await listenUdp((socket, message, remote) => {
    const text = message.toString('utf8');
    if (!text.startsWith('M-SEARCH')) return;
    const body = [
      'HTTP/1.1 200 OK',
      'CACHE-CONTROL: max-age=1800',
      'EXT:',
      'LOCATION: http://127.0.0.1:' + httpPort + '/description.xml',
      'SERVER: OIH/1.0 UPnP/1.1',
      'ST: urn:schemas-upnp-org:device:MediaRenderer:1',
      'USN: uuid:oih-renderer::urn:schemas-upnp-org:device:MediaRenderer:1',
      '',
      '',
    ].join('\r\n');
    socket.send(body, remote.port, remote.address);
  });
  return {
    ssdp: udp.port,
    http: httpPort,
    close: () => Promise.all([udp.close(), new Promise((resolve) => httpServer.close(resolve))]),
  };
}
