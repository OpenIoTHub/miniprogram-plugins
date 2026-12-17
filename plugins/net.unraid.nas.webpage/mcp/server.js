'use strict';

const parse = require('../utils/parse.js');

const sessions = Object.create(null);

async function ensureSession(endpoint, args) {
  const key = endpoint.id || (endpoint.host + ':' + endpoint.port);
  if (args.username && args.password) {
    const loginRes = await oih.http({
      method: 'POST',
      path: '/login',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      rawBody: 'username=' + encodeURIComponent(String(args.username)) + '&password=' + encodeURIComponent(String(args.password)),
      checkStatus: false,
      timeoutMs: 10000,
    });
    if (loginRes.status >= 400) throw new Error('Unraid login failed (HTTP ' + loginRes.status + ').');
    const cookie = parse.cookieHeader(loginRes.headers || {});
    if (!cookie) throw new Error('Unraid login did not return a session cookie.');
    const mainRes = await oih.http({
      method: 'GET',
      path: '/Main',
      headers: { Cookie: cookie },
      timeoutMs: 10000,
    });
    const csrf = parse.csrfToken(mainRes.body || '');
    if (!csrf) throw new Error('Could not read Unraid CSRF token.');
    sessions[key] = { cookie: cookie, csrf: csrf };
    return sessions[key];
  }
  if (sessions[key]) return sessions[key];
  throw new Error('Unraid requires username and password.');
}

async function listContainers(auth) {
  const res = await oih.http({
    method: 'GET',
    path: '/plugins/dynamix.docker.manager/include/DockerContainers.php',
    headers: { Cookie: auth.cookie },
    timeoutMs: 10000,
  });
  return parse.parseContainers(res.body || '');
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  const auth = await ensureSession(endpoint, args || {});

  if (name === 'list_containers') {
    const containers = await listContainers(auth);
    return { containers: containers };
  }
  if (name === 'control_container') {
    const target = String(args.container || '').trim();
    const action = String(args.action || '').trim();
    if (!target) throw new Error('container is required.');
    const containers = await listContainers(auth);
    const matched = containers.find((c) => c.id === target || c.name.toLowerCase() === target.toLowerCase());
    if (!matched) throw new Error('Docker container "' + target + '" not found.');
    const fields = {
      action: action,
      container: matched.id,
      csrfToken: auth.csrf,
    };
    const rawBody = Object.keys(fields)
      .map((k) => k + '=' + encodeURIComponent(fields[k]))
      .join('&');
    await oih.http({
      method: 'POST',
      path: '/plugins/dynamix.docker.manager/include/Events.php',
      headers: {
        Cookie: auth.cookie,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      rawBody: rawBody,
      timeoutMs: 15000,
    });
    return { container: matched.name, id: matched.id, action: action };
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
