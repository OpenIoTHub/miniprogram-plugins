'use strict';

const SCHEMES = { http: true, https: true, ftp: true, sftp: true, magnet: true };
const KEYS = [
  'gid',
  'status',
  'totalLength',
  'completedLength',
  'downloadSpeed',
  'errorMessage',
  'files',
  'bittorrent',
];
const NOT_ARIA2 = 'the service did not answer like aria2';
const BAD_URL = 'url must be an http, https, ftp or sftp URL, or a magnet link.';

function bad() {
  throw new Error(NOT_ARIA2);
}

function asInt(value) {
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) bad();
  return Number(value);
}

function taskName(task) {
  const info = task.bittorrent && task.bittorrent.info;
  if (info && typeof info.name === 'string' && info.name) return info.name;
  const file = Array.isArray(task.files) ? task.files[0] : null;
  if (file && typeof file === 'object') {
    if (typeof file.path === 'string' && file.path) {
      return file.path.slice(file.path.lastIndexOf('/') + 1);
    }
    const uri = file.uris && file.uris[0] && file.uris[0].uri;
    if (typeof uri === 'string') return uri;
  }
  return String(task.gid);
}

function describeTask(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) bad();
  const gid = task.gid;
  const status = task.status;
  if (typeof gid !== 'string' || typeof status !== 'string') bad();
  const total = asInt(task.totalLength);
  const done = asInt(task.completedLength);
  const error = task.errorMessage;
  const described = { gid: gid, name: taskName(task), status: status };
  if (total > 0) {
    described.size_bytes = total;
    described.progress_percent = Math.round((done * 100) / total);
  }
  if (status === 'active') described.speed_bytes_per_second = asInt(task.downloadSpeed);
  if (typeof error === 'string' && error) described.error = error;
  return described;
}

function isDownloadUrl(url) {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(String(url || '').trim());
  return Boolean(match && SCHEMES[match[1].toLowerCase()]);
}

async function rpc(method, params) {
  const response = await oih.http({
    method: 'POST',
    path: '/jsonrpc',
    body: { jsonrpc: '2.0', id: 'openiothub', method: method, params: params },
    timeoutMs: 10000,
    checkStatus: false,
  });
  let reply;
  try {
    reply = JSON.parse(response.body);
  } catch (error) {
    bad();
  }
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) bad();
  if (reply.error) {
    const message = reply.error && reply.error.message;
    throw new Error(typeof message === 'string' ? `aria2: ${message}` : NOT_ARIA2);
  }
  if (!Object.prototype.hasOwnProperty.call(reply, 'result')) bad();
  return reply.result;
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') throw new Error('Missing device endpoint.');
  if (name === 'add_download') {
    const url = String(args.url || '').trim();
    if (!isDownloadUrl(url)) throw new Error(BAD_URL);
    const gid = await rpc('aria2.addUri', [[url]]);
    if (typeof gid !== 'string') bad();
    return { gid: gid };
  }
  if (name === 'list_downloads') {
    const groups = await rpc('system.multicall', [[
      { methodName: 'aria2.tellActive', params: [KEYS] },
      { methodName: 'aria2.tellWaiting', params: [0, 50, KEYS] },
      { methodName: 'aria2.tellStopped', params: [0, 20, KEYS] },
    ]]);
    if (!Array.isArray(groups) || groups.length !== 3) bad();
    const downloads = [];
    for (const group of groups) {
      if (group && typeof group === 'object' && !Array.isArray(group)) {
        if (typeof group.message === 'string') throw new Error(`aria2: ${group.message}`);
        bad();
      }
      if (!Array.isArray(group) || group.length !== 1 || !Array.isArray(group[0])) bad();
      for (const task of group[0]) downloads.push(describeTask(task));
    }
    return { downloads: downloads };
  }
  if (name === 'set_paused') {
    const gid = args.gid;
    const paused = args.paused === true;
    await rpc(paused ? 'aria2.pause' : 'aria2.unpause', [gid]);
    return { gid: gid, paused: paused };
  }
  throw new Error(`Unknown tool "${name}".`);
}

module.exports = {
  call,
  describeTask,
  taskName,
  isDownloadUrl,
};
