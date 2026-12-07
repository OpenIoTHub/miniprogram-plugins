'use strict';

const device = require('../utils/device.js');

const SWITCHES = {
  main: 'plugin7',
  socket1: 'plugin6',
  socket2: 'plugin5',
  socket3: 'plugin4',
  logo_led: 'logLed',
  wifi_led: 'wifiLed',
};

const READINGS = {
  voltage: 'Voltage',
  current: 'Current',
  active_power: 'ActivePower',
  apparent_power: 'ApparentPower',
  reactive_power: 'ReactivePower',
  power_factor: 'PowerFactor',
  energy: 'Energy',
};

async function readStatus() {
  const response = await oih.http({ method: 'GET', path: '/status' });
  return JSON.parse(response.body);
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'get_status') {
    const status = await readStatus();
    const firmware = device.dc1Switches(status);
    const switches = {};
    for (const key of Object.keys(SWITCHES)) switches[key] = firmware[SWITCHES[key]] === true;
    const raw = device.dc1Readings(status);
    const readings = {};
    for (const key of Object.keys(READINGS)) {
      const value = raw[READINGS[key]];
      if (value !== undefined && value !== null) readings[key] = value;
    }
    return { switches, readings };
  }
  if (name === 'set_switch') {
    const firmwareName = SWITCHES[args.switch];
    if (!firmwareName) throw new Error(`Unknown switch "${args.switch}".`);
    const command = device.dc1Command(firmwareName, args.on === true);
    await oih.http({ method: 'GET', path: command.path, query: command.query });
    return { switch: args.switch, on: args.on === true };
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
