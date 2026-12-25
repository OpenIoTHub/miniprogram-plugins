'use strict';

// aria2 JSON-RPC (POST /jsonrpc). Numbers arrive as strings. A secret, when
// the user typed one, is the first parameter of every aria2.* method:
// "token:<secret>". system.multicall itself takes only [methods]; each inner
// call carries its own "token:<secret>".

const SCHEMES = { http: true, https: true, ftp: true, sftp: true, magnet: true };

const KEYS = [
  'gid',
  'status',
  'totalLength',
  'completedLength',
  'downloadSpeed',
  'uploadSpeed',
  'errorMessage',
  'files',
  'bittorrent',
];

const NOT_ARIA2 = 'the service did not answer like aria2';

function withSecret(secret, params) {
  const token = String(secret || '').trim();
  const rest = params.slice();
  return token ? ['token:' + token].concat(rest) : rest;
}

function requestBody(method, params) {
  return { jsonrpc: '2.0', id: 'oih', method: method, params: params };
}

/** True for the URL schemes aria2.addUri accepts here. */
function isDownloadUrl(url) {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(String(url || '').trim());
  return Boolean(match && SCHEMES[match[1].toLowerCase()]);
}

function asInt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

/** BitTorrent name, else the first file's name, else its URI, else the gid. */
function taskName(task) {
  const info = task && task.bittorrent && task.bittorrent.info;
  if (info && typeof info.name === 'string' && info.name) return info.name;
  const file = task && Array.isArray(task.files) ? task.files[0] : null;
  if (file) {
    if (typeof file.path === 'string' && file.path) {
      const slash = Math.max(file.path.lastIndexOf('/'), file.path.lastIndexOf('\\'));
      const name = file.path.slice(slash + 1);
      if (name) return name;
    }
    const uri = file.uris && file.uris[0] && file.uris[0].uri;
    if (typeof uri === 'string' && uri) return uri;
  }
  return task && task.gid ? String(task.gid) : '';
}

function formatBytes(value) {
  const n = typeof value === 'number' ? value : asInt(value);
  if (n === null || n < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = n;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || size >= 10 ? Math.round(size) : Math.round(size * 10) / 10;
  return shown + ' ' + units[unit];
}

function formatSpeed(value) {
  const text = formatBytes(value);
  return text ? text + '/s' : '';
}

function resultOf(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    throw new Error(NOT_ARIA2);
  }
  if (reply.error) {
    const message = reply.error && reply.error.message;
    throw new Error(typeof message === 'string' && message ? message : NOT_ARIA2);
  }
  if (!Object.prototype.hasOwnProperty.call(reply, 'result')) throw new Error(NOT_ARIA2);
  return reply.result;
}

/** One system.multicall entry: a one-element array, or { message } on failure. */
function groupValue(group) {
  if (group && typeof group === 'object' && !Array.isArray(group)) {
    if (typeof group.message === 'string' && group.message) throw new Error(group.message);
    throw new Error(NOT_ARIA2);
  }
  if (!Array.isArray(group) || group.length !== 1) throw new Error(NOT_ARIA2);
  return group[0];
}

function tasksOf(value) {
  if (!Array.isArray(value)) throw new Error(NOT_ARIA2);
  return value.filter((task) => task && typeof task === 'object');
}

function present(task) {
  const status = typeof task.status === 'string' ? task.status : '';
  const total = asInt(task.totalLength);
  const done = asInt(task.completedLength);
  const speed = asInt(task.downloadSpeed);
  const progress = total > 0 && done !== null ? Math.max(0, Math.min(100, Math.round((done * 100) / total))) : null;
  const error = typeof task.errorMessage === 'string' ? task.errorMessage : '';
  return {
    gid: typeof task.gid === 'string' ? task.gid : '',
    name: taskName(task),
    status: status,
    progress: progress === null ? 0 : progress,
    showProgress: progress !== null,
    progressText: progress === null ? '' : progress + '%',
    speedText: status === 'active' && speed !== null ? formatSpeed(speed) : '',
    error: error,
    active: status === 'active',
    waiting: status === 'waiting',
    paused: status === 'paused',
    stopped: status === 'complete' || status === 'error' || status === 'removed',
  };
}

/** The four calls that paint the page, in one system.multicall. */
function snapshotCalls(secret) {
  return [
    { methodName: 'aria2.getGlobalStat', params: withSecret(secret, []) },
    { methodName: 'aria2.tellActive', params: withSecret(secret, [KEYS]) },
    { methodName: 'aria2.tellWaiting', params: withSecret(secret, [0, 50, KEYS]) },
    { methodName: 'aria2.tellStopped', params: withSecret(secret, [0, 20, KEYS]) },
  ];
}

/** Turn the multicall result into speeds and the three task lists. */
function snapshotOf(groups) {
  if (!Array.isArray(groups) || groups.length !== 4) throw new Error(NOT_ARIA2);
  const stat = groupValue(groups[0]);
  return {
    down: formatSpeed(stat && stat.downloadSpeed),
    up: formatSpeed(stat && stat.uploadSpeed),
    active: tasksOf(groupValue(groups[1])).map(present),
    waiting: tasksOf(groupValue(groups[2])).map(present),
    stopped: tasksOf(groupValue(groups[3])).map(present),
  };
}

module.exports = {
  KEYS: KEYS,
  NOT_ARIA2: NOT_ARIA2,
  withSecret: withSecret,
  requestBody: requestBody,
  isDownloadUrl: isDownloadUrl,
  taskName: taskName,
  formatSpeed: formatSpeed,
  resultOf: resultOf,
  groupValue: groupValue,
  present: present,
  snapshotCalls: snapshotCalls,
  snapshotOf: snapshotOf,
};
