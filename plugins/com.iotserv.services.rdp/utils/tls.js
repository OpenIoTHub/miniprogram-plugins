'use strict';

// Pure-JS TLS 1.2 (RFC 5246) client engine for RDP STARTTLS (PROTOCOL_SSL & PROTOCOL_HYBRID).
// Supports ECDHE (X25519 & secp256r1 / NIST P-256) and RSA key exchange,
// ChaCha20-Poly1305 (RFC 7905), AES-128/256-GCM (RFC 5288), and AES-128/256-CBC,
// Extended Master Secret (RFC 7627), and Renegotiation Info (RFC 5746).

const cryptoFast = require('./crypto_fast.js');
const asn1 = require('./asn1.js');

const CONTENT_CHANGE_CIPHER_SPEC = 20;
const CONTENT_ALERT = 21;
const CONTENT_HANDSHAKE = 22;
const CONTENT_APPLICATION_DATA = 23;

const HS_CLIENT_HELLO = 1;
const HS_SERVER_HELLO = 2;
const HS_NEW_SESSION_TICKET = 4;
const HS_CERTIFICATE = 11;
const HS_SERVER_KEY_EXCHANGE = 12;
const HS_CERTIFICATE_REQUEST = 13;
const HS_SERVER_HELLO_DONE = 14;
const HS_CLIENT_KEY_EXCHANGE = 16;
const HS_FINISHED = 20;

const MAX_TLS_PLAIN_CHUNK = 16384;

const CIPHER_SUITES = {
  0xcca8: { name: 'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256', kex: 'ecdhe', mode: 'chacha', keyLen: 32, fixedIvLen: 12, macLen: 0, prf: 'sha256' },
  0xcca9: { name: 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256', kex: 'ecdhe', mode: 'chacha', keyLen: 32, fixedIvLen: 12, macLen: 0, prf: 'sha256' },
  0xc02f: { name: 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', kex: 'ecdhe', mode: 'gcm', keyLen: 16, fixedIvLen: 4, macLen: 0, prf: 'sha256' },
  0xc02b: { name: 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', kex: 'ecdhe', mode: 'gcm', keyLen: 16, fixedIvLen: 4, macLen: 0, prf: 'sha256' },
  0xc030: { name: 'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384', kex: 'ecdhe', mode: 'gcm', keyLen: 32, fixedIvLen: 4, macLen: 0, prf: 'sha384' },
  0xc02c: { name: 'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384', kex: 'ecdhe', mode: 'gcm', keyLen: 32, fixedIvLen: 4, macLen: 0, prf: 'sha384' },
  0xc027: { name: 'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256', kex: 'ecdhe', mode: 'cbc', keyLen: 16, fixedIvLen: 0, macLen: 32, macHash: 'sha256', prf: 'sha256' },
  0xc013: { name: 'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA', kex: 'ecdhe', mode: 'cbc', keyLen: 16, fixedIvLen: 0, macLen: 20, macHash: 'sha1', prf: 'sha256' },
  0xc014: { name: 'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA', kex: 'ecdhe', mode: 'cbc', keyLen: 32, fixedIvLen: 0, macLen: 20, macHash: 'sha1', prf: 'sha256' },
  0x009c: { name: 'TLS_RSA_WITH_AES_128_GCM_SHA256', kex: 'rsa', mode: 'gcm', keyLen: 16, fixedIvLen: 4, macLen: 0, prf: 'sha256' },
  0x009d: { name: 'TLS_RSA_WITH_AES_256_GCM_SHA384', kex: 'rsa', mode: 'gcm', keyLen: 32, fixedIvLen: 4, macLen: 0, prf: 'sha384' },
  0x003c: { name: 'TLS_RSA_WITH_AES_128_CBC_SHA256', kex: 'rsa', mode: 'cbc', keyLen: 16, fixedIvLen: 0, macLen: 32, macHash: 'sha256', prf: 'sha256' },
  0x002f: { name: 'TLS_RSA_WITH_AES_128_CBC_SHA', kex: 'rsa', mode: 'cbc', keyLen: 16, fixedIvLen: 0, macLen: 20, macHash: 'sha1', prf: 'sha256' },
  0x0035: { name: 'TLS_RSA_WITH_AES_256_CBC_SHA', kex: 'rsa', mode: 'cbc', keyLen: 32, fixedIvLen: 0, macLen: 20, macHash: 'sha1', prf: 'sha256' },
};

const SUITE_ORDER = [
  0xcca8, 0xcca9,
  0xc02f, 0xc02b,
  0xc030, 0xc02c,
  0xc027, 0xc013, 0xc014,
  0x009c, 0x009d,
  0x003c, 0x002f, 0x0035,
];

const ALERT_NAMES = {
  0: 'close_notify',
  10: 'unexpected_message',
  20: 'bad_record_mac',
  40: 'handshake_failure',
  42: 'bad_certificate',
  47: 'illegal_parameter',
  48: 'unknown_ca',
  49: 'access_denied',
  50: 'decode_error',
  51: 'decrypt_error',
  70: 'protocol_version',
  71: 'insufficient_security',
  80: 'internal_error',
};

function isDnsHostname(host) {
  if (!host || typeof host !== 'string') return false;
  const h = host.trim().toLowerCase();
  if (!h || h === 'localhost' || h.indexOf(':') >= 0) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false;
  return /^[a-z0-9.-]+$/.test(h);
}

function writeSeq64BE(buf, offset, seqHi, seqLo) {
  buf[offset] = (seqHi >>> 24) & 0xff;
  buf[offset + 1] = (seqHi >>> 16) & 0xff;
  buf[offset + 2] = (seqHi >>> 8) & 0xff;
  buf[offset + 3] = seqHi & 0xff;
  buf[offset + 4] = (seqLo >>> 24) & 0xff;
  buf[offset + 5] = (seqLo >>> 16) & 0xff;
  buf[offset + 6] = (seqLo >>> 8) & 0xff;
  buf[offset + 7] = seqLo & 0xff;
}

function wrapHandshake(hsType, body) {
  const len = body.length;
  const out = new Uint8Array(4 + len);
  out[0] = hsType & 0xff;
  out[1] = (len >>> 16) & 0xff;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(body, 4);
  return out;
}

function wrapRecord(contentType, verMajor, verMinor, fragment) {
  const len = fragment.length;
  const out = new Uint8Array(5 + len);
  out[0] = contentType & 0xff;
  out[1] = verMajor & 0xff;
  out[2] = verMinor & 0xff;
  out[3] = (len >>> 8) & 0xff;
  out[4] = len & 0xff;
  out.set(fragment, 5);
  return out;
}

function buildExtension(type, data) {
  const out = new Uint8Array(4 + data.length);
  out[0] = (type >>> 8) & 0xff;
  out[1] = type & 0xff;
  out[2] = (data.length >>> 8) & 0xff;
  out[3] = data.length & 0xff;
  out.set(data, 4);
  return out;
}

function createRecordCipher(suite, macKey, encKey, fixedIv) {
  let seqHi = 0;
  let seqLo = 0;
  const gcm = suite.mode === 'gcm' ? cryptoFast.createAesGcm(encKey) : null;
  const cbc = suite.mode === 'cbc' ? cryptoFast.createAesCbc(encKey) : null;
  const macHashFn = suite.macHash === 'sha1' ? cryptoFast.sha1 : cryptoFast.sha256;

  function bumpSeq() {
    seqLo = (seqLo + 1) >>> 0;
    if (seqLo === 0) seqHi = (seqHi + 1) >>> 0;
  }

  return {
    seal(contentType, verMajor, verMinor, plaintext) {
      const aad = new Uint8Array(13);
      writeSeq64BE(aad, 0, seqHi, seqLo);
      aad[8] = contentType;
      aad[9] = verMajor;
      aad[10] = verMinor;
      aad[11] = (plaintext.length >>> 8) & 0xff;
      aad[12] = plaintext.length & 0xff;

      let fragment;
      if (suite.mode === 'gcm') {
        const explicitNonce = new Uint8Array(8);
        writeSeq64BE(explicitNonce, 0, seqHi, seqLo);
        const iv12 = new Uint8Array(12);
        iv12.set(fixedIv, 0);
        iv12.set(explicitNonce, 4);
        const sealed = gcm.encrypt(iv12, plaintext, aad);
        fragment = new Uint8Array(8 + sealed.length);
        fragment.set(explicitNonce, 0);
        fragment.set(sealed, 8);
      } else if (suite.mode === 'chacha') {
        const iv12 = new Uint8Array(fixedIv);
        const seqBytes = new Uint8Array(8);
        writeSeq64BE(seqBytes, 0, seqHi, seqLo);
        for (let i = 0; i < 8; i++) iv12[4 + i] ^= seqBytes[i];
        fragment = cryptoFast.chacha20poly1305.encrypt(encKey, iv12, plaintext, aad);
      } else {
        // TLS 1.2 CBC with explicit 16-byte random IV
        const macInput = new Uint8Array(13 + plaintext.length);
        macInput.set(aad, 0);
        macInput.set(plaintext, 13);
        const mac = cryptoFast.hmac(macHashFn, macKey, macInput);
        const totalNoPad = plaintext.length + mac.length;
        const padLen = 16 - (totalNoPad % 16); // 1..16 bytes, pad byte = padLen - 1
        const padVal = padLen - 1;
        const blockIn = new Uint8Array(totalNoPad + padLen);
        blockIn.set(plaintext, 0);
        blockIn.set(mac, plaintext.length);
        blockIn.fill(padVal, totalNoPad);
        const iv16 = cryptoFast.randomBytes(16);
        const encBlocks = cbc.encryptNoPad(iv16, blockIn);
        fragment = new Uint8Array(16 + encBlocks.length);
        fragment.set(iv16, 0);
        fragment.set(encBlocks, 16);
      }

      bumpSeq();
      return fragment;
    },

    open(contentType, verMajor, verMinor, fragment) {
      let plain;
      if (suite.mode === 'gcm') {
        if (fragment.length < 24) return null;
        const plainLen = fragment.length - 24;
        const aad = new Uint8Array(13);
        writeSeq64BE(aad, 0, seqHi, seqLo);
        aad[8] = contentType;
        aad[9] = verMajor;
        aad[10] = verMinor;
        aad[11] = (plainLen >>> 8) & 0xff;
        aad[12] = plainLen & 0xff;

        const iv12 = new Uint8Array(12);
        iv12.set(fixedIv, 0);
        iv12.set(fragment.subarray(0, 8), 4);
        plain = gcm.decrypt(iv12, fragment.subarray(8), aad);
        if (!plain) return null;
      } else if (suite.mode === 'chacha') {
        if (fragment.length < 16) return null;
        const plainLen = fragment.length - 16;
        const aad = new Uint8Array(13);
        writeSeq64BE(aad, 0, seqHi, seqLo);
        aad[8] = contentType;
        aad[9] = verMajor;
        aad[10] = verMinor;
        aad[11] = (plainLen >>> 8) & 0xff;
        aad[12] = plainLen & 0xff;

        const iv12 = new Uint8Array(fixedIv);
        const seqBytes = new Uint8Array(8);
        writeSeq64BE(seqBytes, 0, seqHi, seqLo);
        for (let i = 0; i < 8; i++) iv12[4 + i] ^= seqBytes[i];
        plain = cryptoFast.chacha20poly1305.decrypt(encKey, iv12, fragment, aad);
        if (!plain) return null;
      } else {
        // TLS 1.2 CBC
        if (fragment.length < 32 || (fragment.length & 15) !== 0) return null;
        const iv16 = fragment.subarray(0, 16);
        const dec = cbc.decryptNoPad(iv16, fragment.subarray(16));
        const padVal = dec[dec.length - 1];
        const padLen = padVal + 1;
        if (padLen > dec.length || dec.length - padLen < suite.macLen) return null;
        let padDiff = 0;
        for (let i = dec.length - padLen; i < dec.length; i++) {
          padDiff |= dec[i] ^ padVal;
        }
        if (padDiff !== 0) return null;
        const plainLen = dec.length - padLen - suite.macLen;
        const candidate = dec.subarray(0, plainLen);
        const gotMac = dec.subarray(plainLen, plainLen + suite.macLen);

        const macInput = new Uint8Array(13 + plainLen);
        writeSeq64BE(macInput, 0, seqHi, seqLo);
        macInput[8] = contentType;
        macInput[9] = verMajor;
        macInput[10] = verMinor;
        macInput[11] = (plainLen >>> 8) & 0xff;
        macInput[12] = plainLen & 0xff;
        macInput.set(candidate, 13);
        const expectedMac = cryptoFast.hmac(macHashFn, macKey, macInput);
        if (!cryptoFast.constantTimeEqual(gotMac, expectedMac)) return null;
        plain = new Uint8Array(candidate);
      }

      bumpSeq();
      return plain;
    },
  };
}

function createTlsClient(options) {
  const opts = options || {};
  const serverName = opts.serverName || '';
  const onSend = opts.onSend || function () {};
  const onHandshake = opts.onHandshake || function () {};
  const onData = opts.onData || function () {};
  const onError = opts.onError || function () {};

  let rxBuf = new Uint8Array(0);
  let hsBuf = new Uint8Array(0);
  const transcriptParts = [];

  let clientRandom = null;
  let serverRandom = null;
  let verMajor = 3;
  let verMinor = 3;
  let suite = null;
  let suiteId = 0;
  let extendedMasterSecret = false;
  let peerCert = null;
  let serverEcdhe = null;
  let certRequested = false;
  let masterSecret = null;
  let prfHashFn = cryptoFast.sha256;

  let sendCipher = null;
  let recvCipher = null;
  let serverCipherActive = false;
  let pendingServerCipher = null;
  let established = false;
  let failed = false;

  function fail(msg) {
    if (failed) return;
    failed = true;
    onError(new Error(msg));
  }

  function addTranscript(hsBytes) {
    transcriptParts.push(new Uint8Array(hsBytes));
  }

  function transcriptHash() {
    const h = prfHashFn.create();
    for (let i = 0; i < transcriptParts.length; i++) h.update(transcriptParts[i]);
    return h.digest();
  }

  function start() {
    clientRandom = cryptoFast.randomBytes(32);
    const ts = Math.floor(Date.now() / 1000) >>> 0;
    clientRandom[0] = (ts >>> 24) & 0xff;
    clientRandom[1] = (ts >>> 16) & 0xff;
    clientRandom[2] = (ts >>> 8) & 0xff;
    clientRandom[3] = ts & 0xff;

    const suitesBuf = new Uint8Array(2 + SUITE_ORDER.length * 2);
    suitesBuf[0] = ((SUITE_ORDER.length * 2) >>> 8) & 0xff;
    suitesBuf[1] = (SUITE_ORDER.length * 2) & 0xff;
    for (let i = 0; i < SUITE_ORDER.length; i++) {
      suitesBuf[2 + i * 2] = (SUITE_ORDER[i] >>> 8) & 0xff;
      suitesBuf[3 + i * 2] = SUITE_ORDER[i] & 0xff;
    }

    const exts = [];
    if (isDnsHostname(serverName)) {
      const nameBytes = cryptoFast.utf8Encode(serverName);
      const sni = new Uint8Array(5 + nameBytes.length);
      const listLen = 3 + nameBytes.length;
      sni[0] = (listLen >>> 8) & 0xff;
      sni[1] = listLen & 0xff;
      sni[2] = 0x00; // host_name
      sni[3] = (nameBytes.length >>> 8) & 0xff;
      sni[4] = nameBytes.length & 0xff;
      sni.set(nameBytes, 5);
      exts.push(buildExtension(0x0000, sni));
    }
    // supported_groups: x25519 (0x001d), secp256r1 (0x0017)
    exts.push(buildExtension(0x000a, Uint8Array.of(0x00, 0x04, 0x00, 0x1d, 0x00, 0x17)));
    // ec_point_formats: uncompressed (0)
    exts.push(buildExtension(0x000b, Uint8Array.of(0x01, 0x00)));
    // signature_algorithms
    exts.push(buildExtension(0x000d, Uint8Array.of(
      0x00, 0x14,
      0x04, 0x01, 0x05, 0x01, 0x06, 0x01, 0x02, 0x01,
      0x08, 0x04, 0x08, 0x05, 0x08, 0x06,
      0x04, 0x03, 0x05, 0x03, 0x02, 0x03,
    )));
    // extended_master_secret (RFC 7627)
    exts.push(buildExtension(0x0017, new Uint8Array(0)));
    // renegotiation_info (RFC 5746)
    exts.push(buildExtension(0xff01, Uint8Array.of(0x00)));

    const extPayload = cryptoFast.concatBytes(exts);
    const extLen = Uint8Array.of((extPayload.length >>> 8) & 0xff, extPayload.length & 0xff);

    const body = cryptoFast.concatBytes([
      Uint8Array.of(0x03, 0x03), // TLS 1.2
      clientRandom,
      Uint8Array.of(0x00),       // session_id length = 0
      suitesBuf,
      Uint8Array.of(0x01, 0x00), // compression: null
      extLen,
      extPayload,
    ]);

    const hs = wrapHandshake(HS_CLIENT_HELLO, body);
    addTranscript(hs);
    onSend(wrapRecord(CONTENT_HANDSHAKE, 0x03, 0x01, hs));
  }

  function parseServerHello(body) {
    if (body.length < 38) throw new Error('TLS ServerHello too short');
    verMajor = body[0];
    verMinor = body[1];
    if (verMajor !== 3 || verMinor !== 3) {
      throw new Error('Unsupported TLS version ' + verMajor + '.' + verMinor + ' (TLS 1.2 required)');
    }
    serverRandom = body.slice(2, 34);
    const sidLen = body[34];
    let pos = 35 + sidLen;
    if (pos + 3 > body.length) throw new Error('TLS ServerHello truncated');
    suiteId = (body[pos] << 8) | body[pos + 1];
    suite = CIPHER_SUITES[suiteId];
    if (!suite) {
      throw new Error('Unsupported TLS cipher suite 0x' + suiteId.toString(16));
    }
    prfHashFn = suite.prf === 'sha384' ? cryptoFast.sha384 : cryptoFast.sha256;
    pos += 3; // suite (2) + compression (1)

    extendedMasterSecret = false;
    if (pos + 2 <= body.length) {
      const extTotal = (body[pos] << 8) | body[pos + 1];
      pos += 2;
      const end = Math.min(body.length, pos + extTotal);
      while (pos + 4 <= end) {
        const extType = (body[pos] << 8) | body[pos + 1];
        const extLen = (body[pos + 2] << 8) | body[pos + 3];
        pos += 4;
        if (extType === 0x0017) extendedMasterSecret = true;
        pos += extLen;
      }
    }
  }

  function parseCertificate(body) {
    if (body.length < 6) throw new Error('TLS Certificate message too short');
    const listLen = (body[0] << 16) | (body[1] << 8) | body[2];
    if (listLen < 3 || 3 + listLen > body.length) throw new Error('TLS Certificate list truncated');
    const certLen = (body[3] << 16) | (body[4] << 8) | body[5];
    if (certLen <= 0 || 6 + certLen > body.length) throw new Error('TLS leaf certificate truncated');
    const leafDer = body.slice(6, 6 + certLen);
    peerCert = asn1.parseX509Certificate(leafDer);
  }

  function parseServerKeyExchange(body) {
    if (!suite || suite.kex !== 'ecdhe') return;
    if (body.length < 4 || body[0] !== 0x03) {
      throw new Error('TLS ECDHE ServerKeyExchange expected named_curve');
    }
    const curveId = (body[1] << 8) | body[2];
    const pubLen = body[3];
    if (4 + pubLen > body.length) throw new Error('TLS ServerKeyExchange public key truncated');
    const pubKey = body.slice(4, 4 + pubLen);
    serverEcdhe = { curveId, pubKey };
  }

  function completeClientFlight() {
    if (!suite || !peerCert) {
      throw new Error('TLS ServerHelloDone missing cipher suite or certificate');
    }

    const flightRecords = [];

    if (certRequested) {
      // Empty Certificate list (00 00 00)
      const emptyCertHs = wrapHandshake(HS_CERTIFICATE, Uint8Array.of(0x00, 0x00, 0x00));
      addTranscript(emptyCertHs);
      flightRecords.push(wrapRecord(CONTENT_HANDSHAKE, verMajor, verMinor, emptyCertHs));
    }

    let preMasterSecret;
    let ckeBody;

    if (suite.kex === 'ecdhe') {
      if (!serverEcdhe) throw new Error('TLS ECDHE missing ServerKeyExchange');
      if (serverEcdhe.curveId === 0x001d) {
        // X25519
        const kp = cryptoFast.x25519.keyPair(cryptoFast.randomBytes(32));
        preMasterSecret = cryptoFast.x25519.sharedKey(kp.secretKey, serverEcdhe.pubKey);
        ckeBody = new Uint8Array(1 + kp.publicKey.length);
        ckeBody[0] = kp.publicKey.length;
        ckeBody.set(kp.publicKey, 1);
      } else if (serverEcdhe.curveId === 0x0017) {
        // secp256r1 / NIST P-256
        const kp = cryptoFast.p256KeyPair();
        preMasterSecret = cryptoFast.p256SharedSecret(kp.privateKey, serverEcdhe.pubKey);
        ckeBody = new Uint8Array(1 + kp.publicKey.length);
        ckeBody[0] = kp.publicKey.length;
        ckeBody.set(kp.publicKey, 1);
      } else {
        throw new Error('Unsupported TLS ECDHE curve 0x' + serverEcdhe.curveId.toString(16));
      }
    } else {
      // RSA key exchange
      if (!peerCert.rsaPublicKey) throw new Error('Server certificate does not contain an RSA public key');
      preMasterSecret = new Uint8Array(48);
      preMasterSecret[0] = 0x03;
      preMasterSecret[1] = 0x03;
      preMasterSecret.set(cryptoFast.randomBytes(46), 2);
      const encryptedPms = cryptoFast.rsaEncryptPkcs1(
        peerCert.rsaPublicKey.modulus,
        peerCert.rsaPublicKey.exponent,
        preMasterSecret,
      );
      ckeBody = new Uint8Array(2 + encryptedPms.length);
      ckeBody[0] = (encryptedPms.length >>> 8) & 0xff;
      ckeBody[1] = encryptedPms.length & 0xff;
      ckeBody.set(encryptedPms, 2);
    }

    const ckeHs = wrapHandshake(HS_CLIENT_KEY_EXCHANGE, ckeBody);
    addTranscript(ckeHs);
    flightRecords.push(wrapRecord(CONTENT_HANDSHAKE, verMajor, verMinor, ckeHs));

    if (extendedMasterSecret) {
      masterSecret = cryptoFast.tls12Prf(
        preMasterSecret,
        'extended master secret',
        transcriptHash(),
        48,
        prfHashFn,
      );
    } else {
      masterSecret = cryptoFast.tls12Prf(
        preMasterSecret,
        'master secret',
        cryptoFast.concatBytes([clientRandom, serverRandom]),
        48,
        prfHashFn,
      );
    }
    preMasterSecret.fill(0);

    const kbLen = 2 * (suite.macLen + suite.keyLen + suite.fixedIvLen);
    const kb = cryptoFast.tls12Prf(
      masterSecret,
      'key expansion',
      cryptoFast.concatBytes([serverRandom, clientRandom]),
      kbLen,
      prfHashFn,
    );

    let off = 0;
    const clientMac = kb.slice(off, off + suite.macLen); off += suite.macLen;
    const serverMac = kb.slice(off, off + suite.macLen); off += suite.macLen;
    const clientKey = kb.slice(off, off + suite.keyLen); off += suite.keyLen;
    const serverKey = kb.slice(off, off + suite.keyLen); off += suite.keyLen;
    const clientIv = kb.slice(off, off + suite.fixedIvLen); off += suite.fixedIvLen;
    const serverIv = kb.slice(off, off + suite.fixedIvLen);

    sendCipher = createRecordCipher(suite, clientMac, clientKey, clientIv);
    pendingServerCipher = createRecordCipher(suite, serverMac, serverKey, serverIv);

    // ChangeCipherSpec
    flightRecords.push(wrapRecord(CONTENT_CHANGE_CIPHER_SPEC, verMajor, verMinor, Uint8Array.of(0x01)));

    // Client Finished
    const clientVerify = cryptoFast.tls12Prf(
      masterSecret,
      'client finished',
      transcriptHash(),
      12,
      prfHashFn,
    );
    const finHs = wrapHandshake(HS_FINISHED, clientVerify);
    addTranscript(finHs);
    const encFin = sendCipher.seal(CONTENT_HANDSHAKE, verMajor, verMinor, finHs);
    flightRecords.push(wrapRecord(CONTENT_HANDSHAKE, verMajor, verMinor, encFin));

    onSend(cryptoFast.concatBytes(flightRecords));
  }

  function handleHandshakeRecord(plain) {
    if (hsBuf.length === 0) hsBuf = plain;
    else hsBuf = cryptoFast.concatBytes([hsBuf, plain]);

    while (hsBuf.length >= 4) {
      const hsType = hsBuf[0];
      const hsLen = (hsBuf[1] << 16) | (hsBuf[2] << 8) | hsBuf[3];
      if (hsBuf.length < 4 + hsLen) break;
      const fullHs = hsBuf.subarray(0, 4 + hsLen);
      const body = hsBuf.subarray(4, 4 + hsLen);

      if (hsType === HS_SERVER_HELLO) {
        addTranscript(fullHs);
        parseServerHello(body);
      } else if (hsType === HS_CERTIFICATE) {
        addTranscript(fullHs);
        parseCertificate(body);
      } else if (hsType === HS_SERVER_KEY_EXCHANGE) {
        addTranscript(fullHs);
        parseServerKeyExchange(body);
      } else if (hsType === HS_CERTIFICATE_REQUEST) {
        addTranscript(fullHs);
        certRequested = true;
      } else if (hsType === HS_SERVER_HELLO_DONE) {
        addTranscript(fullHs);
        completeClientFlight();
      } else if (hsType === HS_NEW_SESSION_TICKET) {
        addTranscript(fullHs);
      } else if (hsType === HS_FINISHED) {
        if (!serverCipherActive || !masterSecret) {
          throw new Error('Unexpected unencrypted TLS Server Finished');
        }
        const expectedVerify = cryptoFast.tls12Prf(
          masterSecret,
          'server finished',
          transcriptHash(),
          12,
          prfHashFn,
        );
        if (!cryptoFast.constantTimeEqual(body, expectedVerify)) {
          throw new Error('TLS Server Finished verify_data mismatch');
        }
        addTranscript(fullHs);
        established = true;
        onHandshake({
          cipherSuite: suite.name,
          cipherSuiteId: suiteId,
          extendedMasterSecret,
          certificate: peerCert,
        });
      } else {
        addTranscript(fullHs);
      }

      hsBuf = hsBuf.slice(4 + hsLen);
    }
  }

  function push(chunkInput) {
    if (failed) return;
    const chunk = chunkInput instanceof Uint8Array ? chunkInput : new Uint8Array(chunkInput);
    if (!chunk.length) return;
    rxBuf = rxBuf.length === 0 ? chunk : cryptoFast.concatBytes([rxBuf, chunk]);
    // Walk records with a read offset; the remainder is copied once at the end.
    let rd = 0;

    try {
      while (rxBuf.length - rd >= 5 && !failed) {
        const contentType = rxBuf[rd];
        const recMajor = rxBuf[rd + 1];
        const recMinor = rxBuf[rd + 2];
        const recLen = (rxBuf[rd + 3] << 8) | rxBuf[rd + 4];
        if (recLen > 18432) {
          fail('TLS record overflow (' + recLen + ' bytes)');
          return;
        }
        if (rxBuf.length - rd < 5 + recLen) break;

        let payload = rxBuf.subarray(rd + 5, rd + 5 + recLen);
        rd += 5 + recLen;

        if (serverCipherActive) {
          const opened = recvCipher.open(contentType, recMajor, recMinor, payload);
          if (!opened) {
            fail('TLS record authentication / MAC verification failed');
            return;
          }
          payload = opened;
        }

        if (contentType === CONTENT_HANDSHAKE) {
          handleHandshakeRecord(payload);
        } else if (contentType === CONTENT_CHANGE_CIPHER_SPEC) {
          if (!pendingServerCipher) {
            fail('Unexpected TLS ChangeCipherSpec');
            return;
          }
          recvCipher = pendingServerCipher;
          pendingServerCipher = null;
          serverCipherActive = true;
        } else if (contentType === CONTENT_APPLICATION_DATA) {
          if (!established) {
            fail('TLS ApplicationData received before handshake finished');
            return;
          }
          if (payload.length > 0) onData(payload);
        } else if (contentType === CONTENT_ALERT) {
          const level = payload[0] || 0;
          const desc = payload[1] || 0;
          if (desc === 0) continue; // close_notify: the TCP close follows
          if (level === 2) {
            const name = ALERT_NAMES[desc] || ('alert_' + desc);
            fail('TLS fatal alert: ' + name);
            return;
          }
        }
      }
    } catch (err) {
      fail(err && err.message ? err.message : String(err));
    }
    if (rd > 0) rxBuf = rd >= rxBuf.length ? new Uint8Array(0) : rxBuf.slice(rd);
  }

  function write(plainInput) {
    if (failed || !established || !sendCipher) {
      throw new Error('TLS session is not established');
    }
    const plain = plainInput instanceof Uint8Array ? plainInput : new Uint8Array(plainInput);
    if (!plain.length) return;
    if (plain.length <= MAX_TLS_PLAIN_CHUNK) {
      const sealed = sendCipher.seal(CONTENT_APPLICATION_DATA, verMajor, verMinor, plain);
      onSend(wrapRecord(CONTENT_APPLICATION_DATA, verMajor, verMinor, sealed));
      return;
    }
    const records = [];
    for (let off = 0; off < plain.length; off += MAX_TLS_PLAIN_CHUNK) {
      const slice = plain.subarray(off, Math.min(plain.length, off + MAX_TLS_PLAIN_CHUNK));
      const sealed = sendCipher.seal(CONTENT_APPLICATION_DATA, verMajor, verMinor, slice);
      records.push(wrapRecord(CONTENT_APPLICATION_DATA, verMajor, verMinor, sealed));
    }
    onSend(cryptoFast.concatBytes(records));
  }

  return {
    start,
    push,
    write,
    get established() { return established; },
    get certificate() { return peerCert; },
    get cipherSuite() { return suite ? suite.name : ''; },
  };
}

module.exports = {
  CIPHER_SUITES,
  SUITE_ORDER,
  createTlsClient,
};
