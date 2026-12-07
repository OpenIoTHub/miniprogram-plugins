'use strict';

const api = require('../utils/api.js');

const VOLUME = { up: 24, down: 25, mute: 164 };
const MEDIA = { play: 126, pause: 127, stop: 86, next: 87, previous: 88 };

async function press(code) {
  const command = api.keyCommand(code);
  await oih.http({ method: 'GET', path: command.path, query: command.query });
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'volume') {
    const code = VOLUME[args.action];
    if (code === undefined) throw new Error(`Unknown volume action "${args.action}".`);
    await press(code);
    return `Volume: ${args.action}.`;
  }
  if (name === 'media') {
    const code = MEDIA[args.action];
    if (code === undefined) throw new Error(`Unknown media action "${args.action}".`);
    await press(code);
    return `Playback: ${args.action}.`;
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
