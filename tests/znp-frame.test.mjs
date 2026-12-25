import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const file = fileURLToPath(new URL('../libs/protocols/znp/frame.js', import.meta.url));
const module = { exports: {} };
vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
  () => {
    throw new Error('znp has no imports');
  },
  module,
  module.exports,
);
const znp = module.exports;

test('SYS_PING matches the published frame and its example reply', () => {
  assert.deepEqual(Array.from(znp.ping()), [0xfe, 0x00, 0x21, 0x01, 0x20]);
  assert.deepEqual(Array.from(znp.version()), [0xfe, 0x00, 0x21, 0x02, 0x23]);
  const reply = Uint8Array.from([0xfe, 0x02, 0x61, 0x01, 0x11, 0x00, 0x73]);
  const frames = znp.createParser().push(reply);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].command, znp.PING);
  assert.equal(znp.capabilities(frames[0].data), 0x0011);
});

test('startup uses a 16-bit delay, and a state indication names the role', () => {
  const frame = znp.startup(0);
  assert.deepEqual(Array.from(frame), [0xfe, 0x02, 0x25, 0x40, 0x00, 0x00, 0x67]);
  const parsed = znp.createParser().push(frame)[0];
  assert.equal(parsed.subsystem, znp.ZDO);
  assert.equal(parsed.command, znp.STARTUP);
  assert.equal(znp.STARTUP_STATUS[0], 'restored');
  assert.equal(znp.DEVICE_STATE[9], 'coordinator');
});

test('the active network key is the 16 bytes after its sequence', () => {
  const request = znp.createParser().push(znp.nvRead(znp.NV_ACTIVE_KEY, 0))[0];
  assert.equal(request.command, znp.NV_READ);
  assert.equal(request.data[0], 0x3a);
  assert.equal(request.data[1], 0x00);
  const value = new Uint8Array(19);
  value[0] = 0;
  value[1] = 17;
  value[2] = 4;
  value[3] = 0x11;
  const key = znp.activeKey(znp.nvValue(value));
  assert.equal(key.sequence, 4);
  assert.equal(key.key.slice(0, 2), '11');
  assert.equal(key.key.length, 32);
});

test('the network-key item carries the frame counter after the key', () => {
  const value = Uint8Array.from([
    0x00, 0x01, 0x03, 0x05, 0x07, 0x09, 0x0b, 0x0d, 0x0f,
    0x00, 0x02, 0x04, 0x06, 0x08, 0x0a, 0x0c, 0x0d,
    0x02, 0x00, 0x20, 0xd3, 0xde, 0x00, 0x00,
  ]);
  const items = znp.keyItems(value);
  assert.equal(items.sequence, 0);
  assert.equal(items.key.slice(0, 4), '0103');
  assert.equal(items.frameCounter, 0xd3200002);
  assert.equal(znp.NV_NWK_KEY, 0x0082);
  assert.equal(znp.keyItems(value.subarray(0, 17)), null);
});

test('permit joining addresses this coordinator for a number of seconds', () => {
  const request = znp.createParser().push(znp.permitJoin(180))[0];
  assert.equal(request.subsystem, znp.ZDO);
  assert.equal(request.command, znp.PERMIT);
  assert.deepEqual(Array.from(request.data), [0x02, 0x00, 0x00, 180, 0x01]);
  const closed = znp.createParser().push(znp.permitJoin(0))[0];
  assert.equal(closed.data[3], 0);
});

test('an end-device announce and an incoming cluster payload', () => {
  const announced = znp.announce(Uint8Array.from([
    0, 0, 0xd2, 0x04, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x11, 0x22, 0x33, 6,
  ]));
  assert.equal(announced.nwk, 0x04d2);
  assert.equal(announced.eui, '332211eeddccbbaa');
  const data = new Uint8Array(20);
  data[2] = 0x06;
  data[4] = 0xd2;
  data[5] = 0x04;
  data[6] = 1;
  data[16] = 3;
  data[17] = 0x01;
  data[19] = 0x02;
  const message = znp.incoming(data);
  assert.equal(message.cluster, 0x0006);
  assert.equal(message.source, 0x04d2);
  assert.equal(message.data[2], 0x02);
  const request = znp.createParser().push(znp.dataRequest(0x04d2, 1, 1, 0x0006, 4, message.data))[0];
  assert.equal(request.subsystem, znp.AF);
  assert.equal(request.command, 0x01);
  assert.equal(request.data[0], 0xd2);
  assert.equal(request.data[4], 0x06);
});

test('a version split across reads comes out, and a bad checksum is dropped', () => {
  const frame = Uint8Array.from([0xfe, 0x05, 0x61, 0x02, 0x02, 0x01, 0x03, 0x00, 0x00]);
  let fcs = 0;
  for (let i = 1; i < frame.length; i++) fcs ^= frame[i];
  const whole = Uint8Array.from([...frame, fcs]);
  const parser = znp.createParser();
  assert.equal(parser.push(whole.subarray(0, 4)).length, 0);
  const got = parser.push(whole.subarray(4));
  const info = znp.versionInfo(got[0].data);
  assert.equal(info.transport, 2);
  assert.equal(info.major, 3);
  assert.equal(info.minor, 0);
  const broken = new Uint8Array(whole);
  broken[broken.length - 1] ^= 0xff;
  assert.equal(znp.createParser().push(broken).length, 0);
});

test('Zigbee MCP server opens TCP via link.tcp(host, port) and serial via link.serial.open().onMessage()', async () => {
  const mcpUrl = new URL('../plugins/org.zigbee.gateway/mcp/server.js', import.meta.url);
  const loadCache = new Map();
  function loadRel(url, overrides) {
    const key = url.href;
    if (overrides && overrides[key]) return overrides[key];
    if (loadCache.has(key)) return loadCache.get(key);
    const m = { exports: {} };
    loadCache.set(key, m.exports);
    vm.runInThisContext(`(function (require, module, exports) {${readFileSync(url, 'utf8')}\n})`, { filename: url.pathname })(
      (spec) => loadRel(new URL(spec, url), overrides),
      m,
      m.exports,
    );
    loadCache.set(key, m.exports);
    return m.exports;
  }

  const pingReply = Uint8Array.from([0xfe, 0x02, 0x61, 0x01, 0x11, 0x00, 0x73]);
  const savedDevices = [{ eui: '0011223344556677', nwk: 0x1234, endpoint: 1, name: 'Desk Lamp' }];

  // 1. TCP coordinator path (ZNP)
  const tcpWritten = [];
  let tcpDialed = null;
  const fakeTcpLink = {
    available: true,
    device: 'dev1',
    devices: {
      get: async () => ({ id: 'dev1', hints: { host: '192.168.1.99', port: 6638 } }),
      list: async () => [],
    },
    config: {
      device: () => ({ get: async () => savedDevices }),
      get: async () => savedDevices,
    },
    tcp(host, port) {
      tcpDialed = { host, port };
      let onConn = null;
      let onMsg = null;
      return {
        onConnect(fn) { onConn = fn; setImmediate(() => onConn && onConn()); },
        onMessage(fn) { onMsg = fn; },
        onError() {},
        onClose() {},
        write(data) {
          tcpWritten.push(new Uint8Array(data));
          // Reply with ZNP SYS_PING response immediately on initial probe so test is fast
          if (tcpWritten.length === 1) {
            setImmediate(() => onMsg && onMsg({ message: pingReply.buffer.slice(0) }));
          }
        },
        close() {},
      };
    },
  };
  const linkUrl = new URL('../plugins/org.zigbee.gateway/utils/link.js', import.meta.url);
  const mcpTcp = loadRel(mcpUrl, { [linkUrl.href]: { of: () => fakeTcpLink } });
  const resPower = await mcpTcp.call('set_power', { target: 'Desk Lamp', on: true }, { id: 'z1', host: '192.168.1.99', port: 6638 });
  assert.deepEqual(tcpDialed, { host: '192.168.1.99', port: 6638 });
  assert.deepEqual(resPower, { eui: '0011223344556677', on: true });
  assert.ok(tcpWritten.length >= 3, 'expected probe, startup, and ZCL ON packet');

  // 2. Serial coordinator path + brightness clamping
  loadCache.delete(mcpUrl.href);
  let serialOpened = null;
  const fakeSerialLink = {
    available: true,
    device: 'dev2',
    devices: {
      get: async () => ({ id: 'dev2', hints: { serial: '/dev/ttyUSB0', baud: 115200 } }),
      list: async () => [],
    },
    config: {
      device: () => ({ get: async () => savedDevices }),
      get: async () => savedDevices,
    },
    serial: {
      async open(name, opts) {
        serialOpened = { name, opts };
        let onMsg = null;
        let writes = 0;
        return {
          onMessage(fn) { onMsg = fn; },
          onClose() {},
          write() {
            writes += 1;
            if (writes === 1) {
              setImmediate(() => onMsg && onMsg({ message: pingReply.buffer.slice(0) }));
            }
          },
          close() {},
        };
      },
    },
  };
  const mcpSerial = loadRel(mcpUrl, { [linkUrl.href]: { of: () => fakeSerialLink } });
  const resBright = await mcpSerial.call('set_brightness', { target: '0011223344556677', brightness: 300 }, { id: 'z2' });
  assert.deepEqual(serialOpened, { name: '/dev/ttyUSB0', opts: { baudRate: 115200 } });
  assert.deepEqual(resBright, { eui: '0011223344556677', brightness: 255 });
  await assert.rejects(
    () => mcpSerial.call('set_brightness', { target: '0011223344556677', brightness: 'abc' }, { id: 'z2' }),
    /brightness/,
  );
});
