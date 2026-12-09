// libs/crypto: Noise handshakes and transport against the cacophony test
// vectors (github.com/haskell-cryptography/cacophony, vectors/cacophony.txt),
// and the ESPHome setup: Noise_NNpsk0_25519_ChaChaPoly_SHA256 with the
// prologue "NoiseAPIInit\0\0" and a base64 PSK, as aioesphomeapi uses it.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const LIB = fileURLToPath(new URL('../libs/crypto/', import.meta.url));

/** Loads libs/crypto as a mini program does: CommonJS files with relative requires. */
function loadCrypto(entry = 'index.js') {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const source = readFileSync(file, 'utf8');
    vm.runInThisContext(`(function (require, module, exports) {${source}\n})`, { filename: file })(
      (request) => load(path.resolve(path.dirname(file), request)),
      module,
      module.exports,
    );
    return module.exports;
  }
  return load(path.join(LIB, entry));
}

const { noise } = loadCrypto();

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const unhex = (text) => new Uint8Array(Buffer.from(text, 'hex'));

// Common to all the vectors below.
const PROLOGUE = '4a6f686e2047616c74';
const INIT_EPHEMERAL = '893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a';
const RESP_EPHEMERAL = 'bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b';

const VECTORS = [
  {
    protocol: 'Noise_NN_25519_ChaChaPoly_SHA256',
    handshakeHash: '9223fec1b892ec9d0dc2fb3bbeb261f170d1ea679f9c44ccf34aa131b4f5d97e',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79444c756477696720766f6e204d69736573'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843a0ff96bdf86b579ef7dbf94e812a7470b903c20a85a87e3a1fe863264ae547'],
      ['462e20412e20486179656b', 'eb1a3e3d80c1792b1bb9cb0e1382f8d8322bfb1ca7c4c8517bb686'],
      ['4361726c204d656e676572', 'c781b198d2a974eb1da2c7d518c000cf6396de87ca540963c03713'],
      ['4a65616e2d426170746973746520536179', 'c77048eb6919fdfe8fe45842bfc5b8d1ff50d1e20c717453ccdfe6176d805b996d'],
      ['457567656e2042f6686d20766f6e2042617765726b', '61834d7069dcfb7a1adf8d5ac910f83fa04c73a67789895c6f5f995c5db2ce88e49b124178'],
    ],
  },
  {
    protocol: 'Noise_NNpsk0_25519_ChaChaPoly_SHA256',
    psk: '54686973206973206d7920417573747269616e20706572737065637469766521',
    handshakeHash: 'f4d03dc34495c95729ea6de9e1b59004b59733102488b3e24bc441e0be208eaf',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c794479b962b8aff8485742ac32f905ba45369e2465fb59e138a93d67a0d1266b6a54'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843d6062704d5a9c422a8e834423f8c1feada7e8d0d910a1a2cd030fb584221e3'],
      ['462e20412e20486179656b', 'e632c3763d7669067383433197a3baddf146e9e70ad4b4e9e59e0f'],
      ['4361726c204d656e676572', '64c6bee32ea91c8474bb4c21d7a700109ad45af77b29764ba5eb1e'],
      ['4a65616e2d426170746973746520536179', 'e2fa0bed0603b62d3ccac2ecabbf3fe33f3e86514909b323361626266cb2471cc8'],
      ['457567656e2042f6686d20766f6e2042617765726b', '0c01dc9cec1fe4ddd692e8dd32188aa351088dc91183639a53b57aa4692b5ebdef8b8ca111'],
    ],
  },
  {
    protocol: 'Noise_NNpsk2_25519_ChaChaPoly_SHA256',
    psk: '54686973206973206d7920417573747269616e20706572737065637469766521',
    handshakeHash: 'bb9704f2303bd8b98b40fdb2ee50c2a9a46d7d20ea4d0949ae3094e376b29b1c',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944d44698de33ea6b7eea8023b48a284404489f9976c5f03417e8e2d6db7ab6bb9f'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f14480884361200acbacd001a0d19a826982488f52573687652551ca5e903db095fedc7a'],
      ['462e20412e20486179656b', '5ac8678baf0ef0cf884ab3271236b7ee57a02519505f4a4be09b95'],
      ['4361726c204d656e676572', 'fe899e844ac0d348a3ab679b83c95fd1099f734a0dc085955adce2'],
      ['4a65616e2d426170746973746520536179', 'f8800be62325c8bd6794f7e533bb90316c6ba569a4223e644175f4e5e458e840fd'],
      ['457567656e2042f6686d20766f6e2042617765726b', '2f60885aedcd5b5c142a3190208b540407ab4477528ea8d15bd795416575e58121098a4a9f'],
    ],
  },
  {
    protocol: 'Noise_XX_25519_ChaChaPoly_SHA256',
    initStatic: 'e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1',
    respStatic: '4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893',
    handshakeHash: 'c8e5f64e846193be2a834104c2a009868d6c9f3bd3c186299888b488b2f1f58e',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79444c756477696720766f6e204d69736573'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f14480884381cbad1f276e038c48378ffce2b65285e08d6b68aaa3629a5a8639392490e5b9bd5269c2f1e4f488ed8831161f19b7815528f8982ffe09be9b5c412f8a0db50f8814c7194e83f23dbd8d162c9326ad'],
      ['462e20412e20486179656b', 'c7195ffacac1307ff99046f219750fc47693e23c3cb08b89c2af808b444850a80ae475b9df0f169ae80a89be0865b57f58c9fea0d4ec82a286427402f113e4b6ae769a1d95941d49b25030'],
      ['4361726c204d656e676572', '96763ed773f8e47bb3712f0e29b3060ffc956ffc146cee53d5e1df'],
      ['4a65616e2d426170746973746520536179', '3e40f15f6f3a46ae446b253bf8b1d9ffb6ed9b174d272328ff91a7e2e5c79c07f5'],
      ['457567656e2042f6686d20766f6e2042617765726b', 'eb3f3515110702e047a6c9da4478b6ead94873c11c0f2d710ddb3f09fce024b3a58502ae3f'],
    ],
  },
  {
    protocol: 'Noise_NNpsk0_25519_AESGCM_SHA256',
    psk: '54686973206973206d7920417573747269616e20706572737065637469766521',
    handshakeHash: '9f3b1f9afd7767767b5b9d1069844a6154fdbdcc36dfb3e31c0fffc5c973d530',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79447c37a89fc17813788d30df2d59501d6066f5f8aecc3406bbd9829f2d24a531b1'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f1448088432f29d79368ef9de4e1ae7a362fb05bf0ad668e026bf5714554497b3a720461'],
      ['462e20412e20486179656b', '7c01e898a6201f36aecee532e29cd0b7f8ffa29d3366ad0dce39a6'],
      ['4361726c204d656e676572', 'a9ff535aace3db6a1da1a7fb00fe2de2622bb373abad9fb42c00e0'],
      ['4a65616e2d426170746973746520536179', '6cfc49a3e65472edc2d0152abe5ce950170a8a47c959f30bd48b5f0aacf29adbfd'],
      ['457567656e2042f6686d20766f6e2042617765726b', '9bc86e6d974ed21ba04604a94aa68de21677eb409ead070c0cd569b069ee19ba142aa4c1a9'],
    ],
  },
  {
    protocol: 'Noise_NNpsk0_25519_ChaChaPoly_SHA512',
    psk: '54686973206973206d7920417573747269616e20706572737065637469766521',
    handshakeHash: '20747c2d6e39075ff1d468a0cc43a29f59217d41032e093341739713acf575f27fa3d47c4960cae660f07de84ac450429d9db318cd49fb2fe1625933f298828c',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944d6950b5145b4067a58a0692dc0f114b368c3769275d30efc88c48aeaa82a91b2'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843270979b50a80b94def87f09f53e0407dcfdbcf99daa2ff53ae7cf8b356ec1e'],
      ['462e20412e20486179656b', 'ee068282e99e581b2cc395353e40df23a62b4d3f171e51be36f9be'],
      ['4361726c204d656e676572', '9de46567c24635ad9a0c74742340b850e4f347ee5784c79115e36f'],
      ['4a65616e2d426170746973746520536179', '7ac5e36fb474838f58adb69bc00b1c5297033f429d819636fcbbd66a9c2cfdef29'],
      ['457567656e2042f6686d20766f6e2042617765726b', '760415b528bc3ae7638ae2e999b30db6bb200dd4b437a53b44bbe64994d27b54731066bfa4'],
    ],
  },
  {
    protocol: 'Noise_XX_25519_AESGCM_SHA512',
    initStatic: 'e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1',
    respStatic: '4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893',
    handshakeHash: '39f00604ced1d119476899b3cde9b7c970ef862897396f31d5df4340f2d65c58816a3e58a26f18f3d686e4c1d451129790977e56d857a86ce4b9db635b535334',
    messages: [
      ['4c756477696720766f6e204d69736573', 'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79444c756477696720766f6e204d69736573'],
      ['4d757272617920526f746862617264', '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843fd25f21a1797f62ac8960e3b8b37ba21dfd9b202859ad8f0011a179a0054b50205997c6746578d5bd7e8a2a1a9fa068b77f36ca8b1417ec18ad342d9734eb94eb89915ce5e9768358d5e29d7c624da'],
      ['462e20412e20486179656b', '5daf793909ca9cd970345c1bcd7d1612278fa941d8f62761bbbe278b7a3130c6c523872960931080fd3472c0499c214f45f03bb3389cc0a181176289251c30d67f5b7a59a5920f7d1b8aed'],
      ['4361726c204d656e676572', '11a6e4405bf638c751b57d0714c7b5138ab09e939c345d05a7fa6b'],
      ['4a65616e2d426170746973746520536179', 'f2b926f127ba4ba6b40dfbc86101b20bb120f8d59a5babd665824d9dee31571af4'],
      ['457567656e2042f6686d20766f6e2042617765726b', '3e4b185189bb0bf4b535431344ee0726726f8632ba59b78a6b0cecffdf00b7dfe28320dc05'],
    ],
  },
];

function parties(vector) {
  const [, pattern, , cipher, hash] = vector.protocol.split('_');
  const common = { pattern, cipher, hash, prologue: unhex(PROLOGUE) };
  if (vector.psk) common.psk = unhex(vector.psk);
  const initiator = noise.handshake({
    ...common,
    initiator: true,
    ephemeral: unhex(INIT_EPHEMERAL),
    staticKey: vector.initStatic ? unhex(vector.initStatic) : undefined,
  });
  const responder = noise.handshake({
    ...common,
    initiator: false,
    ephemeral: unhex(RESP_EPHEMERAL),
    staticKey: vector.respStatic ? unhex(vector.respStatic) : undefined,
  });
  return { initiator, responder };
}

test('the cacophony vectors: handshake messages, handshake hash and transport messages', () => {
  for (const vector of VECTORS) {
    const { initiator, responder } = parties(vector);
    assert.equal(initiator.protocolName, vector.protocol);
    let sessions = null;
    for (const [index, [payload, ciphertext]] of vector.messages.entries()) {
      const fromInitiator = index % 2 === 0;
      const sender = fromInitiator ? initiator : responder;
      const receiver = fromInitiator ? responder : initiator;
      const label = `${vector.protocol} message ${index}`;
      if (!initiator.finished) {
        assert.equal(hex(sender.writeMessage(unhex(payload))), ciphertext, label);
        assert.equal(hex(receiver.readMessage(unhex(ciphertext))), payload, label);
        continue;
      }
      if (!sessions) {
        assert.equal(responder.finished, true);
        assert.equal(hex(initiator.handshakeHash), vector.handshakeHash, `${vector.protocol} handshake hash`);
        assert.equal(hex(responder.handshakeHash), vector.handshakeHash);
        sessions = { initiator: initiator.split(), responder: responder.split() };
        assert.equal(initiator.split(), sessions.initiator);
      }
      const send = fromInitiator ? sessions.initiator.send : sessions.responder.send;
      const receive = fromInitiator ? sessions.responder.receive : sessions.initiator.receive;
      assert.equal(hex(send.encrypt(unhex(payload))), ciphertext, label);
      assert.equal(hex(receive.decrypt(unhex(ciphertext))), payload, label);
    }
    if (vector.respStatic) {
      assert.equal(hex(initiator.remoteStaticKey()), hex(loadCrypto().x25519.publicKey(unhex(vector.respStatic))));
    }
  }
});

test('ESPHome: initiator and responder agree, with the prologue and a base64 PSK', () => {
  const key = new Uint8Array(randomBytes(32));
  const psk = Buffer.from(key).toString('base64');
  assert.equal(hex(noise.ESPHOME_PROLOGUE), hex(Buffer.from('NoiseAPIInit\x00\x00', 'latin1')));
  const client = noise.esphome(psk);
  assert.equal(client.protocolName, 'Noise_NNpsk0_25519_ChaChaPoly_SHA256');
  const device = noise.handshake({ pattern: 'NNpsk0', initiator: false, psk: key, prologue: noise.ESPHOME_PROLOGUE });
  const hello = client.writeMessage();
  assert.equal(hello.length, 48, 'ephemeral key and the tag of the empty payload');
  assert.equal(device.readMessage(hello).length, 0);
  const answer = device.writeMessage();
  assert.equal(answer.length, 48);
  assert.equal(client.readMessage(answer).length, 0);
  assert.equal(client.finished && device.finished, true);
  assert.equal(hex(client.handshakeHash), hex(device.handshakeHash));
  const up = client.split();
  const down = device.split();
  // An ESPHome frame: type (2 bytes), length (2 bytes), then the message, without AD.
  const frame = new Uint8Array([0x00, 0x01, 0x00, 0x03, 0x0a, 0x01, 0x78]);
  for (let i = 0; i < 3; i++) {
    const sealed = up.send.encrypt(frame);
    assert.equal(sealed.length, frame.length + 16);
    assert.equal(hex(down.receive.decrypt(sealed)), hex(frame));
    assert.equal(hex(up.receive.decrypt(down.send.encrypt(frame))), hex(frame));
  }
  assert.equal(up.send.nonce, 3);
});

test('ESPHome: a wrong PSK fails the handshake with the code auth', () => {
  const client = noise.esphome(Buffer.from(randomBytes(32)).toString('base64'));
  const device = noise.handshake({
    pattern: 'NNpsk0',
    initiator: false,
    psk: new Uint8Array(randomBytes(32)),
    prologue: noise.ESPHOME_PROLOGUE,
  });
  assert.throws(() => device.readMessage(client.writeMessage()), { code: 'auth' });
  assert.throws(() => device.writeMessage(), { code: 'bad_state' });
  // A different prologue fails as well.
  const other = noise.handshake({ pattern: 'NNpsk0', psk: new Uint8Array(32), prologue: 'NoiseAPIInit' });
  const peer = noise.handshake({ pattern: 'NNpsk0', initiator: false, psk: new Uint8Array(32), prologue: noise.ESPHOME_PROLOGUE });
  assert.throws(() => peer.readMessage(other.writeMessage()), { code: 'auth' });
});

test('the PSK decoder is lenient like a2b_base64 and insists on 32 bytes', () => {
  const key = new Uint8Array(randomBytes(32));
  const text = Buffer.from(key).toString('base64');
  assert.equal(hex(noise.decodePsk(text)), hex(key));
  assert.equal(hex(noise.decodePsk(` ${text.slice(0, 20)}\n${text.slice(20)} `)), hex(key));
  assert.equal(hex(noise.decodePsk(key)), hex(key));
  assert.throws(() => noise.decodePsk(Buffer.from(randomBytes(31)).toString('base64')), { code: 'bad_key' });
  assert.throws(() => noise.esphome('not a key'), { code: 'bad_key' });
  assert.throws(() => noise.handshake({ pattern: 'NNpsk0' }), { code: 'bad_key' });
});

test('handshake misuse and transport tampering', () => {
  const psk = new Uint8Array(32);
  const initiator = noise.handshake({ psk });
  const responder = noise.handshake({ psk, initiator: false });
  assert.throws(() => initiator.readMessage(new Uint8Array(48)), { code: 'bad_state' });
  assert.throws(() => responder.writeMessage(), { code: 'bad_state' });
  assert.throws(() => initiator.split(), { code: 'bad_state' });
  const short = noise.handshake({ psk, initiator: false });
  assert.throws(() => short.readMessage(new Uint8Array(20)), { code: 'bad_message' });
  responder.readMessage(initiator.writeMessage(new Uint8Array([1, 2, 3])));
  initiator.readMessage(responder.writeMessage());
  assert.throws(() => initiator.writeMessage(), { code: 'bad_state' });
  const sealed = initiator.split().send.encrypt('hello', 'ad');
  const tampered = new Uint8Array(sealed);
  tampered[0] ^= 1;
  const receive = responder.split().receive;
  assert.equal(receive.decrypt(tampered, 'ad'), null);
  assert.equal(receive.nonce, 0);
  assert.equal(receive.decrypt(sealed, 'other'), null);
  assert.equal(Buffer.from(receive.decrypt(sealed, 'ad')).toString(), 'hello');
  assert.equal(receive.nonce, 1);
  assert.throws(() => noise.handshake({ pattern: 'XX' }), { code: 'bad_key' });
  assert.throws(() => noise.handshake({ pattern: 'IK' }), { code: 'unsupported' });
  assert.throws(() => noise.handshake({ pattern: 'NN', cipher: 'AES256' }), { code: 'unsupported' });
});
