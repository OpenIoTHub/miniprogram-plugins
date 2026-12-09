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

test('an http address becomes a buffered LOAD, and anything else is refused', () => {
  assert.equal(cast.mediaOf('https://example.com/a.mp3').contentType, 'audio/mpeg');
  assert.equal(cast.mediaOf('http://example.com/v.mp4?x=1', 'video/mp4').streamType, 'BUFFERED');
  assert.throws(() => cast.mediaOf('ftp://example.com/a.mp3'), /http or https/);
});

test('loading a url launches the default receiver, then sends LOAD', async () => {
  const session = new cast.Session(null, '10.0.0.8');
  const sent = [];
  session.connection = {
    write(data) {
      const message = cast.decode(data.subarray(4));
      sent.push(message);
      const payload = JSON.parse(message.payload);
      if (payload.type === 'LAUNCH') {
        session.handle({
          sourceId: 'receiver-0',
          payload: JSON.stringify({
            type: 'RECEIVER_STATUS',
            requestId: payload.requestId,
            status: {
              applications: [{ appId: 'CC1AD845', displayName: 'Default Media Receiver', sessionId: 's', transportId: 'web-1' }],
            },
          }),
        });
      } else if (payload.type === 'GET_STATUS' || payload.type === 'LOAD') {
        session.handle({
          sourceId: 'web-1',
          payload: JSON.stringify({
            type: 'MEDIA_STATUS',
            requestId: payload.requestId,
            status: payload.type === 'LOAD' ? [{ mediaSessionId: 1, playerState: 'BUFFERING' }] : [],
          }),
        });
      }
    },
  };
  await session.load('https://example.com/talk.mp3');
  const load = sent.map((message) => ({ message, payload: JSON.parse(message.payload) })).find((item) => item.payload.type === 'LOAD');
  assert.equal(load.message.destinationId, 'web-1');
  assert.equal(load.message.namespace, cast.MEDIA);
  assert.equal(load.payload.media.contentId, 'https://example.com/talk.mp3');
  assert.equal(load.payload.media.contentType, 'audio/mpeg');
  assert.equal(load.payload.autoplay, true);
  sent.length = 0;
  await session.load('https://example.com/clip.mp4');
  assert.equal(sent.some((message) => JSON.parse(message.payload).type === 'LAUNCH'), false);
});

test('a speaker group lists members and sets one volume', async () => {
  const parsed = cast.devicesOf({
    devices: [{ deviceId: 'living', name: 'Living', volume: { level: 0.4, muted: false } }],
  });
  assert.equal(parsed[0].name, 'Living');
  assert.equal(parsed[0].level, 0.4);
  const session = new cast.Session(null, '10.0.0.8');
  let removed = [];
  session.onZones = (list, gone) => {
    removed = gone;
  };
  session.handle({
    payload: JSON.stringify({
      type: 'MULTIZONE_STATUS',
      status: {
        devices: [
          { deviceId: 'living', name: 'Living', volume: { level: 0.4, muted: false } },
          { deviceId: 'kitchen', name: 'Kitchen', volume: { level: 0.1, muted: true } },
        ],
      },
    }),
  });
  assert.equal(session.devices.kitchen.muted, true);
  session.handle({ payload: JSON.stringify({ type: 'DEVICE_REMOVED', deviceId: 'kitchen' }) });
  assert.equal(session.devices.kitchen, undefined);
  assert.deepEqual(removed, ['kitchen']);
  const sent = [];
  session.connection = { write: (data) => sent.push(cast.decode(data.subarray(4))) };
  const pending = session.setDeviceVolume('living', { level: 0.5 });
  const message = JSON.parse(sent[0].payload);
  assert.equal(sent[0].namespace, cast.MULTIZONE);
  assert.equal(message.type, 'SET_DEVICE_VOLUME');
  assert.equal(message.deviceId, 'living');
  session.handle({
    payload: JSON.stringify({ type: 'SET_DEVICE_VOLUME', requestId: message.requestId }),
  });
  await pending;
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
