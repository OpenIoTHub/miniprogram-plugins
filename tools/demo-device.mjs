#!/usr/bin/env node
// Runs the simulated device (see tools/lib/demo-device.mjs) on this computer.
//
//   npm run demo-device -- [--port 8266] [--name "Demo switch"] [--lan]
//                          [--advertise] [--type _oih-demo._tcp]
//
// Without --lan it listens on 127.0.0.1 only, which is all `npm run dev` needs.
// --lan listens on every interface so that a phone on the same network can
// reach it. --advertise (implies --lan) announces it over mDNS:
//
//   --advertise                         as _iotdevice._tcp with model=com.example.demo-switch
//                                       in its TXT record (way 2 of the standard)
//   --advertise --type _oih-demo._tcp   under a service type of its own, without a
//                                       model (way 1 of the standard)

import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { Bonjour } from 'bonjour-service';

import { DEMO_MDNS_TYPE, DemoDevice } from './lib/demo-device.mjs';

const typePattern = /^_([A-Za-z0-9-]+)\._(tcp|udp)$/;

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '8266' },
      name: { type: 'string', default: 'Demo switch' },
      lan: { type: 'boolean', default: false },
      advertise: { type: 'boolean', default: false },
      type: { type: 'string', default: '_iotdevice._tcp' },
    },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65534) {
    console.error('--port must be a port number from 1 to 65534');
    process.exit(2);
  }
  const type = typePattern.exec(values.type);
  if (!type) {
    console.error(`--type must look like ${DEMO_MDNS_TYPE}`);
    process.exit(2);
  }

  const device = new DemoDevice({ name: values.name });
  const lan = values.lan || values.advertise;
  await device.listen(port, lan ? '0.0.0.0' : '127.0.0.1');
  console.log(`Demo switch "${device.name}"`);
  console.log(`  HTTP and WebSocket  ${lan ? '0.0.0.0' : '127.0.0.1'}:${device.port}`);
  console.log(`  TCP and UDP         ${lan ? '0.0.0.0' : '127.0.0.1'}:${device.consolePort}`);

  let bonjour;
  if (values.advertise) {
    bonjour = new Bonjour();
    // A device that has a service type of its own does not need the model.
    const { model, ...withoutModel } = device.txt();
    bonjour.publish({
      name: device.name,
      type: type[1],
      protocol: type[2],
      port: device.port,
      txt: values.type === '_iotdevice._tcp' ? { model, ...withoutModel } : withoutModel,
    });
    console.log(`  mDNS                ${values.type}`);
  }

  const stop = () => {
    const done = () => device.close().then(() => process.exit(0));
    if (bonjour) bonjour.unpublishAll(() => bonjour.destroy(done));
    else done();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
