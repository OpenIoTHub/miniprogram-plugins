// libs/protocols/mqtt: the client against a broker in this process (behind a
// fake link): subscriptions, QoS 1 both ways, resending after a reconnect,
// refusals, keepalive, TLS and secure WebSockets only on an app with link-tls.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeBroker, fakeLink, loadMqtt, recordingLink, tick, until } from './fixtures/mqtt/fakes.mjs';

const { mqtt } = loadMqtt();

function setup(options = {}, brokerOptions = {}) {
  const broker = new FakeBroker(mqtt.packet, brokerOptions);
  broker.topic = mqtt.topic;
  const link = fakeLink(broker);
  const client = new mqtt.Client(link, {
    host: '192.168.1.10',
    route: 'link',
    clientId: 'test',
    reconnect: { min: 10, max: 20 },
    ...options,
  });
  return { broker, link, client };
}

test('connects with the account, watches a filter and gets messages', async () => {
  const { broker, client } = setup({ username: 'u', password: 'p' });
  const got = [];
  client.watch('zigbee2mqtt/+', (message) => got.push([message.topic, message.text()]));
  client.start();
  await client.opened();
  const connect = broker.sent('connect')[0];
  assert.equal(connect.username, 'u');
  assert.equal(connect.clientId, 'test');
  await until(() => broker.sent('subscribe').length === 1, 1000, 'SUBSCRIBE');
  assert.equal(broker.sent('subscribe')[0].subscriptions[0].topic, 'zigbee2mqtt/+');
  await tick(10);
  broker.publish('zigbee2mqtt/Plug', '{"state":"ON"}');
  broker.publish('other/Plug', 'x');
  await until(() => got.length === 1, 1000, 'the message');
  assert.deepEqual(got, [['zigbee2mqtt/Plug', '{"state":"ON"}']]);
  await client.end();
  assert.equal(broker.sent('disconnect').length, 1);
});

test('retained messages arrive on subscribing, and an unwatch unsubscribes', async () => {
  const { broker, client } = setup();
  broker.publish('homeassistant/switch/x/config', '{"name":"X"}', { retain: true });
  client.start();
  await client.opened();
  const got = [];
  const off = client.watch('homeassistant/#', (message) => got.push(message));
  await until(() => got.length === 1, 1000, 'the retained message');
  assert.equal(got[0].retain, true);
  off();
  await until(() => broker.sent('unsubscribe').length === 1, 1000, 'UNSUBSCRIBE');
  await client.end();
});

test('a QoS 1 message is resent with DUP after a reconnect until acknowledged', async () => {
  const { broker, client } = setup({}, { ackPublish: false });
  client.start();
  await client.opened();
  let done = false;
  const sent = client.publish('a/b', 'hello', { qos: 1 }).then(() => {
    done = true;
  });
  await until(() => broker.sent('publish').length === 1, 1000, 'PUBLISH');
  const first = broker.sent('publish')[0];
  assert.equal(first.dup, false);
  assert.equal(done, false);
  broker.options.ackPublish = true;
  broker.killAll();
  await until(() => broker.sent('publish').length === 2, 2000, 'the resent PUBLISH');
  const again = broker.sent('publish')[1];
  assert.equal(again.dup, true);
  assert.equal(again.packetId, first.packetId);
  await sent;
  assert.equal(broker.connects, 2);
  await client.end();
});

test('subscriptions are made again after a reconnect without a session', async () => {
  const { broker, client } = setup();
  client.watch('a/#', () => {});
  client.start();
  await client.opened();
  await until(() => broker.sent('subscribe').length === 1, 1000, 'SUBSCRIBE');
  broker.killAll();
  await until(() => broker.sent('subscribe').length === 2, 2000, 'the second SUBSCRIBE');
  assert.equal(broker.sent('subscribe')[1].subscriptions[0].topic, 'a/#');
  await client.end();
});

test('QoS 0 messages published while offline go out after connecting', async () => {
  const { broker, client } = setup();
  const sent = client.publish('a/b', 'early');
  client.start();
  await sent;
  await until(() => broker.sent('publish').length === 1, 1000, 'PUBLISH');
  assert.equal(Buffer.from(broker.sent('publish')[0].payload).toString(), 'early');
  await client.end();
});

test('a wrong password ends the client with forbidden and no retry', async () => {
  const { broker, client } = setup({ username: 'u', password: 'wrong' }, { returnCode: 4 });
  let ended = null;
  client.on('end', (info) => {
    ended = info.error;
  });
  client.start();
  await assert.rejects(client.opened(), { code: 'forbidden' });
  await tick(50);
  assert.equal(ended.code, 'forbidden');
  assert.equal(broker.connects, 1);
  assert.equal(client.state, 'closed');
});

test('server unavailable (CONNACK 3) is tried again', async () => {
  const { broker, client } = setup({}, { returnCode: 3 });
  client.start();
  await until(() => broker.connects >= 2, 2000, 'a second CONNECT');
  await client.end();
});

test('a broker that stops answering pings is dropped and reconnected', async () => {
  const { broker, client } = setup({ keepalive: 1 });
  client.start();
  await client.opened();
  broker.silent = true;
  let reconnects = 0;
  client.on('reconnect', () => reconnects++);
  await until(() => reconnects > 0, 4000, 'a reconnect');
  broker.silent = false;
  await until(() => client.connected, 2000, 'connected again');
  await client.end();
});

test('TLS: connects on an app with link-tls and keeps the broker certificate', async () => {
  const { broker, client } = setup({ transport: 'tls', port: 8883, tls: 'insecure' });
  client.start();
  await client.opened();
  assert.equal(broker.connections[0].options.tls, 'insecure');
  assert.equal(client.stream.kind, 'tls');
  assert.ok(client.stream.peerCertificate);
  await client.end();
});

test('TLS: tls defaults to true (verify)', async () => {
  const { broker, client } = setup({ transport: 'tls', port: 8883 });
  client.start();
  await client.opened();
  assert.equal(broker.connections[0].options.tls, true);
  await client.end();
});

test('TLS: an app without link-tls is refused before connecting', async () => {
  const broker = new FakeBroker(mqtt.packet);
  broker.topic = mqtt.topic;
  const link = fakeLink(broker, { tls: false });
  let opened = 0;
  const tcp = link.tcp;
  link.tcp = (...args) => {
    opened++;
    return tcp(...args);
  };
  const client = new mqtt.Client(link, { host: '192.168.1.10', transport: 'tls', reconnect: false });
  client.start();
  await assert.rejects(client.opened(), (error) => error.code === 'unsupported' && /TLS/.test(error.message));
  assert.equal(opened, 0);
  assert.equal(broker.connections.length, 0);
  assert.equal(mqtt.linkHasTls(link), false);
  assert.equal(mqtt.check(link, { transport: 'tls', host: 'x' }).code, 'unsupported');
});

test('TLS: a link client without supports() (an old utils/link.js) is refused before connecting', async () => {
  const broker = new FakeBroker(mqtt.packet);
  broker.topic = mqtt.topic;
  const link = { available: true, network: ['tcp'], has: () => true, tcp: (host, port, options) => broker.socket(host, port, options) };
  const client = new mqtt.Client(link, { host: '192.168.1.10', transport: 'tls', reconnect: false });
  client.start();
  await assert.rejects(client.opened(), { code: 'unsupported' });
  assert.equal(broker.connections.length, 0);
  assert.equal(mqtt.linkHasTls(link), false);
});

test('TLS: the link refusing a TLS answer without a certificate ends the client, nothing sent', async () => {
  const { broker, client } = setup({ transport: 'tls', port: 8883 });
  broker.tlsResult = null;
  client.start();
  await assert.rejects(client.opened(), (error) => error.code === 'unsupported' && /TLS/.test(error.message));
  assert.equal(broker.writes || 0, 0);
  assert.equal(broker.connects, 0);
});

test('TLS: a certificate that does not verify ends the client without retrying', async () => {
  const { broker, client } = setup({ transport: 'tls', port: 8883 });
  broker.tlsError = { code: 'tls_certificate', errMsg: 'the certificate does not verify' };
  client.start();
  await assert.rejects(client.opened(), { code: 'tls_certificate' });
  await tick(50);
  assert.equal(client.state, 'closed');
  assert.equal(broker.writes || 0, 0);
});

test('wss: goes through the link with tls on an app with link-tls', async () => {
  const link = recordingLink();
  const client = new mqtt.Client(link, {
    host: '192.168.1.10',
    port: 8084,
    transport: 'wss',
    path: '/mqtt',
    tls: 'insecure',
    reconnect: false,
    connectTimeout: 200,
  });
  client.start();
  await until(() => link.calls.length === 1, 1000, 'link.tcp');
  assert.equal(link.calls[0].host, '192.168.1.10');
  assert.equal(link.calls[0].port, 8084);
  assert.equal(link.calls[0].options.tls, 'insecure');
  assert.equal(client.stream.kind, 'wss');
  assert.equal(client.stream.route, 'link');
  await client.end();
});

test('wss: without link-tls connects straight from the container, and route link is refused', async () => {
  const tasks = [];
  const wx = {
    connectSocket(options) {
      tasks.push(options);
      return { onOpen() {}, onMessage() {}, onError() {}, onClose() {}, send() {}, close() {} };
    },
  };
  const { mqtt: withWx } = loadMqtt({ wx });
  const link = recordingLink({ tls: false });
  const client = new withWx.Client(link, { host: '192.168.1.10', port: 8084, transport: 'wss', path: '/mqtt', reconnect: false });
  client.start();
  await until(() => tasks.length === 1, 1000, 'wx.connectSocket');
  assert.equal(tasks[0].url, 'wss://192.168.1.10:8084/mqtt');
  assert.equal(link.calls.length, 0);
  assert.equal(client.stream.route, 'direct');
  await client.end();

  const refused = new withWx.Client(link, { host: '192.168.1.10', transport: 'wss', route: 'link', reconnect: false });
  refused.start();
  await assert.rejects(refused.opened(), { code: 'unsupported' });
  assert.equal(tasks.length, 1);
});

test('check() tells what a setting needs', () => {
  const broker = new FakeBroker(mqtt.packet);
  const link = fakeLink(broker);
  const old = fakeLink(broker, { tls: false });
  const checked = (on, options) => plainOf(mqtt.check(on, options));
  assert.deepEqual(checked(link, { transport: 'tcp', host: '192.168.1.10' }), { ok: true, route: 'link' });
  assert.deepEqual(checked(link, { transport: 'tls', host: 'x' }), { ok: true, route: 'link' });
  assert.deepEqual(checked(link, { transport: 'wss', host: 'x' }), { ok: true, route: 'link' });
  assert.deepEqual(checked(link, { transport: 'wss', host: 'x', route: 'direct' }), { ok: true, route: 'direct' });
  assert.deepEqual(checked(old, { transport: 'wss', host: 'x' }), { ok: true, route: 'direct' });
  assert.equal(mqtt.check(old, { transport: 'wss', host: 'x', route: 'link' }).code, 'unsupported');
  assert.equal(mqtt.check(old, { transport: 'tls', host: 'x' }).code, 'unsupported');
  assert.equal(mqtt.check(link, { transport: 'tls', host: 'x', route: 'direct' }).code, 'unsupported');
  assert.equal(mqtt.check(fakeLink(broker, { network: [] }), { transport: 'tls', host: 'x' }).code, 'forbidden');
  assert.equal(mqtt.check(link, { transport: 'quic', host: 'x' }).code, 'bad_request');
});

const plainOf = (value) => JSON.parse(JSON.stringify(value));
