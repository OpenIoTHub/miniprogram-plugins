'use strict';

const device = require('../utils/device.js');

async function send(command) {
  await oih.http({ method: 'GET', path: command.path, query: command.query });
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'set_power') {
    const on = args.on === true;
    await send(device.rgbaPowerQuery(on));
    return { on };
  }
  if (name === 'set_color') {
    const red = args.red;
    const green = args.green;
    const blue = args.blue;
    const brightness = Object.prototype.hasOwnProperty.call(args, 'brightness')
      ? args.brightness
      : undefined;
    await send(device.rgbaColorQuery(red, green, blue, brightness));
    const result = { red, green, blue };
    if (brightness !== undefined) result.brightness = brightness;
    return result;
  }
  if (name === 'set_effect') {
    const index = device.EFFECTS.indexOf(args.effect);
    await send(device.rgbaEffectQuery(index));
    return { effect: args.effect };
  }
  if (name === 'change_speed') {
    await send(device.rgbaSpeedQuery(args.direction));
    return `Speed changed: ${args.direction}.`;
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
