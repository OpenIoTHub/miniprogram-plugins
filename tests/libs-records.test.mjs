// libs/records against an in-memory link (devices and config as the app keeps them).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { record, recordsLink as fakeLink } from './helpers/records-link.mjs';

const records = requireLibrary('records/records.js');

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

test('remember from a launch of another device adds the new one instead of overwriting', async () => {
  const link = fakeLink({ device: 'hub', stored: [record('hub', { mac: 'AA' }), record('plug', { mac: 'BB' })] });
  const other = await records.remember(link, { name: 'Plug', hints: { mac: 'bb', host: '10.0.0.5' }, keys: ['mac'] });
  assert.equal(other.added, false);
  assert.equal(other.record.id, 'plug');
  const fresh = await records.remember(link, { name: 'Lamp', hints: { mac: 'CC' }, keys: ['mac'] });
  assert.equal(fresh.added, true);
  assert.equal(link.list.find((item) => item.id === 'hub').hints.mac, 'AA', 'the launched record keeps its hints');
  const self = await records.remember(link, { name: 'Hub', hints: { mac: 'aa', host: '10.0.0.1' }, keys: ['mac'] });
  assert.equal(self.record.id, 'hub');
  const unknown = fakeLink({ device: 'old', stored: [record('old', { host: '10.0.0.7' })] });
  assert.equal((await records.remember(unknown, { name: 'Old', hints: { mac: 'DD' }, keys: ['mac'] })).record.id, 'old', 'a record without the key is the launched device');
});

test('two saves of one device at once add it once', async () => {
  const link = fakeLink();
  const device = { name: 'Plug', hints: { mac: 'EE' }, keys: ['mac'] };
  const [first, second] = await Promise.all([records.remember(link, device), records.remember(link, device)]);
  assert.equal(link.list.length, 1);
  assert.deepEqual([first.added, second.added], [true, false]);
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
