// The pages of Hue, Android TV and LG webOS with fake protocol libraries: a
// pairing saves the device as a record with its key kept in that record's
// config, the next launch finds both again, and what an older version kept
// for the whole account is taken over for the same host.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadPage, openPage, settle } from './helpers/page.mjs';
import { record, recordsLink } from './helpers/records-link.mjs';

const plugin = (id) => new URL(`../plugins/${id}`, import.meta.url).pathname;
const adds = (link) => link.calls.filter((call) => call[0] === 'add');
const accountWrites = (link) => link.calls.filter((call) => call[0] === 'set' && call[1] === 'account');

// ------------------------------------------------------------------ Hue

function fakeHue() {
  const hubs = [];
  return {
    hubs,
    Client: class {
      pair() {
        return Promise.resolve('hue-key');
      }
      close() {}
    },
    createHub(options) {
      const hub = { options, key: null, setKey: (key) => (hub.key = key), start: () => Promise.resolve(), close() {} };
      hubs.push(hub);
      return hub;
    },
  };
}

const hueEndpoint = (extra = {}) => ({
  id: 'e1',
  name: 'Hue Bridge 1',
  model: null,
  mdnsType: '_hue._tcp',
  origin: 'lan',
  protocol: 'tcp',
  host: '192.168.1.20',
  port: 443,
  remoteHost: null,
  remotePort: null,
  txt: { 'ha.name': 'Philips Hue - 1A2B3C', bridgeid: '001788FFFE1A2B3C' },
  ...extra,
});

function openHue(link, endpoint = hueEndpoint()) {
  const hue = fakeHue();
  const page = loadPage(plugin('com.signify.hue'), {
    modules: { 'utils/link.js': { of: () => link }, 'utils/libs/protocols/hue/api.js': hue },
  });
  return openPage(page, { endpoint }).then(() => ({ page, hue }));
}

test('Hue: pairing adds the bridge as a record and keeps the key with it', async () => {
  const link = recordsLink();
  const { page, hue } = await openHue(link);
  assert.equal(page.data.paired, false);
  assert.equal(hue.hubs.length, 0);

  page.onPair();
  await settle();
  assert.deepEqual(adds(link), [
    [
      'add',
      {
        name: 'Hue Bridge 1',
        hints: { mdnsType: '_hue._tcp', instance: 'Philips Hue - 1A2B3C', host: '192.168.1.20', port: 443, id: '001788fffe1a2b3c' },
      },
    ],
  ]);
  assert.deepEqual(link.values.get('device:r1/bridge'), { host: '192.168.1.20', key: 'hue-key' });
  assert.deepEqual(accountWrites(link), []);
  assert.equal(page.data.paired, true);
  assert.equal(hue.hubs[0].key, 'hue-key');
  assert.deepEqual(page.toasts, ['The bridge is in my devices now']);
});

test('Hue: the next launch finds the bridge by its id after its address changed', async () => {
  const link = recordsLink({
    stored: [record('r1', { mdnsType: '_hue._tcp', host: '192.168.1.20', port: 443, id: '001788fffe1a2b3c' })],
    values: { 'device:r1/bridge': { host: '192.168.1.20', key: 'hue-key' } },
  });
  const { page, hue } = await openHue(link, hueEndpoint({ host: '192.168.1.33' }));
  assert.equal(page.data.paired, true);
  assert.equal(hue.hubs[0].key, 'hue-key');
  assert.equal(hue.hubs[0].options.host, '192.168.1.33');
  assert.deepEqual(adds(link), []);
  assert.equal(link.list[0].hints.host, '192.168.1.33', 'the record follows the new address');
});

test('Hue: the account key of an older version moves to a record of the same bridge only', async () => {
  const link = recordsLink({ values: { 'account/bridge': { host: '192.168.1.20', key: 'old-key' } } });
  const { page, hue } = await openHue(link);
  assert.equal(page.data.paired, true);
  assert.equal(hue.hubs[0].key, 'old-key');
  assert.equal(adds(link).length, 1);
  assert.deepEqual(link.values.get('device:r1/bridge'), { host: '192.168.1.20', key: 'old-key' });

  const other = recordsLink({ values: { 'account/bridge': { host: '192.168.1.99', key: 'old-key' } } });
  const opened = await openHue(other);
  assert.equal(opened.page.data.paired, false);
  assert.deepEqual(adds(other), []);
});

test('Hue: through a gateway the bridge is another record than on the phone network', async () => {
  const link = recordsLink({
    gateway: 'gw1',
    stored: [record('home', { host: '192.168.1.20', port: 443, id: '001788fffe1a2b3c' })],
    values: { 'device:home/bridge': { host: '192.168.1.20', key: 'home-key' } },
  });
  const endpoint = hueEndpoint({ origin: 'tunnel', host: '127.0.0.1', port: 50123, remoteHost: '192.168.1.20', remotePort: 443 });
  const { page } = await openHue(link, endpoint);
  assert.equal(page.data.paired, false);
  page.onPair();
  await settle();
  const added = link.list.find((item) => item.id !== 'home');
  assert.equal(added.gateway, 'gw1');
  assert.deepEqual(added.hints, { mdnsType: '_hue._tcp', instance: 'Philips Hue - 1A2B3C', host: '192.168.1.20', port: 443, id: '001788fffe1a2b3c' });
});

// ----------------------------------------------------------- Android TV

function fakeAndroidTv() {
  const hubs = [];
  let identities = 0;
  return {
    hubs,
    get identities() {
      return identities;
    },
    createIdentity: () => {
      identities += 1;
      return Promise.resolve({ cert: `cert${identities}`, key: `key${identities}` });
    },
    rsaPublicFromCert: () => ({ n: 'n', e: 'e' }),
    createHub(options) {
      const hub = {
        options,
        started: 0,
        pair: () => Promise.resolve(),
        finish: (code) => (code === '123456' ? Promise.resolve() : Promise.reject(new Error('wrong code'))),
        start: () => {
          hub.started += 1;
          return Promise.resolve();
        },
        close() {},
      };
      hubs.push(hub);
      return hub;
    },
  };
}

const tvEndpoint = () => ({
  id: 'e2',
  name: 'Living room TV',
  model: null,
  mdnsType: '_androidtvremote2._tcp',
  origin: 'lan',
  protocol: 'tcp',
  host: '192.168.1.40',
  port: 6466,
  remoteHost: null,
  remotePort: null,
  txt: { 'ha.name': 'Living room TV', bt: 'AA:BB:CC:DD:EE:FF' },
});

function openTv(link) {
  const androidtv = fakeAndroidTv();
  const page = loadPage(plugin('com.google.androidtv'), {
    modules: { 'utils/link.js': { of: () => link }, 'utils/libs/protocols/androidtv/protocol.js': androidtv },
  });
  return openPage(page, { endpoint: tvEndpoint() }).then(() => ({ page, androidtv }));
}

test('Android TV: the certificate is saved with a new record only once pairing finished', async () => {
  const link = recordsLink();
  const { page, androidtv } = await openTv(link);
  assert.equal(androidtv.identities, 1);
  assert.deepEqual(link.calls, [], 'nothing is written before the TV accepted the code');

  page.onPair();
  await settle();
  page.setData({ code: '123456' });
  page.onFinish();
  await settle();
  assert.deepEqual(adds(link)[0][1].hints, {
    mdnsType: '_androidtvremote2._tcp',
    instance: 'Living room TV',
    host: '192.168.1.40',
    port: 6466,
    mac: 'aa:bb:cc:dd:ee:ff',
  });
  assert.deepEqual(link.values.get('device:r1/remote'), { host: '192.168.1.40', cert: 'cert1', key: 'key1', paired: true });
  assert.deepEqual(accountWrites(link), []);
  assert.equal(androidtv.hubs[0].started, 1);
});

test('Android TV: a saved record opens the remote at once; an unfinished account pairing is reused, not saved', async () => {
  const saved = recordsLink({
    device: 'r1',
    stored: [record('r1', { host: '192.168.1.40', mac: 'aa:bb:cc:dd:ee:ff' })],
    values: { 'device:r1/remote': { host: '192.168.1.40', cert: 'c', key: 'k', paired: true } },
  });
  const first = await openTv(saved);
  assert.equal(first.androidtv.identities, 0);
  assert.equal(first.androidtv.hubs[0].started, 1);
  assert.equal(first.androidtv.hubs[0].options.identity.cert, 'c');

  const unfinished = recordsLink({ values: { 'account/remote': { host: '192.168.1.40', cert: 'c0', key: 'k0', paired: false } } });
  const second = await openTv(unfinished);
  assert.equal(second.androidtv.identities, 0);
  assert.equal(second.androidtv.hubs[0].options.identity.cert, 'c0');
  assert.equal(second.androidtv.hubs[0].started, 0);
  assert.deepEqual(adds(unfinished), []);
});

// ------------------------------------------------------------- LG webOS

function fakeWebos() {
  const hubs = [];
  return {
    hubs,
    createHub(options) {
      const hub = {
        options,
        session: {},
        start(key) {
          hub.key = key;
          if (hub.onMac) hub.onMac('a8:23:fe:00:11:22');
          return Promise.resolve(key || 'client-key');
        },
        showOff() {},
        close() {},
      };
      hubs.push(hub);
      return hub;
    },
  };
}

const webosEndpoint = () => ({
  id: 'e3',
  name: 'LG TV',
  model: null,
  mdnsType: null,
  origin: 'lan',
  protocol: 'tcp',
  host: '192.168.1.50',
  port: 3000,
  remoteHost: null,
  remotePort: null,
  txt: { 'ha.source': 'ssdp', 'ha.friendlyname': '[LG] webOS TV', 'ha.udn': 'uuid:ABC-123' },
});

function openWebos(link) {
  const webos = fakeWebos();
  const page = loadPage(plugin('com.lg.webos'), {
    modules: { 'utils/link.js': { of: () => link }, 'utils/libs/protocols/webos/protocol.js': webos },
  });
  return openPage(page, { endpoint: webosEndpoint(), match: 'ssdp' }).then(() => ({ page, webos }));
}

test('webOS: pairing saves the TV with its key and the MAC learned on the way', async () => {
  const link = recordsLink();
  const { page, webos } = await openWebos(link);
  assert.equal(page.data.paired, false);
  page.onPair();
  await settle();
  assert.deepEqual(adds(link), [['add', { name: '[LG] webOS TV', hints: { host: '192.168.1.50', port: 3000, udn: 'uuid:abc-123' } }]]);
  assert.deepEqual(link.values.get('device:r1/tv'), { host: '192.168.1.50', key: 'client-key', mac: 'a8:23:fe:00:11:22' });
  assert.deepEqual(accountWrites(link), []);
  assert.equal(page.data.paired, true);
  assert.equal(webos.hubs[0].key, null);
});

test('webOS: the account value of an older version moves to the record and later MACs update it', async () => {
  const link = recordsLink({ values: { 'account/tv': { host: '192.168.1.50', key: 'old', mac: '' } } });
  const { page, webos } = await openWebos(link);
  assert.equal(page.data.paired, true);
  assert.equal(webos.hubs[0].key, 'old');
  await settle();
  assert.deepEqual(link.values.get('device:r1/tv'), { host: '192.168.1.50', key: 'old', mac: 'a8:23:fe:00:11:22' });
  assert.deepEqual(accountWrites(link), []);
});
