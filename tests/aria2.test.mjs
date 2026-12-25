// The aria2 mini program's JSON-RPC helpers, without a device or a container.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

function load(path) {
  const module = { exports: {} };
  vm.runInThisContext(
    `(function (module, exports) {${readFileSync(new URL(path, import.meta.url), 'utf8')}\n})`,
    { filename: path },
  )(module, module.exports);
  return module.exports;
}

const rpc = load('../plugins/com.iotserv.services.aria2c/utils/rpc.js');

test('a secret is the first parameter, and an empty one is omitted', () => {
  assert.deepEqual(rpc.withSecret('', ['gid']), ['gid']);
  assert.deepEqual(rpc.withSecret('  ', [[ 'http://a' ]]), [[ 'http://a' ]]);
  assert.deepEqual(rpc.withSecret('s3cret', [[ 'magnet:?xt=urn:btih:aa' ]]), [
    'token:s3cret',
    [ 'magnet:?xt=urn:btih:aa' ],
  ]);
});

test('only the schemes aria2 is asked to fetch are accepted', () => {
  for (const url of [
    'http://a/b',
    'https://a/b',
    'ftp://a/b',
    'sftp://a/b',
    'magnet:?xt=urn:btih:aa',
  ]) {
    assert.equal(rpc.isDownloadUrl(url), true, url);
  }
  for (const url of ['', 'file:///tmp/a', 'javascript:alert(1)', 'not a url']) {
    assert.equal(rpc.isDownloadUrl(url), false, url);
  }
});

test('JSON-RPC errors keep aria2\'s message', () => {
  assert.equal(rpc.resultOf({ result: 'abc' }), 'abc');
  assert.throws(() => rpc.resultOf({ error: { message: 'Unauthorized' } }), /Unauthorized/);
  assert.throws(() => rpc.resultOf({ ok: true }), new RegExp(rpc.NOT_ARIA2));
  assert.throws(() => rpc.resultOf(null), new RegExp(rpc.NOT_ARIA2));
});

test('a task is named from the torrent, the file, or the gid', () => {
  assert.equal(
    rpc.taskName({ gid: 'abc', bittorrent: { info: { name: 'Album' } }, files: [] }),
    'Album',
  );
  assert.equal(
    rpc.taskName({ gid: 'abc', files: [{ path: '/downloads/ubuntu.iso', uris: [] }] }),
    'ubuntu.iso',
  );
  assert.equal(
    rpc.taskName({ gid: 'abc', files: [{ path: '', uris: [{ uri: 'https://example/a' }] }] }),
    'https://example/a',
  );
  assert.equal(rpc.taskName({ gid: 'abc', files: [] }), 'abc');
});

test('progress uses aria2\'s string lengths, and a snapshot keeps the three lists', () => {
  const task = {
    gid: 'abc',
    status: 'active',
    totalLength: '200',
    completedLength: '50',
    downloadSpeed: '1024',
    errorMessage: '',
    files: [{ path: '/tmp/ubuntu.iso' }],
  };
  const view = rpc.present(task);
  assert.equal(view.name, 'ubuntu.iso');
  assert.equal(view.progress, 25);
  assert.equal(view.speedText, '1 KB/s');
  assert.equal(view.active, true);

  const calls = rpc.snapshotCalls('secret');
  assert.equal(calls[0].methodName, 'aria2.getGlobalStat');
  assert.equal(calls[0].params[0], 'token:secret');
  assert.deepEqual(calls[2].params, ['token:secret', 0, 50, rpc.KEYS]);

  const snapshot = rpc.snapshotOf([
    [{ downloadSpeed: '2048', uploadSpeed: '0' }],
    [[task]],
    [[{ gid: 'wait', status: 'paused', totalLength: '0', completedLength: '0', files: [] }]],
    [[{ gid: 'done', status: 'complete', totalLength: '10', completedLength: '10', files: [], errorMessage: 'boom' }]],
  ]);
  assert.equal(snapshot.down, '2 KB/s');
  assert.equal(snapshot.up, '0 B/s');
  assert.equal(snapshot.active.length, 1);
  assert.equal(snapshot.waiting[0].paused, true);
  assert.equal(snapshot.stopped[0].stopped, true);
  assert.equal(snapshot.stopped[0].error, 'boom');
  assert.equal(snapshot.stopped[0].progress, 100);
});

test('a multicall failure is the message aria2 sent', () => {
  assert.throws(
    () => rpc.snapshotOf([[{ downloadSpeed: '0', uploadSpeed: '0' }], { message: 'Unauthorized' }, [[]], [[]]]),
    /Unauthorized/,
  );
});

test('page refresh sends system.multicall with token only on inner calls, not outer params', async () => {
  let capturedPage = null;
  let sentBody = null;
  const mockOih = {
    localize: (m) => (typeof m === 'string' ? m : m.en || ''),
    device: {
      request: async (_path, init) => {
        sentBody = init.data;
        return {
          statusCode: 200,
          data: {
            result: [[{ downloadSpeed: '0', uploadSpeed: '0' }], [[]], [[]], [[]]],
          },
        };
      },
    },
    ui: { toast: () => {} },
  };
  const pageSrc = readFileSync(
    new URL('../plugins/com.iotserv.services.aria2c/pages/index/index.js', import.meta.url),
    'utf8',
  );
  const mockRequire = (spec) => {
    if (spec.endsWith('oih.js')) return mockOih;
    if (spec.endsWith('rpc.js')) return rpc;
    if (spec.endsWith('text.js')) return { texts: { speeds: '{down}/{up}', active: 'A', waiting: 'W', stopped: 'S', unreachable: 'U' } };
    throw new Error('Unexpected require: ' + spec);
  };
  vm.runInThisContext(`(function (require, Page) {${pageSrc}\n})`, { filename: 'aria2-page.js' })(
    mockRequire,
    (def) => {
      capturedPage = def;
    },
  );
  const ctx = Object.assign({}, capturedPage, {
    data: Object.assign({}, capturedPage.data, { secret: 's3cret' }),
    _ticket: 0,
    _ready: true,
    _snapshot: null,
    setData(patch) {
      Object.assign(this.data, patch);
    },
  });
  await ctx.refresh();
  assert.equal(sentBody.method, 'system.multicall');
  assert.equal(sentBody.params.length, 1);
  assert.ok(Array.isArray(sentBody.params[0]), 'outer params[0] must be the methods array');
  assert.equal(sentBody.params[0][0].params[0], 'token:s3cret');
});
