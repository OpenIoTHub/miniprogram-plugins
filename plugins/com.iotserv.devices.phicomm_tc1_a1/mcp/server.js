'use strict';

const device = require('../utils/device.js');

async function readStatus() {
  const response = await oih.http({ method: 'GET', path: '/status' });
  return JSON.parse(response.body);
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'get_status') {
    const status = await readStatus();
    const slots = device.tc1Slots(status);
    const result = {};
    for (let i = 0; i < slots.length; i += 1) result[`socket${i + 1}`] = slots[i];
    const power = device.tc1Power(status);
    if (power !== undefined && power !== null) result.power_watts = power;
    return result;
  }
  if (name === 'set_socket') {
    const socket = args.socket;
    if (!Number.isInteger(socket) || socket < 1 || socket > 6) {
      throw new Error('socket must be an integer between 1 and 6.');
    }
    const on = args.on === true;
    const slots = device.tc1Slots(await readStatus());
    slots[socket - 1] = on;
    const command = device.tc1Command(slots);
    await oih.http({ method: 'GET', path: command.path, query: command.query });
    return { socket, on };
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
