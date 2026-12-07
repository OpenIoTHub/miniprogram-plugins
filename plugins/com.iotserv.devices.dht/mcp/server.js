'use strict';

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'read') {
    const response = await oih.http({ method: 'GET', path: '/status' });
    let status;
    try {
      status = JSON.parse(response.body);
    } catch (error) {
      throw new Error('device did not return JSON');
    }
    if (!status || typeof status !== 'object') throw new Error('device did not return a JSON object');
    return {
      temperature_celsius: status.temperature,
      humidity_percent: status.humidity,
    };
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
