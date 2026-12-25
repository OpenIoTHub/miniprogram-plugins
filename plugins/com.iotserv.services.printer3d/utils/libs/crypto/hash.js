// MD5 (RFC 1321), SHA-1 (RFC 3174), SHA-256 and SHA-512 (FIPS 180-4),
// HMAC (RFC 2104), HKDF (RFC 5869) and PBKDF2 (RFC 8018).
//
// A hash is a function: sha256(bytes) returns the digest. It also carries
// create() for incremental use, blockSize, outputSize and algorithm.

'use strict';

var util = require('./util.js');

var toBytes = util.toBytes;
var CryptoError = util.CryptoError;

// ------------------------------------------------------------ the framework

function Hasher(algo) {
  this.algo = algo;
  this.state = new Int32Array(algo.iv);
  this.block = new Uint8Array(algo.blockSize);
  this.pos = 0;
  this.total = 0;
  this.done = false;
}

Hasher.prototype.update = function (data) {
  if (this.done) throw CryptoError('bad_state', 'the hash is already finished');
  data = toBytes(data);
  var algo = this.algo;
  var size = algo.blockSize;
  var block = this.block;
  var n = data.length;
  var i = 0;
  this.total += n;
  if (this.pos > 0) {
    var take = Math.min(size - this.pos, n);
    block.set(data.subarray(0, take), this.pos);
    this.pos += take;
    i = take;
    if (this.pos < size) return this;
    algo.compress(this.state, block, 0);
    this.pos = 0;
  }
  for (; i + size <= n; i += size) algo.compress(this.state, data, i);
  if (i < n) {
    block.set(data.subarray(i), 0);
    this.pos = n - i;
  }
  return this;
};

Hasher.prototype.digest = function () {
  if (this.done) throw CryptoError('bad_state', 'the hash is already finished');
  this.done = true;
  var algo = this.algo;
  var size = algo.blockSize;
  var block = this.block;
  var lengthBytes = size === 128 ? 16 : 8;
  var pos = this.pos;
  var i;
  block[pos++] = 0x80;
  if (pos > size - lengthBytes) {
    for (i = pos; i < size; i++) block[i] = 0;
    algo.compress(this.state, block, 0);
    pos = 0;
  }
  for (i = pos; i < size; i++) block[i] = 0;
  var bitsHigh = Math.floor(this.total / 0x20000000);
  var bitsLow = (this.total << 3) >>> 0;
  if (algo.littleEndian) {
    writeLE32(block, size - 8, bitsLow);
    writeLE32(block, size - 4, bitsHigh);
  } else {
    writeBE32(block, size - 8, bitsHigh);
    writeBE32(block, size - 4, bitsLow);
  }
  algo.compress(this.state, block, 0);
  var out = new Uint8Array(algo.outputSize);
  for (i = 0; i < algo.outputSize / 4; i++) {
    if (algo.littleEndian) writeLE32(out, 4 * i, this.state[i]);
    else writeBE32(out, 4 * i, this.state[i]);
  }
  this.state.fill(0);
  block.fill(0);
  return out;
};

Hasher.prototype.clone = function () {
  var copy = new Hasher(this.algo);
  copy.state.set(this.state);
  copy.block.set(this.block);
  copy.pos = this.pos;
  copy.total = this.total;
  copy.done = this.done;
  return copy;
};

function writeBE32(out, offset, value) {
  out[offset] = value >>> 24;
  out[offset + 1] = (value >>> 16) & 255;
  out[offset + 2] = (value >>> 8) & 255;
  out[offset + 3] = value & 255;
}

function writeLE32(out, offset, value) {
  out[offset] = value & 255;
  out[offset + 1] = (value >>> 8) & 255;
  out[offset + 2] = (value >>> 16) & 255;
  out[offset + 3] = value >>> 24;
}

function readBE32(data, offset) {
  return (data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3];
}

function readLE32(data, offset) {
  return data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24);
}

function makeHash(algo) {
  var hash = function (data) {
    return new Hasher(algo).update(data).digest();
  };
  hash.create = function () {
    return new Hasher(algo);
  };
  hash.algorithm = algo.name;
  hash.blockSize = algo.blockSize;
  hash.outputSize = algo.outputSize;
  return hash;
}

// --------------------------------------------------------------------- MD5

var MD5_K = new Int32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]);

var MD5_SHIFT = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

var MD5_W = new Int32Array(16);

function md5Compress(state, data, offset) {
  var w = MD5_W;
  var i;
  for (i = 0; i < 16; i++) w[i] = readLE32(data, offset + 4 * i);
  var a = state[0];
  var b = state[1];
  var c = state[2];
  var d = state[3];
  for (i = 0; i < 64; i++) {
    var f;
    var g;
    if (i < 16) {
      f = (b & c) | (~b & d);
      g = i;
    } else if (i < 32) {
      f = (d & b) | (~d & c);
      g = (5 * i + 1) & 15;
    } else if (i < 48) {
      f = b ^ c ^ d;
      g = (3 * i + 5) & 15;
    } else {
      f = c ^ (b | ~d);
      g = (7 * i) & 15;
    }
    var shift = MD5_SHIFT[((i >> 4) << 2) | (i & 3)];
    var x = (a + f + MD5_K[i] + w[g]) | 0;
    a = d;
    d = c;
    c = b;
    b = (b + ((x << shift) | (x >>> (32 - shift)))) | 0;
  }
  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
}

var md5 = makeHash({
  name: 'md5',
  blockSize: 64,
  outputSize: 16,
  littleEndian: true,
  iv: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476],
  compress: md5Compress,
});

// ------------------------------------------------------------------- SHA-1

var SHA1_W = new Int32Array(80);

function sha1Compress(state, data, offset) {
  var w = SHA1_W;
  var t;
  for (t = 0; t < 16; t++) w[t] = readBE32(data, offset + 4 * t);
  for (t = 16; t < 80; t++) {
    var x = w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16];
    w[t] = (x << 1) | (x >>> 31);
  }
  var a = state[0];
  var b = state[1];
  var c = state[2];
  var d = state[3];
  var e = state[4];
  for (t = 0; t < 80; t++) {
    var f;
    var k;
    if (t < 20) {
      f = (b & c) | (~b & d);
      k = 0x5a827999;
    } else if (t < 40) {
      f = b ^ c ^ d;
      k = 0x6ed9eba1;
    } else if (t < 60) {
      f = (b & c) | (b & d) | (c & d);
      k = 0x8f1bbcdc;
    } else {
      f = b ^ c ^ d;
      k = 0xca62c1d6;
    }
    var temp = (((a << 5) | (a >>> 27)) + f + e + k + w[t]) | 0;
    e = d;
    d = c;
    c = (b << 30) | (b >>> 2);
    b = a;
    a = temp;
  }
  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
}

var sha1 = makeHash({
  name: 'sha1',
  blockSize: 64,
  outputSize: 20,
  littleEndian: false,
  iv: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0],
  compress: sha1Compress,
});

// ----------------------------------------------------------------- SHA-256

var SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

var SHA256_W = new Int32Array(64);

function sha256Compress(state, data, offset) {
  var w = SHA256_W;
  var t;
  var x;
  var y;
  for (t = 0; t < 16; t++) w[t] = readBE32(data, offset + 4 * t);
  for (t = 16; t < 64; t++) {
    x = w[t - 15];
    y = w[t - 2];
    var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
  }
  var a = state[0];
  var b = state[1];
  var c = state[2];
  var d = state[3];
  var e = state[4];
  var f = state[5];
  var g = state[6];
  var h = state[7];
  for (t = 0; t < 64; t++) {
    var sigma1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    var choose = (e & f) ^ (~e & g);
    var t1 = (h + sigma1 + choose + SHA256_K[t] + w[t]) | 0;
    var sigma0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    var majority = (a & b) ^ (a & c) ^ (b & c);
    var t2 = (sigma0 + majority) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

var sha256 = makeHash({
  name: 'sha256',
  blockSize: 64,
  outputSize: 32,
  littleEndian: false,
  iv: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
  compress: sha256Compress,
});

// ----------------------------------------------------------------- SHA-512
//
// 64-bit words are kept as pairs of 32-bit halves (high, low). Sums of the
// low halves are formed as doubles (exact below 2^53) and the carry moved
// into the high half.

var SHA512_K = new Int32Array([
  0x428a2f98, 0xd728ae22, 0x71374491, 0x23ef65cd, 0xb5c0fbcf, 0xec4d3b2f, 0xe9b5dba5, 0x8189dbbc,
  0x3956c25b, 0xf348b538, 0x59f111f1, 0xb605d019, 0x923f82a4, 0xaf194f9b, 0xab1c5ed5, 0xda6d8118,
  0xd807aa98, 0xa3030242, 0x12835b01, 0x45706fbe, 0x243185be, 0x4ee4b28c, 0x550c7dc3, 0xd5ffb4e2,
  0x72be5d74, 0xf27b896f, 0x80deb1fe, 0x3b1696b1, 0x9bdc06a7, 0x25c71235, 0xc19bf174, 0xcf692694,
  0xe49b69c1, 0x9ef14ad2, 0xefbe4786, 0x384f25e3, 0x0fc19dc6, 0x8b8cd5b5, 0x240ca1cc, 0x77ac9c65,
  0x2de92c6f, 0x592b0275, 0x4a7484aa, 0x6ea6e483, 0x5cb0a9dc, 0xbd41fbd4, 0x76f988da, 0x831153b5,
  0x983e5152, 0xee66dfab, 0xa831c66d, 0x2db43210, 0xb00327c8, 0x98fb213f, 0xbf597fc7, 0xbeef0ee4,
  0xc6e00bf3, 0x3da88fc2, 0xd5a79147, 0x930aa725, 0x06ca6351, 0xe003826f, 0x14292967, 0x0a0e6e70,
  0x27b70a85, 0x46d22ffc, 0x2e1b2138, 0x5c26c926, 0x4d2c6dfc, 0x5ac42aed, 0x53380d13, 0x9d95b3df,
  0x650a7354, 0x8baf63de, 0x766a0abb, 0x3c77b2a8, 0x81c2c92e, 0x47edaee6, 0x92722c85, 0x1482353b,
  0xa2bfe8a1, 0x4cf10364, 0xa81a664b, 0xbc423001, 0xc24b8b70, 0xd0f89791, 0xc76c51a3, 0x0654be30,
  0xd192e819, 0xd6ef5218, 0xd6990624, 0x5565a910, 0xf40e3585, 0x5771202a, 0x106aa070, 0x32bbd1b8,
  0x19a4c116, 0xb8d2d0c8, 0x1e376c08, 0x5141ab53, 0x2748774c, 0xdf8eeb99, 0x34b0bcb5, 0xe19b48a8,
  0x391c0cb3, 0xc5c95a63, 0x4ed8aa4a, 0xe3418acb, 0x5b9cca4f, 0x7763e373, 0x682e6ff3, 0xd6b2b8a3,
  0x748f82ee, 0x5defb2fc, 0x78a5636f, 0x43172f60, 0x84c87814, 0xa1f0ab72, 0x8cc70208, 0x1a6439ec,
  0x90befffa, 0x23631e28, 0xa4506ceb, 0xde82bde9, 0xbef9a3f7, 0xb2c67915, 0xc67178f2, 0xe372532b,
  0xca273ece, 0xea26619c, 0xd186b8c7, 0x21c0c207, 0xeada7dd6, 0xcde0eb1e, 0xf57d4f7f, 0xee6ed178,
  0x06f067aa, 0x72176fba, 0x0a637dc5, 0xa2c898a6, 0x113f9804, 0xbef90dae, 0x1b710b35, 0x131c471b,
  0x28db77f5, 0x23047d84, 0x32caab7b, 0x40c72493, 0x3c9ebe0a, 0x15c9bebc, 0x431d67c4, 0x9c100d4c,
  0x4cc5d4be, 0xcb3e42b6, 0x597f299c, 0xfc657e2a, 0x5fcb6fab, 0x3ad6faec, 0x6c44198c, 0x4a475817,
]);

var SHA512_W = new Int32Array(160);
var TWO_32 = 4294967296;

function sha512Compress(state, data, offset) {
  var w = SHA512_W;
  var t;
  var xh;
  var xl;
  var lo;
  for (t = 0; t < 16; t++) {
    w[2 * t] = readBE32(data, offset + 8 * t);
    w[2 * t + 1] = readBE32(data, offset + 8 * t + 4);
  }
  for (t = 16; t < 80; t++) {
    // sigma0 = rotr 1 ^ rotr 8 ^ shr 7 of w[t - 15]
    xh = w[2 * (t - 15)];
    xl = w[2 * (t - 15) + 1];
    var s0h = ((xh >>> 1) | (xl << 31)) ^ ((xh >>> 8) | (xl << 24)) ^ (xh >>> 7);
    var s0l = ((xl >>> 1) | (xh << 31)) ^ ((xl >>> 8) | (xh << 24)) ^ ((xl >>> 7) | (xh << 25));
    // sigma1 = rotr 19 ^ rotr 61 ^ shr 6 of w[t - 2]
    xh = w[2 * (t - 2)];
    xl = w[2 * (t - 2) + 1];
    var s1h = ((xh >>> 19) | (xl << 13)) ^ ((xl >>> 29) | (xh << 3)) ^ (xh >>> 6);
    var s1l = ((xl >>> 19) | (xh << 13)) ^ ((xh >>> 29) | (xl << 3)) ^ ((xl >>> 6) | (xh << 26));
    lo = (w[2 * (t - 16) + 1] >>> 0) + (s0l >>> 0) + (w[2 * (t - 7) + 1] >>> 0) + (s1l >>> 0);
    w[2 * t] = w[2 * (t - 16)] + s0h + w[2 * (t - 7)] + s1h + Math.floor(lo / TWO_32);
    w[2 * t + 1] = lo;
  }
  var aH = state[0];
  var aL = state[1];
  var bH = state[2];
  var bL = state[3];
  var cH = state[4];
  var cL = state[5];
  var dH = state[6];
  var dL = state[7];
  var eH = state[8];
  var eL = state[9];
  var fH = state[10];
  var fL = state[11];
  var gH = state[12];
  var gL = state[13];
  var hH = state[14];
  var hL = state[15];
  for (t = 0; t < 80; t++) {
    // Sigma1 = rotr 14 ^ rotr 18 ^ rotr 41 of e
    var sum1H = ((eH >>> 14) | (eL << 18)) ^ ((eH >>> 18) | (eL << 14)) ^ ((eL >>> 9) | (eH << 23));
    var sum1L = ((eL >>> 14) | (eH << 18)) ^ ((eL >>> 18) | (eH << 14)) ^ ((eH >>> 9) | (eL << 23));
    var chooseH = (eH & fH) ^ (~eH & gH);
    var chooseL = (eL & fL) ^ (~eL & gL);
    lo = (hL >>> 0) + (sum1L >>> 0) + (chooseL >>> 0) + (SHA512_K[2 * t + 1] >>> 0) + (w[2 * t + 1] >>> 0);
    var t1H = (hH + sum1H + chooseH + SHA512_K[2 * t] + w[2 * t] + Math.floor(lo / TWO_32)) | 0;
    var t1L = lo >>> 0;
    // Sigma0 = rotr 28 ^ rotr 34 ^ rotr 39 of a
    var sum0H = ((aH >>> 28) | (aL << 4)) ^ ((aL >>> 2) | (aH << 30)) ^ ((aL >>> 7) | (aH << 25));
    var sum0L = ((aL >>> 28) | (aH << 4)) ^ ((aH >>> 2) | (aL << 30)) ^ ((aH >>> 7) | (aL << 25));
    var majorityH = (aH & bH) ^ (aH & cH) ^ (bH & cH);
    var majorityL = (aL & bL) ^ (aL & cL) ^ (bL & cL);
    hH = gH;
    hL = gL;
    gH = fH;
    gL = fL;
    fH = eH;
    fL = eL;
    lo = (dL >>> 0) + t1L;
    eH = (dH + t1H + Math.floor(lo / TWO_32)) | 0;
    eL = lo | 0;
    dH = cH;
    dL = cL;
    cH = bH;
    cL = bL;
    bH = aH;
    bL = aL;
    lo = t1L + (sum0L >>> 0) + (majorityL >>> 0);
    aH = (t1H + sum0H + majorityH + Math.floor(lo / TWO_32)) | 0;
    aL = lo | 0;
  }
  add64(state, 0, aH, aL);
  add64(state, 2, bH, bL);
  add64(state, 4, cH, cL);
  add64(state, 6, dH, dL);
  add64(state, 8, eH, eL);
  add64(state, 10, fH, fL);
  add64(state, 12, gH, gL);
  add64(state, 14, hH, hL);
}

function add64(state, index, high, low) {
  var lo = (state[index + 1] >>> 0) + (low >>> 0);
  state[index] = state[index] + high + Math.floor(lo / TWO_32);
  state[index + 1] = lo;
}

var sha512 = makeHash({
  name: 'sha512',
  blockSize: 128,
  outputSize: 64,
  littleEndian: false,
  iv: [
    0x6a09e667, 0xf3bcc908, 0xbb67ae85, 0x84caa73b, 0x3c6ef372, 0xfe94f82b, 0xa54ff53a, 0x5f1d36f1,
    0x510e527f, 0xade682d1, 0x9b05688c, 0x2b3e6c1f, 0x1f83d9ab, 0xfb41bd6b, 0x5be0cd19, 0x137e2179,
  ],
  compress: sha512Compress,
});

var HASHES = { md5: md5, sha1: sha1, sha256: sha256, sha512: sha512 };

/** Accepts a hash function of this library or its name ('sha256', 'SHA-256'). */
function resolveHash(hash) {
  if (typeof hash === 'function' && typeof hash.create === 'function' && hash.blockSize) return hash;
  if (typeof hash === 'string') {
    var found = HASHES[hash.toLowerCase().replace(/[^a-z0-9]/g, '')];
    if (found) return found;
  }
  throw CryptoError('bad_input', 'unknown hash ' + hash);
}

// -------------------------------------------------------------------- HMAC

function Hmac(hash, key) {
  hash = resolveHash(hash);
  key = toBytes(key, 'the key');
  if (key.length > hash.blockSize) key = hash(key);
  var pad = new Uint8Array(hash.blockSize);
  pad.set(key);
  var i;
  for (i = 0; i < pad.length; i++) pad[i] ^= 0x36;
  this.hash = hash;
  this.inner = hash.create().update(pad);
  for (i = 0; i < pad.length; i++) pad[i] ^= 0x36 ^ 0x5c;
  this.outer = hash.create().update(pad);
  pad.fill(0);
}

Hmac.prototype.update = function (data) {
  this.inner.update(data);
  return this;
};

Hmac.prototype.digest = function () {
  return this.outer.update(this.inner.digest()).digest();
};

Hmac.prototype.clone = function () {
  var copy = Object.create(Hmac.prototype);
  copy.hash = this.hash;
  copy.inner = this.inner.clone();
  copy.outer = this.outer.clone();
  return copy;
};

function hmac(hash, key, data) {
  return new Hmac(hash, key).update(data).digest();
}

hmac.create = function (hash, key) {
  return new Hmac(hash, key);
};

// -------------------------------------------------------------------- HKDF

function hkdfExtract(hash, salt, ikm) {
  hash = resolveHash(hash);
  salt = toBytes(salt, 'the salt');
  if (salt.length === 0) salt = new Uint8Array(hash.outputSize);
  return hmac(hash, salt, ikm);
}

function hkdfExpand(hash, prk, info, length) {
  hash = resolveHash(hash);
  info = toBytes(info, 'the info');
  var size = hash.outputSize;
  if (!(length >= 0) || length > 255 * size) {
    throw CryptoError('bad_length', 'HKDF cannot produce ' + length + ' bytes');
  }
  var keyed = new Hmac(hash, prk);
  var out = new Uint8Array(length);
  var previous = new Uint8Array(0);
  var counter = new Uint8Array(1);
  for (var offset = 0, i = 1; offset < length; i++, offset += size) {
    counter[0] = i;
    previous = keyed.clone().update(previous).update(info).update(counter).digest();
    out.set(previous.subarray(0, Math.min(size, length - offset)), offset);
  }
  return out;
}

/** HKDF(hash, input key material, salt, info, length) per RFC 5869. */
function hkdf(hash, ikm, salt, info, length) {
  return hkdfExpand(hash, hkdfExtract(hash, salt, ikm), info, length);
}

hkdf.extract = hkdfExtract;
hkdf.expand = hkdfExpand;

// ------------------------------------------------------------------ PBKDF2

/** PBKDF2(hash, password, salt, iterations, length) per RFC 8018. */
function pbkdf2(hash, password, salt, iterations, length) {
  hash = resolveHash(hash);
  salt = toBytes(salt, 'the salt');
  if (!(iterations >= 1) || Math.floor(iterations) !== iterations) {
    throw CryptoError('bad_input', 'the iteration count must be a positive integer');
  }
  if (!(length >= 0)) throw CryptoError('bad_length', 'bad output length');
  var keyed = new Hmac(hash, password);
  var size = hash.outputSize;
  var out = new Uint8Array(length);
  var index = new Uint8Array(4);
  for (var offset = 0, block = 1; offset < length; block++, offset += size) {
    index[0] = block >>> 24;
    index[1] = (block >>> 16) & 255;
    index[2] = (block >>> 8) & 255;
    index[3] = block & 255;
    var u = keyed.clone().update(salt).update(index).digest();
    var t = new Uint8Array(u);
    for (var i = 1; i < iterations; i++) {
      u = keyed.clone().update(u).digest();
      for (var j = 0; j < size; j++) t[j] ^= u[j];
    }
    out.set(t.subarray(0, Math.min(size, length - offset)), offset);
  }
  return out;
}

module.exports = {
  md5: md5,
  sha1: sha1,
  sha256: sha256,
  sha512: sha512,
  resolveHash: resolveHash,
  hmac: hmac,
  hkdf: hkdf,
  pbkdf2: pbkdf2,
};
