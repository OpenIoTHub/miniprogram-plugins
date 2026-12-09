// Pages that save the device the user opened as a device record, with fake
// protocol libraries: "Add to my devices" adds it once, a record is found
// again by the device's own id after its address changed, and the record
// follows the new address.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadPage, openPage, settle } from './helpers/page.mjs';
import { record, recordsLink } from './helpers/records-link.mjs';

const plugin = (id) => new URL(`../plugins/${id}`, import.meta.url).pathname;
const adds = (link) => link.calls.filter((call) => call[0] === 'add');

const lan = (extra) => ({
  id: 'e',
  name: 'Device',
  model: null,
  mdnsType: null,
  origin: 'lan',
  protocol: 'tcp',
  host: '',
  port: 0,
  remoteHost: null,
  remotePort: null,
  txt: {},
  ...extra,
});

// ---------------------------------------------------------------- Cast

function openCast(link, endpoint) {
  const hubs = [];
  const castLib = {
    createHub(options) {
      const hub = { options, session: { load: () => Promise.resolve() }, start: () => Promise.resolve(), close() {} };
      hubs.push(hub);
      return hub;
    },
  };
  const page = loadPage(plugin('com.google.cast'), {
    modules: { 'utils/link.js': { of: () => link }, 'utils/libs/protocols/cast/protocol.js': castLib },
  });
  return openPage(page, { endpoint }).then(() => ({ page, hubs }));
}

const castEndpoint = (host = '192.168.1.60') =>
  lan({
    name: 'Kitchen speaker',
    mdnsType: '_googlecast._tcp',
    host,
    port: 8009,
    txt: { 'ha.name': 'Google-Home-Mini-0f1e', id: '0F1E2D3C4B5A69788796A5B4C3D2E1F0', fn: 'Kitchen speaker' },
  });

test('Cast: "Add to my devices" adds the device once with its Cast id', async () => {
  const link = recordsLink();
  const { page } = await openCast(link, castEndpoint());
  assert.equal(page.data.canRemember, true);
  assert.equal(page.data.remembered, false);

  page.onRemember();
  await settle();
  page.onRemember();
  await settle();
  assert.deepEqual(adds(link), [
    [
      'add',
      {
        name: 'Kitchen speaker',
        hints: {
          mdnsType: '_googlecast._tcp',
          instance: 'Google-Home-Mini-0f1e',
          host: '192.168.1.60',
          port: 8009,
          id: '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
        },
      },
    ],
  ]);
  assert.equal(page.data.remembered, true);
  assert.deepEqual(page.toasts, ['Added', 'Added']);
});

test('Cast: a record is found by its Cast id and follows a new address', async () => {
  const link = recordsLink({ stored: [record('r1', { mdnsType: '_googlecast._tcp', host: '192.168.1.60', port: 8009, id: '0f1e2d3c4b5a69788796a5b4c3d2e1f0' })] });
  const { page, hubs } = await openCast(link, castEndpoint('192.168.1.61'));
  assert.equal(page.data.remembered, true);
  assert.equal(hubs[0].options.host, '192.168.1.61');
  assert.equal(link.list[0].hints.host, '192.168.1.61');
  assert.deepEqual(adds(link), []);
});

// --------------------------------------------------------------- Sonos

function openSonos(link, host = '192.168.1.70') {
  const sonosLib = {
    PORT: 1400,
    Household: class {
      constructor(options) {
        this.options = options;
      }
      start() {
        return this;
      }
      visible() {
        return [{ host, uuid: 'RINCON_000E58A0B1C201400', name: 'Living room' }];
      }
      handle() {
        return Promise.resolve();
      }
      stop() {}
    },
  };
  const page = loadPage(plugin('com.sonos.speakers'), {
    modules: {
      'utils/link.js': { of: () => link },
      'utils/sonos.js': sonosLib,
      'utils/libs/net/index.js': { create: () => ({ close() {} }) },
    },
  });
  const endpoint = lan({ name: 'Sonos', mdnsType: '_sonos._tcp', host, port: 1400, txt: { 'ha.name': 'Living room' } });
  return openPage(page, { endpoint }).then(() => page);
}

test('Sonos: the speaker is added once, with the UDN of the household', async () => {
  const link = recordsLink();
  const page = await openSonos(link);
  assert.equal(page.data.remembered, false);
  page.onRemember();
  await settle();
  page.onRemember();
  await settle();
  assert.deepEqual(adds(link), [
    ['add', { name: 'Living room', hints: { host: '192.168.1.70', port: 1400, udn: 'uuid:RINCON_000E58A0B1C201400' } }],
  ]);
});

test('Sonos: a record of an older version (by address) and one found by UDN after a move both count', async () => {
  const old = recordsLink({ stored: [record('r1', { host: '192.168.1.70', port: 1400, udn: '' })] });
  assert.equal((await openSonos(old)).data.remembered, true);

  const moved = recordsLink({ stored: [record('r1', { host: '192.168.1.70', port: 1400, udn: 'uuid:RINCON_000E58A0B1C201400' })] });
  const page = await openSonos(moved, '192.168.1.71');
  assert.equal(page.data.remembered, true);
  assert.equal(moved.list[0].hints.host, '192.168.1.71');
  assert.deepEqual(adds(moved), []);
});
