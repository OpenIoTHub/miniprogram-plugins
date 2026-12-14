// libs/cloud OAuth 2.0: PKCE, the sign-in address, reading the address the
// browser comes back to, the token endpoint (a local server standing in for
// the vendor), sessions that refresh and write back, and login() through
// link.authorize with the paste fallback.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requireLibrary } from '../tools/lib/libs.mjs';
import { cloudLink, cloudServer } from './helpers/cloud-link.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const cloud = requireLibrary('cloud/index.js', { crypto: globalThis.crypto });
const { oauth2 } = cloud;
const TOKEN_URL = 'https://auth.example.com/oauth2/token';
const NOW = 1_800_000_000_000;

test('PKCE: the S256 challenge of RFC 7636 appendix B; new verifiers of 43 characters', async () => {
  assert.equal(oauth2.challengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const codes = await oauth2.pkce();
  assert.match(codes.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(codes.challenge, oauth2.challengeOf(codes.verifier));
  assert.equal(codes.method, 'S256');
  assert.notEqual((await oauth2.pkce()).verifier, codes.verifier);
  const noCrypto = requireLibrary('cloud/index.js', {});
  assert.match((await noCrypto.oauth2.pkce(cloudLink())).verifier, /^[A-Za-z0-9_-]{43}$/);
});

test('authorizeUrl: code flow with PKCE, scopes joined, extra members', () => {
  const url = oauth2.authorizeUrl({
    endpoint: 'https://auth.example.com/authorize',
    clientId: 'my app',
    redirect: 'http://127.0.0.1:8765/callback',
    scope: ['read_thermostat', 'write_thermostat'],
    state: 's1',
    challenge: 'c1',
    extra: { prompt: 'login' },
  });
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, 'https://auth.example.com/authorize');
  assert.deepEqual(Object.fromEntries(parsed.searchParams), {
    response_type: 'code',
    client_id: 'my app',
    redirect_uri: 'http://127.0.0.1:8765/callback',
    scope: 'read_thermostat write_thermostat',
    state: 's1',
    code_challenge: 'c1',
    code_challenge_method: 'S256',
    prompt: 'login',
  });
  assert.ok(oauth2.authorizeUrl({ endpoint: 'https://a.example/x?tenant=1', clientId: 'c' }).startsWith('https://a.example/x?tenant=1&response_type=code'));
  assert.throws(() => oauth2.authorizeUrl({ endpoint: 'http://a.example/', clientId: 'c' }), { code: 'bad_request' });
  assert.throws(() => oauth2.authorizeUrl({ endpoint: 'https://a.example/', clientId: '' }), { code: 'bad_request' });
});

test('parseRedirect: the whole address or its query; refusals, other sign-ins and missing codes', () => {
  assert.deepEqual(plain(oauth2.parseRedirect('http://127.0.0.1:8765/callback?code=a%2Fb&state=s1', 's1')).code, 'a/b');
  assert.equal(oauth2.parseRedirect('  code=x+y&state=s1#frag  ', 's1').code, 'x y');
  assert.equal(oauth2.parseRedirect('https://my.example/cb?state=s2&code=z').state, 's2');
  assert.throws(() => oauth2.parseRedirect('http://127.0.0.1/cb?error=access_denied&state=s1', 's1'), { code: 'denied', error: 'access_denied' });
  assert.throws(() => oauth2.parseRedirect('http://127.0.0.1/cb?code=x&state=other', 's1'), { code: 'bad_state' });
  assert.throws(() => oauth2.parseRedirect('http://127.0.0.1/cb?code=x', 's1'), { code: 'bad_state' });
  assert.throws(() => oauth2.parseRedirect('http://127.0.0.1/cb?state=s1', 's1'), { code: 'bad_request' });
  assert.throws(() => oauth2.parseRedirect('', 's1'), { code: 'bad_request' });
  assert.ok(oauth2.isLoopbackRedirect('http://127.0.0.1:8765/callback'));
  assert.ok(oauth2.isLoopbackRedirect('http://localhost:1024'));
  assert.ok(!oauth2.isLoopbackRedirect('http://127.0.0.1:80/cb'));
  assert.ok(!oauth2.isLoopbackRedirect('https://127.0.0.1:8765/cb'));
  assert.ok(!oauth2.isLoopbackRedirect('https://my.example/cb'));
});

/** A token endpoint: codes in `codes` and refresh tokens in `refreshTokens` are good. */
async function tokenServer(t, { codes = { good: 'v' }, refreshTokens = ['r1'], rotate = true } = {}) {
  let issued = 0;
  const server = await cloudServer(t, (request) => {
    if (request.path !== '/oauth2/token') return { status: 404, json: { error: 'not_found' } };
    const form = request.form ?? {};
    if (form.grant_type === 'authorization_code') {
      if (!(form.code in codes) || (codes[form.code] && form.code_verifier !== codes[form.code])) return { status: 400, json: { error: 'invalid_grant' } };
    } else if (form.grant_type === 'refresh_token') {
      if (!refreshTokens.includes(form.refresh_token)) return { status: 400, json: { error: 'invalid_grant', error_description: 'refresh token revoked' } };
    } else {
      return { status: 400, json: { error: 'unsupported_grant_type' } };
    }
    issued += 1;
    const answer = { access_token: `a${issued}`, token_type: 'bearer', expires_in: 3600, scope: ['read'] };
    if (form.grant_type === 'authorization_code' || rotate) {
      answer.refresh_token = `r${issued + 1}`;
      refreshTokens.push(answer.refresh_token);
    }
    return { json: answer };
  });
  const http = cloud.client(cloudLink({ servers: { 'auth.example.com': server.port } }));
  t.after(() => http.close());
  return { ...server, http };
}

test('exchange: the code with its verifier; client secret in the form or as HTTP Basic', async (t) => {
  const { http, requests } = await tokenServer(t);
  const token = await oauth2.exchange(http, {
    tokenUrl: TOKEN_URL,
    clientId: 'id',
    clientSecret: 'secret',
    code: 'good',
    verifier: 'v',
    redirect: 'http://127.0.0.1:8765/cb',
    now: () => NOW,
  });
  assert.deepEqual(plain(token), { access_token: 'a1', token_type: 'bearer', scope: ['read'], refresh_token: 'r2', expires_at: NOW + 3600_000 });
  assert.deepEqual(requests[0].form, {
    grant_type: 'authorization_code',
    code: 'good',
    redirect_uri: 'http://127.0.0.1:8765/cb',
    code_verifier: 'v',
    client_id: 'id',
    client_secret: 'secret',
  });
  assert.equal(requests[0].headers.authorization, undefined);

  await oauth2.exchange(http, { tokenUrl: TOKEN_URL, clientId: 'my id', clientSecret: 'p:w', auth: 'basic', code: 'good', verifier: 'v' });
  assert.equal(requests[1].headers.authorization, `Basic ${Buffer.from('my%20id:p%3Aw').toString('base64')}`);
  assert.equal(requests[1].form.client_secret, undefined);
  assert.equal(requests[1].form.client_id, undefined);

  await assert.rejects(oauth2.exchange(http, { tokenUrl: TOKEN_URL, clientId: 'id', code: 'good', verifier: 'wrong' }), { code: 'login_required', error: 'invalid_grant' });
  await assert.rejects(oauth2.exchange(http, { tokenUrl: 'https://auth.example.com/missing', clientId: 'id', code: 'x' }), { code: 'http_404' });
});

test('refresh: a new token; the old refresh token stays when none comes back; a revoked one asks to sign in again', async (t) => {
  const { http } = await tokenServer(t, { rotate: false });
  const token = await oauth2.refresh(http, { tokenUrl: TOKEN_URL, clientId: 'id', token: { access_token: 'old', refresh_token: 'r1' }, now: () => NOW });
  assert.equal(token.access_token, 'a1');
  assert.equal(token.refresh_token, 'r1');
  await assert.rejects(oauth2.refresh(http, { tokenUrl: TOKEN_URL, clientId: 'id', token: { access_token: 'x', refresh_token: 'gone' } }), {
    code: 'login_required',
    message: 'refresh token revoked',
  });
  await assert.rejects(oauth2.refresh(http, { tokenUrl: TOKEN_URL, clientId: 'id', token: { access_token: 'x' } }), { code: 'login_required' });
  assert.throws(() => oauth2.tokenOf({ token_type: 'bearer' }, null, NOW), { code: 'protocol' });
  assert.equal(oauth2.tokenOf({ access_token: 'a' }, null, NOW).expires_at, null);
});

test('Session: refreshes once before expiry, writes the token back, retries a 401 once', async (t) => {
  let now = NOW;
  let accepted = 'start';
  const tokens = await tokenServer(t);
  const { requests } = tokens;
  const api = await cloudServer(t, (request) => {
    if (request.headers.authorization === `Bearer ${accepted}`) return { json: { devices: [] } };
    return { status: 401, json: { message: 'unauthorized' } };
  });
  const both = cloud.client(cloudLink({ servers: { 'auth.example.com': tokens.port, 'api.example.com': api.port } }));
  t.after(() => both.close());
  const saved = [];
  const session = new oauth2.Session(both, {
    tokenUrl: TOKEN_URL,
    clientId: 'id',
    token: { access_token: 'start', refresh_token: 'r1', expires_at: NOW + 3600_000 },
    save: (token) => saved.push(plain(token)),
    now: () => now,
  });
  assert.deepEqual(plain(await session.json({ url: 'https://api.example.com/v1/devices' })), { devices: [] });
  assert.equal(saved.length, 0);

  now = NOW + 3600_000 - 30_000;
  accepted = 'a1';
  const [first, second] = await Promise.all([session.accessToken(), session.accessToken()]);
  assert.equal(first, 'a1');
  assert.equal(second, 'a1');
  assert.equal(requests.filter((request) => request.form?.grant_type === 'refresh_token').length, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].refresh_token, 'r2');

  accepted = 'a2';
  assert.deepEqual(plain(await session.json({ url: 'https://api.example.com/v1/devices', headers: { authorization: 'ignored' } })), { devices: [] });
  assert.equal(saved.length, 2);
  assert.equal(session.token.access_token, 'a2');

  accepted = 'nobody';
  await assert.rejects(session.json({ url: 'https://api.example.com/v1/devices' }), { code: 'http_401' });

  let online = false;
  const tries = [];
  const reported = [];
  const failing = new oauth2.Session(both, {
    tokenUrl: TOKEN_URL,
    clientId: 'id',
    token: { access_token: 'x', refresh_token: session.token.refresh_token, expires_at: 1 },
    save: (token, previous) => {
      tries.push([token.refresh_token, previous.refresh_token]);
      return online ? null : Promise.reject(new Error('offline'));
    },
    onSaveError: (error) => reported.push(error.message),
    now: () => now,
  });
  assert.match(await failing.accessToken(), /^a\d+$/);
  assert.equal(failing.saveError.message, 'offline');
  assert.equal(tries.length, 3, 'saving is tried three times');
  assert.equal(tries[0][1], session.token.refresh_token, 'save gets the token the refresh started from');
  assert.deepEqual(reported, ['offline']);
  online = true;
  await failing.accessToken();
  await failing.saving;
  assert.equal(tries.length, 4, 'the next use tries once more');
  assert.equal(failing.saveError, null);
  assert.equal(failing.unsaved, null);
  await assert.rejects(new oauth2.Session(both, { tokenUrl: TOKEN_URL, clientId: 'id' }).accessToken(), { code: 'login_required' });
});

/** link.authorize that comes back with `answer(state)` (an address, or null), recording what it was asked. */
function authorizer(answer, { listening = true } = {}) {
  const asked = [];
  let cancelled = 0;
  const authorize = (options) => {
    asked.push(options);
    const state = new URL(options.url).searchParams.get('state');
    return { id: 'x', listening, wait: async () => answer(state), cancel: async () => void (cancelled += 1) };
  };
  return { asked, authorize, cancelled: () => cancelled };
}

test('login: opens the sign-in page with PKCE and state, finishes when the browser comes back', async (t) => {
  const codes = {};
  const server = await cloudServer(t, (request) => {
    const verifier = codes[request.form.code];
    if (!verifier || oauth2.challengeOf(request.form.code_verifier) !== verifier) return { status: 400, json: { error: 'invalid_grant' } };
    return { json: { access_token: 'signed-in', refresh_token: 'r', expires_in: 60 } };
  });
  const browser = authorizer((state) => `http://127.0.0.1:8765/cb?code=c1&state=${state}`);
  const link = cloudLink({ servers: { 'auth.example.com': server.port }, authorize: (options) => {
    codes.c1 = new URL(options.url).searchParams.get('code_challenge');
    return browser.authorize(options);
  } });
  const http = cloud.client(link);
  t.after(() => http.close());
  const pending = await oauth2.login(link, http, {
    authorizeUrl: 'https://auth.example.com/authorize',
    tokenUrl: TOKEN_URL,
    clientId: 'id',
    clientSecret: 'secret',
    redirect: 'http://127.0.0.1:8765/cb',
    scope: 'read',
    timeout: 60000,
  });
  assert.equal(pending.listening, true);
  assert.equal(browser.asked[0].redirect, 'http://127.0.0.1:8765/cb');
  assert.equal(browser.asked[0].timeout, 60000);
  assert.equal(new URL(pending.url).searchParams.get('code_challenge_method'), 'S256');
  const token = await pending.wait();
  assert.equal(token.access_token, 'signed-in');
  assert.equal(browser.cancelled(), 1);
  assert.equal(server.requests[0].form.redirect_uri, 'http://127.0.0.1:8765/cb');
  assert.equal(await pending.paste('code=other'), token);
});

test('login: a vendor redirect the app cannot listen on; the pasted address finishes, a wrong one can be retried', async (t) => {
  const server = await cloudServer(t, (request) => (request.form.code === 'c2' ? { json: { access_token: 'pasted' } } : { status: 400, json: { error: 'invalid_grant' } }));
  const browser = authorizer(() => null, { listening: false });
  const link = cloudLink({ servers: { 'auth.example.com': server.port }, authorize: browser.authorize });
  const http = cloud.client(link);
  t.after(() => http.close());
  const pending = await oauth2.login(link, http, {
    authorizeUrl: 'https://auth.example.com/authorize',
    tokenUrl: TOKEN_URL,
    clientId: 'id',
    redirect: 'https://my.example.com/callback',
  });
  assert.equal(browser.asked[0].redirect, undefined);
  assert.equal(pending.listening, false);
  assert.equal(await pending.wait(), null);
  const state = new URL(pending.url).searchParams.get('state');
  await assert.rejects(pending.paste(`https://my.example.com/callback?code=c2&state=nope`), { code: 'bad_state' });
  await assert.rejects(pending.paste('just some text'), { code: 'bad_request' });
  const token = await pending.paste(`https://my.example.com/callback?code=c2&state=${state}`);
  assert.equal(token.access_token, 'pasted');
  assert.equal(server.requests.length, 1);
});

test('login: an app without link-authorize, and a missing redirect, are refused', async () => {
  const http = cloud.client(cloudLink());
  await assert.rejects(oauth2.login(cloudLink(), http, { redirect: 'http://127.0.0.1:8765/cb' }), { code: 'unsupported' });
  await assert.rejects(oauth2.login(cloudLink({ authorize: () => ({}) }), http, {}), { code: 'bad_request' });
});
