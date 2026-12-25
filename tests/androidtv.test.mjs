import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
const atv = load(path.join(LIBS, 'protocols/androidtv/protocol.js'));

function hex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

test('the pairing secret is the published hash, and a wrong code is refused', () => {
  const clientN = 65537n;
  const serverN = 65539n;
  const e = 65537n;
  let code = null;
  let secret = null;
  for (let i = 0; i < 4096; i++) {
    const candidate = i.toString(16).padStart(6, '0');
    try {
      secret = atv.pairingSecret(clientN, e, serverN, e, candidate);
      code = candidate;
      break;
    } catch (error) {
      if (error.code !== 'bad_code') throw error;
    }
  }
  assert.ok(code);
  const min = (n) => {
    const text = n.toString(16);
    return Buffer.from(text.length % 2 ? '0' + text : text, 'hex');
  };
  const hash = createHash('sha256');
  hash.update(min(clientN));
  hash.update(min(e));
  hash.update(min(serverN));
  hash.update(min(e));
  hash.update(Buffer.from(code.slice(2), 'hex'));
  assert.equal(hex(secret), hash.digest('hex'));
  const flipped = (parseInt(code.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, '0') + code.slice(2);
  assert.throws(() => atv.pairingSecret(clientN, e, serverN, e, flipped), /does not match/);
});

test('a pairing request and a key press encode the public fields', () => {
  const request = atv.decode(atv.pairingRequest('Room'));
  assert.equal(request[1], 2);
  assert.equal(request[2], 200);
  const inner = atv.decode(request[10]);
  assert.equal(Buffer.from(inner[1]).toString(), 'atvremote');
  assert.equal(Buffer.from(inner[2]).toString(), 'Room');
  const key = atv.decode(atv.keyInject('ok'));
  const press = atv.decode(key[10]);
  assert.equal(press[1], 23);
  assert.equal(press[2], 3);
  assert.equal(atv.configureReply(637).features, 620);
});

test('an ack is answered with options, and a ping is echoed', () => {
  const session = new atv.Session(null, '10.0.0.4', { cert: 'c', key: 'k', n: 1n, e: 3n });
  const sent = [];
  session.connection = { write: (data) => sent.push(data) };
  session.mode = 'pair';
  session.onPair({ 2: 200, 11: new Uint8Array(0) });
  assert.ok(atv.decode(sent[0].subarray(4))[20]);
  session.onPair({ 2: 200, 20: new Uint8Array([1]) });
  assert.ok(atv.decode(sent[1].subarray(4))[30]);
  session.mode = 'remote';
  const sample = atv.decode(atv.pingResponse(9));
  session.onRemote({ 8: sample[9] });
  assert.equal(atv.decode(atv.decode(sent[2].subarray(4))[9])[1], 9);
});

test('text uses the counters from a focused field, not the batch echo', () => {
  const edit = atv.decode(atv.decode(atv.textEdit('hi', 5, 9))[21]);
  assert.equal(edit[1], 5);
  assert.equal(edit[2], 9);
  const info = atv.decode(atv.decode(edit[3])[2]);
  assert.equal(info[1], 2);
  assert.equal(info[2], 2);
  assert.equal(Buffer.from(info[3]).toString(), 'hi');
  const session = new atv.Session(null, '10.0.0.4', { cert: 'c', key: 'k', n: 1n, e: 3n });
  const sent = [];
  session.connection = { write: (data) => sent.push(data) };
  session.mode = 'remote';
  session.handle(atv.decode(atv.imeFocus(5, 9)));
  session.handle(atv.decode(atv.textEdit('stale', 1, 1)));
  session.handle(atv.decode(atv.imeShow(40)));
  session.text('hi');
  assert.equal(hex(sent[0].subarray(4)), hex(atv.textEdit('hi', 5, 40)));
  const link = atv.decode(atv.appLink('https://example.com/show'));
  assert.equal(Buffer.from(atv.decode(link[90])[1]).toString(), 'https://example.com/show');
  assert.throws(() => atv.appLink('  '), /empty/);
});

test('a certificate carries the key it was signed with', async () => {
  const id = await atv.createIdentity({ bits: 512, name: 'Test' });
  assert.match(id.cert, /BEGIN CERTIFICATE/);
  assert.match(id.key, /BEGIN PRIVATE KEY/);
  assert.equal(atv.rsaPublicFromCert(id.cert).n, id.n);
  assert.equal(atv.rsaPublicFromCert(id.cert).e, 65537n);
});

test('decode accepts 10-byte signed protobuf varints and startRemote rejects immediately on TV refusal', async () => {
  // Field 1 = -1 encoded as a 10-byte protobuf int32 varint
  const negOne = Uint8Array.from([0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]);
  assert.doesNotThrow(() => atv.decode(negOne));

  const session = new atv.Session(null, '10.0.0.4', { cert: 'c', key: 'k', n: 1n, e: 3n });
  session.connect = () => {
    setTimeout(() => session.onRemote({ 3: new Uint8Array(0) }), 5);
    return Promise.resolve();
  };
  await assert.rejects(session.startRemote(), { code: 'refused' });
});
