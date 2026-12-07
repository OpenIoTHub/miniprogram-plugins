'use strict';

const device = require('../utils/device.js');

// One runtime serves every switch. `endpoint` is the device this call is for.
// `oih.http` is already aimed at that address; the script does not open a socket.
async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }
  if (name === 'get_status') {
    const response = await oih.http({ method: 'GET', path: '/status' });
    return { on: device.oneKeyOn(JSON.parse(response.body)) };
  }
  if (name === 'set_power') {
    const on = args.on === true;
    const command = device.oneKeyCommand(on);
    await oih.http({ method: 'GET', path: command.path, query: command.query });
    return { on: on };
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
