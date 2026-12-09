// libs/records against an in-memory link (devices and config as the app keeps them).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';

const records = requireLibrary('records/records.js');
// Objects made by the library come from its own context.
const plain = (value) => JSON.parse(JSON.stringify(value));

function fakeLink({ gateway = '', via = 'local', device = '', stored = [] } = {}) {
  const list = stored.map((record) => ({ ...record }));
  const values = new Map();
  const calls = [];
  let next = list.length;
  const config = (scope) => ({
    get: async (name) => (values.has(`${scope}/${name}`) ? values.get(`${scope}/${name}`) : null),
    set: async (name, value) => {
      values.set(`${scope}/${name}`, value);
    },
  });
  return {
    calls,
    values,
    list,
    gateway,
    via,
    device,
    devices: {
      list: async () => list.map((record) => ({ ...record })),
      get: async (id) => list.find((record) => record.id === id) ?? null,
      add: async (fields) => {
        calls.push(['add', plain(fields)]);
        const record = { v: 1, id: `r${++next}`, plugin: 'p', room: '', gateway: via === 'cloud' ? '' : gateway, ...fields };
        if (via === 'cloud') record.via = 'cloud';
        list.push(record);
        return { ...record };
      },
      update: async (id, patch) => {
        calls.push(['update', id, plain(patch)]);
        const record = list.find((item) => item.id === id);
        Object.assign(record, patch);
        return { ...record };
      },
    },
    config: Object.assign(config('account'), { device: (id) => config(`device:${id}`) }),
  };
}

const record = (id, hints, extra = {}) => ({ v: 1, id, plugin: 'p', name: id, gateway: '', room: '', hints, ...extra });

test('find tries the keys in order on the launch route only', async () => {
  const link = fakeLink({
    gateway: 'gw1',
    stored: [
      record('home', { id: 'AA', host: '192.168.1.5', port: 80 }),
      record('away', { host: '192.168.1.5', port: '80' }, { gateway: 'gw1' }),
      record('byId', { id: 'aa' }, { gateway: 'gw1' }),
      record('cloud', { id: 'AA' }, { via: 'cloud' }),
    ],
  });
  const keys = [['id'], ['host', 'port']];
  assert.equal((await records.find(link, { id: 'AA', host: '192.168.1.5', port: 80 }, keys)).id, 'byId');
  assert.equal((await records.find(link, { host: '192.168.1.5', port: 80 }, keys)).id, 'away');
  assert.equal(await records.find(link, { host: '192.168.1.6', port: 80 }, keys), null);
  assert.equal(await records.find(link, { host: '192.168.1.5' }, keys), null, 'every member of a key must be known');

  const cloud = fakeLink({ via: 'cloud', stored: link.list });
  assert.equal((await records.find(cloud, { id: 'aa' }, ['id'])).id, 'cloud');
});

test('find prefers the record the launch was opened from', async () => {
  const link = fakeLink({ device: 'b', stored: [record('a', { mac: '1' }), record('b', { mac: '2' })] });
  assert.equal((await records.find(link, { mac: '1' }, ['mac'])).id, 'b');
  const gone = fakeLink({ device: 'x', stored: [record('a', { mac: '1' })] });
  assert.equal((await records.find(gone, { mac: '1' }, ['mac'])).id, 'a');
});

test('remember adds once, then refreshes the hints and keeps the name and room', async () => {
  const link = fakeLink({ gateway: 'gw' });
  const first = await records.remember(link, {
    name: '  Living room bridge  ',
    room: 'Living room',
    hints: { id: 'B1', host: '10.0.0.2', port: 443, model: '', serial: null },
    keys: [['id'], ['host', 'port']],
  });
  assert.equal(first.added, true);
  assert.deepEqual(link.calls[0], ['add', { name: 'Living room bridge', room: 'Living room', hints: { id: 'B1', host: '10.0.0.2', port: 443 } }]);
  assert.equal(first.record.gateway, 'gw');

  link.list[0].name = 'Renamed by the user';
  const same = await records.remember(link, { name: 'Bridge', hints: { id: 'B1', host: '10.0.0.2', port: 443 }, keys: [['id']] });
  assert.equal(same.added, false);
  assert.equal(link.calls.length, 1, 'nothing changed, nothing written');

  const moved = await records.remember(link, { name: 'Bridge', hints: { id: 'B1', host: '10.0.0.9', model: 'BSB002' }, keys: [['id']] });
  assert.equal(moved.added, false);
  assert.deepEqual(link.calls[1], ['update', first.record.id, { hints: { id: 'B1', host: '10.0.0.9', port: 443, model: 'BSB002' } }]);
  assert.equal(moved.record.name, 'Renamed by the user');
  assert.equal(link.list.length, 1);
});

test('remember on the cloud route adds a cloud record', async () => {
  const link = fakeLink({ via: 'cloud' });
  const { record: saved } = await records.remember(link, { name: 'Plug', hints: { account: 'home', id: 'dev1' }, keys: [['account', 'id']] });
  assert.equal(saved.via, 'cloud');
  assert.equal(saved.gateway, '');
});

test('names are 1 to 64 characters and never end in half a surrogate pair', async () => {
  assert.equal(records.nameOf('x'.repeat(70)).length, 64);
  assert.equal(records.nameOf(`${'x'.repeat(63)}😀`), 'x'.repeat(63));
  assert.throws(() => records.nameOf('   '), { name: 'OihError', code: 'bad_request' });
  await assert.rejects(records.remember(fakeLink(), { name: '', hints: {}, keys: ['id'] }), { code: 'bad_request' });
});

test('deviceValue takes over the account value of an older version when it is this device', async () => {
  const link = fakeLink();
  const legacy = { key: 'bridge', matches: (value) => value.host === '10.0.0.2' };
  assert.equal(await records.deviceValue(link, { id: 'r1' }, 'key', legacy), null);

  link.values.set('account/bridge', { host: '10.0.0.3', key: 'other' });
  assert.equal(await records.deviceValue(link, { id: 'r1' }, 'key', legacy), null);

  link.values.set('account/bridge', { host: '10.0.0.2', key: 'secret' });
  assert.deepEqual(await records.deviceValue(link, { id: 'r1' }, 'key', legacy), { host: '10.0.0.2', key: 'secret' });
  assert.deepEqual(link.values.get('device:r1/key'), { host: '10.0.0.2', key: 'secret' });
  assert.ok(link.values.has('account/bridge'), 'older versions on other phones still read it');

  link.values.set('device:r2/key', 'own');
  assert.equal(await records.deviceValue(link, { id: 'r2' }, 'key', legacy), 'own');
  assert.equal(await records.deviceValue(link, { id: 'r3' }, 'key'), null);
});
