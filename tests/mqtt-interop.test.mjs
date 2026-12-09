// libs/protocols/mqtt against a real broker on this machine: skipped unless
// MQTT_BROKER is set, e.g.
//   mosquitto -p 1883 &   (a mosquitto 2 with `listener 1883` and `allow_anonymous true`)
//   MQTT_BROKER=127.0.0.1:1883 node --test tests/mqtt-interop.test.mjs
// The library runs over node:net instead of the link; one client publishes the
// Zigbee2MQTT-shaped discovery messages (retained), another follows discovery.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { loadMqtt, nodeLink, until } from './fixtures/mqtt/fakes.mjs';

const target = process.env.MQTT_BROKER;
const [host, port] = target ? [target.split(':')[0], Number(target.split(':')[1] || 1883)] : [];
const z2m = JSON.parse(readFileSync(new URL('./fixtures/mqtt/zigbee2mqtt.json', import.meta.url), 'utf8'));

test('discovery, state and commands through mosquitto', { skip: !target && 'set MQTT_BROKER=host:port' }, async () => {
  const { mqtt, entities } = loadMqtt();
  const link = nodeLink();
  const options = { host, port, route: 'link', reconnect: false };
  const device = mqtt.connect(link, { ...options, clientId: 'oih-test-device' });
  const app = mqtt.connect(link, { ...options, clientId: 'oih-test-app', will: { topic: 'oih-test/app', payload: 'gone' } });
  try {
    await Promise.all([device.opened(), app.opened()]);
    const commands = [];
    await device.subscribe('zigbee2mqtt/+/set', { qos: 1 });
    device.on('message', (message) => commands.push([message.topic, message.text()]));
    for (const message of z2m.messages) await device.publish(message.topic, JSON.stringify(message.payload), { qos: 1, retain: true });
    await device.publish(z2m.bridge.topic, z2m.bridge.payload, { qos: 1, retain: true });

    const store = entities.createStore();
    mqtt.attach(app, store, { ha: true });
    await until(() => store.get('switch.plug') && store.get('switch.plug').available, 3000, 'switch.plug');
    assert.equal(store.list().length, 6);

    await device.publish('zigbee2mqtt/Plug', '{"state":"ON"}', { qos: 1 });
    await until(() => store.get('switch.plug').state === 'on', 3000, 'the state');

    await store.call('switch.plug', 'turn_off', {});
    await until(() => commands.length > 0, 3000, 'the command');
    assert.deepEqual(commands[0], ['zigbee2mqtt/Plug/set', 'OFF']);
    await store.call('light.kitchen_lamp', 'turn_on', { brightness: 255 });
    await until(() => commands.length > 1, 3000, 'the light command');
    assert.deepEqual(JSON.parse(commands[1][1]), { state: 'ON', brightness: 254 });
  } finally {
    for (const message of z2m.messages) await device.publish(message.topic, '', { qos: 1, retain: true }).catch(() => null);
    await device.publish(z2m.bridge.topic, '', { qos: 1, retain: true }).catch(() => null);
    await Promise.all([device.end(), app.end()]);
  }
});
