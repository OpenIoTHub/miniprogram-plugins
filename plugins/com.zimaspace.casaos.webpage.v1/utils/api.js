'use strict';

// CasaOS and ZimaOS share login, apps, the store and system calls.
// Files and the version page differ. Authorization is the raw token, no Bearer.

const variant = require('./variant.js');

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function tokenOf(body) {
  const data = object(object(body).data);
  const token = object(data.token).access_token;
  return typeof token === 'string' ? token : '';
}

function loginOk(body) {
  return object(body).success === 200 && tokenOf(body) !== '';
}

function utilizationOf(body) {
  const data = object(object(body).data);
  const cpu = object(data.cpu);
  const mem = object(data.mem);
  const disk = object(data.sys_disk);
  const size = num(disk.size);
  const avail = num(disk.avail);
  return {
    cpu: Math.round(num(cpu.percent)),
    mem: Math.round(num(mem.usedPercent)),
    disk: size <= 0 ? 0 : Math.round(((size - avail) / size) * 100),
    healthy: disk.health !== false,
  };
}

function appsOf(body) {
  const list = object(body).data;
  const apps = [];
  if (!Array.isArray(list)) return apps;
  for (let i = 0; i < list.length; i += 1) {
    const item = object(list[i]);
    const port = Number(item.port);
    apps.push({
      name: String(item.name || ''),
      status: String(item.status || ''),
      running: item.status === 'running',
      port: Number.isFinite(port) && port > 0 ? port : 0,
    });
  }
  apps.sort((a, b) => a.name.localeCompare(b.name));
  return apps;
}

function storeOf(body) {
  const data = object(object(body).data);
  const installed = {};
  const names = Array.isArray(data.installed) ? data.installed : [];
  for (let i = 0; i < names.length; i += 1) installed[String(names[i])] = true;
  const list = data.list;
  const out = [];
  function add(name, info) {
    const item = object(info);
    out.push({
      name: name,
      category: String(item.category || ''),
      installed: Boolean(installed[name]),
    });
  }
  if (Array.isArray(list)) {
    for (let i = 0; i < list.length; i += 1) {
      const main = object(list[i]).main;
      if (main) add(String(main), list[i]);
    }
  } else if (list && typeof list === 'object') {
    const keys = Object.keys(list);
    for (let i = 0; i < keys.length; i += 1) add(keys[i], list[keys[i]]);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

function filesOf(body, which) {
  const content = which === 'zimaos' ? object(body).content : object(object(body).data).content;
  const files = [];
  if (!Array.isArray(content)) return files;
  for (let i = 0; i < content.length; i += 1) {
    const item = object(content[i]);
    files.push({
      path: String(item.path || ''),
      name: String(item.name || ''),
      isDir: item.is_dir === true,
    });
  }
  files.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
  return files;
}

function versionOf(body, which) {
  if (which === 'zimaos') {
    const data = object(body);
    return [
      ['deviceModel', String(data.deviceModel || '-')],
      ['deviceName', String(data.deviceName || '-')],
      ['hash', String(data.hash || '-')],
      ['osVersion', String(data.osVersion || '-')],
    ];
  }
  const data = object(object(body).data);
  return [
    ['currentVersion', String(data.currentVersion || '-')],
    ['needUpdate', String(data.needUpdate || '-')],
    ['changeLog', String(object(data.version).changeLog || '-')],
  ];
}

function shortcuts(which) {
  if (which === 'zimaos') {
    return [
      ['zima_hd', '/media/ZimaOS-HD'],
      ['documents', '/media/ZimaOS-HD/Documents'],
      ['downloads', '/media/ZimaOS-HD/Downloads'],
      ['gallery', '/media/ZimaOS-HD/Gallery'],
      ['media', '/media/ZimaOS-HD/Media'],
      ['backup', '/media/ZimaOS-HD/Backup'],
    ];
  }
  return [
    ['root', '/'],
    ['data', '/DATA'],
    ['documents', '/DATA/Documents'],
    ['downloads', '/DATA/Downloads'],
    ['gallery', '/DATA/Gallery'],
    ['media', '/DATA/Media'],
  ];
}

function homePath(which) {
  return which === 'zimaos' ? '/media/ZimaOS-HD/Documents' : '/DATA';
}

function imagePath(filePath, token, which) {
  const query = 'path=' + encodeURIComponent(filePath) + '&token=' + encodeURIComponent(token || '');
  return which === 'zimaos' ? '/v2_1/files/thumbnail?' + query : '/v1/image?' + query;
}

function videoPath(filePath, token, which) {
  const tokenQuery = 'token=' + encodeURIComponent(token || '');
  if (which === 'zimaos') {
    return '/v3/file?files=' + encodeURIComponent(filePath) + '&action=preview&' + tokenQuery;
  }
  return '/v3/file?path=' + encodeURIComponent(filePath) + '&' + tokenQuery;
}

const images = { jpg: 1, jpeg: 1, png: 1, gif: 1, webp: 1, ico: 1 };
const videos = { mp4: 1, avi: 1, flv: 1, rmvb: 1, mkv: 1, mov: 1 };

function kindOf(name) {
  const dot = String(name).lastIndexOf('.');
  const ext = dot < 0 ? '' : String(name).slice(dot + 1).toLowerCase();
  if (images[ext]) return 'image';
  if (videos[ext]) return 'video';
  return 'file';
}

module.exports = {
  variant: variant,
  tokenOf: tokenOf,
  loginOk: loginOk,
  utilizationOf: utilizationOf,
  appsOf: appsOf,
  storeOf: storeOf,
  filesOf: filesOf,
  versionOf: versionOf,
  shortcuts: shortcuts,
  homePath: homePath,
  imagePath: imagePath,
  videoPath: videoPath,
  kindOf: kindOf,
};
