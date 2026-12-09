// A Yeelight lamp: TCP, one JSON command per line ending in CRLF. get_prop
// answers with the current strings; set_power, set_bright and set_rgb change
// them and answer ["ok"].

import { listenTcp } from './listen.mjs';

const PROPS = ['power', 'bright', 'ct', 'rgb', 'hue', 'sat', 'color_mode'];

export async function startYeelight() {
  const props = { power: 'off', bright: '50', ct: '4000', rgb: '16711680', hue: '0', sat: '100', color_mode: '1' };
  const server = await listenTcp((socket) => {
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        if (line === '') continue;
        let request;
        try {
          request = JSON.parse(line);
        } catch {
          continue;
        }
        const params = Array.isArray(request.params) ? request.params : [];
        let result = ['ok'];
        if (request.method === 'get_prop') {
          result = params.map((name) => (props[name] === undefined ? '' : props[name]));
        } else if (request.method === 'set_power') {
          props.power = params[0] === 'on' ? 'on' : 'off';
        } else if (request.method === 'set_bright') {
          props.bright = String(params[0]);
          props.power = 'on';
        } else if (request.method === 'set_rgb') {
          props.rgb = String(params[0]);
          props.color_mode = '1';
          props.power = 'on';
        }
        socket.write(`${JSON.stringify({ id: request.id, result })}\r\n`);
      }
    });
  });
  return { port: server.port, props, names: PROPS, close: server.close };
}
