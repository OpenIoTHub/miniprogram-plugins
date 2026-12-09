// The simulated devices under tests/devices. Each one speaks enough of its
// protocol for the matching mini program's main path: read the state, change
// it, read it back. The bytes are checked by tests/devices/exercise.mjs, which
// the gateway end-to-end run uses unchanged.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { startBroadlink } from './devices/broadlink.mjs';
import { startDeconz } from './devices/deconz.mjs';
import { startEsphome } from './devices/esphome.mjs';
import { exercise } from './devices/exercise.mjs';
import { startGree } from './devices/gree.mjs';
import { startHomekit } from './devices/homekit.mjs';
import { startLifx } from './devices/lifx.mjs';
import { startMiio } from './devices/miio.mjs';
import { startModbus } from './devices/modbus.mjs';
import { startRenderer } from './devices/ssdp.mjs';
import { startShelly } from './devices/shelly.mjs';
import { startKasa } from './devices/tplink.mjs';
import { startWiz } from './devices/wiz.mjs';
import { startWled } from './devices/wled.mjs';
import { startYeelight } from './devices/yeelight.mjs';
import { startZwave } from './devices/zwave.mjs';

test('WiZ: registration, pilot read and setPilot', async () => {
  const lamp = await startWiz();
  try {
    await exercise('wiz', { udp: lamp.port });
    assert.equal(lamp.pilot.state, true);
  } finally {
    await lamp.close();
  }
});

test('Yeelight: get_prop and set_power', async () => {
  const lamp = await startYeelight();
  try {
    await exercise('yeelight', { tcp: lamp.port });
    assert.equal(lamp.props.power, 'on');
  } finally {
    await lamp.close();
  }
});

test('WLED: /json, a state POST and a WebSocket push', async () => {
  const lamp = await startWled();
  try {
    await exercise('wled', { tcp: lamp.port });
  } finally {
    await lamp.close();
  }
});

test('Shelly: GetStatus, Switch.Set and a NotifyStatus push', async () => {
  const plug = await startShelly();
  try {
    await exercise('shelly', { tcp: plug.port });
    assert.equal(plug.status['switch:0'].output, false);
  } finally {
    await plug.close();
  }
});

test('Modbus: read a holding register, write it, and refuse an address past the table', async () => {
  const slave = await startModbus();
  try {
    await exercise('modbus', { tcp: slave.port });
    assert.equal(slave.holding[0], 300);
  } finally {
    await slave.close();
  }
});

test('LIFX: GetService and LightSetPower', async () => {
  const lamp = await startLifx();
  try {
    await exercise('lifx', { udp: lamp.port, lifxPort: lamp.port });
    assert.equal(lamp.lamp.power, 0);
  } finally {
    await lamp.close();
  }
});

test('miIO: hello gives the token, then get_prop', async () => {
  const plug = await startMiio();
  try {
    await exercise('miio', { udp: plug.port, token: plug.token, deviceId: plug.deviceId });
  } finally {
    await plug.close();
  }
});

test('Kasa: XOR get_sysinfo and set_relay_state over TCP', async () => {
  const plug = await startKasa();
  try {
    await exercise('kasa', { tcp: plug.tcp });
    assert.equal(plug.sysinfo.relay_state, 1);
  } finally {
    await plug.close();
  }
});

test('deCONZ: unlock, read the light and turn it on', async () => {
  const gateway = await startDeconz();
  try {
    await exercise('deconz', { tcp: gateway.port, key: gateway.key });
    assert.equal(gateway.light.state.bri, 200);
  } finally {
    await gateway.close();
  }
});

test('ESPHome: hello and a switch command', async () => {
  const node = await startEsphome();
  try {
    await exercise('esphome', { tcp: node.port });
    assert.equal(node.device.on, true);
  } finally {
    await node.close();
  }
});

test('Gree: scan, bind, then a power command', async () => {
  const ac = await startGree();
  try {
    await exercise('gree', { udp: ac.port, mac: ac.mac, key: ac.key });
    assert.equal(ac.state.Pow, 1);
  } finally {
    await ac.close();
  }
});

test('Broadlink: hello, authenticate, then set the relay', async () => {
  const plug = await startBroadlink();
  try {
    await exercise('broadlink', { udp: plug.port, mac: plug.mac, devtype: plug.devtype });
    assert.equal(plug.device.power, 1);
  } finally {
    await plug.close();
  }
});

test('HomeKit: pair, then turn the switch on', async () => {
  const accessory = await startHomekit();
  try {
    await exercise('homekit', { tcp: accessory.port, pin: accessory.pin, id: accessory.id });
    assert.equal(accessory.device.state.on, true);
  } finally {
    await accessory.close();
  }
});

test('Z-Wave JS: handshake and node.set_value', async () => {
  const stick = await startZwave();
  try {
    await exercise('zwave', { tcp: stick.port });
    assert.equal(stick.values.current, true);
  } finally {
    await stick.close();
  }
});

test('SSDP renderer: M-SEARCH points at a device description', async () => {
  const renderer = await startRenderer();
  try {
    await exercise('ssdp', { ssdp: renderer.ssdp, http: renderer.http, locationPort: renderer.http });
  } finally {
    await renderer.close();
  }
});
