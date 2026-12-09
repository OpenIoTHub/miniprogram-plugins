// Starts one simulated device and prints a single JSON line: the kind, the
// ports a client dials, and the values the device embeds in its own packets.
// The process stays up until stdin closes.

import { startBroadlink } from './broadlink.mjs';
import { startDeconz } from './deconz.mjs';
import { startEsphome } from './esphome.mjs';
import { startGree } from './gree.mjs';
import { startHomekit } from './homekit.mjs';
import { startLifx } from './lifx.mjs';
import { startMiio } from './miio.mjs';
import { startModbus } from './modbus.mjs';
import { startRenderer } from './ssdp.mjs';
import { startShelly } from './shelly.mjs';
import { startKasa } from './tplink.mjs';
import { startWiz } from './wiz.mjs';
import { startWled } from './wled.mjs';
import { startYeelight } from './yeelight.mjs';
import { startZwave } from './zwave.mjs';

const starters = {
  wiz: startWiz,
  yeelight: startYeelight,
  wled: startWled,
  shelly: startShelly,
  modbus: startModbus,
  lifx: startLifx,
  miio: startMiio,
  kasa: startKasa,
  deconz: startDeconz,
  esphome: startEsphome,
  gree: startGree,
  broadlink: startBroadlink,
  homekit: startHomekit,
  zwave: startZwave,
  ssdp: startRenderer,
};

const kind = process.argv[2];
const start = starters[kind];
if (!start) {
  console.error(`unknown device ${kind}`);
  process.exit(2);
}

const device = await start();
process.stdout.write(`${JSON.stringify(describe(kind, device))}\n`);
process.stdin.resume();
process.stdin.on('end', async () => {
  await device.close();
  process.exit(0);
});

function describe(name, device) {
  switch (name) {
    case 'wiz':
    case 'gree':
      return { kind: name, udp: device.port, mac: device.mac, key: device.key };
    case 'lifx':
      return { kind: name, udp: device.port, lifxPort: device.port };
    case 'miio':
      return { kind: name, udp: device.port, token: device.token, deviceId: device.deviceId };
    case 'broadlink':
      return { kind: name, udp: device.port, mac: device.mac, devtype: device.devtype };
    case 'kasa':
      return { kind: name, tcp: device.tcp, udp: device.udp };
    case 'ssdp':
      return { kind: name, ssdp: device.ssdp, http: device.http, locationPort: device.http };
    case 'deconz':
      return { kind: name, tcp: device.port, key: device.key };
    case 'homekit':
      return { kind: name, tcp: device.port, pin: device.pin, id: device.id };
    default:
      return { kind: name, tcp: device.port };
  }
}
