'use strict';

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'read') {
    const response = await oih.http({ method: 'GET', path: '/status' });
    const status = JSON.parse(response.body);
    return { illuminance_lux: status.lightLevel };
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
