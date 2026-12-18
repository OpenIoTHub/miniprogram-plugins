'use strict';

// High-performance pure-JS cryptographic primitives for RDP, TLS 1.2, CredSSP, and NTLMv2.
// Builds upon utils/libs/crypto (SHA-1/256/512, MD5, HMAC, ChaCha20-Poly1305, X25519)
// and adds:
// - MD4 (RFC 1320) for NTLMv2 NTOWFv2
// - SHA-384 (FIPS 180-4) & TLS 1.2 PRF (RFC 5246)
// - Stateful RC4 for NTLM sealing & Classic RDP security
// - Unrolled T-Table AES-128/256 + Shoup 4-bit Table GHASH (AES-GCM) for fast bulk TLS records
// - RSA (PKCS#1 v1.5 + little-endian raw modPow for Classic RDP) & NIST P-256 (secp256r1) ECDHE

const libHash = require('./libs/crypto/hash.js');
const libAes = require('./libs/crypto/aes.js');
const libChacha = require('./libs/crypto/chacha.js');
const libCurve = require('./libs/crypto/curve25519.js');
const libUtil = require('./libs/crypto/util.js');

const md5 = libHash.md5;
const sha1 = libHash.sha1;
const sha256 = libHash.sha256;
const sha512 = libHash.sha512;
const hmac = libHash.hmac;
const chacha20poly1305 = libChacha.chacha20poly1305;
const x25519 = libCurve.x25519;

// ------------------------------------------------------------------ CSPRNG

let _rngKey = null;
let _rngNonce = null;
let _rngCounter = 1;
let _rngBuf = new Uint8Array(0);
let _rngPos = 0;
let _platformSeeded = false;

function ensureRng() {
  if (_rngKey) return;
  const seed = new Uint8Array(44);
  let now = Date.now();
  for (let i = 0; i < 8; i++) {
    seed[i] = now & 0xff;
    now = Math.floor(now / 256);
  }
  const perf = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
    ? Math.floor(performance.now() * 1000)
    : 0;
  seed[8] = perf & 0xff;
  seed[9] = (perf >>> 8) & 0xff;
  seed[10] = (perf >>> 16) & 0xff;
  seed[11] = (perf >>> 24) & 0xff;
  for (let i = 0; i < 44; i++) {
    seed[i] ^= (Math.random() * 256) | 0;
  }
  const hashed = sha512(seed);
  _rngKey = hashed.slice(0, 32);
  _rngNonce = hashed.slice(32, 44);
  _rngCounter = 1;
}

function mixEntropy(extra) {
  if (!extra || !extra.length) return;
  ensureRng();
  const combined = new Uint8Array(44 + extra.length);
  combined.set(_rngKey, 0);
  combined.set(_rngNonce, 32);
  combined.set(extra, 44);
  const hashed = sha512(combined);
  _rngKey = hashed.slice(0, 32);
  _rngNonce = hashed.slice(32, 44);
  _rngCounter = 1;
  _rngPos = _rngBuf.length;
}

function trySeedPlatform() {
  if (_platformSeeded) return;
  _platformSeeded = true;
  try {
    if (typeof wx !== 'undefined' && wx && typeof wx.getRandomValues === 'function') {
      wx.getRandomValues({
        length: 32,
        success(res) {
          if (res && res.randomValues) mixEntropy(new Uint8Array(res.randomValues));
        },
      });
    }
  } catch (_) {
    // ignore container without wx.getRandomValues
  }
  try {
    const linkRand = typeof globalThis !== 'undefined' ? globalThis.__oihLinkRandom : null;
    if (typeof linkRand === 'function') {
      Promise.resolve(linkRand(32)).then((bytes) => {
        if (bytes) mixEntropy(new Uint8Array(bytes));
      }).catch(() => {});
    }
  } catch (_) {
    // ignore
  }
}

function randomBytes(length) {
  const n = length | 0;
  if (n <= 0) return new Uint8Array(0);
  const out = new Uint8Array(n);
  const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    webCrypto.getRandomValues(out);
    return out;
  }
  ensureRng();
  trySeedPlatform();
  let offset = 0;
  const zeros = new Uint8Array(64);
  while (offset < n) {
    if (_rngPos >= _rngBuf.length) {
      _rngBuf = libChacha.chacha20(_rngKey, _rngNonce, zeros, _rngCounter);
      _rngPos = 0;
      _rngCounter = (_rngCounter + 1) >>> 0;
      if (_rngCounter === 0) {
        _rngCounter = 1;
        _rngNonce[0] = (_rngNonce[0] + 1) & 0xff;
      }
      // Fast key erasure every 16 blocks
      if ((_rngCounter & 15) === 0) {
        const nextKey = libChacha.chacha20(_rngKey, _rngNonce, new Uint8Array(32), _rngCounter++);
        _rngKey.set(nextKey);
      }
    }
    const take = Math.min(n - offset, _rngBuf.length - _rngPos);
    out.set(_rngBuf.subarray(_rngPos, _rngPos + take), offset);
    _rngPos += take;
    offset += take;
  }
  return out;
}

// ------------------------------------------------------------------ SHA-384

const SHA384_IV = new Int32Array([
  0xcbbb9d5d | 0, 0xc1059ed8 | 0, 0x629a292a | 0, 0x367cd507 | 0,
  0x9159015a | 0, 0x3070dd17 | 0, 0x152fecd8 | 0, 0xf70e5939 | 0,
  0x67332667 | 0, 0xffc00b31 | 0, 0x8eb44a87 | 0, 0x68581511 | 0,
  0xdb0c2e0d | 0, 0x64f98fa7 | 0, 0x47b5481d | 0, 0xbefa4fa4 | 0,
]);

function wrapSha384Hasher(inner) {
  return {
    update(data) {
      inner.update(data);
      return this;
    },
    digest() {
      return inner.digest().subarray(0, 48);
    },
    clone() {
      return wrapSha384Hasher(inner.clone());
    },
  };
}

function sha384(data) {
  return sha384.create().update(data).digest();
}
sha384.blockSize = 128;
sha384.outputSize = 48;
sha384.algorithm = 'sha384';
sha384.create = function () {
  const inner = sha512.create();
  inner.state.set(SHA384_IV);
  return wrapSha384Hasher(inner);
};

// ------------------------------------------------------------------ MD4 (RFC 1320)

function rotl32(x, s) {
  return (x << s) | (x >>> (32 - s));
}

function md4Compress(state, block, offset) {
  const X = new Int32Array(16);
  for (let i = 0; i < 16; i++) {
    const o = offset + i * 4;
    X[i] = block[o] | (block[o + 1] << 8) | (block[o + 2] << 16) | (block[o + 3] << 24);
  }
  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];

  const S1 = [3, 7, 11, 19];
  for (let i = 0; i < 16; i++) {
    const f = (b & c) | (~b & d);
    const t = rotl32((a + f + X[i]) | 0, S1[i & 3]);
    a = d; d = c; c = b; b = t;
  }
  const IDX2 = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
  const S2 = [3, 5, 9, 13];
  for (let i = 0; i < 16; i++) {
    const g = (b & c) | (b & d) | (c & d);
    const t = rotl32((a + g + X[IDX2[i]] + 0x5a827999) | 0, S2[i & 3]);
    a = d; d = c; c = b; b = t;
  }
  const IDX3 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
  const S3 = [3, 9, 11, 15];
  for (let i = 0; i < 16; i++) {
    const h = b ^ c ^ d;
    const t = rotl32((a + h + X[IDX3[i]] + 0x6ed9eba1) | 0, S3[i & 3]);
    a = d; d = c; c = b; b = t;
  }

  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
}

function md4(input) {
  const data = libUtil.toBytes(input);
  const state = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]);
  const n = data.length;
  let offset = 0;
  while (offset + 64 <= n) {
    md4Compress(state, data, offset);
    offset += 64;
  }
  const tail = new Uint8Array(128);
  const rem = n - offset;
  if (rem > 0) tail.set(data.subarray(offset), 0);
  tail[rem] = 0x80;
  const padBlocks = rem >= 56 ? 2 : 1;
  const bitPos = padBlocks * 64 - 8;
  const bitsLow = (n << 3) >>> 0;
  const bitsHigh = Math.floor(n / 0x20000000) >>> 0;
  tail[bitPos] = bitsLow & 0xff;
  tail[bitPos + 1] = (bitsLow >>> 8) & 0xff;
  tail[bitPos + 2] = (bitsLow >>> 16) & 0xff;
  tail[bitPos + 3] = (bitsLow >>> 24) & 0xff;
  tail[bitPos + 4] = bitsHigh & 0xff;
  tail[bitPos + 5] = (bitsHigh >>> 8) & 0xff;
  tail[bitPos + 6] = (bitsHigh >>> 16) & 0xff;
  tail[bitPos + 7] = (bitsHigh >>> 24) & 0xff;
  md4Compress(state, tail, 0);
  if (padBlocks === 2) md4Compress(state, tail, 64);

  const out = new Uint8Array(16);
  for (let i = 0; i < 4; i++) {
    const w = state[i];
    out[i * 4] = w & 0xff;
    out[i * 4 + 1] = (w >>> 8) & 0xff;
    out[i * 4 + 2] = (w >>> 16) & 0xff;
    out[i * 4 + 3] = (w >>> 24) & 0xff;
  }
  return out;
}

// ------------------------------------------------------------------ TLS 1.2 PRF

function tls12Prf(secret, label, seed, length, hashFn) {
  const fn = hashFn || sha256;
  const labelBytes = libUtil.fromText(label);
  const seedBytes = libUtil.toBytes(seed);
  const fullSeed = new Uint8Array(labelBytes.length + seedBytes.length);
  fullSeed.set(labelBytes, 0);
  fullSeed.set(seedBytes, labelBytes.length);

  const out = new Uint8Array(length);
  let a = hmac(fn, secret, fullSeed);
  let offset = 0;
  const blockInput = new Uint8Array(a.length + fullSeed.length);
  blockInput.set(fullSeed, a.length);
  while (offset < length) {
    blockInput.set(a, 0);
    const chunk = hmac(fn, secret, blockInput);
    const take = Math.min(length - offset, chunk.length);
    out.set(chunk.subarray(0, take), offset);
    offset += take;
    if (offset < length) a = hmac(fn, secret, a);
  }
  return out;
}

// ------------------------------------------------------------------ Stateful RC4

function createRc4(keyInput) {
  const key = libUtil.toBytes(keyInput);
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
  }
  let x = 0;
  let y = 0;

  function updateInPlace(buf) {
    const len = buf.length;
    for (let k = 0; k < len; k++) {
      x = (x + 1) & 0xff;
      const sx = s[x];
      y = (y + sx) & 0xff;
      const sy = s[y];
      s[x] = sy;
      s[y] = sx;
      buf[k] ^= s[(sx + sy) & 0xff];
    }
    return buf;
  }

  return {
    updateInPlace,
    update(data) {
      const copy = new Uint8Array(libUtil.toBytes(data));
      return updateInPlace(copy);
    },
  };
}

// ------------------------------------------------------------------ Fast AES-GCM (Shoup 4-bit Table GHASH + Unrolled AES-CTR)

const GHASH_R = new Uint32Array([
  0x00000000, 0x1c200000, 0x38400000, 0x24600000,
  0x70800000, 0x6ca00000, 0x48c00000, 0x54e00000,
  0xe1000000, 0xfd200000, 0xd9400000, 0xc5600000,
  0x91800000, 0x8da00000, 0xa9c00000, 0xb5e00000,
]);

function readBE32(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function writeBE32(b, o, v) {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

/**
 * Precomputes Shoup's 16-entry 4-bit multiplication table M[0..15] (64 uint32 words)
 * for GHASH key H. Cuts GHASH from 128 bit-loops per block to 32 table lookups!
 */
function buildGhashTable(H) {
  const M = new Uint32Array(64); // 16 * 4 words
  // M[8] = H
  M[32] = readBE32(H, 0);
  M[33] = readBE32(H, 4);
  M[34] = readBE32(H, 8);
  M[35] = readBE32(H, 12);

  // M[4], M[2], M[1] by right-shifting in GF(2^128)
  for (let half = 4; half >= 1; half >>= 1) {
    const src = (half << 1) * 4;
    const dst = half * 4;
    const w0 = M[src];
    const w1 = M[src + 1];
    const w2 = M[src + 2];
    const w3 = M[src + 3];
    const carry = (w3 & 1) ? 0xe1000000 : 0;
    M[dst] = ((w0 >>> 1) ^ carry) >>> 0;
    M[dst + 1] = ((w1 >>> 1) | ((w0 & 1) << 31)) >>> 0;
    M[dst + 2] = ((w2 >>> 1) | ((w1 & 1) << 31)) >>> 0;
    M[dst + 3] = ((w3 >>> 1) | ((w2 & 1) << 31)) >>> 0;
  }

  // Fill remaining combinations by XOR
  for (let base = 2; base <= 8; base <<= 1) {
    const bOff = base * 4;
    for (let k = 1; k < base; k++) {
      const kOff = k * 4;
      const dOff = (base + k) * 4;
      M[dOff] = (M[bOff] ^ M[kOff]) >>> 0;
      M[dOff + 1] = (M[bOff + 1] ^ M[kOff + 1]) >>> 0;
      M[dOff + 2] = (M[bOff + 2] ^ M[kOff + 2]) >>> 0;
      M[dOff + 3] = (M[bOff + 3] ^ M[kOff + 3]) >>> 0;
    }
  }
  return M;
}

function ghashBlock(M, state, block, offset) {
  const x0 = (state[0] ^ readBE32(block, offset)) >>> 0;
  const x1 = (state[1] ^ readBE32(block, offset + 4)) >>> 0;
  const x2 = (state[2] ^ readBE32(block, offset + 8)) >>> 0;
  const x3 = (state[3] ^ readBE32(block, offset + 12)) >>> 0;

  // Put bytes of X in temporary 16-byte view or process words from LSB byte (byte 15) to MSB byte (byte 0)
  let z0 = 0;
  let z1 = 0;
  let z2 = 0;
  let z3 = 0;

  // Process the 4 words from x3 (bytes 12..15) down to x0 (bytes 0..3)
  const words = [x3, x2, x1, x0];
  for (let wi = 0; wi < 4; wi++) {
    let w = words[wi];
    for (let bi = 0; bi < 4; bi++) {
      const byte = w & 0xff;
      w >>>= 8;

      // Low nibble first
      let nib = (byte & 0x0f) << 2;
      let rem = z3 & 0x0f;
      z3 = ((z3 >>> 4) | ((z2 & 0x0f) << 28)) >>> 0;
      z2 = ((z2 >>> 4) | ((z1 & 0x0f) << 28)) >>> 0;
      z1 = ((z1 >>> 4) | ((z0 & 0x0f) << 28)) >>> 0;
      z0 = ((z0 >>> 4) ^ GHASH_R[rem]) >>> 0;
      z0 = (z0 ^ M[nib]) >>> 0;
      z1 = (z1 ^ M[nib + 1]) >>> 0;
      z2 = (z2 ^ M[nib + 2]) >>> 0;
      z3 = (z3 ^ M[nib + 3]) >>> 0;

      // High nibble next
      nib = (byte >>> 4) << 2;
      rem = z3 & 0x0f;
      z3 = ((z3 >>> 4) | ((z2 & 0x0f) << 28)) >>> 0;
      z2 = ((z2 >>> 4) | ((z1 & 0x0f) << 28)) >>> 0;
      z1 = ((z1 >>> 4) | ((z0 & 0x0f) << 28)) >>> 0;
      z0 = ((z0 >>> 4) ^ GHASH_R[rem]) >>> 0;
      z0 = (z0 ^ M[nib]) >>> 0;
      z1 = (z1 ^ M[nib + 1]) >>> 0;
      z2 = (z2 ^ M[nib + 2]) >>> 0;
      z3 = (z3 ^ M[nib + 3]) >>> 0;
    }
  }

  state[0] = z0;
  state[1] = z1;
  state[2] = z2;
  state[3] = z3;
}

function ghashCompute(M, aad, ciphertext) {
  const state = new Uint32Array(4);
  const pad = new Uint8Array(16);

  const aadLen = aad ? aad.length : 0;
  let off = 0;
  while (off + 16 <= aadLen) {
    ghashBlock(M, state, aad, off);
    off += 16;
  }
  if (off < aadLen) {
    pad.fill(0);
    pad.set(aad.subarray(off), 0);
    ghashBlock(M, state, pad, 0);
  }

  const ctLen = ciphertext.length;
  off = 0;
  while (off + 16 <= ctLen) {
    ghashBlock(M, state, ciphertext, off);
    off += 16;
  }
  if (off < ctLen) {
    pad.fill(0);
    pad.set(ciphertext.subarray(off), 0);
    ghashBlock(M, state, pad, 0);
  }

  // 64-bit bit-lengths of AAD and Ciphertext
  pad.fill(0);
  const aadBitsHi = Math.floor(aadLen / 0x20000000) >>> 0;
  const aadBitsLo = (aadLen << 3) >>> 0;
  const ctBitsHi = Math.floor(ctLen / 0x20000000) >>> 0;
  const ctBitsLo = (ctLen << 3) >>> 0;
  writeBE32(pad, 0, aadBitsHi);
  writeBE32(pad, 4, aadBitsLo);
  writeBE32(pad, 8, ctBitsHi);
  writeBE32(pad, 12, ctBitsLo);
  ghashBlock(M, state, pad, 0);

  const out = new Uint8Array(16);
  writeBE32(out, 0, state[0]);
  writeBE32(out, 4, state[1]);
  writeBE32(out, 8, state[2]);
  writeBE32(out, 12, state[3]);
  return out;
}

/**
 * Reusable high-throughput AES-128/256-GCM context for TLS 1.2 bulk traffic.
 * Pre-expands AES round keys once and precomputes the 4-bit GHASH table once per session.
 */
function createAesGcm(rawKey) {
  const expanded = libAes.create(rawKey);
  const H = new Uint8Array(16);
  expanded.encryptBlock(H, 0, H, 0);
  const M = buildGhashTable(H);
  const j0 = new Uint8Array(16);
  const ctr = new Uint8Array(16);
  const ks = new Uint8Array(16);
  const sTag = new Uint8Array(16);

  function cryptCtr(iv12, input, out) {
    ctr.set(iv12, 0);
    let count = 2;
    const n = input.length;
    let off = 0;
    while (off + 16 <= n) {
      writeBE32(ctr, 12, count);
      count = (count + 1) >>> 0;
      expanded.encryptBlock(ctr, 0, ks, 0);
      for (let i = 0; i < 16; i++) out[off + i] = input[off + i] ^ ks[i];
      off += 16;
    }
    if (off < n) {
      writeBE32(ctr, 12, count);
      expanded.encryptBlock(ctr, 0, ks, 0);
      for (let i = 0; off + i < n; i++) out[off + i] = input[off + i] ^ ks[i];
    }
  }

  return {
    encrypt(iv12, plaintext, aad) {
      const pt = libUtil.toBytes(plaintext);
      const out = new Uint8Array(pt.length + 16);
      const ctView = out.subarray(0, pt.length);
      cryptCtr(iv12, pt, ctView);

      j0.set(iv12, 0);
      writeBE32(j0, 12, 1);
      expanded.encryptBlock(j0, 0, sTag, 0);
      const g = ghashCompute(M, aad, ctView);
      for (let i = 0; i < 16; i++) out[pt.length + i] = g[i] ^ sTag[i];
      return out;
    },
    decrypt(iv12, sealed, aad) {
      if (sealed.length < 16) return null;
      const ctLen = sealed.length - 16;
      const ctView = sealed.subarray(0, ctLen);

      j0.set(iv12, 0);
      writeBE32(j0, 12, 1);
      expanded.encryptBlock(j0, 0, sTag, 0);
      const g = ghashCompute(M, aad, ctView);
      let diff = 0;
      for (let i = 0; i < 16; i++) {
        diff |= (g[i] ^ sTag[i]) ^ sealed[ctLen + i];
      }
      if (diff !== 0) return null;

      const pt = new Uint8Array(ctLen);
      cryptCtr(iv12, ctView, pt);
      return pt;
    },
  };
}

function createAesCbc(rawKey) {
  const expanded = libAes.create(rawKey);
  return {
    encryptNoPad(iv, blocks) {
      return libAes.cbc.encrypt(expanded, iv, blocks, { padding: false });
    },
    decryptNoPad(iv, blocks) {
      return libAes.cbc.decrypt(expanded, iv, blocks, { padding: false });
    },
  };
}

// ------------------------------------------------------------------ BigInt Helpers, RSA & NIST P-256 (secp256r1)

const BI0 = BigInt(0);
const BI1 = BigInt(1);
const BI2 = BigInt(2);
const BI3 = BigInt(3);
const BI4 = BigInt(4);
const BI8 = BigInt(8);
const BI_FF = BigInt(0xff);

function bytesToBigBE(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex.length ? BigInt('0x' + hex) : BI0;
}

function bigToBytesBE(value, width) {
  const out = new Uint8Array(width);
  let v = value;
  for (let i = width - 1; i >= 0 && v > BI0; i--) {
    out[i] = Number(v & BI_FF);
    v >>= BI8;
  }
  return out;
}

function bytesToBigLE(bytes) {
  let hex = '';
  for (let i = bytes.length - 1; i >= 0; i--) {
    const b = bytes[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex.length ? BigInt('0x' + hex) : BI0;
}

function bigToBytesLE(value, width) {
  const out = new Uint8Array(width);
  let v = value;
  for (let i = 0; i < width && v > BI0; i++) {
    out[i] = Number(v & BI_FF);
    v >>= BI8;
  }
  return out;
}

function modPow(base, exp, mod) {
  if (mod <= BI1) return BI0;
  let result = BI1;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > BI0) {
    if ((e & BI1) === BI1) result = (result * b) % mod;
    e >>= BI1;
    if (e > BI0) b = (b * b) % mod;
  }
  return result;
}

function modInv(a, m) {
  let t = BI0;
  let newT = BI1;
  let r = m;
  let newR = ((a % m) + m) % m;
  while (newR !== BI0) {
    const q = r / newR;
    const tmpT = t - q * newT;
    t = newT;
    newT = tmpT;
    const tmpR = r - q * newR;
    r = newR;
    newR = tmpR;
  }
  if (r > BI1) throw new Error('Not invertible');
  return t < BI0 ? t + m : t;
}

function stripLeadingZeros(bytes) {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  return i > 0 ? bytes.subarray(i) : bytes;
}

/**
 * RSA PKCS#1 v1.5 public-key encryption (RFC 8017) for TLS_RSA_* key exchange.
 */
function rsaEncryptPkcs1(modulusBytes, exponentBytes, message) {
  const modClean = stripLeadingZeros(modulusBytes);
  const k = modClean.length;
  if (message.length > k - 11) throw new Error('RSA message too long');
  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  const psLen = k - message.length - 3;
  let filled = 0;
  while (filled < psLen) {
    const rnd = randomBytes(psLen - filled + 8);
    for (let i = 0; i < rnd.length && filled < psLen; i++) {
      if (rnd[i] !== 0) {
        em[2 + filled] = rnd[i];
        filled++;
      }
    }
  }
  em[2 + psLen] = 0x00;
  em.set(message, 3 + psLen);
  const n = bytesToBigBE(modClean);
  const e = bytesToBigBE(exponentBytes);
  const m = bytesToBigBE(em);
  const c = modPow(m, e, n);
  return bigToBytesBE(c, k);
}

/**
 * Classic RDP Security Exchange little-endian RSA modPow (MS-RDPBCGR 5.3.4).
 */
function rsaEncryptClassicRdpLE(modulusLE, exponentLE, clientRandomLE, outLen) {
  const n = bytesToBigLE(modulusLE);
  const e = bytesToBigLE(exponentLE);
  const m = bytesToBigLE(clientRandomLE);
  const c = modPow(m, e, n);
  return bigToBytesLE(c, outLen);
}

// ------------------------------------------------------------------ NIST P-256 (secp256r1) ECDHE

const P256_P = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const P256_B = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b');
const P256_GX = BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296');
const P256_GY = BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5');

function fpMod(x) {
  const r = x % P256_P;
  return r < BI0 ? r + P256_P : r;
}

// Jacobian projective point [X, Y, Z], affine = (X / Z^2, Y / Z^3); point at infinity has Z = 0
function p256Double(pt) {
  const X1 = pt[0];
  const Y1 = pt[1];
  const Z1 = pt[2];
  if (Z1 === BI0 || Y1 === BI0) return [BI0, BI1, BI0];

  const Z2 = fpMod(Z1 * Z1);
  // Since a = -3 mod p, M = 3*(X1^2 - Z1^4) = 3*(X1 - Z1^2)*(X1 + Z1^2)
  const M = fpMod(BI3 * fpMod((X1 - Z2) * (X1 + Z2)));
  const Y2 = fpMod(Y1 * Y1);
  const S = fpMod(BI4 * X1 * Y2);
  const X3 = fpMod(M * M - BI2 * S);
  const Y4 = fpMod(Y2 * Y2);
  const Y3 = fpMod(M * (S - X3) - BI8 * Y4);
  const Z3 = fpMod(BI2 * Y1 * Z1);
  return [X3, Y3, Z3];
}

function p256Add(p1, p2) {
  const X1 = p1[0]; const Y1 = p1[1]; const Z1 = p1[2];
  const X2 = p2[0]; const Y2 = p2[1]; const Z2 = p2[2];
  if (Z1 === BI0) return p2;
  if (Z2 === BI0) return p1;

  const Z1Z1 = fpMod(Z1 * Z1);
  const Z2Z2 = fpMod(Z2 * Z2);
  const U1 = fpMod(X1 * Z2Z2);
  const U2 = fpMod(X2 * Z1Z1);
  const S1 = fpMod(Y1 * fpMod(Z2 * Z2Z2));
  const S2 = fpMod(Y2 * fpMod(Z1 * Z1Z1));

  if (U1 === U2) {
    if (S1 !== S2) return [BI0, BI1, BI0];
    return p256Double(p1);
  }

  const H = fpMod(U2 - U1);
  const HH = fpMod(H * H);
  const HHH = fpMod(H * HH);
  const R = fpMod(S2 - S1);
  const U1HH = fpMod(U1 * HH);

  const X3 = fpMod(R * R - HHH - BI2 * U1HH);
  const Y3 = fpMod(R * (U1HH - X3) - S1 * HHH);
  const Z3 = fpMod(H * fpMod(Z1 * Z2));
  return [X3, Y3, Z3];
}

function p256Mul(scalar, ax, ay) {
  let k = scalar;
  let result = [BI0, BI1, BI0];
  let addend = [ax, ay, BI1];
  while (k > BI0) {
    if ((k & BI1) === BI1) result = p256Add(result, addend);
    k >>= BI1;
    if (k > BI0) addend = p256Double(addend);
  }
  if (result[2] === BI0) throw new Error('Invalid P-256 point at infinity');
  const zInv = modInv(result[2], P256_P);
  const zInv2 = fpMod(zInv * zInv);
  const zInv3 = fpMod(zInv2 * zInv);
  return {
    x: fpMod(result[0] * zInv2),
    y: fpMod(result[1] * zInv3),
  };
}

function p256ValidatePoint(x, y) {
  if (x <= BI0 || x >= P256_P || y <= BI0 || y >= P256_P) return false;
  const lhs = fpMod(y * y);
  const rhs = fpMod(fpMod(x * x * x) - BI3 * x + P256_B);
  return lhs === rhs;
}

function p256KeyPair(privInput) {
  let d = BI0;
  let privBytes = privInput ? new Uint8Array(privInput) : null;
  if (privBytes && privBytes.length === 32) {
    d = bytesToBigBE(privBytes);
  }
  while (d <= BI0 || d >= P256_N) {
    privBytes = randomBytes(32);
    d = bytesToBigBE(privBytes);
  }
  const pub = p256Mul(d, P256_GX, P256_GY);
  const publicKey = new Uint8Array(65);
  publicKey[0] = 0x04;
  publicKey.set(bigToBytesBE(pub.x, 32), 1);
  publicKey.set(bigToBytesBE(pub.y, 32), 33);
  return { privateKey: privBytes, publicKey };
}

function p256SharedSecret(privateKeyBytes, peerPublicBytes) {
  if (!peerPublicBytes || peerPublicBytes.length !== 65 || peerPublicBytes[0] !== 0x04) {
    throw new Error('Expected uncompressed 65-byte P-256 public key');
  }
  const px = bytesToBigBE(peerPublicBytes.subarray(1, 33));
  const py = bytesToBigBE(peerPublicBytes.subarray(33, 65));
  if (!p256ValidatePoint(px, py)) {
    throw new Error('Peer P-256 public key is not on curve');
  }
  const d = bytesToBigBE(privateKeyBytes);
  if (d <= BI0 || d >= P256_N) throw new Error('Invalid P-256 private key');
  const shared = p256Mul(d, px, py);
  return bigToBytesBE(shared.x, 32);
}

// ------------------------------------------------------------------ Byte / Encoding Utilities

function concatBytes(parts) {
  let total = 0;
  for (let i = 0; i < parts.length; i++) total += parts[i].length;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], off);
    off += parts[i].length;
  }
  return out;
}

function utf16leEncode(str) {
  const s = String(str || '');
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  return out;
}

function utf16leDecode(bytes) {
  const n = bytes.length & ~1;
  let out = '';
  for (let i = 0; i < n; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function utf8Encode(str) {
  return libUtil.fromText(String(str || ''));
}

function utf8Decode(bytes) {
  const b = libUtil.toBytes(bytes);
  let out = '';
  let i = 0;
  while (i < b.length) {
    const c = b[i++];
    if (c < 0x80) {
      out += String.fromCharCode(c);
    } else if ((c & 0xe0) === 0xc0 && i < b.length) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (b[i++] & 0x3f));
    } else if ((c & 0xf0) === 0xe0 && i + 1 < b.length) {
      const c2 = b[i++];
      const c3 = b[i++];
      out += String.fromCharCode(((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f));
    } else if ((c & 0xf8) === 0xf0 && i + 2 < b.length) {
      const c2 = b[i++];
      const c3 = b[i++];
      const c4 = b[i++];
      const cp = ((c & 0x07) << 18) | ((c2 & 0x3f) << 12) | ((c3 & 0x3f) << 6) | (c4 & 0x3f);
      out += String.fromCodePoint(cp);
    }
  }
  return out;
}

function toHexColon(bytes) {
  const hex = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    hex.push((b < 16 ? '0' : '') + b.toString(16).toUpperCase());
  }
  return hex.join(':');
}

function constantTimeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

module.exports = {
  randomBytes,
  md4,
  md5,
  sha1,
  sha256,
  sha384,
  sha512,
  hmac,
  tls12Prf,
  createRc4,
  createAesGcm,
  createAesCbc,
  chacha20poly1305,
  x25519,
  rsaEncryptPkcs1,
  rsaEncryptClassicRdpLE,
  p256KeyPair,
  p256SharedSecret,
  concatBytes,
  utf16leEncode,
  utf16leDecode,
  utf8Encode,
  utf8Decode,
  toHexColon,
  constantTimeEqual,
};
