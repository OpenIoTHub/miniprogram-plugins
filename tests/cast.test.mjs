import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIBS = fileURLToPath(new URL('../libs/', import.meta.url));
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  vm.runInThisContext(`(function (require, module, exports) {${readFileSync(file, 'utf8')}\n})`, { filename: file })(
    (request) => load(path.resolve(path.dirname(file), request)),
    module,
    module.exports,
  );
  return module.exports;
}
const cast = load(path.join(LIBS, 'protocols/cast/protocol.js'));

// source "a", destination "b", namespace "n", payload "{}".
const BODY = Uint8Array.from([0x08, 0x00, 0x12, 0x01, 0x61, 0x1a, 0x01, 0x62, 0x22, 0x01, 0x6e, 0x28, 0x00, 0x32, 0x02, 0x7b, 0x7d]);

test('a CastMessage round-trips and a known body decodes', () => {
  const decoded = cast.decode(BODY);
  assert.equal(decoded.sourceId, 'a');
  assert.equal(decoded.destinationId, 'b');
  assert.equal(decoded.namespace, 'n');
  assert.equal(decoded.payload, '{}');
  const again = cast.decode(cast.encode({ sourceId: 'sender-0', destinationId: 'receiver-0', namespace: cast.RECEIVER, payload: '{"type":"PING"}' }));
  assert.equal(again.payload, '{"type":"PING"}');
  assert.equal(again.namespace, cast.RECEIVER);
});

test('frames split across reads come out whole', () => {
  const one = cast.frame({ sourceId: 'a', destinationId: 'b', namespace: 'n', payload: '{}' });
  const state = { rest: new Uint8Array(0) };
  assert.equal(cast.take(state, one.subarray(0, 3)).length, 0);
  const messages = cast.take(state, one.subarray(3));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].payload, '{}');
});

test('receiver status keeps volume and ignores the backdrop', () => {
  const view = cast.receiverView(cast.blankView('Kitchen'), {
    volume: { level: 0.4, muted: true },
    applications: [{ appId: 'E8C28D3C', displayName: 'Backdrop', transportId: 'backdrop' }],
  });
  assert.equal(view.appId, null);
  assert.equal(view.volume.level, 0.4);
  assert.equal(view.volume.muted, true);
  const playing = cast.mediaView(
    cast.receiverView(view, {
      volume: { level: 0.4, muted: false },
      applications: [{ appId: 'CC1AD845', displayName: 'Default Media Receiver', sessionId: 's', transportId: 't' }],
    }),
    [{ mediaSessionId: 3, playerState: 'PLAYING', media: { metadata: { title: 'Talk' } } }],
  );
  const entity = cast.entityOf(playing);
  assert.equal(entity.state, 'playing');
  assert.equal(entity.attributes.media_title, 'Talk');
  assert.equal(entity.attributes.volume_level, 0.4);
  assert.equal(entity.name, 'Kitchen');
});

test('a PING is answered and a receiver status updates the session', () => {
  const session = new cast.Session(null, '10.0.0.8');
  const sent = [];
  session.connection = { write: (data) => sent.push(data) };
  session.handle({ sourceId: 'receiver-0', destinationId: 'sender-0', namespace: cast.HEARTBEAT, payload: '{"type":"PING"}' });
  const reply = cast.decode(sent[0].subarray(4));
  assert.equal(JSON.parse(reply.payload).type, 'PONG');
  session.handle({
    sourceId: 'receiver-0',
    namespace: cast.RECEIVER,
    payload: JSON.stringify({ type: 'RECEIVER_STATUS', status: { volume: { level: 0.2, muted: false }, applications: [] } }),
  });
  assert.equal(session.view.volume.level, 0.2);
  assert.equal(session.view.appId, null);
});
