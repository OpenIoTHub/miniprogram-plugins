'use strict';

const api = require('../utils/api.js');

const tokens = Object.create(null);

function parseJson(body) {
  try {
    return JSON.parse(body);
  } catch (_) {
    throw new Error('The ZimaOS server did not return valid JSON.');
  }
}

async function ensureToken(endpoint, args) {
  const key = endpoint.id || (endpoint.host + ':' + endpoint.port);
  if (args.username && args.password) {
    const res = await oih.http({
      method: 'POST',
      path: '/v1/users/login',
      body: { username: String(args.username), password: String(args.password) },
      checkStatus: false,
      timeoutMs: 8000,
    });
    const parsed = parseJson(res.body);
    if (!api.loginOk(parsed)) {
      throw new Error((parsed && parsed.message) || 'ZimaOS login failed.');
    }
    tokens[key] = api.tokenOf(parsed);
    return tokens[key];
  }
  if (tokens[key]) return tokens[key];
  throw new Error('ZimaOS requires username and password.');
}

async function reqJson(method, path, token, body, query) {
  const opts = {
    method: method,
    path: path,
    headers: { Authorization: token },
    timeoutMs: 10000,
    checkStatus: false,
  };
  if (query !== undefined) opts.query = query;
  if (body !== undefined) {
    if (typeof body === 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.rawBody = body;
    } else {
      opts.body = body;
    }
  }
  const res = await oih.http(opts);
  const parsed = res.body ? parseJson(res.body) : {};
  if (res.status < 200 || res.status >= 300) {
    throw new Error((parsed && parsed.message) || 'HTTP ' + res.status);
  }
  return parsed;
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  const token = await ensureToken(endpoint, args || {});

  if (name === 'get_utilization') {
    const body = await reqJson('GET', '/v1/sys/utilization', token);
    return api.utilizationOf(body);
  }
  if (name === 'get_device_info') {
    const body = await reqJson('GET', '/v2/zimaos/device/info', token);
    const pairs = api.versionOf(body, 'zimaos');
    const out = {};
    for (let i = 0; i < pairs.length; i++) out[pairs[i][0]] = pairs[i][1];
    return out;
  }
  if (name === 'list_apps') {
    const body = await reqJson('GET', '/v2/app_management/web/appgrid', token);
    return { apps: api.appsOf(body) };
  }
  if (name === 'set_app_status') {
    const appName = String(args.app_name || '').trim();
    const status = String(args.status || '').trim();
    if (!appName) throw new Error('app_name is required.');
    await reqJson('PUT', '/v2/app_management/compose/' + encodeURIComponent(appName) + '/status', token, JSON.stringify(status));
    return { app_name: appName, status: status };
  }
  if (name === 'list_files') {
    const dir = String(args.path || api.homePath('zimaos'));
    const body = await reqJson('GET', '/v2_1/files/file', token, undefined, { path: dir });
    return { path: dir, entries: api.filesOf(body, 'zimaos') };
  }
  if (name === 'set_usb_automount') {
    const enabled = args.enabled === true;
    await reqJson('PUT', '/v1/usb/usb-auto-mount', token, { state: enabled ? 'on' : 'off' });
    return { enabled: enabled };
  }
  if (name === 'system_power') {
    const action = args.action === 'off' ? 'off' : 'restart';
    await reqJson('PUT', action === 'off' ? '/v1/sys/state/off' : '/v1/sys/state/restart', token);
    return { action: action };
  }
  throw new Error('Unknown tool "' + name + '".');
}

module.exports = { call };
