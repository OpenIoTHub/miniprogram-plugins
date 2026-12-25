// libs/protocols/tplink: the XOR cipher and the probes of the declaration,
// the 20002 answer, KLAP v1/v2 hashes and sessions, RSA and the AES login
// parameters, IOT and SMART requests and states, and the hub against a
// simulated legacy plug and a simulated KLAP v2 Tapo bulb.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { openLibraries, requireLibrary } from '../tools/lib/libs.mjs';

const load = openLibraries();
const tplink = load('protocols/tplink/index.js');
const entities = requireLibrary('entities/index.js');
const random = load('crypto/random.js');
const { xor, discovery, klap, rsa, iot, smart, passthrough } = tplink;
const hex = (data) => Buffer.from(data).toString('hex');
const plain = (value) => JSON.parse(JSON.stringify(value));
const sha = (name, ...parts) => createHash(name).update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();

random.setSource((n) => new Uint8Array(randomBytes(n)));

test('the XOR cipher and the probes of the declaration', () => {
  const text = '{"system":{"get_sysinfo":{}}}';
  assert.equal(xor.decrypt(xor.encrypt(text)), text);
  assert.equal(hex(xor.encrypt(text)), 'd0f281f88bff9af7d5ef94b6d1b4c09fec95e68fe187e8caf08bf68bf6');
  const framed = xor.frame(text);
  assert.equal(xor.measure(framed), framed.length);
  assert.deepEqual(plain(xor.unframe(framed)), { system: { get_sysinfo: {} } });
  const declaration = JSON.parse(readFileSync(new URL('../plugins/com.tp-link.kasa-tapo/oih.plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(
    declaration.match.broadcast.map((rule) => [rule.port, rule.payload]),
    [
      [9999, hex(discovery.legacyQuery())],
      [20002, discovery.QUERY_HEX],
    ]
  );
});

test('discovery answers', () => {
  const sysinfo = { type: 'IOT.SMARTPLUGSWITCH', model: 'HS110(EU)', mac: '50:C7:BF:00:11:22', alias: 'Kettle', feature: 'TIM:ENE', relay_state: 1 };
  const legacy = discovery.parseLegacy(xor.encrypt(JSON.stringify({ system: { get_sysinfo: sysinfo } })), '192.168.1.50');
  assert.equal(legacy.encryption, 'XOR');
  assert.equal(legacy.mac, '50:C7:BF:00:11:22');
  const result = {
    device_type: 'SMART.TAPOBULB',
    device_model: 'L530E(EU)',
    ip: '192.168.1.51',
    mac: '3C-52-A1-00-11-22',
    device_id: 'abc',
    mgt_encrypt_schm: { is_support_https: false, encrypt_type: 'KLAP', http_port: 80, lv: 2 },
  };
  const answer = Buffer.concat([Buffer.alloc(16, 2), Buffer.from(JSON.stringify({ error_code: 0, result }))]);
  const found = discovery.parseAny(answer, '192.168.1.51', 20002);
  assert.deepEqual(
    { family: found.family, encryption: found.encryption, loginVersion: found.loginVersion, mac: found.mac },
    { family: 'SMART', encryption: 'KLAP', loginVersion: 2, mac: '3C:52:A1:00:11:22' }
  );
});

test('KLAP hashes and sessions match an independent implementation', () => {
  const credentials = { username: 'user@example.com', password: 'secret' };
  const v1 = sha('md5', sha('md5', credentials.username), sha('md5', credentials.password));
  assert.equal(hex(klap.authHash(1, credentials)), hex(v1));
  const v2 = sha('sha256', sha('sha1', credentials.username), sha('sha1', credentials.password));
  assert.equal(hex(klap.authHash(2, credentials)), hex(v2));
  const local = randomBytes(16);
  const remote = randomBytes(16);
  assert.equal(hex(klap.handshake1Hash(2, local, remote, v2)), hex(sha('sha256', local, remote, v2)));
  assert.equal(hex(klap.handshake2Hash(1, local, remote, v1)), hex(sha('sha256', remote, v1)));

  const session = new klap.Session(local, remote, v2);
  const key = sha('sha256', Buffer.from('lsk'), local, remote, v2).subarray(0, 16);
  const ivFull = sha('sha256', Buffer.from('iv'), local, remote, v2);
  const firstSeq = ivFull.readInt32BE(28) + 1;
  const message = session.encrypt('{"method":"get_device_info"}');
  assert.equal(message.seq, firstSeq);
  const seq = Buffer.alloc(4);
  seq.writeInt32BE(firstSeq);
  const iv = Buffer.concat([ivFull.subarray(0, 12), seq]);
  const decipher = createDecipheriv('aes-128-cbc', key, iv);
  const body = Buffer.from(message.body);
  assert.equal(Buffer.concat([decipher.update(body.subarray(32)), decipher.final()]).toString(), '{"method":"get_device_info"}');
  const sig = sha('sha256', Buffer.from('ldk'), local, remote, v2).subarray(0, 28);
  assert.equal(hex(body.subarray(0, 32)), hex(sha('sha256', sig, seq, body.subarray(32))));
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  const reply = Buffer.concat([cipher.update('{"error_code":0}'), cipher.final()]);
  const signed = Buffer.concat([sha('sha256', sig, seq, reply), reply]);
  assert.equal(session.decrypt(signed, firstSeq), '{"error_code":0}');
  assert.equal(session.decrypt(Buffer.concat([Buffer.alloc(32), reply]), firstSeq), null);
});

test('RSA and the AES login parameters', { skip: !rsa.available() }, async () => {
  const key = rsa.generate(1024);
  assert.equal(key.size, 128);
  const pem = rsa.publicKeyPem(key);
  assert.match(pem, /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=]+\n-----END PUBLIC KEY-----\n$/);
  const { publicEncrypt, constants } = await import('node:crypto');
  const secret = randomBytes(32);
  const sealed = publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_PADDING }, secret);
  assert.equal(hex(rsa.decrypt(key, sealed)), hex(secret));
  const params = passthrough.loginParams({ username: 'user@example.com', password: 'secret' }, 2);
  assert.equal(params.username, Buffer.from(sha('sha1', 'user@example.com').toString('hex')).toString('base64'));
  assert.equal(params.password2, Buffer.from(sha('sha1', 'secret').toString('hex')).toString('base64'));
  assert.equal(passthrough.loginParams({ username: 'a', password: 'secret' }, null).password, Buffer.from('secret').toString('base64'));
});

test('IOT kinds, states and requests', () => {
  assert.equal(iot.kindOf({ type: 'IOT.SMARTPLUGSWITCH', children: [] }), 'strip');
  assert.equal(iot.kindOf({ type: 'IOT.SMARTPLUGSWITCH', dev_name: 'Smart Wi-Fi Dimmer' }), 'dimmer');
  assert.equal(iot.kindOf({ type: 'IOT.SMARTBULB', length: 16 }), 'lightstrip');
  const light = iot.lightOf({ model: 'KL130(EU)', is_color: 1, is_variable_color_temp: 1, is_dimmable: 1 });
  assert.deepEqual(plain(light.kelvin), { min: 2500, max: 9000 });
  const request = iot.bulbRequest('bulb', light, true, { hs_color: [200, 50], brightness: 255, transition: 1.5 });
  assert.deepEqual(plain(request), {
    'smartlife.iot.smartbulb.lightingservice': {
      transition_light_state: { on_off: 1, transition_period: 1500, brightness: 100, hue: 200, saturation: 50, color_temp: 0, ignore_default: 1 },
    },
  });
  assert.equal(iot.bulbRequest('bulb', light, true, {})['smartlife.iot.smartbulb.lightingservice'].transition_light_state.ignore_default, 0);
  assert.deepEqual(plain(iot.relayRequest(true, 'X01')), { system: { set_relay_state: { state: 1 } }, context: { child_ids: ['X01'] } });
  assert.deepEqual(plain(iot.realtimeOf({ power_mw: 12500, voltage_mv: 230100, current_ma: 60, total_wh: 1500, err_code: 0 })), {
    power: 12.5,
    voltage: 230.1,
    current: 0.06,
    total: 1.5,
  });
  const off = iot.lightStateOf({ light_state: { on_off: 0, dft_on_state: { brightness: 40, color_temp: 2700 } } });
  assert.equal(off.brightness, 40);
  assert.equal(iot.bulbAttributes(off, light, iot.colorModesOf(light)).brightness, null);
});

test('SMART requests and states', () => {
  const request = smart.multiple([['get_device_info'], ['get_child_device_list', { start_index: 0 }]], 'uuid');
  assert.deepEqual(plain(request.params.requests), [{ method: 'get_device_info' }, { method: 'get_child_device_list', params: { start_index: 0 } }]);
  const results = smart.resultsOf({ error_code: 0, result: { responses: [{ method: 'get_device_info', error_code: 0, result: { device_on: true } }, { method: 'x', error_code: -1002 }] } });
  assert.equal(results.get_device_info.device_on, true);
  assert.equal(results.x.code, 'unsupported');
  const components = smart.componentsOf({ component_list: [{ id: 'color', ver_code: 1 }, { id: 'color_temperature', ver_code: 1 }, { id: 'brightness', ver_code: 1 }] });
  assert.equal(smart.kindOf('SMART.TAPOBULB', {}, components), 'bulb');
  const light = smart.lightOf({ color_temp_range: [2500, 6500] }, components);
  assert.deepEqual(plain(smart.setParams(true, { color_temp_kelvin: 9000 }, light)), { device_on: true, color_temp: 6500 });
  assert.equal(smart.decodeName(Buffer.from('Desk lamp').toString('base64')), 'Desk lamp');
  assert.deepEqual(plain(smart.energyOf({ current_power: 5300, today_energy: 120, month_energy: 3400 })), { power: 5.3, today: 0.12, month: 3.4 });
});

/** A link with a datagram channel and a TCP socket, routing to simulated devices. */
function fakeLink(devices) {
  const listeners = [];
  return {
    available: true,
    info: () => Promise.resolve({ capabilities: [{ id: 'datagram', broadcast: true }] }),
    datagram: () =>
      Promise.resolve({
        send(host, port, data) {
          const device = devices[host];
          const answer = device && device.udp && device.udp(port, new Uint8Array(data));
          if (!answer) return;
          setTimeout(() => listeners.forEach((listener) => listener({ host, port, family: 4, data: Uint8Array.from(answer).buffer })), 1);
        },
        onMessage: (listener) => listeners.push(listener),
        onClose() {},
        close() {},
      }),
    tcp(host, port) {
      const device = devices[host];
      const handlers = {};
      const socket = {
        onConnect: (fn) => (handlers.connect = fn),
        onMessage: (fn) => (handlers.message = fn),
        onClose: (fn) => (handlers.close = fn),
        onError: (fn) => (handlers.error = fn),
        write(data) {
          const answer = device.tcp(port, new Uint8Array(data));
          if (answer) setTimeout(() => handlers.message && handlers.message({ message: Uint8Array.from(answer).buffer }), 1);
        },
        close() {
          setTimeout(() => handlers.close && handlers.close({}), 0);
        },
      };
      setTimeout(() => handlers.connect && handlers.connect({}), 0);
      return socket;
    },
  };
}

test('the hub drives a legacy plug with an energy meter', async () => {
  const sysinfo = { type: 'IOT.SMARTPLUGSWITCH', model: 'HS110(EU)', mac: '50:C7:BF:00:11:22', alias: 'Kettle', feature: 'TIM:ENE', relay_state: 0, rssi: -50, sw_ver: '1.5.4' };
  const plug = {
    udp(port, data) {
      return port === 9999 ? xor.encrypt(JSON.stringify({ system: { get_sysinfo: sysinfo } })) : null;
    },
    tcp(port, data) {
      const request = xor.unframe(data);
      const answer = {};
      if (request.system && request.system.get_sysinfo) answer.system = { get_sysinfo: { ...sysinfo, err_code: 0 } };
      if (request.system && request.system.set_relay_state) {
        sysinfo.relay_state = request.system.set_relay_state.state;
        answer.system = { set_relay_state: { err_code: 0 } };
      }
      if (request.emeter) answer.emeter = { get_realtime: { power_mw: 1800000, voltage_mv: 230000, current_ma: 7800, total_wh: 12000, err_code: 0 } };
      return xor.frame(JSON.stringify(answer));
    },
  };
  const store = entities.createStore();
  const hub = tplink.createHub({ link: fakeLink({ '192.168.1.50': plug }), store, poll: 0 });
  const info = await hub.add({ host: '192.168.1.50' });
  assert.equal(info.kind, 'plug');
  const id = 'switch.tplink_50c7bf001122';
  assert.equal(store.get(id).state, 'off');
  assert.equal(store.get('sensor.tplink_50c7bf001122_power').state, 1800);
  await store.call(id, 'turn_on', {});
  assert.equal(sysinfo.relay_state, 1);
  assert.equal(store.get(id).state, 'on');
  hub.close();
});

// A KLAP v2 Tapo bulb over the simulated HTTP of the link is left to the
// central simulator (Z1): libs/net needs a full HTTP exchange on the TCP
// socket, which the simulator provides.

test('a device that answers both discoveries keeps the transport of the 20002 answer', () => {
  const legacy = [{ host: '192.168.1.50', family: 'IOT', type: 'IOT.SMARTPLUGSWITCH', encryption: 'XOR', model: 'HS100(UK)', mac: 'aa:bb:cc:dd:ee:ff', alias: 'Lamp', sysinfo: { alias: 'Lamp' } },
    { host: '192.168.1.52', family: 'IOT', type: 'IOT.SMARTBULB', encryption: 'XOR', model: 'KL110', mac: '', alias: 'Bulb', sysinfo: {} }];
  const current = [{ host: '192.168.1.50', family: 'IOT', type: 'IOT.SMARTPLUGSWITCH', encryption: 'KLAP', https: false, httpPort: 80, loginVersion: 2, model: 'HS100(UK)', mac: 'aa:bb:cc:dd:ee:ff', deviceId: 'x' }];
  const merged = tplink.merge(legacy, current);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].host, '192.168.1.50');
  assert.equal(merged[0].encryption, 'KLAP');
  assert.equal(merged[0].alias, 'Lamp');
  assert.equal(merged[1].encryption, 'XOR');
  assert.deepEqual([...tplink.merge(legacy.slice().reverse(), current).map((item) => item.encryption)], ['KLAP', 'XOR']);
});

test('SMART and IOT light requests accept rgb_color and brightness_pct', () => {
  const smartLight = { color: true, temperature: true, dimmable: true, kelvin: { min: 2500, max: 6500 } };
  const smartParams = tplink.smart.setParams(true, { rgb_color: [0, 255, 0], brightness_pct: 60 }, smartLight);
  assert.deepEqual(JSON.parse(JSON.stringify(smartParams)), { device_on: true, brightness: 60, hue: 120, saturation: 100, color_temp: 0 });
  const iotReq = tplink.iot.bulbRequest('bulb', smartLight, true, { rgb_color: [0, 0, 255], brightness_pct: 40 });
  assert.deepEqual(JSON.parse(JSON.stringify(iotReq['smartlife.iot.smartbulb.lightingservice'].transition_light_state)), {
    on_off: 1,
    brightness: 40,
    hue: 240,
    saturation: 100,
    color_temp: 0,
    ignore_default: 1,
  });
});
