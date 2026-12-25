'use strict';

const NOT_NAS = 'the device did not answer like an ESP32 Mini NAS';

function parseJson(body) {
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(NOT_NAS);
    }
    return parsed;
  } catch (_) {
    throw new Error(NOT_NAS);
  }
}

function normPath(path) {
  const s = String(path || '/').trim();
  if (!s) return '/';
  return s.startsWith('/') ? s : '/' + s;
}

async function call(name, args, endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    throw new Error('Missing device endpoint.');
  }

  if (name === 'get_info') {
    const res = await oih.http({ method: 'GET', path: '/api/info', timeoutMs: 8000, checkStatus: true });
    const info = parseJson(res.body);
    if (typeof info.mounted !== 'boolean') throw new Error(NOT_NAS);
    return {
      name: info.name || '',
      backend: info.backend || '',
      mounted: info.mounted,
      waiting_usb: Boolean(info.waiting_usb),
      read_only: Boolean(info.read_only),
      label: info.label || '',
      total_bytes: info.total_bytes || 0,
      used_bytes: info.used_bytes || 0,
      free_bytes: info.free_bytes || 0,
      error: info.error || '',
    };
  }

  if (name === 'list_files') {
    const dir = normPath(args && args.path);
    const res = await oih.http({
      method: 'GET',
      path: '/api/list',
      query: { path: dir },
      timeoutMs: 10000,
      checkStatus: true,
    });
    const data = parseJson(res.body);
    if (!Array.isArray(data.entries)) throw new Error(NOT_NAS);
    return { path: data.path || dir, entries: data.entries };
  }

  if (name === 'read_text_file') {
    const target = normPath(args && args.path);
    if (target === '/') throw new Error('A file path is required.');
    const res = await oih.http({
      method: 'GET',
      path: '/api/file',
      query: { path: target },
      timeoutMs: 15000,
      checkStatus: true,
    });
    return { path: target, content: String(res.body || '') };
  }

  if (name === 'write_text_file') {
    const target = normPath(args && args.path);
    if (target === '/') throw new Error('A file path is required.');
    const content = String((args && args.content) || '');
    const res = await oih.http({
      method: 'POST',
      path: '/api/upload',
      query: { path: target },
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      rawBody: content,
      timeoutMs: 15000,
      checkStatus: true,
    });
    return parseJson(res.body);
  }

  if (name === 'create_folder') {
    const target = normPath(args && args.path);
    if (target === '/') throw new Error('A folder path is required.');
    const res = await oih.http({
      method: 'POST',
      path: '/api/mkdir',
      body: { path: target },
      timeoutMs: 10000,
      checkStatus: true,
    });
    return parseJson(res.body);
  }

  if (name === 'delete_path') {
    const target = normPath(args && args.path);
    if (target === '/') throw new Error('Cannot delete the root directory.');
    const res = await oih.http({
      method: 'POST',
      path: '/api/delete',
      body: { path: target },
      timeoutMs: 15000,
      checkStatus: true,
    });
    return parseJson(res.body);
  }

  throw new Error(`Unknown tool "${name}".`);
}

module.exports = { call };
