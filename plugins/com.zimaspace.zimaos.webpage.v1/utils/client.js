'use strict';

const oih = require('./oih.js');
const api = require('./api.js');

function token() {
  const app = getApp();
  return (app.globalData && app.globalData.token) || '';
}

function setToken(value) {
  getApp().globalData.token = value;
}

function header(extra) {
  return Object.assign({ Authorization: token() }, extra || {});
}

function request(path, init) {
  return oih.device.request(path, init).then((result) => {
    let data = result.data;
    if (typeof data === 'string' && (init && init.dataType) !== 'text') {
      try { data = JSON.parse(data); } catch (error) { /* plain text */ }
    }
    if (result.statusCode < 200 || result.statusCode >= 300) {
      const message = data && data.message ? data.message : 'HTTP ' + result.statusCode;
      throw new Error(message);
    }
    return data;
  });
}

function login(username, password) {
  return request('/v1/users/login', {
    method: 'POST',
    header: { 'content-type': 'application/json' },
    data: { username: username, password: password },
  }).then((body) => {
    if (!api.loginOk(body)) throw new Error((body && body.message) || 'login failed');
    setToken(api.tokenOf(body));
  });
}

function apps() {
  return request('/v2/app_management/web/appgrid', { header: header() }).then((body) => api.appsOf(body));
}

function setAppStatus(name, status) {
  return request('/v2/app_management/compose/' + encodeURIComponent(name) + '/status', {
    method: 'PUT',
    header: header({ 'content-type': 'application/json' }),
    data: JSON.stringify(status),
  });
}

function upgradeApp(name) {
  return request('/v2/app_management/compose/' + encodeURIComponent(name), {
    method: 'PATCH',
    header: header(),
  });
}

function removeApp(name) {
  return request(
    '/v2/app_management/compose/' + encodeURIComponent(name) + '?deleteConfigFolder=false',
    { method: 'DELETE', header: header() },
  );
}

function store() {
  return request('/v2/app_management/apps', { header: header() }).then((body) => api.storeOf(body));
}

function installStore(name) {
  return oih.device
    .request('/v2/app_management/apps/' + encodeURIComponent(name) + '/compose', {
      header: header({ Accept: 'application/yaml' }),
      dataType: 'text',
    })
    .then((result) => {
      const yaml = typeof result.data === 'string' ? result.data : '';
      return request(
        '/v2/app_management/compose?dry_run=false&check_port_conflict=true',
        {
          method: 'POST',
          header: header({ 'content-type': 'application/yaml' }),
          data: yaml,
          dataType: 'text',
        },
      );
    });
}

function files(path) {
  const which = api.variant;
  const route = which === 'zimaos' ? '/v2_1/files/file' : '/v1/folder';
  return request(route + '?path=' + encodeURIComponent(path), { header: header() }).then((body) =>
    api.filesOf(body, which),
  );
}

function deleteFiles(paths) {
  const which = api.variant;
  const route = which === 'zimaos' ? '/v2_1/files/file/trash' : '/v1/batch';
  return request(route, {
    method: 'DELETE',
    header: header({ 'content-type': 'application/json' }),
    data: paths,
  });
}

function utilization() {
  return request('/v1/sys/utilization', { header: header() }).then((body) => api.utilizationOf(body));
}

function version() {
  const which = api.variant;
  const route = which === 'zimaos' ? '/v2/zimaos/device/info' : '/v1/sys/version';
  return request(route, { header: header() }).then((body) => api.versionOf(body, which));
}

function usb(on) {
  return request('/v1/usb/usb-auto-mount', {
    method: 'PUT',
    header: header({ 'content-type': 'application/json' }),
    data: { state: on ? 'on' : 'off' },
  });
}

function power(kind) {
  return request(kind === 'off' ? '/v1/sys/state/off' : '/v1/sys/state/restart', {
    method: 'PUT',
    header: header(),
  });
}

function openPort(port) {
  return oih.device.reach(port).then((address) => {
    const host = address.host.indexOf(':') >= 0 ? '[' + address.host + ']' : address.host;
    return oih.ui.openExternal('http://' + host + ':' + address.port + '/');
  });
}

module.exports = {
  login: login,
  apps: apps,
  setAppStatus: setAppStatus,
  upgradeApp: upgradeApp,
  removeApp: removeApp,
  store: store,
  installStore: installStore,
  files: files,
  deleteFiles: deleteFiles,
  utilization: utilization,
  version: version,
  usb: usb,
  power: power,
  openPort: openPort,
  token: token,
};
