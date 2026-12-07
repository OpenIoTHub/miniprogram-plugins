'use strict';

const device = require('../utils/device.js');

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'press') {
    const command = device.rfCommand(args.button);
    await oih.http({ method: 'GET', path: command.path, query: command.query });
    return `Sent "${args.button}".`;
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
