// libs/cloud: HTTPS requests over a link on the cloud route (to a local
// server standing in for the vendor), the wx.request fallback, the signing
// helpers and where accounts are kept.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { cloudLink, cloudServer } from './helpers/cloud-link.mjs';
import { recordsLink } from './helpers/records-link.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const load = (globals = {}) => requireLibrary('cloud/index.js', { crypto: globalThis.crypto, ...globals });

test('parseUrl: https addresses only, port 443 by default, the query kept', () => {
  const cloud = load();
  assert.deepEqual(plain(cloud.parseUrl('https://api.example.com')), { host: 'api.example.com', port: 443, path: '/' });
  assert.deepEqual(plain(cloud.parseUrl('https://api.example.com:8443/v1/x?a=1#top')), { host: 'api.example.com', port: 8443, path: '/v1/x?a=1' });
  assert.deepEqual(plain(cloud.parseUrl('https://[2001:db8::1]/a')), { host: '2001:db8::1', port: 443, path: '/a' });
  assert.deepEqual(plain(cloud.parseUrl('https://h.example?q=1')).path, '/?q=1');
  for (const bad of ['http://api.example.com/', 'https://', 'https://user@host/', 'ftp://x', 'https://a b/', 42, 'https://h:70000/']) {
    assert.throws(() => cloud.parseUrl(bad), { code: 'bad_request' }, String(bad));
  }
});

test('over the link: TLS verified by the app, the vendor host in Host, query and JSON body', async (t) => {
  const cloud = load();
  const server = await cloudServer(t, (request) => ({ json: { echo: request.json, query: request.query } }));
  const link = cloudLink({ servers: { 'api.example.com': server.port } });
  const client = cloud.client(link, { headers: { 'X-App': 'oih' } });
  t.after(() => client.close());
  assert.equal(client.route(), 'link');
  const value = await client.json({ method: 'post', url: 'https://api.example.com/v1/do?x=1', query: { y: 'a b', z: [1, 2] }, json: { on: true } });
  assert.deepEqual(plain(value), { echo: { on: true }, query: { x: '1', y: 'a b', z: '2' } });
  assert.deepEqual(link.connections, [{ host: 'api.example.com', port: 443, tls: 'verify' }]);
  const [seen] = server.requests;
  assert.equal(seen.method, 'POST');
  assert.equal(seen.path, '/v1/do');
  assert.equal(seen.headers.host, 'api.example.com');
  assert.equal(seen.headers.accept, 'application/json');
  assert.equal(seen.headers['x-app'], 'oih');
  assert.equal(seen.headers['content-type'], 'application/json');
});

test('over the link: form bodies, any status resolves request(), json() rejects outside 2xx', async (t) => {
  const cloud = load();
  const server = await cloudServer(t, (request) =>
    request.path === '/denied' ? { status: 401, json: { message: 'token expired' } } : request.path === '/text' ? { status: 503, body: 'down for maintenance' } : { json: request.form }
  );
  const link = cloudLink({ servers: { 'api.example.com': server.port } });
  const client = cloud.client(link);
  t.after(() => client.close());
  assert.deepEqual(plain(await client.json({ method: 'POST', url: 'https://api.example.com/form', form: { a: '1', b: 'x y' } })), { a: '1', b: 'x y' });
  const answer = await client.request({ url: 'https://api.example.com/denied' });
  assert.equal(answer.status, 401);
  assert.equal(answer.ok, false);
  assert.deepEqual(plain(answer.json()), { message: 'token expired' });
  await assert.rejects(client.json({ url: 'https://api.example.com/denied' }), (error) => {
    assert.equal(error.code, 'http_401');
    assert.equal(error.status, 401);
    assert.deepEqual(plain(error.body), { message: 'token expired' });
    assert.match(error.message, /401: token expired/);
    return true;
  });
  await assert.rejects(client.json({ url: 'https://api.example.com/text' }), { code: 'http_503', body: 'down for maintenance' });
});

test('over the link: an unknown host and a wrong address reject with the codes of libs/net', async (t) => {
  const cloud = load();
  const client = cloud.client(cloudLink({ servers: {} }), { timeout: 2000 });
  t.after(() => client.close());
  await assert.rejects(client.json({ url: 'https://nowhere.example.com/' }), { code: 'unreachable' });
  await assert.rejects(client.json({ url: 'http://plain.example.com/' }), { code: 'bad_request' });
});

function fakeWx(answer) {
  const calls = [];
  return {
    calls,
    request(options) {
      calls.push(options);
      setTimeout(() => (answer.fail ? options.fail({ errMsg: answer.fail }) : options.success(answer)), 0);
    },
  };
}

test('wx.request when the app has no link-tls or no link; nothing at all is unsupported', async () => {
  const wx = fakeWx({ statusCode: 200, header: { 'Content-Type': 'application/json' }, data: '{"ok":1}' });
  const cloud = load({ wx });
  const client = cloud.client(cloudLink({ tls: false }));
  assert.equal(client.route(), 'wx');
  assert.deepEqual(plain(await client.json({ method: 'PUT', url: 'https://api.example.com/a', query: { q: 1 }, json: { b: 2 } })), { ok: 1 });
  const [call] = wx.calls;
  assert.equal(call.url, 'https://api.example.com/a?q=1');
  assert.equal(call.method, 'PUT');
  assert.equal(call.data, '{"b":2}');
  assert.equal(call.header['Content-Type'], 'application/json');
  assert.equal(call.header.Accept, 'application/json');
  assert.equal(cloud.client(null).route(), 'wx');

  const parsed = load({ wx: fakeWx({ statusCode: 200, header: {}, data: { already: 'parsed' } }) });
  assert.deepEqual(plain(await parsed.client(null).json({ url: 'https://h.example/' })), { already: 'parsed' });

  const slow = load({ wx: fakeWx({ fail: 'request:fail timeout' }) });
  await assert.rejects(slow.client(null).json({ url: 'https://h.example/' }), { code: 'timeout' });
  const down = load({ wx: fakeWx({ fail: 'request:fail' }) });
  await assert.rejects(down.client(null).json({ url: 'https://h.example/' }), { code: 'unreachable' });

  const none = load();
  assert.equal(none.client(null).route(), null);
  await assert.rejects(none.client(null).json({ url: 'https://h.example/' }), { code: 'unsupported' });
});

test('a transport replaces the link and wx.request', async () => {
  const cloud = load();
  const seen = [];
  const client = cloud.client(cloudLink(), {
    transport: (request) => {
      seen.push(plain({ ...request, body: request.body && Buffer.from(request.body).toString() }));
      return { status: 201, headers: { 'X-Id': '7' }, body: '{"id":7}' };
    },
  });
  assert.equal(client.route(), 'custom');
  const answer = await client.request({ method: 'POST', url: 'https://api.example.com:444/x', json: [1] });
  assert.equal(answer.status, 201);
  assert.equal(answer.headers['x-id'], '7');
  assert.deepEqual(plain(answer.json()), { id: 7 });
  assert.equal(seen[0].url, 'https://api.example.com:444/x');
  assert.equal(seen[0].body, '[1]');
});

test('sign: HMAC-SHA256 (RFC 4231), SHA-256, MD5, random UUIDs', async () => {
  const { sign } = load();
  assert.equal(sign.hmacSha256Hex('Jefe', 'what do ya want for nothing?'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  assert.equal(sign.hmacSha256Base64('Jefe', 'what do ya want for nothing?'), 'W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=');
  assert.equal(sign.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sign.md5Hex(''), 'd41d8cd98f00b204e9800998ecf8427e');
  const id = await sign.uuid();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(id, await sign.uuid());
  const viaLink = requireLibrary('cloud/index.js', {});
  assert.match(await viaLink.sign.uuid(cloudLink()), /^[0-9a-f-]{36}$/);
});

test('account: account and account.<label> in the plugin configuration', async () => {
  const { account } = load();
  assert.equal(account.nameOf(''), 'account');
  assert.equal(account.nameOf(undefined), 'account');
  assert.equal(account.nameOf('home'), 'account.home');
  assert.throws(() => account.nameOf('a.b'), { code: 'bad_request' });
  assert.throws(() => account.nameOf('x'.repeat(33)), { code: 'bad_request' });
  assert.equal(account.labelOf('account'), '');
  assert.equal(account.labelOf('account.home'), 'home');
  assert.equal(account.labelOf('accounts'), null);
  assert.equal(account.labelOf('bridge'), null);

  const link = recordsLink({ values: { 'account/bridge': { host: 'x' } } });
  assert.equal(await account.read(link, ''), null);
  await account.write(link, '', { token: 't' });
  assert.deepEqual(plain(await account.update(link, 'work', { key: 'k' })), { key: 'k' });
  assert.deepEqual(plain(await account.update(link, 'work', { secret: 's' })), { key: 'k', secret: 's' });
  assert.deepEqual(plain(await account.list(link)), [
    { label: '', value: { token: 't' } },
    { label: 'work', value: { key: 'k', secret: 's' } },
  ]);
  assert.equal(await account.update(link, 'work', { secret: 'x' }, (stored) => stored.key === 'other'), null, 'expect() false writes nothing');
  assert.deepEqual(plain(await account.read(link, 'work')), { key: 'k', secret: 's' });
  await account.remove(link, 'work');
  assert.equal(await account.read(link, 'work'), null);
  await assert.rejects(account.read(link, 'bad label'), { code: 'bad_request' });

  // A token written back while the user signs out does not bring the account back.
  const values = { account: { token: 'old' } };
  const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 20));
  const slow = {
    config: {
      get: (name) => later(values[name] ?? null),
      set: (name, value) => later((values[name] = value)),
      remove: (name) => later(delete values[name]),
    },
  };
  const writing = account.update(slow, '', { token: 'renewed' });
  const removing = account.remove(slow, '');
  await Promise.all([writing, removing]);
  assert.equal(values.account, undefined);
});
