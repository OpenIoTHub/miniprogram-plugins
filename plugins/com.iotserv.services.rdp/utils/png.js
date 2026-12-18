'use strict';

// Fast pure-JS PNG (RGB24) encoder and Base64 helper for mini-program canvas
// drawImage uploads. Uses fixed-Huffman LZ77 RLE (dist 1, dist 3 = horizontal
// RGB pixel repeat, dist stride = vertical scanline repeat) with automatic
// stored-block fallback so desktop UI compresses 5x-40x in a few milliseconds
// while photographic content never expands.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const CRC_TABLE = (function () {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes, start, length) {
  let c = 0xffffffff;
  const end = start + length;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let s1 = 1;
  let s2 = 0;
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const end = Math.min(len, i + 5552);
    for (; i < end; i++) {
      s1 += bytes[i];
      s2 += s1;
    }
    s1 %= 65521;
    s2 %= 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function revBits(value, bits) {
  let out = 0;
  for (let i = 0; i < bits; i++) {
    out = (out << 1) | ((value >>> i) & 1);
  }
  return out;
}

// RFC 1951 fixed Huffman tables (pre-reversed for LSB-first bitstream writing).
const LIT_CODE = new Uint16Array(288);
const LIT_BITS = new Uint8Array(288);
(function () {
  for (let i = 0; i <= 143; i++) { LIT_CODE[i] = revBits(0x30 + i, 8); LIT_BITS[i] = 8; }
  for (let i = 144; i <= 255; i++) { LIT_CODE[i] = revBits(0x190 + (i - 144), 9); LIT_BITS[i] = 9; }
  for (let i = 256; i <= 279; i++) { LIT_CODE[i] = revBits(i - 256, 7); LIT_BITS[i] = 7; }
  for (let i = 280; i <= 287; i++) { LIT_CODE[i] = revBits(0xc0 + (i - 280), 8); LIT_BITS[i] = 8; }
})();

const DIST_REV = new Uint8Array(30);
for (let i = 0; i < 30; i++) DIST_REV[i] = revBits(i, 5);

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const LEN_SYM = new Uint16Array(259);
const LEN_EX_BITS = new Uint8Array(259);
const LEN_EX_VAL = new Uint8Array(259);
(function () {
  for (let s = 0; s < LEN_BASE.length; s++) {
    const base = LEN_BASE[s];
    const extra = LEN_EXTRA[s];
    const count = s === 28 ? 1 : (1 << extra);
    for (let k = 0; k < count && base + k <= 258; k++) {
      LEN_SYM[base + k] = 257 + s;
      LEN_EX_BITS[base + k] = extra;
      LEN_EX_VAL[base + k] = k;
    }
  }
})();

const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];

function encodeDistance(dist) {
  if (dist < 1 || dist > 32768) return null;
  let lo = 0;
  let hi = 29;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (DIST_BASE[mid] <= dist) lo = mid;
    else hi = mid - 1;
  }
  return {
    code: DIST_REV[lo],
    extraBits: DIST_EXTRA[lo],
    extraVal: dist - DIST_BASE[lo],
  };
}

function deflateStored(raw) {
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const out = new Uint8Array(raw.length + blocks * 5);
  let pos = 0;
  let off = 0;
  for (let b = 0; b < blocks; b++) {
    const last = b === blocks - 1 ? 1 : 0;
    const len = Math.min(65535, raw.length - off);
    const nlen = (~len) & 0xffff;
    out[pos++] = last; // BFINAL=last, BTYPE=00
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) out.set(raw.subarray(off, off + len), pos);
    pos += len;
    off += len;
  }
  return out;
}

function deflateFast(raw, rowStride) {
  const len = raw.length;
  // Bail out to stored blocks if compressed size exceeds raw.length.
  const limit = len;
  const out = new Uint8Array(limit + 16);
  let outPos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  function putBits(val, n) {
    bitBuf |= val << bitCount;
    bitCount += n;
    while (bitCount >= 8) {
      out[outPos++] = bitBuf & 0xff;
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  }

  // BFINAL = 1, BTYPE = 01 (fixed Huffman)
  putBits(3, 3);

  const d1Code = DIST_REV[0]; // dist 1 -> code 0, 0 extra bits
  const d3Code = DIST_REV[2]; // dist 3 -> code 2, 0 extra bits
  const rowDist = rowStride <= 32768 ? encodeDistance(rowStride) : null;

  let i = 0;
  while (i < len) {
    if (outPos >= limit) return deflateStored(raw);

    let bestLen = 0;
    let bestKind = 0; // 1 = dist1, 2 = dist3, 3 = rowStride
    const maxMatch = Math.min(258, len - i);

    if (maxMatch >= 3) {
      // Check dist 1 (solid gray/black/white runs)
      if (i >= 1 && raw[i] === raw[i - 1] && raw[i + 1] === raw[i] && raw[i + 2] === raw[i]) {
        const b = raw[i];
        let m = 3;
        while (m < maxMatch && raw[i + m] === b) m++;
        bestLen = m;
        bestKind = 1;
      }
      // Check dist 3 (horizontal RGB pixel repeat)
      if (bestLen < maxMatch && i >= 3
        && raw[i] === raw[i - 3] && raw[i + 1] === raw[i - 2] && raw[i + 2] === raw[i - 1]) {
        let m = 3;
        while (m < maxMatch && raw[i + m] === raw[i + m - 3]) m++;
        if (m > bestLen) {
          bestLen = m;
          bestKind = 2;
        }
      }
      // Check dist rowStride (vertical scanline repeat)
      if (rowDist && bestLen < maxMatch && i >= rowStride
        && raw[i] === raw[i - rowStride]
        && raw[i + 1] === raw[i - rowStride + 1]
        && raw[i + 2] === raw[i - rowStride + 2]) {
        let m = 3;
        while (m < maxMatch && raw[i + m] === raw[i + m - rowStride]) m++;
        // Row distance costs extra bits, so require >= 4 bytes or beat shorter run
        if (m > bestLen && (m >= 4 || bestLen === 0)) {
          bestLen = m;
          bestKind = 3;
        }
      }
    }

    if (bestLen >= 3) {
      const sym = LEN_SYM[bestLen];
      putBits(LIT_CODE[sym], LIT_BITS[sym]);
      const lExBits = LEN_EX_BITS[bestLen];
      if (lExBits) putBits(LEN_EX_VAL[bestLen], lExBits);
      if (bestKind === 1) {
        putBits(d1Code, 5);
      } else if (bestKind === 2) {
        putBits(d3Code, 5);
      } else {
        putBits(rowDist.code, 5);
        if (rowDist.extraBits) putBits(rowDist.extraVal, rowDist.extraBits);
      }
      i += bestLen;
    } else {
      const lit = raw[i++];
      putBits(LIT_CODE[lit], LIT_BITS[lit]);
    }
  }

  // End-of-block symbol 256
  putBits(LIT_CODE[256], LIT_BITS[256]);
  if (bitCount > 0) out[outPos++] = bitBuf & 0xff;
  if (outPos >= limit) return deflateStored(raw);
  return out.subarray(0, outPos);
}

function writeU32BE(buf, offset, value) {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

/**
 * Encodes an RGBA Uint8Array/Uint8ClampedArray (`width * height * 4`) as an
 * RFC-compliant 24-bit RGB PNG Uint8Array.
 */
function encodeRgba(rgba, width, height) {
  const w = width | 0;
  const h = height | 0;
  const rowStride = 1 + w * 3;
  const raw = new Uint8Array(rowStride * h);
  let src = 0;
  let dst = 0;
  for (let y = 0; y < h; y++) {
    raw[dst++] = 0; // filter: None
    for (let x = 0; x < w; x++) {
      raw[dst++] = rgba[src];
      raw[dst++] = rgba[src + 1];
      raw[dst++] = rgba[src + 2];
      src += 4;
    }
  }
  return encodeScanlines(raw, w, h, rowStride);
}

/**
 * Encodes pre-built PNG RGB scanlines (`(1 + w * 3) * h` bytes, filter byte 0
 * per row) into a PNG Uint8Array.
 */
function encodeScanlines(raw, width, height, rowStride) {
  const deflated = deflateFast(raw, rowStride);
  const adler = adler32(raw);
  const idatLen = 2 + deflated.length + 4;
  // 8 sig + 25 IHDR + (12 + idatLen) IDAT + 12 IEND
  const png = new Uint8Array(8 + 25 + 12 + idatLen + 12);

  // PNG signature
  png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);

  // IHDR chunk
  writeU32BE(png, 8, 13);
  png[12] = 73; png[13] = 72; png[14] = 68; png[15] = 82; // 'IHDR'
  writeU32BE(png, 16, width);
  writeU32BE(png, 20, height);
  png[24] = 8; // bit depth
  png[25] = 2; // color type: Truecolor RGB
  png[26] = 0; // compression
  png[27] = 0; // filter
  png[28] = 0; // interlace
  writeU32BE(png, 29, crc32(png, 12, 17));

  // IDAT chunk
  let p = 33;
  writeU32BE(png, p, idatLen);
  png[p + 4] = 73; png[p + 5] = 68; png[p + 6] = 65; png[p + 7] = 84; // 'IDAT'
  png[p + 8] = 0x78; // zlib CMF (deflate, 32K window)
  png[p + 9] = 0x01; // zlib FLG (check bits valid: 0x7801 % 31 === 0)
  png.set(deflated, p + 10);
  writeU32BE(png, p + 10 + deflated.length, adler);
  writeU32BE(png, p + 8 + idatLen, crc32(png, p + 4, 4 + idatLen));

  // IEND chunk
  p += 12 + idatLen;
  writeU32BE(png, p, 0);
  png[p + 4] = 73; png[p + 5] = 69; png[p + 6] = 78; png[p + 7] = 68; // 'IEND'
  writeU32BE(png, p + 8, crc32(png, p + 4, 4));

  return png;
}

function toBase64(bytes) {
  const len = bytes.length;
  const chunks = [];
  const step = 3072; // multiple of 3 -> 4096 base64 chars per chunk
  for (let start = 0; start < len; start += step) {
    const end = Math.min(len, start + step);
    let part = '';
    for (let i = start; i < end; i += 3) {
      const a = bytes[i];
      const hasB = i + 1 < len;
      const hasC = i + 2 < len;
      const b = hasB ? bytes[i + 1] : 0;
      const c = hasC ? bytes[i + 2] : 0;
      const tri = (a << 16) | (b << 8) | c;
      part += B64.charAt((tri >>> 18) & 63)
        + B64.charAt((tri >>> 12) & 63)
        + (hasB ? B64.charAt((tri >>> 6) & 63) : '=')
        + (hasC ? B64.charAt(tri & 63) : '=');
    }
    chunks.push(part);
  }
  return chunks.join('');
}

function dataUrl(mime, bytes) {
  return 'data:' + mime + ';base64,' + toBase64(bytes);
}

module.exports = {
  encodeRgba: encodeRgba,
  encodeScanlines: encodeScanlines,
  toBase64: toBase64,
  dataUrl: dataUrl,
};
