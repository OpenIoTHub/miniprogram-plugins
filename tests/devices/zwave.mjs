// A small Z-Wave JS Server. It speaks the schema-52 handshake and one
// binary switch: start_listening lists the node, node.set_value changes it
// and a value-updated event follows the result.

import { WebSocketServer } from 'ws';

const SWITCH = 37;

export async function startZwave() {
  const values = { current: false, target: false };
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.on('listening', resolve));
  server.on('connection', (socket) => {
    socket.send(JSON.stringify({
      type: 'version',
      driverVersion: '15.0.0',
      serverVersion: '1.0.0',
      homeId: 0x12345678,
      minSchemaVersion: 52,
      maxSchemaVersion: 52,
    }));
    socket.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message.command === 'initialize') {
        result(socket, message.messageId, {});
        return;
      }
      if (message.command === 'start_listening') {
        result(socket, message.messageId, { state: network(values) });
        return;
      }
      if (message.command === 'node.set_value') {
        const property = message.valueId && message.valueId.property;
        if (property === 'currentValue' || property === 'targetValue') {
          values.current = !!message.value;
          values.target = !!message.value;
        }
        result(socket, message.messageId, { status: 255 });
        socket.send(JSON.stringify({
          type: 'event',
          event: {
            source: 'node',
            event: 'value updated',
            nodeId: message.nodeId,
            args: { commandClass: SWITCH, endpoint: 0, property: 'currentValue', newValue: values.current, prevValue: !values.current },
          },
        }));
        return;
      }
      socket.send(JSON.stringify({ type: 'result', messageId: message.messageId, success: false, errorCode: 'unknown_command' }));
    });
  });
  return {
    port: server.address().port,
    values,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function result(socket, messageId, value) {
  socket.send(JSON.stringify({ type: 'result', messageId, success: true, result: value }));
}

function network(values) {
  return {
    driver: { logConfig: {} },
    controller: { homeId: 0x12345678, ownNodeId: 1, isPrimary: true, sdkVersion: '6.82.1' },
    nodes: [
      {
        nodeId: 2,
        status: 4,
        ready: true,
        interviewStage: 'Complete',
        deviceClass: {
          basic: { key: 4, label: 'Routing Slave' },
          generic: { key: 16, label: 'Binary Switch' },
          specific: { key: 1, label: 'Binary Power Switch' },
        },
        values: [
          value(values.current, 'currentValue'),
          value(values.target, 'targetValue'),
        ],
      },
    ],
  };
}

function value(current, property) {
  return {
    commandClass: SWITCH,
    commandClassName: 'Binary Switch',
    endpoint: 0,
    property,
    propertyName: property,
    value: current,
    metadata: { type: 'boolean', readable: true, writeable: true, label: property },
  };
}
