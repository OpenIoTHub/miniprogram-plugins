'use strict';

// RDP client session engine ([MS-RDPBCGR], [MS-RDPELE], [MS-RDPEDISP], [MS-RDPECLIP]).
//
// Transport-agnostic and synchronous: the page feeds TCP bytes with push(),
// runs work() in budgeted slices, and writes takeOutput() to the socket.
//
// Connection sequence (as FreeRDP / IronRDP / mstsc):
//   X.224 negotiation -> TLS 1.2 (PROTOCOL_SSL) -> CredSSP/NTLMv2 (PROTOCOL_HYBRID)
//   or Standard RDP Security (RC4 + RSA, PROTOCOL_RDP)
//   -> MCS Connect Initial / GCC -> Erect Domain / Attach User / Channel Join
//   -> Security Exchange -> Client Info -> Licensing -> Demand/Confirm Active
//   -> Synchronize / Control / Font List -> fast-path output and input.
//
// Performance notes:
// - The client advertises no drawing orders, so every update is a bitmap that
//   codecs.js decodes straight into one RGBA Uint32Array framebuffer.
// - Fast-path output and input are negotiated (no MCS/share headers per frame).
// - Mouse moves are coalesced; input is batched into one fast-path PDU per flush.
// - Suppress Output stops all graphics while the page is hidden.

const cryptoFast = require('./crypto_fast.js');
const asn1 = require('./asn1.js');
const tlsMod = require('./tls.js');
const ntlm = require('./ntlm_credssp.js');
const codecs = require('./codecs.js');
const channelsMod = require('./channels.js');

const PROTOCOL_RDP = 0x0;
const PROTOCOL_SSL = 0x1;
const PROTOCOL_HYBRID = 0x2;

const SEC_EXCHANGE_PKT = 0x0001;
const SEC_ENCRYPT = 0x0008;
const SEC_INFO_PKT = 0x0040;
const SEC_LICENSE_PKT = 0x0080;
const SEC_REDIRECTION_PKT = 0x0400;

const PDUTYPE_DEMANDACTIVE = 0x1;
const PDUTYPE_CONFIRMACTIVE = 0x3;
const PDUTYPE_DEACTIVATEALL = 0x6;
const PDUTYPE_DATA = 0x7;
const PDUTYPE_SERVER_REDIR = 0xa;

const PDUTYPE2_UPDATE = 2;
const PDUTYPE2_CONTROL = 20;
const PDUTYPE2_POINTER = 27;
const PDUTYPE2_INPUT = 28;
const PDUTYPE2_SYNCHRONIZE = 31;
const PDUTYPE2_REFRESH_RECT = 33;
const PDUTYPE2_PLAY_SOUND = 34;
const PDUTYPE2_SUPPRESS_OUTPUT = 35;
const PDUTYPE2_SHUTDOWN_DENIED = 37;
const PDUTYPE2_SAVE_SESSION_INFO = 38;
const PDUTYPE2_FONTLIST = 39;
const PDUTYPE2_FONTMAP = 40;
const PDUTYPE2_SET_ERROR_INFO = 47;

const PTRFLAGS_HWHEEL = 0x0400;
const PTRFLAGS_WHEEL = 0x0200;
const PTRFLAGS_WHEEL_NEGATIVE = 0x0100;
const PTRFLAGS_MOVE = 0x0800;
const PTRFLAGS_DOWN = 0x8000;
const PTRFLAGS_BUTTON1 = 0x1000;
const PTRFLAGS_BUTTON2 = 0x2000;
const PTRFLAGS_BUTTON3 = 0x4000;

const INPUT_FLAG_SCANCODES = 0x0001;
const INPUT_FLAG_MOUSEX = 0x0004;
const INPUT_FLAG_FASTPATH_INPUT = 0x0008;
const INPUT_FLAG_UNICODE = 0x0010;
const INPUT_FLAG_FASTPATH_INPUT2 = 0x0020;
const TS_INPUT_FLAG_MOUSE_HWHEEL = 0x0100;

// Visual-experience presets: color depth, connection type, performance flags.
// PERF_DISABLE_WALLPAPER 0x1, FULLWINDOWDRAG 0x2, MENUANIMATIONS 0x4, THEMING 0x8,
// CURSOR_SHADOW 0x20, CURSORSETTINGS 0x40, ENABLE_FONT_SMOOTHING 0x80,
// ENABLE_DESKTOP_COMPOSITION 0x100.
const QUALITY_PRESETS = {
  fast: { bpp: 16, connectionType: 2, perf: 0x01 | 0x02 | 0x04 | 0x08 | 0x20 | 0x40 },
  balanced: { bpp: 32, connectionType: 4, perf: 0x01 | 0x02 | 0x04 | 0x20 | 0x40 | 0x80 },
  high: { bpp: 32, connectionType: 6, perf: 0x80 | 0x100 },
};

const NEG_FAILURES = {
  1: 'The server requires TLS security (SSL_REQUIRED_BY_SERVER).',
  2: 'The server does not allow TLS security (SSL_NOT_ALLOWED_BY_SERVER).',
  3: 'The server has no certificate for TLS (SSL_CERT_NOT_ON_SERVER).',
  4: 'Inconsistent security flags (INCONSISTENT_FLAGS).',
  5: 'The server requires Network Level Authentication (HYBRID_REQUIRED_BY_SERVER).',
  6: 'The server requires TLS with user authentication (SSL_WITH_USER_AUTH_REQUIRED_BY_SERVER).',
};

const ERROR_INFO = {
  0x00000001: 'The session was disconnected by an administrator.',
  0x00000002: 'The session was logged off by an administrator.',
  0x00000003: 'The session was disconnected because it was idle.',
  0x00000004: 'The logon did not complete in time.',
  0x00000005: 'Another user connected to this session.',
  0x00000006: 'The server ran out of memory.',
  0x00000007: 'The server denied the connection.',
  0x00000009: 'The user is not allowed to log on remotely.',
  0x0000000a: 'The server requires fresh credentials.',
  0x0000000b: 'The session was disconnected by the user.',
  0x0000000c: 'The user logged off.',
  0x0000000f: 'The server closed the session (close stack on driver failure).',
  0x00000100: 'Licensing failed (internal error).',
  0x00000101: 'No Remote Desktop license server is available.',
  0x00000102: 'No Remote Desktop client access license is available.',
  0x00000103: 'The license from this client is not valid.',
  0x00000104: 'The license store failed.',
  0x00000105: 'The license is invalid.',
  0x00000106: 'The license protocol failed.',
  0x00000107: 'The licensing timed out.',
};

function now() {
  return (typeof Date !== 'undefined') ? Date.now() : 0;
}

function u8(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data && data.buffer instanceof ArrayBuffer) return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
  return new Uint8Array(data || 0);
}

function rd16(b, o) { return b[o] | (b[o + 1] << 8); }
function rd32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function rd16be(b, o) { return (b[o] << 8) | b[o + 1]; }

// ------------------------------------------------------------------ byte writer & queue

function Writer(size) {
  this.buf = new Uint8Array(size || 256);
  this.pos = 0;
}
Writer.prototype.ensure = function (n) {
  if (this.pos + n <= this.buf.length) return;
  const next = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n + 64));
  next.set(this.buf.subarray(0, this.pos));
  this.buf = next;
};
Writer.prototype.u8 = function (v) { this.ensure(1); this.buf[this.pos++] = v & 0xff; return this; };
Writer.prototype.u16 = function (v) {
  this.ensure(2); this.buf[this.pos++] = v & 0xff; this.buf[this.pos++] = (v >>> 8) & 0xff; return this;
};
Writer.prototype.u16be = function (v) {
  this.ensure(2); this.buf[this.pos++] = (v >>> 8) & 0xff; this.buf[this.pos++] = v & 0xff; return this;
};
Writer.prototype.u32 = function (v) {
  this.ensure(4);
  this.buf[this.pos++] = v & 0xff; this.buf[this.pos++] = (v >>> 8) & 0xff;
  this.buf[this.pos++] = (v >>> 16) & 0xff; this.buf[this.pos++] = (v >>> 24) & 0xff;
  return this;
};
Writer.prototype.bytes = function (b) { this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; return this; };
Writer.prototype.zeros = function (n) { this.ensure(n); this.buf.fill(0, this.pos, this.pos + n); this.pos += n; return this; };
/** UTF-16LE text in a fixed field of `size` bytes (truncated, zero padded). */
Writer.prototype.utf16Fixed = function (text, size) {
  const enc = cryptoFast.utf16leEncode(text).subarray(0, Math.max(0, size - 2));
  this.bytes(enc);
  return this.zeros(size - enc.length);
};
Writer.prototype.patch16 = function (at, v) { this.buf[at] = v & 0xff; this.buf[at + 1] = (v >>> 8) & 0xff; };
Writer.prototype.done = function () { return this.buf.slice(0, this.pos); };

function ByteQueue() {
  this.buf = new Uint8Array(65536);
  this.rd = 0;
  this.wr = 0;
}
ByteQueue.prototype.append = function (chunk) {
  const n = chunk.length;
  if (!n) return;
  if (this.wr + n > this.buf.length) {
    const live = this.wr - this.rd;
    if (live + n <= this.buf.length) {
      this.buf.copyWithin(0, this.rd, this.wr);
    } else {
      const next = new Uint8Array(Math.max(this.buf.length * 2, live + n));
      next.set(this.buf.subarray(this.rd, this.wr));
      this.buf = next;
    }
    this.wr = live;
    this.rd = 0;
  }
  this.buf.set(chunk, this.wr);
  this.wr += n;
};
Object.defineProperty(ByteQueue.prototype, 'length', { get() { return this.wr - this.rd; } });
ByteQueue.prototype.peek = function (i) { return this.buf[this.rd + i]; };
ByteQueue.prototype.take = function (n) {
  const out = this.buf.slice(this.rd, this.rd + n);
  this.rd += n;
  if (this.rd === this.wr) { this.rd = 0; this.wr = 0; }
  return out;
};

// ------------------------------------------------------------------ framing helpers

function tpkt(payload) {
  const len = payload.length + 4;
  const out = new Uint8Array(len);
  out[0] = 3;
  out[2] = (len >>> 8) & 0xff;
  out[3] = len & 0xff;
  out.set(payload, 4);
  return out;
}

function x224Data(payload) {
  const body = new Uint8Array(3 + payload.length);
  body[0] = 2;
  body[1] = 0xf0;
  body[2] = 0x80;
  body.set(payload, 3);
  return tpkt(body);
}

function perLength(n) {
  return n < 0x80 ? Uint8Array.of(n) : Uint8Array.of(0x80 | ((n >>> 8) & 0x7f), n & 0xff);
}

function readPerLength(b, o) {
  const first = b[o];
  if (first & 0x80) return { value: ((first & 0x7f) << 8) | b[o + 1], size: 2 };
  return { value: first, size: 1 };
}

/** X.224 Connection Request with routing cookie and RDP_NEG_REQ. */
function buildConnectionRequest(cookieUser, requested) {
  const cookie = cookieUser ? 'Cookie: mstshash=' + String(cookieUser).replace(/[^\x21-\x7e]/g, '').slice(0, 9) + '\r\n' : '';
  const w = new Writer(64);
  w.u8(0).u8(0xe0).u16be(0).u16be(0).u8(0);
  for (let i = 0; i < cookie.length; i++) w.u8(cookie.charCodeAt(i));
  w.u8(0x01).u8(0x00).u16(8).u32(requested >>> 0);
  const body = w.done();
  body[0] = body.length - 1;
  return tpkt(body);
}

function parseConnectionConfirm(pdu) {
  if (pdu.length < 11 || pdu[5] !== 0xd0) throw new Error('Unexpected X.224 response from the server');
  if (pdu.length >= 19) {
    const type = pdu[11];
    const value = rd32(pdu, 15);
    if (type === 0x02) return { selected: value, flags: pdu[12] };
    if (type === 0x03) return { failure: value };
  }
  return { selected: PROTOCOL_RDP, legacy: true };
}

// ------------------------------------------------------------------ Standard RDP Security (RC4 / RSA)

const PAD1 = new Uint8Array(40).fill(0x36);
const PAD2 = new Uint8Array(48).fill(0x5c);

function le32(v) {
  const b = new Uint8Array(4);
  b[0] = v & 0xff; b[1] = (v >>> 8) & 0xff; b[2] = (v >>> 16) & 0xff; b[3] = (v >>> 24) & 0xff;
  return b;
}

function saltedHash(secret, label, r1, r2) {
  const inner = cryptoFast.sha1(cryptoFast.concatBytes([cryptoFast.utf8Encode(label), secret, r1, r2]));
  return cryptoFast.md5(cryptoFast.concatBytes([secret, inner]));
}

function tripleHash(secret, labels, r1, r2) {
  return cryptoFast.concatBytes([
    saltedHash(secret, labels[0], r1, r2),
    saltedHash(secret, labels[1], r1, r2),
    saltedHash(secret, labels[2], r1, r2),
  ]);
}

/** MAC signature ([MS-RDPBCGR] 5.3.6.1); 8 bytes for data PDUs, 16 for licensing. */
function macSignature(key, data, full) {
  const inner = cryptoFast.sha1(cryptoFast.concatBytes([key, PAD1, le32(data.length), data]));
  const outer = cryptoFast.md5(cryptoFast.concatBytes([key, PAD2, inner]));
  return full ? outer : outer.subarray(0, 8);
}

function reduceKey(key128, method) {
  if (method === 0x02) return key128.slice(0, 16); // 128-bit
  const key = key128.slice(0, 8);
  if (method === 0x01) { key[0] = 0xd1; key[1] = 0x26; key[2] = 0x9e; } // 40-bit
  else key[0] = 0xd1; // 56-bit (0x08)
  return key;
}

function createStandardSecurity(method, clientRandom, serverRandom) {
  if (method !== 0x01 && method !== 0x02 && method !== 0x08) {
    throw new Error('Unsupported RDP encryption method 0x' + method.toString(16) + ' (FIPS is not supported)');
  }
  const preMaster = cryptoFast.concatBytes([clientRandom.subarray(0, 24), serverRandom.subarray(0, 24)]);
  const master = tripleHash(preMaster, ['A', 'BB', 'CCC'], clientRandom, serverRandom);
  const blob = tripleHash(master, ['X', 'YY', 'ZZZ'], clientRandom, serverRandom);
  const finalHash = (k) => cryptoFast.md5(cryptoFast.concatBytes([k, clientRandom, serverRandom]));
  const macKey = reduceKey(blob.subarray(0, 16), method);
  const decInit = reduceKey(finalHash(blob.subarray(16, 32)), method);
  const encInit = reduceKey(finalHash(blob.subarray(32, 48)), method);
  const keyLen = method === 0x02 ? 16 : 8;

  function updateKey(initial, current) {
    const sha = cryptoFast.sha1(cryptoFast.concatBytes([initial, PAD1, current]));
    const md = cryptoFast.md5(cryptoFast.concatBytes([initial, PAD2, sha]));
    const temp = md.slice(0, keyLen);
    const next = cryptoFast.createRc4(temp).update(temp);
    if (method === 0x01) { next[0] = 0xd1; next[1] = 0x26; next[2] = 0x9e; }
    else if (method === 0x08) next[0] = 0xd1;
    return next;
  }

  const enc = { initial: encInit, key: encInit, rc4: cryptoFast.createRc4(encInit), count: 0 };
  const dec = { initial: decInit, key: decInit, rc4: cryptoFast.createRc4(decInit), count: 0 };

  function step(state) {
    if (state.count >= 4096) {
      state.key = updateKey(state.initial, state.key);
      state.rc4 = cryptoFast.createRc4(state.key);
      state.count = 0;
    }
    state.count++;
  }

  return {
    sign(data) { return macSignature(macKey, data, false); },
    encrypt(data) { step(enc); return enc.rc4.update(data); },
    decrypt(data) { step(dec); return dec.rc4.update(data); },
  };
}

/** Server RSA key from a proprietary or X.509 server certificate, little-endian. */
function parseServerCertificate(cert) {
  if (!cert || cert.length < 8) throw new Error('The server sent no certificate');
  const version = rd32(cert, 0) & 0x7fffffff;
  if (version === 1) {
    let p = 12;
    const blobLen = rd16(cert, p + 2);
    p += 4;
    if (rd32(cert, p) !== 0x31415352) throw new Error('Bad RSA1 public key blob');
    const keyLen = rd32(cert, p + 4);
    const exponent = cert.slice(p + 16, p + 20);
    const modLen = keyLen - 8;
    const modulus = cert.slice(p + 20, p + 20 + modLen);
    if (modulus.length !== modLen || blobLen < 20 + keyLen) throw new Error('Truncated server RSA key');
    return { modulusLE: modulus, exponentLE: exponent, modLen };
  }
  if (version === 2) {
    const count = rd32(cert, 4);
    let p = 8;
    let last = null;
    for (let i = 0; i < count && p + 4 <= cert.length; i++) {
      const len = rd32(cert, p);
      last = cert.subarray(p + 4, p + 4 + len);
      p += 4 + len;
    }
    if (!last) throw new Error('Empty server certificate chain');
    const parsed = asn1.parseX509Certificate(last);
    if (!parsed.rsaPublicKey) throw new Error('The server certificate has no RSA key');
    let mod = parsed.rsaPublicKey.modulus;
    while (mod.length > 1 && mod[0] === 0) mod = mod.subarray(1);
    return {
      modulusLE: mod.slice().reverse(),
      exponentLE: parsed.rsaPublicKey.exponent.slice().reverse(),
      modLen: mod.length,
    };
  }
  throw new Error('Unknown server certificate version ' + version);
}

function rsaEncryptLE(key, data) {
  const enc = cryptoFast.rsaEncryptClassicRdpLE(key.modulusLE, key.exponentLE, data, key.modLen);
  const out = new Uint8Array(key.modLen + 8);
  out.set(enc, 0);
  return out;
}

// ------------------------------------------------------------------ session

function createSession(options) {
  const opts = options || {};
  const quality = QUALITY_PRESETS[opts.quality] || QUALITY_PRESETS.balanced;
  const security = opts.security || 'auto';
  const creds = ntlm.parseUserDomain(opts.username || '', opts.domain || '');
  const password = String(opts.password || '');
  const clientName = String(opts.clientName || 'OpenIoTHub').slice(0, 15);
  const keyboardLayout = opts.keyboardLayout >>> 0 || 0x409;
  const hardwareId = opts.hardwareId && opts.hardwareId.length >= 16 ? u8(opts.hardwareId) : cryptoFast.randomBytes(16);
  const cb = {
    certificate: opts.onCertificate || null,
    ready: opts.onReady || function () {},
    resize: opts.onResize || function () {},
    frame: opts.onFrame || function () {},
    pointer: opts.onPointer || function () {},
    pointerPosition: opts.onPointerPosition || function () {},
    clipboard: opts.onClipboard || function () {},
    bell: opts.onBell || function () {},
    error: opts.onError || function () {},
    status: opts.onStatus || function () {},
    wake: opts.onWake || function () {},
  };

  let reqWidth = Math.max(200, Math.min(8192, opts.width | 0 || 1280)) & ~1;
  let reqHeight = Math.max(200, Math.min(8192, opts.height | 0 || 720));
  let reqScale = Math.max(100, Math.min(500, opts.scale | 0 || 100));

  let requested = PROTOCOL_SSL | PROTOCOL_HYBRID;
  if (security === 'nla') requested = PROTOCOL_HYBRID | PROTOCOL_SSL;
  else if (security === 'tls') requested = PROTOCOL_SSL;
  else if (security === 'rdp') requested = PROTOCOL_RDP;

  let state = 'x224';
  let selectedProtocol = PROTOCOL_RDP;
  let tls = null;
  let credssp = null;
  let stdSec = null;
  let secHeaderAlways = false;
  let encryptionMethod = 0;
  let serverRandom = null;
  let serverCertBytes = null;
  let ioChannelId = 1003;
  let userId = 0;
  let joinQueue = [];
  let shareId = 0;
  let serverInputFlags = 0;
  let fastPathInput = false;
  let unicodeInput = false;
  let hwheel = false;
  let active = false;
  let everReady = false;
  let closed = false;
  let lastErrorInfo = 0;
  let suppressed = false;
  let fragments = null;
  let palette = null;
  const pointerCache = [];

  let width = 0;
  let height = 0;
  let fb32 = null;
  let fb = null;

  const appIn = new ByteQueue();
  const out = [];
  let outBytes = 0;
  let inputEvents = [];
  let rxBytes = 0;
  let license = null;

  const channels = channelsMod.createChannelManager({
    onSendChunk(channelId, chunk) {
      sendMcs(channelId, secWrap(chunk, 0));
    },
    onClipboard(text) { cb.clipboard(text); },
  });

  function fail(message, code) {
    if (closed) return;
    closed = true;
    state = 'closed';
    active = false;
    const error = new Error(message);
    if (code) error.code = code;
    cb.error(error);
  }

  function emit(bytes) {
    out.push(bytes);
    outBytes += bytes.length;
  }

  function sendRaw(bytes) {
    if (closed) return;
    if (tls && tls.established) tls.write(bytes);
    else emit(bytes);
  }

  function sendMcs(channelId, payload) {
    const len = perLength(payload.length);
    const head = new Uint8Array(6 + len.length);
    const uid = userId - 1001;
    head[0] = 0x64;
    head[1] = (uid >>> 8) & 0xff;
    head[2] = uid & 0xff;
    head[3] = (channelId >>> 8) & 0xff;
    head[4] = channelId & 0xff;
    head[5] = 0x70;
    head.set(len, 6);
    sendRaw(x224Data(cryptoFast.concatBytes([head, payload])));
  }

  /** Basic security header: encrypted (Standard RDP Security) or flags only. */
  function secWrap(payload, flags) {
    if (secHeaderAlways && stdSec) {
      const mac = stdSec.sign(payload);
      const enc = stdSec.encrypt(payload);
      const w = new Writer(12 + enc.length);
      w.u16(flags | SEC_ENCRYPT).u16(0).bytes(mac).bytes(enc);
      return w.done();
    }
    if (!flags) return payload;
    const w = new Writer(4 + payload.length);
    w.u16(flags).u16(0).bytes(payload);
    return w.done();
  }

  function sendIo(payload, flags) {
    sendMcs(ioChannelId, secWrap(payload, flags || 0));
  }

  function sendData(pduType2, body) {
    const w = new Writer(18 + body.length);
    w.u16(18 + body.length).u16(0x10 | PDUTYPE_DATA).u16(userId);
    w.u32(shareId).u8(0).u8(1).u16(body.length + 4).u8(pduType2).u8(0).u16(0);
    w.bytes(body);
    sendIo(w.done());
  }

  // ---------------------------------------------------------------- connect

  function start() {
    emit(buildConnectionRequest(creds.username, requested));
    cb.status('negotiating');
  }

  function onNegotiated(pdu) {
    const result = parseConnectionConfirm(pdu);
    if (result.failure !== undefined) {
      fail(NEG_FAILURES[result.failure] || ('Security negotiation failed (' + result.failure + ').'), 'neg_' + result.failure);
      return;
    }
    selectedProtocol = result.selected;
    if (selectedProtocol === PROTOCOL_RDP) {
      if (security === 'nla' || security === 'tls') {
        fail('The server only offers Standard RDP Security.', 'neg_rdp_only');
        return;
      }
      sendConnectInitial();
      return;
    }
    if (selectedProtocol & ~(PROTOCOL_SSL | PROTOCOL_HYBRID)) {
      fail('The server selected an unsupported security protocol 0x' + selectedProtocol.toString(16) + '.');
      return;
    }
    if (security === 'nla' && !(selectedProtocol & PROTOCOL_HYBRID)) {
      fail('The server does not offer Network Level Authentication.', 'neg_no_nla');
      return;
    }
    state = 'tls';
    cb.status('tls');
    tls = tlsMod.createTlsClient({
      serverName: opts.serverName || '',
      onSend: emit,
      onHandshake: onTlsReady,
      onData: onTlsData,
      onError(err) { fail('TLS: ' + err.message, 'tls'); },
    });
    tls.start();
  }

  function onTlsReady(info) {
    state = 'cert';
    const proceed = () => {
      if (closed) return;
      if (selectedProtocol & PROTOCOL_HYBRID) startCredSsp(info);
      else sendConnectInitial();
      cb.wake();
    };
    if (!cb.certificate) {
      proceed();
      return;
    }
    let verdict;
    try {
      verdict = cb.certificate({
        subject: info.certificate.subjectCommonName,
        issuer: info.certificate.issuerCommonName,
        fingerprint: info.certificate.fingerprintSha256,
        cipherSuite: info.cipherSuite,
      });
    } catch (err) {
      verdict = Promise.reject(err);
    }
    Promise.resolve(verdict).then((ok) => {
      if (ok === false) fail('The server certificate was not trusted.', 'cert_rejected');
      else proceed();
    }, (err) => fail((err && err.message) || 'Certificate check failed', 'cert_rejected'));
  }

  function startCredSsp(info) {
    if (!creds.username) {
      fail('This server requires Network Level Authentication: enter a user name and password.', 'nla_credentials');
      return;
    }
    state = 'nla';
    cb.status('nla');
    try {
      credssp = ntlm.createCredSspClient({
        subjectPublicKey: info.certificate.subjectPublicKey,
        username: creds.username,
        domain: creds.domain,
        password,
        workstation: clientName,
        onSend(bytes) { tls.write(bytes); },
        onSuccess(rest) {
          credssp = null;
          if (rest && rest.length) appIn.append(rest);
          sendConnectInitial();
        },
        onError(err) { fail(err.message, 'nla_failed'); },
      });
      credssp.start();
    } catch (err) {
      fail(err.message, 'nla_failed');
    }
  }

  function onTlsData(data) {
    if (state === 'nla' && credssp) credssp.push(data);
    else appIn.append(data);
  }

  // ---------------------------------------------------------------- MCS / GCC

  function deviceScale(scale) {
    return scale >= 170 ? 180 : (scale >= 130 ? 140 : 100);
  }

  function physicalMm(px, scale) {
    return Math.max(10, Math.round((px * 25.4 * 100) / (96 * scale)));
  }

  function clientCoreData() {
    const w = new Writer(240);
    const colorSupport = 0x01 | 0x02 | 0x04 | 0x08; // 24, 16, 15, 32 bpp
    let early = 0x0001 | 0x0008 | 0x0020 | 0x0040; // errinfo, strong keys, valid conn type, monitor layout
    if (quality.bpp === 32) early |= 0x0002;
    w.u16(0xc001).u16(234);
    w.u32(0x00080004);
    w.u16(reqWidth).u16(reqHeight);
    w.u16(0xca01).u16(0xaa03);
    w.u32(keyboardLayout).u32(2600);
    w.utf16Fixed(clientName, 32);
    w.u32(4).u32(0).u32(12);
    w.zeros(64);
    w.u16(0xca01).u16(1).u32(0);
    w.u16(quality.bpp === 16 ? 16 : 24);
    w.u16(colorSupport).u16(early);
    w.zeros(64);
    w.u8(quality.connectionType).u8(0);
    w.u32(selectedProtocol);
    // Physical size and scale factors (Windows 8.1+): crisp, readable UI on phones.
    w.u32(physicalMm(reqWidth, reqScale)).u32(physicalMm(reqHeight, reqScale)).u16(0);
    w.u32(reqScale).u32(deviceScale(reqScale));
    return w.done();
  }

  function sendConnectInitial() {
    state = 'mcs_connect';
    cb.status('connecting');
    const blocks = new Writer(512);
    blocks.bytes(clientCoreData());
    blocks.u16(0xc002).u16(12).u32(0x0000000b).u32(0); // 40, 128, 56-bit
    const defs = channels.definitions;
    blocks.u16(0xc003).u16(8 + defs.length * 12).u32(defs.length);
    for (let i = 0; i < defs.length; i++) {
      const name = new Uint8Array(8);
      for (let j = 0; j < defs[i].name.length && j < 7; j++) name[j] = defs[i].name.charCodeAt(j);
      blocks.bytes(name).u32(defs[i].options);
    }
    blocks.u16(0xc004).u16(12).u32(0x0c).u32(0); // CS_CLUSTER: REDIRECTION_VERSION4, not supported
    const userData = blocks.done();

    const connectPdu = cryptoFast.concatBytes([
      Uint8Array.from([0x00, 0x08, 0x00, 0x10, 0x00, 0x01, 0xc0, 0x00, 0x44, 0x75, 0x63, 0x61]),
      perLength(userData.length),
      userData,
    ]);
    const gcc = cryptoFast.concatBytes([
      Uint8Array.from([0x00, 0x05, 0x00, 0x14, 0x7c, 0x00, 0x01]),
      perLength(connectPdu.length),
      connectPdu,
    ]);
    const params = (a) => asn1.encodeSeq(a.map((n) => asn1.encodeInteger(n)));
    const connectInitial = asn1.encodeApplication(101, true, cryptoFast.concatBytes([
      asn1.encodeOctetString(Uint8Array.of(1)),
      asn1.encodeOctetString(Uint8Array.of(1)),
      asn1.encodeBoolean(true),
      params([34, 2, 0, 1, 0, 1, 0xffff, 2]),
      params([1, 1, 1, 1, 0, 1, 0x420, 2]),
      params([0xffff, 0xfc17, 0xffff, 1, 0, 1, 0xffff, 2]),
      asn1.encodeOctetString(gcc),
    ]));
    sendRaw(x224Data(connectInitial));
  }

  function onConnectResponse(mcs) {
    const root = asn1.readTlv(mcs, 0);
    const parts = asn1.readChildren(root);
    if (parts.length < 4 || asn1.decodeInteger(parts[0].value) !== 0) {
      fail('The server refused the MCS connection.');
      return;
    }
    const userData = parts[3].value;
    let at = -1;
    for (let i = 0; i + 4 <= userData.length; i++) {
      if (userData[i] === 0x4d && userData[i + 1] === 0x63 && userData[i + 2] === 0x44 && userData[i + 3] === 0x6e) { at = i + 4; break; }
    }
    if (at < 0) {
      fail('Malformed GCC conference create response.');
      return;
    }
    const len = readPerLength(userData, at);
    let p = at + len.size;
    const end = Math.min(userData.length, p + len.value);
    let channelIds = [];
    while (p + 4 <= end) {
      const type = rd16(userData, p);
      const blockLen = rd16(userData, p + 2);
      if (blockLen < 4) break;
      const block = userData.subarray(p + 4, p + blockLen);
      if (type === 0x0c02) {
        encryptionMethod = rd32(block, 0);
        const level = rd32(block, 4);
        if (encryptionMethod !== 0 && block.length >= 16) {
          const randomLen = rd32(block, 8);
          const certLen = rd32(block, 12);
          serverRandom = block.slice(16, 16 + randomLen);
          serverCertBytes = block.slice(16 + randomLen, 16 + randomLen + certLen);
        }
        void level;
      } else if (type === 0x0c03) {
        ioChannelId = rd16(block, 0);
        const count = rd16(block, 2);
        channelIds = [];
        for (let i = 0; i < count; i++) channelIds.push(rd16(block, 4 + i * 2));
      }
      p += blockLen;
    }
    channels.bindServerChannelIds(channelIds);
    if (selectedProtocol === PROTOCOL_RDP && encryptionMethod !== 0) {
      if (!serverRandom || serverRandom.length < 32 || !serverCertBytes) {
        fail('The server sent no random or certificate for Standard RDP Security.');
        return;
      }
      secHeaderAlways = true;
    }
    // Erect Domain + Attach User
    sendRaw(x224Data(Uint8Array.of(0x04, 0x01, 0x00, 0x01, 0x00)));
    sendRaw(x224Data(Uint8Array.of(0x28)));
    state = 'mcs_attach';
  }

  function sendJoin(channelId) {
    const uid = userId - 1001;
    sendRaw(x224Data(Uint8Array.of(0x38, (uid >>> 8) & 0xff, uid & 0xff, (channelId >>> 8) & 0xff, channelId & 0xff)));
  }

  function onAttachConfirm(mcs) {
    if (mcs[1] !== 0) {
      fail('The server refused the MCS attach user request.');
      return;
    }
    userId = rd16be(mcs, 2) + 1001;
    joinQueue = [userId, ioChannelId].concat(channels.joinedChannelIds());
    state = 'mcs_join';
    sendJoin(joinQueue[0]);
  }

  function onJoinConfirm(mcs) {
    if (mcs[1] !== 0) {
      fail('The server refused to join channel ' + joinQueue[0] + '.');
      return;
    }
    joinQueue.shift();
    if (joinQueue.length) {
      sendJoin(joinQueue[0]);
      return;
    }
    if (secHeaderAlways) sendSecurityExchange();
    sendClientInfo();
    state = 'licensing';
    cb.status('licensing');
  }

  function sendSecurityExchange() {
    const key = parseServerCertificate(serverCertBytes);
    const clientRandom = cryptoFast.randomBytes(32);
    const encrypted = rsaEncryptLE(key, clientRandom);
    const w = new Writer(12 + encrypted.length);
    w.u16(SEC_EXCHANGE_PKT).u16(0).u32(encrypted.length).bytes(encrypted);
    sendMcs(ioChannelId, w.done());
    stdSec = createStandardSecurity(encryptionMethod, clientRandom, serverRandom);
  }

  function timeZoneInfo() {
    const w = new Writer(172);
    const bias = typeof Date !== 'undefined' ? new Date().getTimezoneOffset() : 0;
    w.u32(bias | 0);
    w.utf16Fixed('', 64).zeros(16).u32(0);
    w.utf16Fixed('', 64).zeros(16).u32(0);
    return w.done();
  }

  function sendClientInfo() {
    const strings = [creds.domain, creds.username, password, '', ''].map((s) => cryptoFast.utf16leEncode(s));
    let flags = 0x0001 | 0x0002 | 0x0010 | 0x0020 | 0x0040 | 0x0100 | 0x00020000;
    if (password) flags |= 0x0008; // INFO_AUTOLOGON
    if (opts.audio === 'remote') flags |= 0x2000; // INFO_REMOTECONSOLEAUDIO
    else flags |= 0x00080000; // INFO_NOAUDIOPLAYBACK
    const w = new Writer(512);
    w.u32(0).u32(flags >>> 0);
    for (let i = 0; i < 5; i++) w.u16(strings[i].length);
    for (let i = 0; i < 5; i++) w.bytes(strings[i]).u16(0);
    const address = cryptoFast.utf16leEncode('0.0.0.0\0');
    const dir = cryptoFast.utf16leEncode('C:\\Windows\\System32\\mstscax.dll\0');
    w.u16(0x0002).u16(address.length).bytes(address);
    w.u16(dir.length).bytes(dir);
    w.bytes(timeZoneInfo());
    w.u32(0).u32(quality.perf).u16(0);
    sendIo(w.done(), SEC_INFO_PKT);
  }

  // ---------------------------------------------------------------- licensing ([MS-RDPELE])

  function licenseBlob(type, data) {
    const w = new Writer(4 + data.length);
    w.u16(type).u16(data.length).bytes(data);
    return w.done();
  }

  function sendLicense(msgType, body) {
    const w = new Writer(8 + body.length);
    w.u16(SEC_LICENSE_PKT).u16(0).u8(msgType).u8(0x83).u16(body.length + 4).bytes(body);
    sendMcs(ioChannelId, w.done());
  }

  function onLicenseRequest(body) {
    let p = 0;
    const srvRandom = body.slice(0, 32);
    p = 32;
    p += 4; // dwVersion
    p += 4 + rd32(body, p); // company name
    p += 4 + rd32(body, p); // product id
    p += 4 + rd16(body, p + 2); // key exchange list
    const certLen = rd16(body, p + 2);
    const certBlob = body.subarray(p + 4, p + 4 + certLen);
    const key = parseServerCertificate(certLen > 0 ? certBlob : serverCertBytes);
    const clientRandom = cryptoFast.randomBytes(32);
    const preMaster = cryptoFast.randomBytes(48);
    const master = tripleHash(preMaster, ['A', 'BB', 'CCC'], clientRandom, srvRandom);
    const blob = tripleHash(master, ['A', 'BB', 'CCC'], srvRandom, clientRandom);
    license = {
      macKey: blob.slice(0, 16),
      encKey: cryptoFast.md5(cryptoFast.concatBytes([blob.subarray(16, 32), clientRandom, srvRandom])),
    };
    const user = cryptoFast.utf8Encode((creds.username || 'user') + '\0');
    const machine = cryptoFast.utf8Encode(clientName + '\0');
    const w = new Writer(512);
    w.u32(0x00000001).u32(0x04010000).bytes(clientRandom);
    w.bytes(licenseBlob(0x0002, rsaEncryptLE(key, preMaster)));
    w.bytes(licenseBlob(0x000f, user));
    w.bytes(licenseBlob(0x0010, machine));
    sendLicense(0x13, w.done());
  }

  function onPlatformChallenge(body) {
    if (!license) throw new Error('Unexpected licensing platform challenge');
    const len = rd16(body, 6);
    const challenge = cryptoFast.createRc4(license.encKey).update(body.subarray(8, 8 + len));
    const response = new Writer(8 + challenge.length);
    response.u16(0x0100).u16(0x0100).u16(0x0003).u16(challenge.length).bytes(challenge);
    const responseData = response.done();
    const hwid = new Writer(20).u32(0x04010000).bytes(hardwareId.subarray(0, 16)).done();
    const mac = macSignature(license.macKey, cryptoFast.concatBytes([responseData, hwid]), true);
    const w = new Writer(64 + responseData.length);
    w.bytes(licenseBlob(0x0009, cryptoFast.createRc4(license.encKey).update(responseData)));
    w.bytes(licenseBlob(0x0009, cryptoFast.createRc4(license.encKey).update(hwid)));
    w.bytes(mac);
    sendLicense(0x15, w.done());
  }

  function onLicensePdu(body) {
    const msgType = body[0];
    const content = body.subarray(4);
    if (msgType === 0xff) {
      const code = rd32(content, 0);
      const transition = rd32(content, 4);
      // STATUS_VALID_CLIENT, or any error that lets the connection continue (ST_NO_TRANSITION)
      if (code === 0x07 || transition === 0x02) {
        state = 'capabilities';
        return;
      }
      fail('Licensing failed (error ' + code + ').', 'license');
      return;
    }
    if (msgType === 0x01) onLicenseRequest(content);
    else if (msgType === 0x02) onPlatformChallenge(content);
    else if (msgType === 0x03 || msgType === 0x04) state = 'capabilities';
  }

  // ---------------------------------------------------------------- capabilities

  function capability(w, type, body) {
    w.u16(type).u16(body.length + 4).bytes(body);
  }

  function sendConfirmActive() {
    const caps = new Writer(512);
    let n = 0;
    const add = (type, body) => { capability(caps, type, body); n++; };
    // General: FASTPATH_OUTPUT | LONG_CREDENTIALS | AUTORECONNECT | NO_BITMAP_COMPRESSION_HDR
    add(1, new Writer(20).u16(1).u16(3).u16(0x0200).u16(0).u16(0).u16(0x0001 | 0x0004 | 0x0008 | 0x0400)
      .u16(0).u16(0).u16(0).u8(1).u8(1).done());
    add(2, new Writer(24).u16(quality.bpp).u16(1).u16(1).u16(1).u16(width).u16(height).u16(0).u16(1).u16(1)
      .u8(0).u8(0x08 | 0x04 | 0x02).u16(1).u16(0).done());
    // Order: no drawing orders, so the server sends bitmaps only.
    add(3, new Writer(84).zeros(16).u32(0).u16(1).u16(20).u16(0).u16(1).u16(0).u16(0x2a).zeros(32)
      .u16(0).u16(0).u32(0).u32(0).u16(0).u16(0).u16(0).u16(0).done());
    add(4, new Writer(36).zeros(36).done());
    add(8, new Writer(6).u16(1).u16(25).u16(25).done());
    add(13, new Writer(84).u16(INPUT_FLAG_SCANCODES | INPUT_FLAG_MOUSEX | INPUT_FLAG_FASTPATH_INPUT |
      INPUT_FLAG_UNICODE | INPUT_FLAG_FASTPATH_INPUT2 | TS_INPUT_FLAG_MOUSE_HWHEEL)
      .u16(0).u32(keyboardLayout).u32(4).u32(0).u32(12).zeros(64).done());
    add(15, new Writer(4).u32(0).done());
    add(16, new Writer(48).zeros(40).u32(0).u16(0).u16(0).done());
    add(17, new Writer(8).u32(0).u16(0).u16(0).done());
    add(20, new Writer(8).u32(0).u32(1600).done());
    add(12, new Writer(4).u16(1).u16(0).done());
    add(5, new Writer(8).u16(0).u16(0).u16(2).u16(2).done());
    add(7, new Writer(8).zeros(8).done());
    add(9, new Writer(4).u16(0).u16(0).done());
    add(14, new Writer(4).u16(1).u16(0).done());
    add(10, new Writer(4).u16(6).u16(0).done());
    add(26, new Writer(4).u32(0x00800000).done()); // MultifragmentUpdate: 8 MiB
    add(27, new Writer(2).u16(0x0001).done()); // Large pointers 96x96
    const capBytes = caps.done();
    const source = Uint8Array.from([0x4d, 0x53, 0x54, 0x53, 0x43, 0x00]); // "MSTSC\0"
    const w = new Writer(32 + capBytes.length);
    w.u16(0).u16(0x10 | PDUTYPE_CONFIRMACTIVE).u16(userId);
    w.u32(shareId).u16(0x03ea).u16(source.length).u16(capBytes.length + 4);
    w.bytes(source).u16(n).u16(0).bytes(capBytes);
    w.patch16(0, w.pos);
    sendIo(w.done());

    sendData(PDUTYPE2_SYNCHRONIZE, new Writer(4).u16(1).u16(0x03ea).done());
    sendData(PDUTYPE2_CONTROL, new Writer(8).u16(4).u16(0).u32(0).done());
    sendData(PDUTYPE2_CONTROL, new Writer(8).u16(1).u16(0).u32(0).done());
    sendData(PDUTYPE2_FONTLIST, new Writer(8).u16(0).u16(0).u16(3).u16(0x32).done());
  }

  function onDemandActive(pdu, base) {
    shareId = rd32(pdu, base + 6);
    const srcLen = rd16(pdu, base + 10);
    let p = base + 14 + srcLen;
    const count = rd16(pdu, p);
    p += 4;
    let w = reqWidth;
    let h = reqHeight;
    for (let i = 0; i < count && p + 4 <= pdu.length; i++) {
      const type = rd16(pdu, p);
      const len = rd16(pdu, p + 2);
      if (len < 4) break;
      if (type === 2 && len >= 16) {
        w = rd16(pdu, p + 12);
        h = rd16(pdu, p + 14);
      } else if (type === 13 && len >= 6) {
        serverInputFlags = rd16(pdu, p + 4);
      }
      p += len;
    }
    fastPathInput = (serverInputFlags & (INPUT_FLAG_FASTPATH_INPUT | INPUT_FLAG_FASTPATH_INPUT2)) !== 0;
    unicodeInput = (serverInputFlags & INPUT_FLAG_UNICODE) !== 0;
    hwheel = (serverInputFlags & TS_INPUT_FLAG_MOUSE_HWHEEL) !== 0;
    setDesktopSize(w, h);
    sendConfirmActive();
    state = 'finalizing';
    cb.status('finalizing');
  }

  function setDesktopSize(w, h) {
    if (w === width && h === height && fb32) return;
    width = w;
    height = h;
    fb32 = new Uint32Array(w * h);
    fb32.fill(codecs.packRgba32(0, 0, 0, 255));
    fb = new Uint8Array(fb32.buffer);
    cb.resize(w, h);
  }

  function onActivated() {
    if (active) return;
    active = true;
    state = 'active';
    queueInput({ type: 'sync', flags: 0 });
    if (suppressed) sendSuppress(true);
    if (!everReady) {
      everReady = true;
      cb.ready();
    }
    cb.status('active');
  }

  // ---------------------------------------------------------------- incoming PDUs

  function frameLength() {
    if (appIn.length < 2) return -1;
    const b0 = appIn.peek(0);
    if (b0 === 0x03) {
      if (appIn.length < 4) return -1;
      return (appIn.peek(2) << 8) | appIn.peek(3);
    }
    if ((b0 & 0x03) !== 0) return -2;
    const b1 = appIn.peek(1);
    if (b1 & 0x80) {
      if (appIn.length < 3) return -1;
      return ((b1 & 0x7f) << 8) | appIn.peek(2);
    }
    return b1;
  }

  function hasPdu() {
    const len = frameLength();
    return len === -2 || (len > 0 && appIn.length >= len);
  }

  function handlePdu(pdu) {
    if (pdu[0] === 0x03) handleTpkt(pdu);
    else handleFastPath(pdu);
  }

  function handleTpkt(pdu) {
    if (state === 'x224') {
      onNegotiated(pdu);
      return;
    }
    if (pdu[5] !== 0xf0) return;
    const mcs = pdu.subarray(7);
    if (mcs[0] === 0x7f && mcs[1] === 0x66) {
      onConnectResponse(mcs);
      return;
    }
    const type = mcs[0] >>> 2;
    if (type === 11) onAttachConfirm(mcs);
    else if (type === 15) onJoinConfirm(mcs);
    else if (type === 8) {
      const info = lastErrorInfo && ERROR_INFO[lastErrorInfo];
      fail(info || 'The server closed the session.', 'disconnected');
    } else if (type === 26) {
      const channelId = rd16be(mcs, 3);
      const len = readPerLength(mcs, 6);
      const payload = mcs.subarray(6 + len.size, 6 + len.size + len.value);
      if (channelId === ioChannelId) handleIo(payload);
      else {
        const body = unwrapSecurity(payload);
        if (body) channels.handleChannelChunk(channelId, body.data);
      }
    }
  }

  function unwrapSecurity(payload) {
    if (!secHeaderAlways) return { flags: 0, data: payload };
    const flags = rd16(payload, 0);
    let data = payload.subarray(4);
    if (flags & SEC_ENCRYPT) {
      if (!stdSec) return null;
      data = stdSec.decrypt(data.subarray(8));
    }
    return { flags, data };
  }

  function handleIo(payload) {
    let flags = 0;
    let data = payload;
    if (secHeaderAlways) {
      const unwrapped = unwrapSecurity(payload);
      if (!unwrapped) return;
      flags = unwrapped.flags;
      data = unwrapped.data;
    } else if (state === 'licensing' && payload.length >= 4 && (rd16(payload, 0) & SEC_LICENSE_PKT) && rd16(payload, 2) !== 0x11) {
      flags = rd16(payload, 0);
      data = payload.subarray(4);
    }
    if (flags & SEC_LICENSE_PKT) {
      onLicensePdu(data);
      return;
    }
    if (flags & SEC_REDIRECTION_PKT) {
      fail('The server redirects to another host (connection broker), which is not supported.', 'redirect');
      return;
    }
    let p = 0;
    while (p + 6 <= data.length && !closed) {
      const total = rd16(data, p);
      if (total === 0x8000) { p += 8; continue; } // flow PDU
      if (total < 6) break;
      const pduType = rd16(data, p + 2) & 0x0f;
      if (pduType === PDUTYPE_DEMANDACTIVE) {
        active = false;
        onDemandActive(data, p);
      } else if (pduType === PDUTYPE_DEACTIVATEALL) {
        active = false;
        state = 'capabilities';
      } else if (pduType === PDUTYPE_DATA) {
        handleDataPdu(data.subarray(p, p + total));
      } else if (pduType === PDUTYPE_SERVER_REDIR) {
        fail('The server redirects to another host (connection broker), which is not supported.', 'redirect');
        return;
      }
      p += total;
    }
  }

  function handleDataPdu(pdu) {
    const type2 = pdu[14];
    const body = pdu.subarray(18);
    switch (type2) {
      case PDUTYPE2_UPDATE: {
        const updateType = rd16(body, 0);
        if (updateType === 1) bitmapUpdate(body);
        else if (updateType === 2) paletteUpdate(body);
        break;
      }
      case PDUTYPE2_POINTER: slowPointer(body); break;
      case PDUTYPE2_FONTMAP: onActivated(); break;
      case PDUTYPE2_SET_ERROR_INFO: lastErrorInfo = rd32(body, 0); break;
      case PDUTYPE2_PLAY_SOUND: cb.bell(); break;
      case PDUTYPE2_SHUTDOWN_DENIED:
      case PDUTYPE2_SAVE_SESSION_INFO:
      case PDUTYPE2_SYNCHRONIZE:
      case PDUTYPE2_CONTROL:
      default:
        break;
    }
  }

  function handleFastPath(pdu) {
    const header = pdu[0];
    let p = (pdu[1] & 0x80) ? 3 : 2;
    let data = pdu.subarray(p);
    if ((header >>> 6) & 0x02) {
      if (!stdSec) return;
      data = stdSec.decrypt(data.subarray(8));
    }
    p = 0;
    while (p + 3 <= data.length) {
      const h = data[p++];
      const code = h & 0x0f;
      const frag = (h >>> 4) & 0x03;
      if ((h >>> 6) & 0x02) p++; // compressionFlags (bulk compression is never negotiated)
      const size = rd16(data, p);
      p += 2;
      let update = data.subarray(p, p + size);
      p += size;
      if (frag !== 0) {
        if (frag === 2) fragments = [update.slice()];
        else if (fragments) fragments.push(update.slice());
        if (frag !== 1 || !fragments) continue;
        update = cryptoFast.concatBytes(fragments);
        fragments = null;
      }
      fastPathUpdate(code, update);
    }
  }

  function fastPathUpdate(code, data) {
    switch (code) {
      case 1: bitmapUpdate(data); break;
      case 2: paletteUpdate(data); break;
      case 5: cb.pointer(null); break;
      case 6: cb.pointer('default'); break;
      case 8: cb.pointerPosition(rd16(data, 0), rd16(data, 2)); break;
      case 9: colorPointer(data, 0, 24); break;
      case 10: cachedPointer(rd16(data, 0)); break;
      case 11: colorPointer(data, 2, rd16(data, 0)); break;
      case 12: largePointer(data); break;
      default: break; // orders, surface commands, synchronize
    }
  }

  function bitmapUpdate(data) {
    if (!fb32) return;
    const count = rd16(data, 2);
    let p = 4;
    for (let i = 0; i < count && p + 18 <= data.length; i++) {
      const rect = {
        destLeft: rd16(data, p),
        destTop: rd16(data, p + 2),
        destRight: rd16(data, p + 4),
        destBottom: rd16(data, p + 6),
        width: rd16(data, p + 8),
        height: rd16(data, p + 10),
        bpp: rd16(data, p + 12),
        flags: rd16(data, p + 14),
      };
      const len = rd16(data, p + 16);
      rect.data = data.subarray(p + 18, p + 18 + len);
      p += 18 + len;
      let dirty = null;
      try {
        dirty = codecs.decodeBitmapUpdate(fb32, width, height, rect, palette);
      } catch (err) {
        dirty = null;
      }
      if (dirty && dirty.w > 0 && dirty.h > 0) cb.frame(dirty.x, dirty.y, dirty.w, dirty.h);
    }
  }

  function paletteUpdate(data) {
    const count = Math.min(256, rd32(data, 4));
    palette = new Uint32Array(256);
    for (let i = 0; i < count; i++) {
      const o = 8 + i * 3;
      palette[i] = codecs.packRgba32(data[o], data[o + 1], data[o + 2], 255);
    }
  }

  function storePointer(index, cursor) {
    if (index >= 0 && index < 64) pointerCache[index] = cursor;
    cb.pointer(cursor);
  }

  function colorPointer(data, offset, xorBpp) {
    let p = offset;
    const index = rd16(data, p);
    const hotX = rd16(data, p + 2);
    const hotY = rd16(data, p + 4);
    const w = rd16(data, p + 6);
    const h = rd16(data, p + 8);
    const andLen = rd16(data, p + 10);
    const xorLen = rd16(data, p + 12);
    p += 14;
    const xorMask = data.subarray(p, p + xorLen);
    const andMask = data.subarray(p + xorLen, p + xorLen + andLen);
    const cursor = codecs.decodePointerBitmap({ width: w, height: h, hotX, hotY, xorBpp: xorBpp || 24, xorMask, andMask });
    if (cursor) storePointer(index, cursor);
  }

  function largePointer(data) {
    const xorBpp = rd16(data, 0);
    const index = rd16(data, 2);
    const hotX = rd16(data, 4);
    const hotY = rd16(data, 6);
    const w = rd16(data, 8);
    const h = rd16(data, 10);
    const andLen = rd32(data, 12);
    const xorLen = rd32(data, 16);
    const xorMask = data.subarray(20, 20 + xorLen);
    const andMask = data.subarray(20 + xorLen, 20 + xorLen + andLen);
    const cursor = codecs.decodePointerBitmap({ width: w, height: h, hotX, hotY, xorBpp, xorMask, andMask });
    if (cursor) storePointer(index, cursor);
  }

  function cachedPointer(index) {
    const cursor = pointerCache[index];
    if (cursor) cb.pointer(cursor);
  }

  function slowPointer(body) {
    const type = rd16(body, 0);
    const data = body.subarray(4);
    if (type === 1) cb.pointer(rd32(data, 0) === 0 ? null : 'default');
    else if (type === 3) cb.pointerPosition(rd16(data, 0), rd16(data, 2));
    else if (type === 6) colorPointer(data, 0, 24);
    else if (type === 7) cachedPointer(rd16(data, 0));
    else if (type === 8) colorPointer(data, 2, rd16(data, 0));
    else if (type === 9) largePointer(data);
  }

  // ---------------------------------------------------------------- input

  function queueInput(event) {
    if (!active || closed) return;
    const last = inputEvents[inputEvents.length - 1];
    if (event.type === 'mouse' && event.flags === PTRFLAGS_MOVE && last && last.type === 'mouse' && last.flags === PTRFLAGS_MOVE) {
      last.x = event.x;
      last.y = event.y;
      return;
    }
    inputEvents.push(event);
  }

  function encodeFastPathEvent(w, e) {
    if (e.type === 'mouse') w.u8(0x20).u16(e.flags).u16(e.x).u16(e.y);
    else if (e.type === 'mousex') w.u8(0x40).u16(e.flags).u16(e.x).u16(e.y);
    else if (e.type === 'scancode') w.u8((e.up ? 0x01 : 0) | (e.extended ? 0x02 : 0)).u8(e.code);
    else if (e.type === 'unicode') w.u8(0x80 | (e.up ? 0x01 : 0)).u16(e.code);
    else if (e.type === 'sync') w.u8(0x60 | (e.flags & 0x0f));
  }

  function encodeSlowEvent(w, e) {
    w.u32(0);
    if (e.type === 'mouse') w.u16(0x8001).u16(e.flags).u16(e.x).u16(e.y);
    else if (e.type === 'mousex') w.u16(0x8002).u16(e.flags).u16(e.x).u16(e.y);
    else if (e.type === 'scancode') w.u16(0x0004).u16((e.up ? 0x8000 : 0) | (e.extended ? 0x0100 : 0)).u16(e.code).u16(0);
    else if (e.type === 'unicode') w.u16(0x0005).u16(e.up ? 0x8000 : 0).u16(e.code).u16(0);
    else w.u16(0x0000).u16(0).u32(e.flags || 0);
  }

  function flushInput() {
    if (!inputEvents.length || !active || closed) {
      inputEvents = [];
      return;
    }
    const events = inputEvents;
    inputEvents = [];
    if (!fastPathInput) {
      for (let i = 0; i < events.length; i += 64) {
        const batch = events.slice(i, i + 64);
        const w = new Writer(4 + batch.length * 12);
        w.u16(batch.length).u16(0);
        for (let j = 0; j < batch.length; j++) encodeSlowEvent(w, batch[j]);
        sendData(PDUTYPE2_INPUT, w.done());
      }
      return;
    }
    for (let i = 0; i < events.length; i += 15) {
      const batch = events.slice(i, i + 15);
      const bw = new Writer(batch.length * 7);
      for (let j = 0; j < batch.length; j++) encodeFastPathEvent(bw, batch[j]);
      let body = bw.done();
      const encrypted = secHeaderAlways && stdSec;
      if (encrypted) body = cryptoFast.concatBytes([stdSec.sign(body), stdSec.encrypt(body)]);
      let total = 2 + body.length;
      if (total > 0x7f) total += 1;
      const w = new Writer(total);
      w.u8((batch.length << 2) | (encrypted ? 0x80 : 0));
      if (total > 0x7f) w.u8(0x80 | (total >>> 8)).u8(total & 0xff);
      else w.u8(total);
      w.bytes(body);
      sendRaw(w.done());
    }
  }

  function clampX(x) { return Math.max(0, Math.min(width - 1, x | 0)); }
  function clampY(y) { return Math.max(0, Math.min(height - 1, y | 0)); }

  const BUTTON_FLAGS = { left: PTRFLAGS_BUTTON1, right: PTRFLAGS_BUTTON2, middle: PTRFLAGS_BUTTON3 };

  function sendSuppress(hide) {
    const w = new Writer(12);
    if (hide) w.u8(0).zeros(3);
    else w.u8(1).zeros(3).u16(0).u16(0).u16(Math.max(0, width - 1)).u16(Math.max(0, height - 1));
    sendData(PDUTYPE2_SUPPRESS_OUTPUT, w.done());
  }

  // ---------------------------------------------------------------- public API

  return {
    get state() { return state; },
    get ready() { return active; },
    get width() { return width; },
    get height() { return height; },
    get fb() { return fb; },
    get fb32() { return fb32; },
    get protocol() {
      if (selectedProtocol & PROTOCOL_HYBRID) return 'NLA';
      if (selectedProtocol & PROTOCOL_SSL) return 'TLS';
      return 'RDP';
    },
    get cipherSuite() { return tls ? tls.cipherSuite : (stdSec ? 'RC4' : ''); },
    get bpp() { return quality.bpp; },
    get rxBytes() { return rxBytes; },
    get displayControl() { return channels.displayControlReady; },
    get errorInfo() { return lastErrorInfo; },

    start,

    push(data) {
      if (closed) return;
      const chunk = u8(data);
      rxBytes += chunk.length;
      if (tls) tls.push(chunk);
      else appIn.append(chunk);
    },

    pending() { return !closed && hasPdu(); },

    work(budgetMs) {
      const budget = budgetMs > 0 ? budgetMs : 12;
      const t0 = now();
      while (!closed) {
        const len = frameLength();
        if (len === -2) {
          fail('Malformed data from the server.');
          return;
        }
        if (len < 0 || appIn.length < len) return;
        if (len < 4) {
          fail('Malformed PDU length from the server.');
          return;
        }
        const pdu = appIn.take(len);
        try {
          handlePdu(pdu);
        } catch (err) {
          fail((err && err.message) || String(err));
          return;
        }
        if (now() - t0 >= budget) return;
      }
    },

    takeOutput() {
      flushInput();
      if (!out.length) return new Uint8Array(0);
      const bytes = out.length === 1 ? out[0] : cryptoFast.concatBytes(out);
      out.length = 0;
      outBytes = 0;
      return bytes;
    },

    mouseMove(x, y) {
      queueInput({ type: 'mouse', flags: PTRFLAGS_MOVE, x: clampX(x), y: clampY(y) });
    },

    mouseButton(x, y, button, down) {
      const flag = BUTTON_FLAGS[button];
      if (flag) {
        queueInput({ type: 'mouse', flags: flag | (down ? PTRFLAGS_DOWN : 0), x: clampX(x), y: clampY(y) });
      } else if (button === 'x1' || button === 'x2') {
        queueInput({ type: 'mousex', flags: (button === 'x1' ? 1 : 2) | (down ? PTRFLAGS_DOWN : 0), x: clampX(x), y: clampY(y) });
      }
    },

    /** Wheel: delta in 1/120 notches; positive scrolls up, or right when horizontal. */
    wheel(x, y, delta, horizontal) {
      if (horizontal && !hwheel) return;
      let amount = Math.max(-255, Math.min(255, delta | 0));
      if (!amount) return;
      let flags = horizontal ? PTRFLAGS_HWHEEL : PTRFLAGS_WHEEL;
      if (amount < 0) flags |= PTRFLAGS_WHEEL_NEGATIVE | ((0x200 + amount) & 0xff);
      else flags |= amount & 0xff;
      queueInput({ type: 'mouse', flags, x: clampX(x), y: clampY(y) });
    },

    scancode(code, extended, down) {
      queueInput({ type: 'scancode', code: code & 0xff, extended: !!extended, up: !down });
    },

    unicode(codePoint) {
      if (!unicodeInput) return false;
      const units = codePoint > 0xffff
        ? [0xd800 + ((codePoint - 0x10000) >> 10), 0xdc00 + ((codePoint - 0x10000) & 0x3ff)]
        : [codePoint];
      for (let i = 0; i < units.length; i++) {
        queueInput({ type: 'unicode', code: units[i], up: false });
        queueInput({ type: 'unicode', code: units[i], up: true });
      }
      return true;
    },

    get unicodeSupported() { return unicodeInput; },

    syncLocks(flags) { queueInput({ type: 'sync', flags: flags | 0 }); },

    clipboard(text) { return channels.sendClipboard(text); },

    refresh() {
      if (!active) return;
      const w = new Writer(12);
      w.u8(1).zeros(3).u16(0).u16(0).u16(width - 1).u16(height - 1);
      sendData(PDUTYPE2_REFRESH_RECT, w.done());
    },

    /** Suppress Output: stop all screen updates while the page is not visible. */
    suppress(hide) {
      suppressed = !!hide;
      if (active) sendSuppress(suppressed);
    },

    /** Dynamic resolution via the Display Control virtual channel. */
    resize(w, h, scale) {
      reqWidth = Math.max(200, Math.min(8192, w | 0)) & ~1;
      reqHeight = Math.max(200, Math.min(8192, h | 0));
      if (scale) reqScale = Math.max(100, Math.min(500, scale | 0));
      if (!active) return false;
      return channels.sendDisplayResize(reqWidth, reqHeight, reqScale, deviceScale(reqScale));
    },

    disconnect() {
      if (closed) return;
      try {
        if (userId) sendRaw(x224Data(Uint8Array.of(0x21, 0x80)));
      } catch (err) {
        // ignore while closing
      }
      closed = true;
      state = 'closed';
      active = false;
    },
  };
}

module.exports = {
  PROTOCOL_RDP,
  PROTOCOL_SSL,
  PROTOCOL_HYBRID,
  QUALITY_PRESETS,
  ERROR_INFO,
  buildConnectionRequest,
  parseConnectionConfirm,
  parseServerCertificate,
  createStandardSecurity,
  macSignature,
  createSession,
};
