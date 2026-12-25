// Helpers and MCP tools of the Mini NAS mini program.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(path, extraGlobals = {}) {
  const url = new URL(path, import.meta.url);
  const req = (spec) => load(new URL(spec, url).href, extraGlobals);
  const module = { exports: {} };
  const keys = Object.keys(extraGlobals);
  const values = keys.map((k) => extraGlobals[k]);
  const fn = vm.runInThisContext(
    `(function (module, exports, require${keys.length ? ', ' + keys.join(', ') : ''}) {${readFileSync(url, 'utf8')}\n})`,
    { filename: url.pathname },
  );
  fn(module, module.exports, req, ...values);
  return module.exports;
}

const nas = load('../plugins/cloud.iothub.services.mini-nas/utils/nas.js');

test('path helpers handle root, join, parent, breadcrumbs and validation', () => {
  assert.equal(nas.joinPath('/', 'photos'), '/photos');
  assert.equal(nas.joinPath('/photos/', 'a.jpg'), '/photos/a.jpg');
  assert.equal(nas.parentPath('/photos/2026'), '/photos');
  assert.equal(nas.parentPath('/photos'), '/');
  assert.equal(nas.parentPath('/'), '/');

  assert.deepEqual(nas.breadcrumbs('/photos/2026'), [
    { label: '/', path: '/' },
    { label: 'photos', path: '/photos' },
    { label: '2026', path: '/photos/2026' },
  ]);

  assert.equal(nas.isValidSegment('notes.txt'), true);
  assert.equal(nas.isValidSegment('..'), false);
  assert.equal(nas.isValidSegment('a/b'), false);
  assert.equal(nas.isValidSegment('a\\b'), false);
});

test('fileKind, formatting and imageDataUrl work as expected', () => {
  assert.equal(nas.fileKind({ dir: true, name: 'docs' }), 'dir');
  assert.equal(nas.fileKind({ dir: false, name: 'pic.JPG' }), 'image');
  assert.equal(nas.fileKind({ dir: false, name: 'readme.md' }), 'text');
  assert.equal(nas.fileKind({ dir: false, name: 'song.mp3' }), 'audio');
  assert.equal(nas.fileKind({ dir: false, name: 'clip.mp4' }), 'video');
  assert.equal(nas.fileKind({ dir: false, name: 'backup.zip' }), 'archive');
  assert.equal(nas.fileKind({ dir: false, name: 'firmware.bin' }), 'file');

  assert.equal(nas.formatBytes(1536), '1.5 KB');
  assert.equal(nas.formatBytes(2 * 1024 * 1024 * 1024), '2.00 GB');
  assert.equal(nas.usagePercent(25, 100), 25);
  assert.equal(nas.usagePercent(0, 0), 0);

  const url = nas.imageDataUrl(new Uint8Array([1, 2, 3]).buffer, 'photo.png');
  assert.equal(url, 'data:image/png;base64,' + Buffer.from([1, 2, 3]).toString('base64'));
  assert.equal(nas.imageDataUrl(new Uint8Array([1, 2, 3]).buffer, 'data.bin'), '');
});

test('Mini NAS MCP server handles info, listing, read, write, mkdir and delete', async () => {
  const files = { '/hello.txt': 'world' };
  const mockOih = {
    http: async (req) => {
      if (req.path === '/api/info') {
        return {
          status: 200,
          body: JSON.stringify({
            name: 'ESP32 Mini NAS',
            backend: 'sd_spi',
            mounted: true,
            waiting_usb: false,
            read_only: false,
            label: 'TFCARD',
            total_bytes: 1000000,
            used_bytes: 250000,
            free_bytes: 750000,
          }),
        };
      }
      if (req.path === '/api/list') {
        return {
          status: 200,
          body: JSON.stringify({
            path: req.query.path,
            entries: [{ name: 'hello.txt', path: '/hello.txt', dir: false, size: 5, mtime: 0 }],
          }),
        };
      }
      if (req.path === '/api/file') {
        return { status: 200, body: files[req.query.path] || '' };
      }
      if (req.path === '/api/upload') {
        assert.equal(req.body, undefined, 'upload must send rawBody so host does not JSON-encode text');
        assert.equal(typeof req.rawBody, 'string');
        files[req.query.path] = req.rawBody;
        return { status: 200, body: JSON.stringify({ ok: true, path: req.query.path, size: req.rawBody.length }) };
      }
      if (req.path === '/api/mkdir') {
        return { status: 200, body: JSON.stringify({ ok: true, path: req.body.path }) };
      }
      if (req.path === '/api/delete') {
        delete files[req.body.path];
        return { status: 200, body: JSON.stringify({ ok: true, path: req.body.path }) };
      }
      return { status: 404, body: '{}' };
    },
  };

  const mcp = load('../plugins/cloud.iothub.services.mini-nas/mcp/server.js', { oih: mockOih });
  const ep = { id: 'nas1', host: '127.0.0.1', port: 8082 };

  const info = await mcp.call('get_info', {}, ep);
  assert.equal(info.mounted, true);
  assert.equal(info.label, 'TFCARD');

  const ls = await mcp.call('list_files', { path: '/' }, ep);
  assert.equal(ls.entries.length, 1);

  const rd = await mcp.call('read_text_file', { path: '/hello.txt' }, ep);
  assert.equal(rd.content, 'world');

  const wr = await mcp.call('write_text_file', { path: '/note.txt', content: 'abc' }, ep);
  assert.equal(wr.ok, true);
  assert.equal(files['/note.txt'], 'abc');

  const mk = await mcp.call('create_folder', { path: '/docs' }, ep);
  assert.equal(mk.ok, true);

  const del = await mcp.call('delete_path', { path: '/note.txt' }, ep);
  assert.equal(del.ok, true);
  assert.equal(files['/note.txt'], undefined);

  await assert.rejects(() => mcp.call('delete_path', { path: '/' }, ep));
});
