// Tests of the RDP mini program: crypto against Node, TLS 1.2 against OpenSSL,
// NTLMv2 against the [MS-NLMP] 4.2.4 vectors, the bitmap codecs, and a whole
// session against a mock RDP server (X.224, TLS, MCS/GCC, licensing,
// capability exchange, fast-path output and input, clipboard, display control),
// once over TLS and once with Standard RDP Security (RSA + RC4).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import nodeCrypto from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import tls from 'node:tls';
import vm from 'node:vm';

const cache = new Map();
function load(path) {
  const href = new URL(path, import.meta.url).href;
  if (cache.has(href)) return cache.get(href);
  const module = { exports: {} };
  cache.set(href, module.exports);
  vm.runInThisContext(
    `(function (module, exports, require) {${readFileSync(new URL(href), 'utf8')}\n})`,
    { filename: href },
  )(module, module.exports, (id) => {
    if (!id.startsWith('.')) throw new Error('unexpected import ' + id);
    return load(new URL(id, href).href);
  });
  cache.set(href, module.exports);
  return module.exports;
}

const base = '../plugins/com.iotserv.services.rdp/utils/';
const fast = load(base + 'crypto_fast.js');
const tlsMod = load(base + 'tls.js');
const ntlm = load(base + 'ntlm_credssp.js');
const codecs = load(base + 'codecs.js');
const rdp = load(base + 'rdp.js');
const keys = load(base + 'keys.js');

const hex = (b) => Buffer.from(b).toString('hex');
const fromHex = (s) => new Uint8Array(Buffer.from(s.replace(/\s+/g, ''), 'hex'));

function selfSigned() {
  const dir = mkdtempSync(join(tmpdir(), 'rdp-test-'));
  try {
    const keyPath = join(dir, 'key.pem');
    const key = execFileSync('openssl', ['genrsa', '2048'], { stdio: ['ignore', 'pipe', 'ignore'] });
    writeFileSync(keyPath, key);
    const cert = execFileSync('openssl', ['req', '-new', '-x509', '-key', keyPath, '-subj', '/CN=WIN-RDP-TEST', '-days', '1']);
    return { key, cert };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let pki = null;
function serverPki() {
  if (!pki) pki = selfSigned();
  return pki;
}

// ------------------------------------------------------------------ crypto

test('AES-GCM, SHA-384, MD4 and P-256 agree with Node crypto', () => {
  for (const size of [16, 32]) {
    const key = nodeCrypto.randomBytes(size);
    const gcm = fast.createAesGcm(key);
    for (const len of [0, 1, 15, 16, 17, 255, 4096]) {
      const iv = nodeCrypto.randomBytes(12);
      const aad = nodeCrypto.randomBytes(13);
      const plain = nodeCrypto.randomBytes(len);
      const c = nodeCrypto.createCipheriv(size === 16 ? 'aes-128-gcm' : 'aes-256-gcm', key, iv);
      c.setAAD(aad);
      const expected = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
      assert.equal(hex(gcm.encrypt(iv, plain, aad)), expected.toString('hex'));
      assert.equal(hex(gcm.decrypt(iv, expected, aad)), plain.toString('hex'));
      const tampered = Buffer.from(expected);
      tampered[0] ^= 1;
      assert.equal(gcm.decrypt(iv, tampered, aad), null);
    }
  }
  const msg = nodeCrypto.randomBytes(300);
  assert.equal(hex(fast.sha384(msg)), nodeCrypto.createHash('sha384').update(msg).digest('hex'));
  assert.equal(hex(fast.md4(fast.utf8Encode('abc'))), 'a448017aaf21d8525fc10ae87aa6729d');
  assert.equal(hex(fast.md4(new Uint8Array(0))), '31d6cfe0d16ae931b73c59d7e0c089c0');
  const ecdh = nodeCrypto.createECDH('prime256v1');
  const theirs = ecdh.generateKeys();
  const mine = fast.p256KeyPair();
  assert.equal(hex(fast.p256SharedSecret(mine.privateKey, new Uint8Array(theirs))), ecdh.computeSecret(Buffer.from(mine.publicKey)).toString('hex'));
  const rc4 = fast.createRc4(fast.utf8Encode('Key')).update(fast.utf8Encode('Plaintext'));
  assert.equal(hex(rc4), 'bbf316e8d940af0ad3');
});

test('the TLS 1.2 PRF matches a published vector', () => {
  // https://mailarchive.ietf.org/arch/msg/tls/fzVCzk-z3FShgGJ6DOXqM1ydxms/
  const out = fast.tls12Prf(
    fromHex('9bbe436ba940f017b17652849a71db35'),
    'test label',
    fromHex('a0ba9f936cda311827a6f796ffd5198c'),
    100,
    fast.sha256,
  );
  assert.equal(hex(out).slice(0, 32), 'e3f229ba727be17b8d122620557cd453');
});

// ------------------------------------------------------------------ TLS

test('the TLS client completes handshakes with OpenSSL for every suite it offers', async () => {
  const { key, cert } = serverPki();
  for (const ciphers of [
    'ECDHE-RSA-CHACHA20-POLY1305',
    'ECDHE-RSA-AES128-GCM-SHA256',
    'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-RSA-AES128-SHA256',
    'ECDHE-RSA-AES256-SHA',
    'AES256-GCM-SHA384',
    'AES128-SHA',
  ]) {
    await new Promise((resolve, reject) => {
      const server = tls.createServer({ key, cert, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers }, (s) => {
        s.on('data', (d) => s.write(Buffer.concat([Buffer.from('echo:'), d])));
        s.on('error', () => {});
      });
      server.listen(0, '127.0.0.1', () => {
        const raw = net.connect(server.address().port, '127.0.0.1');
        const big = nodeCrypto.randomBytes(40000);
        let got = Buffer.alloc(0);
        const client = tlsMod.createTlsClient({
          serverName: 'win-rdp-test.local',
          onSend: (b) => raw.write(b),
          onHandshake: (info) => {
            assert.equal(info.certificate.subjectCommonName, 'WIN-RDP-TEST');
            client.write(big);
          },
          onData: (d) => {
            got = Buffer.concat([got, Buffer.from(d)]);
            if (got.length >= big.length + 5) {
              assert.ok(got.subarray(got.indexOf('echo:') + 5).length > 0);
              raw.destroy();
              server.close(() => resolve());
            }
          },
          onError: reject,
        });
        raw.on('connect', () => client.start());
        raw.on('data', (d) => client.push(new Uint8Array(d)));
        raw.on('error', reject);
      });
    });
  }
});

// ------------------------------------------------------------------ NTLM / CredSSP

test('NTLMv2 matches the [MS-NLMP] 4.2.4 vectors, including sealing', () => {
  assert.equal(hex(ntlm.ntowfv2('Password', 'User', 'Domain')), '0c868a403bfd7a93a3001ef22ef02e3f');
  const avPairs = fromHex('02000c0044006f006d00610069006e0001000c005300650072007600650072000000 0000');
  const challenge = {
    rawMessage: new Uint8Array(0),
    flags: 0xe2888215,
    serverChallenge: fromHex('0123456789abcdef'),
    serverTimestamp: new Uint8Array(8),
    modifiedTargetInfo: avPairs,
  };
  const session = ntlm.buildAuthenticateSession({
    negotiateMessage: new Uint8Array(0),
    challenge,
    username: 'User',
    domain: 'Domain',
    password: 'Password',
    workstation: 'COMPUTER',
    clientChallenge: fromHex('aaaaaaaaaaaaaaaa'),
    exportedSessionKey: new Uint8Array(16).fill(0x55),
  });
  const msg = session.authenticateMessage;
  const ntOff = msg[24] | (msg[25] << 8) | (msg[26] << 16);
  assert.equal(hex(msg.subarray(ntOff, ntOff + 16)), '68cd0ab851e51c96aabc927bebef6a1c');
  const skLen = msg[52] | (msg[53] << 8);
  const skOff = msg[56] | (msg[57] << 8);
  assert.equal(skLen, 16);
  assert.equal(hex(msg.subarray(skOff, skOff + 16)), 'c5dad2544fc9799094ce1ce90bc9d03e');
  const sealed = session.wrap(fast.utf16leEncode('Plaintext'));
  assert.equal(hex(sealed), '010000007fb38ec5c55d497600000000' + '54e50165bf1936dc996020c1811b0f06fb5f');
});

test('CredSSP TSRequest round-trips and the binding hash follows MS-CSSP', () => {
  const encoded = ntlm.encodeTsRequest({
    version: 6,
    negoTokens: [fromHex('4e544c4d53535000')],
    pubKeyAuth: fromHex('0102'),
    clientNonce: new Uint8Array(32).fill(7),
  });
  const decoded = ntlm.decodeTsRequest(encoded);
  assert.equal(decoded.version, 6);
  assert.equal(hex(decoded.negoTokens[0]), '4e544c4d53535000');
  assert.equal(hex(decoded.pubKeyAuth), '0102');
  assert.equal(decoded.clientNonce.length, 32);
  const error = ntlm.decodeTsRequest(ntlm.encodeTsRequest({ version: 6, errorCode: 0xc000006d | 0 }));
  assert.equal(error.errorCode, 0xc000006d);
  const hash = ntlm.computeCredSspBindingHash(true, new Uint8Array(32), fromHex('3082'));
  const expected = nodeCrypto.createHash('sha256')
    .update(Buffer.concat([Buffer.from('CredSSP Client-To-Server Binding Hash\0'), Buffer.alloc(32), Buffer.from('3082', 'hex')]))
    .digest('hex');
  assert.equal(hex(hash), expected);
  assert.deepEqual(ntlm.parseUserDomain('CORP\\alice', ''), { domain: 'CORP', username: 'alice' });
});

test('CredSSP client completes NLA against an independent NTLMv2 server', async () => {
  const spki = nodeCrypto.randomBytes(270);
  const md5h = (key, data) => new Uint8Array(nodeCrypto.createHmac('md5', Buffer.from(key)).update(Buffer.from(data)).digest());
  const md5 = (data) => new Uint8Array(nodeCrypto.createHash('md5').update(Buffer.from(data)).digest());
  const cat = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));
  const serverChallenge = nodeCrypto.randomBytes(8);
  const timestamp = Buffer.alloc(8, 3);
  const avPairs = Buffer.from([2, 0, 4, 0, 0x44, 0, 0x4d, 0, 7, 0, 8, 0, ...timestamp, 0, 0, 0, 0]);
  const type2 = Buffer.alloc(56 + avPairs.length);
  Buffer.from('NTLMSSP\0').copy(type2, 0);
  type2.writeUInt32LE(2, 8);
  type2.writeUInt32LE(56, 16);
  type2.writeUInt32LE(0xe2898235, 20);
  serverChallenge.copy(type2, 24);
  type2.writeUInt16LE(avPairs.length, 40);
  type2.writeUInt16LE(avPairs.length, 42);
  type2.writeUInt32LE(56, 44);
  avPairs.copy(type2, 56);

  const sent = [];
  let type1;
  let server = null;
  const result = await new Promise((resolve, reject) => {
    const client = ntlm.createCredSspClient({
      subjectPublicKey: new Uint8Array(spki),
      username: 'CORP\\alice',
      password: 'p@ss',
      onSend(bytes) { sent.push(bytes); setTimeout(() => respond(bytes), 0); },
      onSuccess: () => resolve('ok'),
      onError: reject,
    });
    function respond(bytes) {
      try {
        const req = ntlm.decodeTsRequest(bytes);
        if (!server && !type1) {
          type1 = req.negoTokens[0];
          client.push(ntlm.encodeTsRequest({ version: 6, negoTokens: [type2] }));
          return;
        }
        if (!server) {
          const t3 = Buffer.from(req.negoTokens[0]);
          const field = (o) => t3.subarray(t3.readUInt32LE(o + 4), t3.readUInt32LE(o + 4) + t3.readUInt16LE(o));
          const nt = field(20);
          assert.equal(field(28).toString('utf16le'), 'CORP');
          assert.equal(field(36).toString('utf16le'), 'alice');
          assert.ok(field(12).equals(Buffer.alloc(24)), 'LM response is Z(24) when the server sent a timestamp');
          const key = ntlm.ntowfv2('p@ss', 'alice', 'CORP');
          const proof = md5h(key, cat(serverChallenge, nt.subarray(16)));
          assert.equal(hex(proof), hex(nt.subarray(0, 16)));
          const baseKey = md5h(key, proof);
          const exported = fast.createRc4(baseKey).update(field(52));
          const zeroMic = Buffer.from(t3);
          zeroMic.fill(0, 72, 88);
          assert.equal(hex(md5h(exported, cat(type1, type2, zeroMic))), hex(t3.subarray(72, 88)));
          const magic = (s) => md5(cat(exported, Buffer.from('session key to ' + s + ' key magic constant\0')));
          server = {
            cSeal: fast.createRc4(magic('client-to-server sealing')),
            sSeal: fast.createRc4(magic('server-to-client sealing')),
            cSign: magic('client-to-server signing'),
            sSign: magic('server-to-client signing'),
            cSeq: 0,
            sSeq: 0,
          };
          const unwrap = (token) => {
            const plain = server.cSeal.update(token.subarray(16));
            const checksum = server.cSeal.update(token.subarray(4, 12));
            const seq = Buffer.from(u32le(server.cSeq++));
            assert.equal(hex(checksum), hex(md5h(server.cSign, cat(seq, plain)).subarray(0, 8)));
            return plain;
          };
          server.unwrap = unwrap;
          const c2s = unwrap(req.pubKeyAuth);
          assert.equal(hex(c2s), hex(ntlm.computeCredSspBindingHash(true, req.clientNonce, spki)));
          const s2c = ntlm.computeCredSspBindingHash(false, req.clientNonce, spki);
          const seq = Buffer.from(u32le(server.sSeq++));
          const sealed = server.sSeal.update(s2c);
          const checksum = server.sSeal.update(md5h(server.sSign, cat(seq, s2c)).subarray(0, 8));
          client.push(ntlm.encodeTsRequest({ version: 6, pubKeyAuth: cat(Buffer.from(u32le(1)), checksum, seq, sealed) }));
          return;
        }
        const creds = server.unwrap(req.authInfo);
        assert.ok(Buffer.from(creds).includes(Buffer.from('p@ss', 'utf16le')));
      } catch (err) {
        reject(err);
      }
    }
    client.start();
  });
  assert.equal(result, 'ok');
  assert.equal(sent.length, 3);
});

test('CredSSP reports the server NTSTATUS for a wrong password', () => {
  const errors = [];
  const client = ntlm.createCredSspClient({
    subjectPublicKey: new Uint8Array(10),
    username: 'bob',
    password: 'x',
    onSend() {},
    onError: (e) => errors.push(e),
  });
  client.start();
  client.push(ntlm.encodeTsRequest({ version: 6, errorCode: 0xc000006d | 0 }));
  assert.match(errors[0].message, /STATUS_LOGON_FAILURE/);
});

// ------------------------------------------------------------------ codecs

function fbOf(w, h) {
  return new Uint32Array(w * h);
}

function rgbaAt(fb32, w, x, y) {
  const v = fb32[y * w + x];
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
}

test('interleaved RLE: color runs, color images, fg/bg images and first-line rules', () => {
  const fb = fbOf(8, 8);
  // 4x2 16bpp bitmap, bottom-up: first scanline (bottom row) = color run of red (0xf800) x4,
  // second scanline = REGULAR_FG_RUN of 4 with fgPel = white, XORed against the row below.
  const red = [0x00, 0xf8];
  const data = Uint8Array.from([0x60 | 4, ...red, 0x20 | 4]);
  const dirty = codecs.decodeBitmapUpdate(fb, 8, 8, {
    destLeft: 2, destTop: 3, destRight: 5, destBottom: 4, width: 4, height: 2, bpp: 16,
    flags: 0x0401, data,
  }, null);
  assert.deepEqual(dirty, { x: 2, y: 3, w: 4, h: 2 });
  assert.deepEqual(rgbaAt(fb, 8, 2, 4), [255, 0, 0, 255]);
  // 0xf800 ^ 0xffff = 0x07ff = cyan
  assert.deepEqual(rgbaAt(fb, 8, 5, 3), [0, 255, 255, 255]);

  // 24bpp: REGULAR_COLOR_IMAGE of 2 pixels then BLACK and WHITE special orders
  const fb2 = fbOf(4, 1);
  codecs.decodeBitmapUpdate(fb2, 4, 1, {
    destLeft: 0, destTop: 0, destRight: 3, destBottom: 0, width: 4, height: 1, bpp: 24, flags: 0x0401,
    data: Uint8Array.from([0x80 | 2, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0xfa, 0xf9]),
  }, null);
  assert.deepEqual(rgbaAt(fb2, 4, 0, 0), [0x30, 0x20, 0x10, 255]);
  assert.deepEqual(rgbaAt(fb2, 4, 1, 0), [0x60, 0x50, 0x40, 255]);
  assert.deepEqual(rgbaAt(fb2, 4, 2, 0), [0, 0, 0, 255]);
  assert.deepEqual(rgbaAt(fb2, 4, 3, 0), [255, 255, 255, 255]);

  // Background run after a background run inserts one foreground pixel (not on the first line)
  const fb3 = fbOf(2, 2);
  codecs.decodeBitmapUpdate(fb3, 2, 2, {
    destLeft: 0, destTop: 0, destRight: 1, destBottom: 1, width: 2, height: 2, bpp: 16, flags: 0x0401,
    // line 1: color image (2 px); line 2: BG run 1, BG run 1 -> second inserts fg (white XOR above)
    data: Uint8Array.from([0x80 | 2, 0x1f, 0x00, 0x1f, 0x00, 0x01, 0x01]),
  }, null);
  assert.deepEqual(rgbaAt(fb3, 2, 0, 1), [0, 0, 255, 255]); // bottom row blue
  assert.deepEqual(rgbaAt(fb3, 2, 0, 0), [0, 0, 255, 255]); // bg copies blue above
  assert.deepEqual(rgbaAt(fb3, 2, 1, 0), [255, 255, 0, 255]); // inserted fg: 0x001f ^ 0xffff = yellow
});

test('planar: raw and RLE planes with deltas produce the same picture', () => {
  const w = 4;
  const h = 2;
  const r = [10, 20, 30, 40, 50, 60, 70, 80];
  const g = [1, 2, 3, 4, 5, 6, 7, 8];
  const b = [200, 200, 200, 200, 100, 100, 100, 100];
  // Raw planes, no alpha (header: NA 0x20, CLL 0): planes are bottom-up like the bitmap
  const raw = Uint8Array.from([0x20, ...r, ...g, ...b, 0]);
  const fbRaw = fbOf(w, h);
  codecs.decodeBitmapUpdate(fbRaw, w, h, {
    destLeft: 0, destTop: 0, destRight: 3, destBottom: 1, width: w, height: h, bpp: 32, flags: 0x0401, data: raw,
  }, null);
  assert.deepEqual(rgbaAt(fbRaw, w, 0, 1), [10, 1, 200, 255]);
  assert.deepEqual(rgbaAt(fbRaw, w, 3, 0), [80, 8, 100, 255]);

  function encodePlane(plane) {
    const outBytes = [];
    for (let y = 0; y < h; y++) {
      const row = plane.slice(y * w, (y + 1) * w);
      let values = row;
      if (y > 0) {
        values = row.map((v, x) => {
          const d = (v - plane[(y - 1) * w + x]) << 24 >> 24;
          return d >= 0 ? d * 2 : (-d) * 2 - 1;
        });
      }
      outBytes.push((values.length << 4) | 0, ...values); // all raw, no run
    }
    return outBytes;
  }
  const rle = Uint8Array.from([0x30, ...encodePlane(r), ...encodePlane(g), ...encodePlane(b)]);
  const fbRle = fbOf(w, h);
  codecs.decodeBitmapUpdate(fbRle, w, h, {
    destLeft: 0, destTop: 0, destRight: 3, destBottom: 1, width: w, height: h, bpp: 32, flags: 0x0401, data: rle,
  }, null);
  assert.deepEqual(Array.from(fbRle), Array.from(fbRaw));
});

test('pointers decode XOR/AND masks bottom-up with transparency', () => {
  // 2x2 cursor, 24bpp: rows bottom-up, stride padded to even (6 bytes)
  const xor = Uint8Array.from([0, 0, 255, 0, 0, 0, /**/ 0, 255, 0, 255, 255, 255]);
  const and = Uint8Array.from([0x40, 0, /**/ 0x00, 0]);
  const cursor = codecs.decodePointerBitmap({ width: 2, height: 2, hotX: 1, hotY: 1, xorBpp: 24, xorMask: xor, andMask: and });
  assert.deepEqual(Array.from(cursor.rgba.subarray(0, 4)), [0, 255, 0, 255]); // top-left from second row
  assert.deepEqual(Array.from(cursor.rgba.subarray(8, 12)), [255, 0, 0, 255]); // bottom-left red
  assert.equal(cursor.rgba[15], 0); // bottom-right transparent (AND=1, black)
});

test('keyboard map: scancodes and shortcuts', () => {
  assert.deepEqual(keys.KEY.del, { code: 0x53, extended: true });
  assert.deepEqual(keys.charScancode('A'), { code: 0x1e, extended: false, shift: true });
  const cad = keys.chord(['ctrl', 'alt'], 'del', {});
  assert.deepEqual(cad.map((e) => [e.code, e.down]), [[0x1d, true], [0x38, true], [0x53, true], [0x53, false], [0x38, false], [0x1d, false]]);
});

// ------------------------------------------------------------------ mock RDP server

function u16le(v) { return [v & 0xff, (v >>> 8) & 0xff]; }
function u32le(v) { return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; }
function tpktOf(payload) {
  const len = payload.length + 4;
  return Buffer.concat([Buffer.from([3, 0, len >> 8, len & 0xff]), Buffer.from(payload)]);
}
function x224(payload) {
  return tpktOf(Buffer.concat([Buffer.from([2, 0xf0, 0x80]), Buffer.from(payload)]));
}
function perLen(n) { return n < 0x80 ? [n] : [0x80 | (n >> 8), n & 0xff]; }
function berLen(n) { return n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff]; }
function sendDataIndication(channelId, payload) {
  return x224(Buffer.concat([Buffer.from([0x68, 0x00, 0x06, channelId >> 8, channelId & 0xff, 0x70, ...perLen(payload.length)]), Buffer.from(payload)]));
}

/** Frames TPKT and fast-path PDUs out of a byte stream. */
function framer(onPdu) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      let len;
      if (buf[0] === 3) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
      } else if (buf[1] & 0x80) {
        if (buf.length < 3) return;
        len = ((buf[1] & 0x7f) << 8) | buf[2];
      } else len = buf[1];
      if (buf.length < len) return;
      const pdu = buf.subarray(0, len);
      buf = buf.subarray(len);
      onPdu(pdu);
    }
  };
}

function proprietaryCert(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  const modBE = Buffer.from(jwk.n, 'base64url');
  const expBE = Buffer.from(jwk.e, 'base64url');
  const modLE = Buffer.concat([Buffer.from(modBE).reverse(), Buffer.alloc(8)]);
  const exp = Buffer.alloc(4);
  Buffer.from(expBE).reverse().copy(exp);
  const blob = Buffer.concat([Buffer.from('RSA1'), Buffer.from(u32le(modLE.length)), Buffer.from(u32le(modBE.length * 8)),
    Buffer.from(u32le(modBE.length - 1)), exp, modLE]);
  return Buffer.concat([Buffer.from(u32le(1)), Buffer.from(u32le(1)), Buffer.from(u32le(1)), Buffer.from(u16le(6)),
    Buffer.from(u16le(blob.length)), blob, Buffer.from(u16le(8)), Buffer.from(u16le(72)), Buffer.alloc(72)]);
}

/**
 * A mock RDP server. `mode` is 'tls' or 'rdp' (Standard RDP Security, 128-bit RC4).
 * Records what the client sent in `seen`.
 */
function mockServer(mode) {
  const seen = { protocols: null, core: null, info: null, joins: [], confirmActive: false, input: [], clipboard: [], layout: null, fontList: false };
  const rsa = mode === 'rdp' ? nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 }) : null;
  const serverRandom = nodeCrypto.randomBytes(32);
  let sec = null;
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    let out = (b) => socket.write(b);
    let decryptIn = (payload) => payload;
    const wrapOut = (payload) => {
      if (!sec) return Buffer.from(payload);
      const mac = sec.sign(new Uint8Array(payload));
      const enc = sec.decrypt(new Uint8Array(payload)); // server encrypt = client decrypt key stream
      return Buffer.concat([Buffer.from([0x08, 0, 0, 0]), Buffer.from(mac), Buffer.from(enc)]);
    };
    const io = (payload) => out(sendDataIndication(1003, wrapOut(payload)));
    const channel = (id, body) => out(sendDataIndication(id, wrapOut(Buffer.concat([Buffer.from(u32le(body.length)), Buffer.from(u32le(3)), Buffer.from(body)]))));
    const shareData = (type2, body) => {
      const total = 18 + body.length;
      io(Buffer.concat([Buffer.from([...u16le(total), 0x17, 0, ...u16le(1002), ...u32le(0x103ea), 0, 1, ...u16le(body.length + 4), type2, 0, 0, 0]), Buffer.from(body)]));
    };
    const fastPath = (code, body) => {
      const update = Buffer.concat([Buffer.from([code, ...u16le(body.length)]), Buffer.from(body)]);
      let payload = update;
      let header = 0;
      if (sec) {
        payload = Buffer.concat([Buffer.from(sec.sign(new Uint8Array(update))), Buffer.from(sec.decrypt(new Uint8Array(update)))]);
        header = 0x80;
      }
      const total = payload.length + 3;
      out(Buffer.concat([Buffer.from([header, 0x80 | (total >> 8), total & 0xff]), payload]));
    };

    function onPdu(pdu) {
      if (pdu[0] !== 3) {
        // fast-path input
        let body = pdu.subarray(pdu[1] & 0x80 ? 3 : 2);
        if (pdu[0] & 0x80) body = Buffer.from(sec.encrypt(new Uint8Array(body.subarray(8))));
        seen.input.push({ count: pdu[0] >> 2, body: Buffer.from(body) });
        return;
      }
      const mcs = pdu.subarray(7);
      if (mcs[0] === 0x7f && mcs[1] === 0x65) {
        const at = mcs.indexOf(Buffer.from('Duca'));
        let p = at + 4;
        p += mcs[p] & 0x80 ? 2 : 1;
        seen.core = { width: mcs.readUInt16LE(p + 8), height: mcs.readUInt16LE(p + 10), selected: mcs.readUInt32LE(p + 212) };
        const net = Buffer.from([...u16le(0x0c03), ...u16le(12), ...u16le(1003), ...u16le(2), ...u16le(1004), ...u16le(1005)]);
        let security;
        if (mode === 'rdp') {
          const cert = proprietaryCert(rsa.publicKey);
          security = Buffer.concat([Buffer.from(u16le(0x0c02)), Buffer.from(u16le(20 + 32 + cert.length)), Buffer.from(u32le(2)), Buffer.from(u32le(2)),
            Buffer.from(u32le(32)), Buffer.from(u32le(cert.length)), serverRandom, cert]);
        } else {
          security = Buffer.from([...u16le(0x0c02), ...u16le(12), ...u32le(0), ...u32le(0)]);
        }
        const blocks = Buffer.concat([Buffer.from([...u16le(0x0c01), ...u16le(12), ...u32le(0x00080004), ...u32le(seen.protocols)]), security, net]);
        const gcc = Buffer.concat([Buffer.from([0x00, 0x05, 0x00, 0x14, 0x7c, 0x00, 0x01, 0x2a, 0x14, 0x76, 0x0a, 0x01, 0x01, 0x00, 0x01, 0xc0, 0x00]),
          Buffer.from('McDn'), Buffer.from(perLen(blocks.length)), blocks]);
        const params = Buffer.from([0x30, 0x1a, 2, 1, 34, 2, 1, 3, 2, 1, 0, 2, 1, 1, 2, 1, 0, 2, 1, 1, 2, 3, 0, 0xff, 0xf8, 2, 1, 2]);
        const body = Buffer.concat([Buffer.from([0x0a, 1, 0, 2, 1, 0]), params, Buffer.from([0x04, ...berLen(gcc.length)]), gcc]);
        out(x224(Buffer.concat([Buffer.from([0x7f, 0x66, ...berLen(body.length)]), body])));
        return;
      }
      const type = mcs[0] >> 2;
      if (type === 1) return; // erect domain
      if (type === 10) { out(x224([0x2e, 0, 0, 6])); return; }
      if (type === 14) {
        const id = mcs.readUInt16BE(3);
        seen.joins.push(id);
        out(x224([0x3e, 0, 0, 6, id >> 8, id & 0xff, id >> 8, id & 0xff]));
        return;
      }
      if (type !== 25) return;
      const channelId = mcs.readUInt16BE(3);
      let p = 6 + (mcs[6] & 0x80 ? 2 : 1);
      let payload = mcs.subarray(p);
      if (mode === 'rdp' && channelId === 1003 && payload.readUInt16LE(0) & 0x0001) {
        const len = payload.readUInt32LE(4);
        const encrypted = Buffer.from(payload.subarray(8, 8 + len - 8)).reverse();
        const clientRandom = Buffer.from(nodeCrypto.privateDecrypt({ key: rsa.privateKey, padding: nodeCrypto.constants.RSA_NO_PADDING }, encrypted)).reverse().subarray(0, 32);
        sec = rdp.createStandardSecurity(2, new Uint8Array(clientRandom), new Uint8Array(serverRandom));
        return;
      }
      let flags = 0;
      if (mode === 'rdp' || (channelId === 1003 && !seen.info)) {
        flags = payload.readUInt16LE(0);
        payload = payload.subarray(4);
        if (flags & 0x0008) payload = Buffer.from(sec.encrypt(new Uint8Array(payload.subarray(8))));
      }
      if (channelId === 1003 && (flags & 0x0040)) {
        const cbDomain = payload.readUInt16LE(8);
        const cbUser = payload.readUInt16LE(10);
        const cbPass = payload.readUInt16LE(12);
        const user = payload.subarray(18 + cbDomain + 2, 18 + cbDomain + 2 + cbUser).toString('utf16le');
        const pass = payload.subarray(18 + cbDomain + cbUser + 4, 18 + cbDomain + cbUser + 4 + cbPass).toString('utf16le');
        seen.info = { user, pass, flags: payload.readUInt32LE(4) };
        const license = Buffer.from([0xff, 0x03, ...u16le(16), ...u32le(7), ...u32le(2), ...u16le(4), ...u16le(0)]);
        out(sendDataIndication(1003, sec ? Buffer.concat([Buffer.from([0x88, 0, 0, 0]), Buffer.from(sec.sign(new Uint8Array(license))), Buffer.from(sec.decrypt(new Uint8Array(license)))])
          : Buffer.concat([Buffer.from([0x80, 0, 0, 0]), license])));
        // Demand Active: bitmap 800x600, input with fast-path + unicode
        const bitmap = Buffer.alloc(28);
        bitmap.writeUInt16LE(2, 0); bitmap.writeUInt16LE(28, 2); bitmap.writeUInt16LE(32, 4);
        bitmap.writeUInt16LE(800, 12); bitmap.writeUInt16LE(600, 14);
        const input = Buffer.alloc(88);
        input.writeUInt16LE(13, 0); input.writeUInt16LE(88, 2); input.writeUInt16LE(0x0135, 4);
        const caps = Buffer.concat([bitmap, input]);
        const body = Buffer.concat([Buffer.from([...u32le(0x103ea), ...u16le(4), ...u16le(caps.length + 4)]), Buffer.from('RDP\0'), Buffer.from([...u16le(2), 0, 0]), caps]);
        io(Buffer.concat([Buffer.from([...u16le(6 + body.length), 0x11, 0, ...u16le(1002)]), body]));
        return;
      }
      if (channelId === 1003) {
        const pduType = payload.readUInt16LE(2) & 0x0f;
        if (pduType === 3) { seen.confirmActive = true; return; }
        if (pduType === 7 && payload[14] === 39) {
          seen.fontList = true;
          shareData(40, Buffer.from([0, 0, 0, 0, 3, 0, 4, 0]));
          // 2x1 raw 32bpp bitmap at (10,20): blue, white (BGRA)
          const rect = Buffer.from([...u16le(10), ...u16le(20), ...u16le(11), ...u16le(20), ...u16le(2), ...u16le(1), ...u16le(32), ...u16le(0), ...u16le(8),
            255, 0, 0, 0, 255, 255, 255, 0]);
          fastPath(1, Buffer.concat([Buffer.from([...u16le(1), ...u16le(1)]), rect]));
          // RLE 16bpp color run 4x1 green at (0,0)
          const rle = Buffer.from([...u16le(0), ...u16le(0), ...u16le(3), ...u16le(0), ...u16le(4), ...u16le(1), ...u16le(16), ...u16le(0x0401), ...u16le(3),
            0x64, 0xe0, 0x07]);
          fastPath(1, Buffer.concat([Buffer.from([...u16le(1), ...u16le(1)]), rle]));
          fastPath(8, Buffer.from([...u16le(100), ...u16le(50)]));
          // clipboard capabilities (long format names), monitor ready, display control channel
          channel(1004, Buffer.from([7, 0, 0, 0, ...u32le(16), ...u16le(1), 0, 0, ...u16le(1), ...u16le(12), ...u32le(2), ...u32le(2)]));
          channel(1004, Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]));
          channel(1005, Buffer.from([0x50, 0x00, 0x02, 0x00]));
          const name = Buffer.from('Microsoft::Windows::RDS::DisplayControl\0');
          channel(1005, Buffer.concat([Buffer.from([0x10, 0x07]), name]));
          channel(1005, Buffer.from([0x30, 0x07, ...u32le(5), ...u32le(20), ...u32le(16), ...u32le(8192), ...u32le(8192)]));
          return;
        }
        return;
      }
      // static channel chunk
      const body = payload.subarray(8);
      if (channelId === 1004) {
        const msgType = body.readUInt16LE(0);
        seen.clipboard.push(msgType);
        if (msgType === 2 && seen.clipboard.filter((t) => t === 2).length === 1) {
          // client format list -> answer, then announce remote unicode text
          channel(1004, Buffer.from([3, 0, 1, 0, 0, 0, 0, 0]));
          const fmt = Buffer.concat([Buffer.from(u32le(13)), Buffer.alloc(2)]);
          channel(1004, Buffer.concat([Buffer.from([2, 0, 0, 0, ...u32le(fmt.length)]), fmt]));
        } else if (msgType === 2) {
          // the phone announced its clipboard: ask for it
          channel(1004, Buffer.from([3, 0, 1, 0, 0, 0, 0, 0]));
          channel(1004, Buffer.from([4, 0, 0, 0, ...u32le(4), ...u32le(13)]));
        } else if (msgType === 5) {
          seen.phoneClipboard = body.subarray(8, 8 + body.readUInt32LE(4)).toString('utf16le');
        } else if (msgType === 4) {
          const text = Buffer.from('hello 剪贴板\r\nline\0', 'utf16le');
          channel(1004, Buffer.concat([Buffer.from([5, 0, 1, 0, ...u32le(text.length)]), text]));
        }
      } else if (channelId === 1005 && body[0] >> 4 === 3) {
        const pduBody = body.subarray(2);
        if (pduBody.readUInt32LE(0) === 2) seen.layout = { width: pduBody.readUInt32LE(28), height: pduBody.readUInt32LE(32) };
      }
    }

    const feed = framer(onPdu);
    let wrapped = false;
    socket.on('data', function first(chunk) {
      if (wrapped) return;
      const pdu = Buffer.from(chunk);
      seen.protocols = pdu.readUInt32LE(pdu.length - 4);
      const selected = mode === 'tls' ? 1 : 0;
      socket.write(tpktOf([0x0e, 0xd0, 0, 0, 0x12, 0x34, 0, 0x02, 0x1f, ...u16le(8), ...u32le(selected)]));
      if (mode === 'tls') {
        wrapped = true;
        socket.removeListener('data', first);
        const { key, cert } = serverPki();
        const secure = new tls.TLSSocket(socket, { isServer: true, key, cert, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' });
        secure.on('error', () => {});
        out = (b) => secure.write(b);
        secure.on('data', feed);
      } else {
        socket.removeListener('data', first);
        socket.on('data', feed);
      }
    });
    void decryptIn;
  });
  return { server, seen };
}

async function runSession(mode) {
  const { server, seen } = mockServer(mode);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const events = { frames: [], pointer: null, clipboard: null, ready: false, resized: null, cert: null };
  const socket = net.connect(port, '127.0.0.1');
  let session;
  const flush = () => {
    const outBytes = session.takeOutput();
    if (outBytes.length) socket.write(Buffer.from(outBytes));
  };
  const pump = () => {
    while (session.pending()) session.work(50);
    flush();
  };
  const done = new Promise((resolve, reject) => {
    session = rdp.createSession({
      username: 'alice',
      password: 's3cret',
      security: mode === 'tls' ? 'tls' : 'auto',
      width: 1024,
      height: 768,
      quality: 'balanced',
      onCertificate(info) { events.cert = info; return Promise.resolve(true); },
      onWake: flush,
      onResize(w, h) { events.resized = [w, h]; },
      onFrame(x, y, w, h) { events.frames.push([x, y, w, h]); },
      onPointerPosition(x, y) { events.pointer = [x, y]; },
      onClipboard(text) { events.clipboard = text; },
      onReady() {
        events.ready = true;
      },
      onError(err) { reject(err); },
    });
    socket.on('connect', () => { session.start(); flush(); });
    socket.on('data', (d) => { session.push(new Uint8Array(d)); pump(); });
    socket.on('error', reject);
    const check = setInterval(() => {
      if (events.ready && events.clipboard && session.displayControl && !events.resizeSent) {
        events.resizeSent = true;
        session.mouseMove(5, 6);
        session.mouseMove(7, 8); // coalesced
        session.mouseButton(7, 8, 'left', true);
        session.wheel(7, 8, -40, false);
        session.unicode(0x4f60);
        session.scancode(0x1c, false, true);
        session.clipboard('from phone');
        assert.equal(session.resize(1281, 721), true);
        flush();
      }
      if (seen.layout && seen.input.length && seen.clipboard.includes(5)) {
        clearInterval(check);
        resolve();
      }
    }, 20);
    setTimeout(() => { clearInterval(check); reject(new Error('timeout; seen=' + JSON.stringify({ ...seen, input: seen.input.length }) + ' events=' + JSON.stringify(events))); }, 8000);
  });
  try {
    await done;
  } finally {
    session.disconnect();
    flush();
    socket.destroy();
    server.close();
  }
  return { seen, events, session };
}

test('a whole session over TLS: activation, bitmaps, pointer, input, clipboard and resize', async () => {
  const { seen, events, session } = await runSession('tls');
  assert.equal(seen.protocols, 1);
  assert.deepEqual(seen.core, { width: 1024, height: 768, selected: 1 });
  assert.deepEqual(seen.joins, [1007, 1003, 1004, 1005]);
  assert.equal(seen.info.user, 'alice');
  assert.equal(seen.info.pass, 's3cret');
  assert.ok(seen.confirmActive && seen.fontList);
  assert.equal(events.cert.subject, 'WIN-RDP-TEST');
  assert.deepEqual(events.resized, [800, 600]);
  assert.equal(session.protocol, 'TLS');
  assert.deepEqual(rgbaAt(session.fb32, 800, 10, 20), [0, 0, 255, 255]);
  assert.deepEqual(rgbaAt(session.fb32, 800, 11, 20), [255, 255, 255, 255]);
  assert.deepEqual(rgbaAt(session.fb32, 800, 3, 0), [0, 255, 0, 255]);
  assert.deepEqual(events.pointer, [100, 50]);
  assert.equal(events.clipboard, 'hello 剪贴板\nline');
  assert.deepEqual(seen.layout, { width: 1280, height: 721 });
  const all = Buffer.concat(seen.input.map((e) => e.body));
  // first event after activation is a sync; the two moves collapse into one
  assert.equal(all[0], 0x60);
  const moves = [];
  for (let i = 0; i + 7 <= all.length; i++) if (all[i] === 0x20 && all.readUInt16LE(i + 1) === 0x0800) moves.push([all.readUInt16LE(i + 3), all.readUInt16LE(i + 5)]);
  assert.deepEqual(moves, [[7, 8]]);
  assert.ok(all.includes(Buffer.from([0x80, 0x60, 0x4f])));
  assert.ok(seen.clipboard.includes(7) && seen.clipboard.includes(3));
  assert.equal(seen.phoneClipboard, 'from phone\0');
});

test('a whole session with Standard RDP Security (RSA key exchange, RC4 + MAC both ways)', async () => {
  const { seen, events, session } = await runSession('rdp');
  assert.equal(session.protocol, 'RDP');
  assert.equal(seen.info.user, 'alice');
  assert.deepEqual(events.resized, [800, 600]);
  assert.deepEqual(rgbaAt(session.fb32, 800, 10, 20), [0, 0, 255, 255]);
  assert.equal(events.clipboard, 'hello 剪贴板\nline');
  assert.deepEqual(seen.layout, { width: 1280, height: 721 });
  assert.ok(seen.input.length > 0);
});

test('negotiation failures are reported with their code', () => {
  const errors = [];
  const session = rdp.createSession({ onError: (e) => errors.push(e) });
  session.start();
  session.takeOutput();
  session.push(Uint8Array.from([3, 0, 0, 19, 14, 0xd0, 0, 0, 0, 0, 0, 3, 0, 8, 0, 2, 0, 0, 0]));
  session.work(10);
  assert.equal(errors[0].code, 'neg_2');
});

test('NTLMv2 currentFiletimeBytes computes exact 64-bit FILETIME without BigInt', () => {
  const sampleMs = 1798190000000;
  const got = ntlm.currentFiletimeBytes(sampleMs);
  assert.equal(got.length, 8);
  const expected = (BigInt(sampleMs) + 11644473600000n) * 10000n;
  const want = new Uint8Array(8);
  let v = expected;
  for (let i = 0; i < 8; i++) {
    want[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  assert.deepEqual(got, want);
});
