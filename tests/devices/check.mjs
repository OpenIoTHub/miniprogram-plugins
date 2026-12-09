// Runs one device's main path against the ports in the JSON argument.
// `node tests/devices/check.mjs '{"kind":"wiz","udp":1}'`

import { exercise } from './exercise.mjs';

const target = JSON.parse(process.argv[2]);
await exercise(target.kind, target);
