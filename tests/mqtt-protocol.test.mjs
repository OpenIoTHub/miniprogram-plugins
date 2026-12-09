// libs/protocols/mqtt: packets (vectors worked out from MQTT 3.1.1, 2014),
// the remaining length, the stream reader, topic matching and the Jinja
// subset of discovery payloads.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadMqtt, plain } from './fixtures/mqtt/fakes.mjs';

const { mqtt } = loadMqtt();
const { packet, topic, template } = mqtt;

const hex = (data) => Buffer.from(data).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));

test('CONNECT with a user name and password', () => {
  const data = packet.encode({ type: 'connect', clientId: 'c1', keepalive: 60, username: 'u', password: 'p' });
  assert.equal(hex(data), '1014' + '00044d515454' + '04' + 'c2' + '003c' + '00026331' + '000175' + '000170');
  const back = packet.decode(data);
  assert.equal(back.protocolName, 'MQTT');
  assert.equal(back.protocolVersion, 4);
  assert.equal(back.cleanSession, true);
  assert.equal(back.username, 'u');
  assert.equal(hex(back.password), '70');
});

test('CONNECT with a retained QoS 1 will, and MQTT 3.1', () => {
  const data = packet.encode({ type: 'connect', clientId: 'c', will: { topic: 'w', payload: 'x', qos: 1, retain: true } });
  assert.equal(hex(data), '1013' + '00044d515454' + '04' + '2e' + '003c' + '000163' + '000177' + '000178');
  const old = packet.decode(packet.encode({ type: 'connect', clientId: 'c', protocolVersion: 3 }));
  assert.equal(old.protocolName, 'MQIsdp');
  assert.equal(old.protocolVersion, 3);
});

test('CONNECT refuses a password without a user name and an empty id without a clean session', () => {
  assert.throws(() => packet.encode({ type: 'connect', clientId: 'c', password: 'p' }), { code: 'bad_request' });
  assert.throws(() => packet.encode({ type: 'connect', clientId: '', cleanSession: false }), { code: 'bad_request' });
});

test('PUBLISH with QoS 1, retain and DUP; PUBACK; SUBSCRIBE; PINGREQ; DISCONNECT', () => {
  assert.equal(hex(packet.encode({ type: 'publish', topic: 'a/b', payload: 'hi', qos: 1, retain: true, packetId: 10 })), '3309' + '0003612f62' + '000a' + '6869');
  assert.equal(packet.encode({ type: 'publish', topic: 'a/b', payload: 'hi', qos: 1, dup: true, packetId: 10 })[0], 0x3a);
  assert.equal(packet.encode({ type: 'publish', topic: 'a/b', payload: 'hi', qos: 0, dup: true })[0], 0x30);
  assert.equal(hex(packet.encode({ type: 'puback', packetId: 10 })), '4002000a');
  assert.equal(hex(packet.encode({ type: 'subscribe', packetId: 1, subscriptions: [{ topic: 'a/#', qos: 1 }] })), '8208' + '0001' + '0003612f23' + '01');
  assert.equal(hex(packet.encode({ type: 'unsubscribe', packetId: 2, topics: ['a/#'] })), 'a207' + '0002' + '0003612f23');
  assert.equal(hex(packet.encode({ type: 'pingreq' })), 'c000');
  assert.equal(hex(packet.encode({ type: 'disconnect' })), 'e000');
});

test('decodes CONNACK, SUBACK with a refusal, PUBLISH and PUBREL', () => {
  assert.deepEqual(plain(packet.decode(unhex('20020100'))), { type: 'connack', sessionPresent: true, returnCode: 0 });
  assert.deepEqual(plain(packet.decode(unhex('9004000101 80'))), { type: 'suback', packetId: 1, granted: [1, 128] });
  const message = packet.decode(unhex('3007 0003612f62 6869'));
  assert.equal(message.topic, 'a/b');
  assert.equal(message.qos, 0);
  assert.equal(Buffer.from(message.payload).toString(), 'hi');
  assert.equal(packet.decode(unhex('6202 0007')).packetId, 7);
  assert.throws(() => packet.decode(unhex('6002 0007')), { code: 'protocol' });
  assert.throws(() => packet.decode(unhex('3601 00')), { code: 'protocol' });
});

test('the remaining length takes 1 to 4 bytes', () => {
  const cases = [
    [127, '7f'],
    [128, '8001'],
    [16383, 'ff7f'],
    [16384, '808001'],
    [2097151, 'ffff7f'],
    [2097152, '80808001'],
  ];
  for (const [remaining, encoded] of cases) {
    const data = packet.encode({ type: 'publish', topic: 't', payload: new Uint8Array(remaining - 3) });
    assert.equal(hex(data.subarray(1, 1 + encoded.length / 2)), encoded, String(remaining));
    assert.equal(packet.decode(data).payload.length, remaining - 3);
  }
  assert.equal(packet.MAX_REMAINING, 268435455);
});

test('the reader cuts a stream fed byte by byte, and refuses five length bytes', () => {
  const reader = new packet.Reader();
  const stream = new Uint8Array([...packet.encode({ type: 'pingresp' }), ...packet.encode({ type: 'publish', topic: 'x', payload: 'y'.repeat(200) })]);
  const out = [];
  for (const byte of stream) out.push(...reader.push(new Uint8Array([byte])));
  assert.deepEqual(out.map((item) => item.type), ['pingresp', 'publish']);
  assert.equal(out[1].payload.length, 200);
  assert.throws(() => new packet.Reader().push(unhex('30ffffffff7f')), { code: 'protocol' });
  assert.throws(() => new packet.Reader({ maxPacket: 10 }).push(packet.encode({ type: 'publish', topic: 'x', payload: 'y'.repeat(20) })));
});

test('topic filters and matching, $-topics included', () => {
  assert.equal(topic.matches('a/+/c', 'a/b/c'), true);
  assert.equal(topic.matches('a/#', 'a'), true);
  assert.equal(topic.matches('a/#', 'a/b/c'), true);
  assert.equal(topic.matches('a/+', 'a/b/c'), false);
  assert.equal(topic.matches('+/+', '/x'), true);
  assert.equal(topic.matches('#', '$SYS/uptime'), false);
  assert.equal(topic.matches('+/uptime', '$SYS/uptime'), false);
  assert.equal(topic.matches('$SYS/#', '$SYS/uptime'), true);
  assert.equal(topic.isFilter('a/#/b'), false);
  assert.equal(topic.isFilter('a+'), false);
  assert.equal(topic.isFilter('homeassistant/#'), true);
  assert.equal(topic.isTopic('a/+'), false);
  assert.equal(topic.isTopic(''), false);
});

const render = (source, payload, extra) => {
  const compiled = template.compile(source);
  assert.equal(compiled.ok, true, source + ': ' + (compiled.error && compiled.error.message));
  return compiled.render(extra || template.payloadVariables(payload));
};

test('templates of discovery payloads render as Home Assistant does', () => {
  assert.equal(render('{{ value_json.temperature }}', '{"temperature":21.5}'), '21.5');
  assert.equal(render('{{ value_json.battery_low }}', '{"battery_low":false}'), 'False');
  assert.equal(render('{{ value_json.missing }}', '{}'), '');
  assert.equal(render('{{ value_json.n }}', '{"n":null}'), 'None');
  assert.equal(render('{{ value_json.state == "ON" }}', '{"state":"ON"}'), 'True');
  assert.equal(render('{{ value | int * 2 }}', '21'), '42');
  assert.equal(render('{{ value_json.a | default("x") }}', '{}'), 'x');
  assert.equal(render('{{ (value_json.p / 10) | round(1) }}', '{"p":215}'), '21.5');
  assert.equal(render("{{ value_json['a b'].c }}", '{"a b":{"c":3}}'), '3');
  assert.equal(render("{{ {'off': 0, 'on': 1}[value_json.mode] }}", '{"mode":"on"}'), '1');
  assert.equal(render('{{ "on" if value_json.v > 3 else "off" }}', '{"v":4}'), 'on');
  assert.equal(render('{% if value_json.x > 3 %}big{% else %}small{% endif %}', '{"x":5}'), 'big');
  assert.equal(render('{% set t = value_json.t %}{{ t | float + 0.5 }}', '{"t":"20"}'), '20.5');
  assert.equal(render('{{ value_json.list | length }}', '{"list":[1,2,3]}'), '3');
  assert.equal(render('{{ value.split(",")[1] }}', 'a,b,c'), 'b');
  assert.equal(render('{ "position": {{ position }} }', null, { position: 40 }), '{ "position": 40 }');
  assert.equal(render('{{ value_json | tojson }}', '{"a":1}'), '{"a":1}');
});

test('templates beyond the subset are unsupported at compile time', () => {
  for (const source of ["{{ states('sensor.x') }}", '{% for x in value_json %}{{ x }}{% endfor %}', '{{ now() }}', '{{ value | regex_findall("a") }}']) {
    const compiled = template.compile(source);
    assert.equal(compiled.ok, false, source);
    assert.equal(compiled.error.code, 'template');
  }
});
