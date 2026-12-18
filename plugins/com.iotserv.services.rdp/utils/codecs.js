'use strict';

// High-performance RDP bitmap & cursor codecs:
// - Precomputed 32-bit RGBA LUTs for 15bpp (RGB555) and 16bpp (RGB565)
// - Uncompressed DIB blitter (8/15/16/24/32bpp, bottom-up & top-down)
// - Interleaved RLE Decompressor ([MS-RDPBCGR] 2.2.9.1.1.3.1.2.4, 8/15/16/24bpp)
// - RDP 6.0 Planar Decompressor ([MS-RDPEGDI] 2.2.2.5.1, 32bpp RGB & AyCoCg + RLE + Chroma Subsampling)
// - NSCodec Decompressor ([MS-RDPNSC], 32bpp AyCoCg + plane RLE)
// - Server Pointer (Cursor) Decoder (1/15/16/24/32bpp XOR + 1bpp AND mask)

const IS_LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function packRgba32(r, g, b, a) {
  if (IS_LE) {
    return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0;
  }
  return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>> 0;
}

const RGB555_LUT = new Uint32Array(32768);
const RGB565_LUT = new Uint32Array(65536);
const PLANAR_DELTA_LUT = new Int16Array(256);

(function initCodecTables() {
  for (let v = 0; v < 32768; v++) {
    const r5 = (v >>> 10) & 0x1f;
    const g5 = (v >>> 5) & 0x1f;
    const b5 = v & 0x1f;
    const r = (r5 << 3) | (r5 >>> 2);
    const g = (g5 << 3) | (g5 >>> 2);
    const b = (b5 << 3) | (b5 >>> 2);
    RGB555_LUT[v] = packRgba32(r, g, b, 255);
  }
  for (let v = 0; v < 65536; v++) {
    const r5 = (v >>> 11) & 0x1f;
    const g6 = (v >>> 5) & 0x3f;
    const b5 = v & 0x1f;
    const r = (r5 << 3) | (r5 >>> 2);
    const g = (g6 << 2) | (g6 >>> 4);
    const b = (b5 << 3) | (b5 >>> 2);
    RGB565_LUT[v] = packRgba32(r, g, b, 255);
  }
  for (let d = 0; d < 256; d++) {
    PLANAR_DELTA_LUT[d] = (d & 1) ? -((d >>> 1) + 1) : (d >>> 1);
  }
})();

function clamp8(v) {
  return v < 0 ? 0 : (v > 255 ? 255 : v);
}

// Reusable tile scratch buffers to avoid GC pressure during 60fps desktop updates
let _tileScratch32 = new Uint32Array(128 * 128);
let _planeScratch = new Uint8Array(128 * 128 * 4);

function ensureTileScratch32(count) {
  if (_tileScratch32.length < count) {
    _tileScratch32 = new Uint32Array(Math.max(count, _tileScratch32.length * 2));
  }
  return _tileScratch32;
}

function ensurePlaneScratch(bytesLen) {
  if (_planeScratch.length < bytesLen) {
    _planeScratch = new Uint8Array(Math.max(bytesLen, _planeScratch.length * 2));
  }
  return _planeScratch;
}

function defaultPalette32() {
  const pal = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    pal[i] = packRgba32(i, i, i, 255);
  }
  return pal;
}

// ------------------------------------------------------------------ Blit Padded Bottom-Up Tile to Framebuffer

function blitTileBottomUp32(fb32, fbWidth, fbHeight, destLeft, destTop, drawW, drawH, tile32, bmpWidth, bmpHeight) {
  const maxW = Math.min(drawW, bmpWidth, fbWidth - destLeft);
  const maxH = Math.min(drawH, bmpHeight, fbHeight - destTop);
  if (maxW <= 0 || maxH <= 0) return null;

  const xStart = destLeft < 0 ? -destLeft : 0;
  const yStart = destTop < 0 ? -destTop : 0;
  for (let y = yStart; y < maxH; y++) {
    const srcRow = (bmpHeight - 1 - y) * bmpWidth;
    const dstRow = (destTop + y) * fbWidth + destLeft;
    for (let x = xStart; x < maxW; x++) {
      fb32[dstRow + x] = tile32[srcRow + x];
    }
  }
  return {
    x: Math.max(0, destLeft),
    y: Math.max(0, destTop),
    w: maxW - xStart,
    h: maxH - yStart,
  };
}

function blitTileTopDown32(fb32, fbWidth, fbHeight, destLeft, destTop, drawW, drawH, tile32, bmpWidth, bmpHeight) {
  const maxW = Math.min(drawW, bmpWidth, fbWidth - destLeft);
  const maxH = Math.min(drawH, bmpHeight, fbHeight - destTop);
  if (maxW <= 0 || maxH <= 0) return null;

  const xStart = destLeft < 0 ? -destLeft : 0;
  const yStart = destTop < 0 ? -destTop : 0;
  for (let y = yStart; y < maxH; y++) {
    const srcRow = y * bmpWidth;
    const dstRow = (destTop + y) * fbWidth + destLeft;
    for (let x = xStart; x < maxW; x++) {
      fb32[dstRow + x] = tile32[srcRow + x];
    }
  }
  return {
    x: Math.max(0, destLeft),
    y: Math.max(0, destTop),
    w: maxW - xStart,
    h: maxH - yStart,
  };
}

// ------------------------------------------------------------------ Uncompressed Bitmap Blitter

function blitUncompressed(fb32, fbWidth, fbHeight, opts) {
  const src = opts.data;
  const bpp = opts.bpp;
  const bmpWidth = opts.bmpWidth;
  const bmpHeight = opts.bmpHeight;
  const destLeft = opts.destLeft;
  const destTop = opts.destTop;
  const drawW = opts.drawW;
  const drawH = opts.drawH;
  const topDown = Boolean(opts.topDown);
  const palette = opts.palette;

  if (bmpWidth <= 0 || bmpHeight <= 0) return null;
  const count = bmpWidth * bmpHeight;
  const tile = ensureTileScratch32(count);

  if (bpp === 32) {
    let s = 0;
    for (let i = 0; i < count && s + 3 < src.length; i++, s += 4) {
      tile[i] = packRgba32(src[s + 2], src[s + 1], src[s], 255);
    }
  } else if (bpp === 24) {
    let s = 0;
    for (let i = 0; i < count && s + 2 < src.length; i++, s += 3) {
      tile[i] = packRgba32(src[s + 2], src[s + 1], src[s], 255);
    }
  } else if (bpp === 16) {
    let s = 0;
    for (let i = 0; i < count && s + 1 < src.length; i++, s += 2) {
      tile[i] = RGB565_LUT[src[s] | (src[s + 1] << 8)];
    }
  } else if (bpp === 15) {
    let s = 0;
    for (let i = 0; i < count && s + 1 < src.length; i++, s += 2) {
      tile[i] = RGB555_LUT[(src[s] | (src[s + 1] << 8)) & 0x7fff];
    }
  } else if (bpp === 8) {
    const pal = palette || defaultPalette32();
    for (let i = 0; i < count && i < src.length; i++) {
      tile[i] = pal[src[i]];
    }
  } else {
    return null;
  }

  return topDown
    ? blitTileTopDown32(fb32, fbWidth, fbHeight, destLeft, destTop, drawW, drawH, tile, bmpWidth, bmpHeight)
    : blitTileBottomUp32(fb32, fbWidth, fbHeight, destLeft, destTop, drawW, drawH, tile, bmpWidth, bmpHeight);
}

// ------------------------------------------------------------------ Interleaved RLE Decompressor ([MS-RDPBCGR] 2.2.9.1.1.3.1.2.4)

const MASK_REGULAR = 0x1f;
const MASK_LITE = 0x0f;
const SPECIAL_FGBG_1_MASK = 0x03;
const SPECIAL_FGBG_2_MASK = 0x05;

function readPixel(src, pos, bytesPerPixel) {
  if (bytesPerPixel === 2) return src[pos] | (src[pos + 1] << 8);
  if (bytesPerPixel === 3) return src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16);
  return src[pos];
}

function pixelToRgba32(pel, bpp, palette) {
  if (bpp === 16) return RGB565_LUT[pel & 0xffff];
  if (bpp === 15) return RGB555_LUT[pel & 0x7fff];
  if (bpp === 24) return packRgba32((pel >>> 16) & 0xff, (pel >>> 8) & 0xff, pel & 0xff, 255);
  return (palette || defaultPalette32())[pel & 0xff];
}

/**
 * Decompresses 8bpp, 15bpp, 16bpp, or 24bpp Interleaved RLE stream into raw pixel integers,
 * then converts to RGBA32 and blits bottom-up onto fb32.
 */
let _rlePelScratch = new Uint32Array(128 * 128);

function ensureRlePelScratch(count) {
  if (_rlePelScratch.length < count) {
    _rlePelScratch = new Uint32Array(Math.max(count, _rlePelScratch.length * 2));
  }
  return _rlePelScratch;
}

function decompressInterleavedRlePels(src, bpp, width, height) {
  const bytesPerPixel = bpp === 24 ? 3 : (bpp === 8 ? 1 : 2);
  const whitePel = bpp === 24 ? 0xffffff : (bpp === 16 ? 0xffff : (bpp === 15 ? 0x7fff : 0xff));
  const total = width * height;
  const pels = ensureRlePelScratch(total);
  pels.fill(0, 0, total);

  let fgPel = whitePel;
  let insertFgPel = false;
  let firstLine = true;
  let pos = 0;
  let dst = 0;
  const endPos = src.length;

  function writeBgPel() {
    if (dst >= total) return;
    pels[dst] = firstLine ? 0 : pels[dst - width];
    dst++;
  }

  function writeFgPel() {
    if (dst >= total) return;
    const above = firstLine ? 0 : pels[dst - width];
    pels[dst] = above ^ fgPel;
    dst++;
  }

  function writeFgBgByte(bitmask, count) {
    for (let bit = 0; bit < count && dst < total; bit++) {
      if (bitmask & (1 << bit)) writeFgPel();
      else writeBgPel();
    }
  }

  while (pos < endPos && dst < total) {
    if (firstLine && dst >= width) {
      firstLine = false;
      insertFgPel = false;
    }
    const hdr = src[pos++];
    let code;
    let runLen = 0;

    if ((hdr & 0xc0) !== 0xc0) {
      // REGULAR orders (top 3 bits = 000..100)
      code = hdr >>> 5;
      runLen = hdr & MASK_REGULAR;
      if (runLen === 0) {
        if (pos >= endPos) break;
        if (code === 2) {
          // REGULAR_FGBG_IMAGE extended length = byte + 1
          runLen = src[pos++] + 1;
        } else {
          runLen = src[pos++] + 32;
        }
      } else if (code === 2) {
        runLen <<= 3;
      }
    } else if ((hdr & 0xf0) !== 0xf0) {
      // LITE orders (0xC0..0xEF)
      code = hdr >>> 4; // 0x0C, 0x0D, 0x0E
      runLen = hdr & MASK_LITE;
      if (runLen === 0) {
        if (pos >= endPos) break;
        if (code === 0x0d) {
          runLen = src[pos++] + 1;
        } else {
          runLen = src[pos++] + 16;
        }
      } else if (code === 0x0d) {
        runLen <<= 3;
      }
    } else {
      // MEGA_MEGA & SPECIAL orders (0xF0..0xFF)
      code = hdr;
    }

    // Handle Regular/Mega BG_RUN (0x00, 0xF0) separately for insertFgPel rules;
    // any other order clears insertFgPel!
    if (code === 0x00 || code === 0xf0) {
      if (code === 0xf0) {
        if (pos + 1 >= endPos) break;
        runLen = src[pos] | (src[pos + 1] << 8);
        pos += 2;
      }
      if (insertFgPel) {
        writeFgPel();
        runLen--;
      }
      while (runLen > 0 && dst < total) {
        writeBgPel();
        runLen--;
      }
      insertFgPel = true;
      continue;
    }

    insertFgPel = false;

    switch (code) {
      case 0x01: // REGULAR_FG_RUN
      case 0xf1: { // MEGA_MEGA_FG_RUN
        if (code === 0xf1) {
          if (pos + 1 >= endPos) pos = endPos;
          else {
            runLen = src[pos] | (src[pos + 1] << 8);
            pos += 2;
          }
        }
        while (runLen > 0 && dst < total) {
          writeFgPel();
          runLen--;
        }
        break;
      }

      case 0x0c: // LITE_SET_FG_FG_RUN
      case 0xf6: { // MEGA_MEGA_SET_FG_RUN
        if (code === 0xf6) {
          if (pos + 1 >= endPos) { pos = endPos; break; }
          runLen = src[pos] | (src[pos + 1] << 8);
          pos += 2;
        }
        if (pos + bytesPerPixel > endPos) { pos = endPos; break; }
        fgPel = readPixel(src, pos, bytesPerPixel);
        pos += bytesPerPixel;
        while (runLen > 0 && dst < total) {
          writeFgPel();
          runLen--;
        }
        break;
      }

      case 0x02: // REGULAR_FGBG_IMAGE
      case 0xf2: { // MEGA_MEGA_FGBG_IMAGE
        if (code === 0xf2) {
          if (pos + 1 >= endPos) { pos = endPos; break; }
          runLen = src[pos] | (src[pos + 1] << 8);
          pos += 2;
        }
        while (runLen > 0 && pos < endPos && dst < total) {
          const bits = src[pos++];
          const step = runLen >= 8 ? 8 : runLen;
          writeFgBgByte(bits, step);
          runLen -= step;
        }
        break;
      }

      case 0x0d: // LITE_SET_FG_FGBG_IMAGE
      case 0xf7: { // MEGA_MEGA_SET_FGBG_IMAGE
        if (code === 0xf7) {
          if (pos + 1 >= endPos) { pos = endPos; break; }
          runLen = src[pos] | (src[pos + 1] << 8);
          pos += 2;
        }
        if (pos + bytesPerPixel > endPos) { pos = endPos; break; }
        fgPel = readPixel(src, pos, bytesPerPixel);
        pos += bytesPerPixel;
        while (runLen > 0 && pos < endPos && dst < total) {
          const bits = src[pos++];
          const step = runLen >= 8 ? 8 : runLen;
          writeFgBgByte(bits, step);
          runLen -= step;
        }
        break;
      }

      case 0x03: // REGULAR_COLOR_RUN
      case 0xf3: { // MEGA_MEGA_COLOR_RUN
        if (code === 0xf3) {
          if (pos + 1 >= endPos) { pos = endPos; break; }
          runLen = src[pos] | (src[pos + 1] << 8);
          pos += 2;
        }
        if (pos + bytesPerPixel > endPos) { pos = endPos; break; }
        const color = readPixel(src, pos, bytesPerPixel);
        pos += bytesPerPixel;
        while (runLen > 0 && dst < total) {
          pels[dst++] = color;
          runLen--;
        }
        break;
      }

      case 0x04: // REGULAR_COLOR_IMAGE
      case 0xf4: { // MEGA_MEGA_COLOR_IMAGE
        if (code === 0xf4) {
          if (pos + 1 >= endPos) { pos = endPos; break; }
          runLen = src[pos] | (src[pos + 1] << 8);
          pos += 2;
        }
        while (runLen > 0 && pos + bytesPerPixel <= endPos && dst < total) {
          pels[dst++] = readPixel(src, pos, bytesPerPixel);
          pos += bytesPerPixel;
          runLen--;
        }
        break;
      }

      case 0x0e: // LITE_DITHERED_RUN
      case 0xf8: { // MEGA_MEGA_DITHERED_RUN
        if (code === 0xf8) {
          if (pos + 1 >= endPos) { pos = endPos; break; }
          runLen = src[pos] | (src[pos + 1] << 8);
          pos += 2;
        }
        if (pos + bytesPerPixel * 2 > endPos) { pos = endPos; break; }
        const cA = readPixel(src, pos, bytesPerPixel);
        pos += bytesPerPixel;
        const cB = readPixel(src, pos, bytesPerPixel);
        pos += bytesPerPixel;
        while (runLen > 0 && dst < total) {
          pels[dst++] = cA;
          if (dst < total) pels[dst++] = cB;
          runLen--;
        }
        break;
      }

      case 0xf9: // WHITE
        if (dst < total) pels[dst++] = whitePel;
        break;

      case 0xfa: // BLACK
        if (dst < total) pels[dst++] = 0;
        break;

      case 0xfb: // SPECIAL_FGBG_1
        writeFgBgByte(SPECIAL_FGBG_1_MASK, 8);
        break;

      case 0xfc: // SPECIAL_FGBG_2
        writeFgBgByte(SPECIAL_FGBG_2_MASK, 8);
        break;

      case 0xfd: // SYNC
      default:
        break;
    }
  }

  return pels;
}

function blitInterleavedRle(fb32, fbWidth, fbHeight, opts) {
  const bpp = opts.bpp;
  const bmpWidth = opts.bmpWidth;
  const bmpHeight = opts.bmpHeight;
  if (bmpWidth <= 0 || bmpHeight <= 0) return null;

  const pels = decompressInterleavedRlePels(opts.data, bpp, bmpWidth, bmpHeight);
  const count = bmpWidth * bmpHeight;
  const tile32 = ensureTileScratch32(count);

  if (bpp === 16) {
    for (let i = 0; i < count; i++) tile32[i] = RGB565_LUT[pels[i] & 0xffff];
  } else if (bpp === 15) {
    for (let i = 0; i < count; i++) tile32[i] = RGB555_LUT[pels[i] & 0x7fff];
  } else if (bpp === 24) {
    for (let i = 0; i < count; i++) {
      const p = pels[i];
      tile32[i] = packRgba32((p >>> 16) & 0xff, (p >>> 8) & 0xff, p & 0xff, 255);
    }
  } else {
    const pal = opts.palette || defaultPalette32();
    for (let i = 0; i < count; i++) tile32[i] = pal[pels[i] & 0xff];
  }

  return blitTileBottomUp32(
    fb32, fbWidth, fbHeight,
    opts.destLeft, opts.destTop, opts.drawW, opts.drawH,
    tile32, bmpWidth, bmpHeight,
  );
}

// ------------------------------------------------------------------ RDP 6.0 Planar Codec (32bpp, [MS-RDPEGDI] 2.2.2.5.1)

function decodePlanarPlaneRle(src, srcOff, planeOut, outOff, width, height) {
  let pos = srcOff;
  const end = src.length;

  for (let y = 0; y < height; y++) {
    const rowBase = outOff + y * width;
    const prevBase = rowBase - width;
    let x = 0;
    if (y === 0) {
      let lastPixel = 0;
      while (x < width && pos < end) {
        const ctrl = src[pos++];
        let nRun = ctrl & 0x0f;
        let cRaw = (ctrl >>> 4) & 0x0f;
        if (nRun === 1) {
          nRun = 16 + cRaw;
          cRaw = 0;
        } else if (nRun === 2) {
          nRun = 32 + cRaw;
          cRaw = 0;
        }
        while (cRaw > 0 && x < width && pos < end) {
          lastPixel = src[pos++];
          planeOut[rowBase + x++] = lastPixel;
          cRaw--;
        }
        while (nRun > 0 && x < width) {
          planeOut[rowBase + x++] = lastPixel;
          nRun--;
        }
      }
    } else {
      let lastDelta = 0;
      while (x < width && pos < end) {
        const ctrl = src[pos++];
        let nRun = ctrl & 0x0f;
        let cRaw = (ctrl >>> 4) & 0x0f;
        if (nRun === 1) {
          nRun = 16 + cRaw;
          cRaw = 0;
        } else if (nRun === 2) {
          nRun = 32 + cRaw;
          cRaw = 0;
        }
        while (cRaw > 0 && x < width && pos < end) {
          lastDelta = PLANAR_DELTA_LUT[src[pos++]];
          planeOut[rowBase + x] = (planeOut[prevBase + x] + lastDelta) & 0xff;
          x++;
          cRaw--;
        }
        while (nRun > 0 && x < width) {
          planeOut[rowBase + x] = (planeOut[prevBase + x] + lastDelta) & 0xff;
          x++;
          nRun--;
        }
      }
    }
  }
  return pos;
}

function reconstructAyCoCgOrRgb(tile32, bmpWidth, bmpHeight, planes, pY, pCo, pCg, cll, subsampled, chromaW) {
  // Hot loop: packing is inlined per byte order, and the chroma column is
  // advanced incrementally instead of being recomputed for every pixel.
  const le = IS_LE;
  const cs = subsampled ? 1 : 0;
  if (cll === 0) {
    // Lossless RGB planes (pY = Red, pCo = Green, pCg = Blue)
    for (let y = 0; y < bmpHeight; y++) {
      const row = y * bmpWidth;
      const cyRow = (y >>> cs) * chromaW;
      const gBase = pCo + cyRow;
      const bBase = pCg + cyRow;
      const rBase = pY + row;
      for (let x = 0; x < bmpWidth; x++) {
        const cx = x >>> cs;
        const r = planes[rBase + x];
        const g = planes[gBase + cx];
        const b = planes[bBase + cx];
        tile32[row + x] = le
          ? ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
          : (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);
      }
    }
    return;
  }

  const chromaShift = cll - 1;
  for (let y = 0; y < bmpHeight; y++) {
    const row = y * bmpWidth;
    const cyRow = (y >>> cs) * chromaW;
    const coBase = pCo + cyRow;
    const cgBase = pCg + cyRow;
    const yBase = pY + row;
    for (let x = 0; x < bmpWidth; x++) {
      const cx = x >>> cs;
      const yy = planes[yBase + x];
      const co = (planes[coBase + cx] << (24 + chromaShift)) >> 24;
      const cg = (planes[cgBase + cx] << (24 + chromaShift)) >> 24;
      const t = yy - cg;
      let r = t + co;
      let g = yy + cg;
      let b = t - co;
      r = r < 0 ? 0 : (r > 255 ? 255 : r);
      g = g < 0 ? 0 : (g > 255 ? 255 : g);
      b = b < 0 ? 0 : (b > 255 ? 255 : b);
      tile32[row + x] = le
        ? ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
        : (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);
    }
  }
}

function blitPlanar(fb32, fbWidth, fbHeight, opts) {
  const src = opts.data;
  const bmpWidth = opts.bmpWidth;
  const bmpHeight = opts.bmpHeight;
  if (!src || src.length < 1 || bmpWidth <= 0 || bmpHeight <= 0) return null;

  const formatHeader = src[0];
  const cll = formatHeader & 0x07;
  const subsampled = (formatHeader & 0x08) !== 0;
  const rle = (formatHeader & 0x10) !== 0;
  const noAlpha = (formatHeader & 0x20) !== 0;

  if (cll === 0 && subsampled) return null; // invalid combination per [MS-RDPEGDI]

  const lumaSize = bmpWidth * bmpHeight;
  const chromaW = subsampled ? ((bmpWidth + 1) >>> 1) : bmpWidth;
  const chromaH = subsampled ? ((bmpHeight + 1) >>> 1) : bmpHeight;
  const chromaSize = chromaW * chromaH;

  const planes = ensurePlaneScratch(lumaSize * 2 + chromaSize * 2);
  const offAlpha = 0;
  const offY = lumaSize;
  const offCo = offY + lumaSize;
  const offCg = offCo + chromaSize;

  let pos = 1;
  if (rle) {
    if (!noAlpha) {
      pos = decodePlanarPlaneRle(src, pos, planes, offAlpha, bmpWidth, bmpHeight);
    }
    pos = decodePlanarPlaneRle(src, pos, planes, offY, bmpWidth, bmpHeight);
    pos = decodePlanarPlaneRle(src, pos, planes, offCo, chromaW, chromaH);
    pos = decodePlanarPlaneRle(src, pos, planes, offCg, chromaW, chromaH);
  } else {
    if (!noAlpha) {
      planes.set(src.subarray(pos, Math.min(src.length, pos + lumaSize)), offAlpha);
      pos += lumaSize;
    }
    planes.set(src.subarray(pos, Math.min(src.length, pos + lumaSize)), offY);
    pos += lumaSize;
    planes.set(src.subarray(pos, Math.min(src.length, pos + chromaSize)), offCo);
    pos += chromaSize;
    planes.set(src.subarray(pos, Math.min(src.length, pos + chromaSize)), offCg);
  }

  const tile32 = ensureTileScratch32(lumaSize);
  reconstructAyCoCgOrRgb(tile32, bmpWidth, bmpHeight, planes, offY, offCo, offCg, cll, subsampled, chromaW);

  return opts.topDown
    ? blitTileTopDown32(fb32, fbWidth, fbHeight, opts.destLeft, opts.destTop, opts.drawW, opts.drawH, tile32, bmpWidth, bmpHeight)
    : blitTileBottomUp32(fb32, fbWidth, fbHeight, opts.destLeft, opts.destTop, opts.drawW, opts.drawH, tile32, bmpWidth, bmpHeight);
}

// ------------------------------------------------------------------ NSCodec (32bpp, [MS-RDPNSC])

function decodeNsPlane(src, srcOff, srcLen, out, outOff, expectedLen) {
  if (srcLen === expectedLen) {
    out.set(src.subarray(srcOff, srcOff + srcLen), outOff);
    return;
  }
  // NSCodec RLE: literal bytes unless two consecutive identical bytes appear, followed by run count,
  // with final 4-byte raw tail per [MS-RDPNSC] 2.2.2.2.2
  const end = Math.min(src.length, srcOff + srcLen);
  const rleEnd = Math.max(srcOff, end - 4);
  let p = srcOff;
  let d = 0;
  while (p < rleEnd && d < expectedLen) {
    const val = src[p++];
    out[outOff + d++] = val;
    if (p < rleEnd && src[p] === val && d < expectedLen) {
      p++; // consume second identical byte
      if (p >= end) {
        out[outOff + d++] = val;
        break;
      }
      let runCount = src[p++];
      if (runCount < 0x80) {
        runCount += 1; // total = 1 (already written) + (multiplier + 1) = multiplier + 2
      } else {
        // 4-byte little-endian extended run length (total occurrences; 1 already written)
        if (p + 4 > end) break;
        const totalRun = (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0;
        p += 4;
        runCount = totalRun > 0 ? totalRun - 1 : 0;
      }
      const limit = Math.min(expectedLen - d, runCount);
      out.fill(val, outOff + d, outOff + d + limit);
      d += limit;
    }
  }
  while (p < end && d < expectedLen) {
    out[outOff + d++] = src[p++];
  }
}

function blitNsCodec(fb32, fbWidth, fbHeight, opts) {
  const src = opts.data;
  const bmpWidth = opts.bmpWidth;
  const bmpHeight = opts.bmpHeight;
  if (!src || src.length < 20 || bmpWidth <= 0 || bmpHeight <= 0) return null;

  const lumaBytes = (src[0] | (src[1] << 8) | (src[2] << 16) | (src[3] << 24)) >>> 0;
  const coBytes = (src[4] | (src[5] << 8) | (src[6] << 16) | (src[7] << 24)) >>> 0;
  const cgBytes = (src[8] | (src[9] << 8) | (src[10] << 16) | (src[11] << 24)) >>> 0;
  const alphaBytes = (src[12] | (src[13] << 8) | (src[14] << 16) | (src[15] << 24)) >>> 0;
  const cll = src[16];
  const subsampled = src[17] !== 0;
  if (cll < 1 || cll > 7) return null;

  const roundW = subsampled ? ((bmpWidth + 7) & ~7) : bmpWidth;
  const roundH = subsampled ? ((bmpHeight + 1) & ~1) : bmpHeight;
  const lumaW = subsampled ? roundW : bmpWidth;
  const lumaSize = lumaW * bmpHeight;
  const chromaW = subsampled ? (roundW >>> 1) : bmpWidth;
  const chromaH = subsampled ? (roundH >>> 1) : bmpHeight;
  const chromaSize = chromaW * chromaH;
  const alphaSize = bmpWidth * bmpHeight;

  const planes = ensurePlaneScratch(lumaSize + chromaSize * 2 + alphaSize);
  const offY = 0;
  const offCo = lumaSize;
  const offCg = offCo + chromaSize;
  const offA = offCg + chromaSize;

  let pos = 20;
  decodeNsPlane(src, pos, lumaBytes, planes, offY, lumaSize);
  pos += lumaBytes;
  decodeNsPlane(src, pos, coBytes, planes, offCo, chromaSize);
  pos += coBytes;
  decodeNsPlane(src, pos, cgBytes, planes, offCg, chromaSize);
  pos += cgBytes;
  if (alphaBytes > 0) {
    decodeNsPlane(src, pos, alphaBytes, planes, offA, alphaSize);
  }

  const tile32 = ensureTileScratch32(bmpWidth * bmpHeight);
  const chromaShift = cll - 1;
  for (let y = 0; y < bmpHeight; y++) {
    const dstRow = y * bmpWidth;
    const yRow = y * lumaW;
    const cyRow = (subsampled ? (y >>> 1) : y) * chromaW;
    for (let x = 0; x < bmpWidth; x++) {
      const cx = subsampled ? (x >>> 1) : x;
      const yy = planes[offY + yRow + x];
      const co = (((planes[offCo + cyRow + cx] << chromaShift) & 0xff) << 24) >> 24;
      const cg = (((planes[offCg + cyRow + cx] << chromaShift) & 0xff) << 24) >> 24;
      const t = yy - cg;
      const r = clamp8(t + co);
      const g = clamp8(yy + cg);
      const b = clamp8(t - co);
      tile32[dstRow + x] = packRgba32(r, g, b, 255);
    }
  }

  return opts.topDown
    ? blitTileTopDown32(fb32, fbWidth, fbHeight, opts.destLeft, opts.destTop, opts.drawW, opts.drawH, tile32, bmpWidth, bmpHeight)
    : blitTileBottomUp32(fb32, fbWidth, fbHeight, opts.destLeft, opts.destTop, opts.drawW, opts.drawH, tile32, bmpWidth, bmpHeight);
}

// ------------------------------------------------------------------ Unified TS_BITMAP_DATA Dispatcher

const BITMAP_COMPRESSION = 0x0001;
const NO_BITMAP_COMPRESSION_HDR = 0x0400;

function decodeBitmapUpdate(fb32, fbWidth, fbHeight, rect, palette) {
  const flags = rect.flags | 0;
  const bpp = rect.bpp | 0;
  const destLeft = rect.destLeft | 0;
  const destTop = rect.destTop | 0;
  const drawW = (rect.destRight - rect.destLeft + 1) | 0;
  const drawH = (rect.destBottom - rect.destTop + 1) | 0;
  const bmpWidth = rect.width | 0;
  const bmpHeight = rect.height | 0;
  let data = rect.data;

  if (!data || !data.length || drawW <= 0 || drawH <= 0 || bmpWidth <= 0 || bmpHeight <= 0) {
    return null;
  }

  if ((flags & BITMAP_COMPRESSION) === 0) {
    return blitUncompressed(fb32, fbWidth, fbHeight, {
      data,
      bpp,
      bmpWidth,
      bmpHeight,
      destLeft,
      destTop,
      drawW,
      drawH,
      topDown: false,
      palette,
    });
  }

  // Strip 8-byte TS_CD_HEADER if NO_BITMAP_COMPRESSION_HDR is not set
  if ((flags & NO_BITMAP_COMPRESSION_HDR) === 0 && data.length >= 8) {
    const bodySize = data[2] | (data[3] << 8);
    if (8 + bodySize <= data.length) {
      data = data.subarray(8, 8 + bodySize);
    } else {
      data = data.subarray(8);
    }
  }

  if (bpp === 32) {
    return blitPlanar(fb32, fbWidth, fbHeight, {
      data,
      bmpWidth,
      bmpHeight,
      destLeft,
      destTop,
      drawW,
      drawH,
      topDown: false,
    });
  }

  return blitInterleavedRle(fb32, fbWidth, fbHeight, {
    data,
    bpp,
    bmpWidth,
    bmpHeight,
    destLeft,
    destTop,
    drawW,
    drawH,
    palette,
  });
}

// ------------------------------------------------------------------ Server Pointer Decoder

function decodePointerBitmap(opts) {
  const width = opts.width | 0;
  const height = opts.height | 0;
  const xorBpp = opts.xorBpp || 24;
  const andMask = opts.andMask || new Uint8Array(0);
  const xorMask = opts.xorMask || new Uint8Array(0);
  if (width <= 0 || height <= 0 || width > 256 || height > 256) return null;

  const rgba = new Uint8Array(width * height * 4);
  const andStride = ((width + 15) >>> 4) * 2;
  // Pointer masks are DIBs: every row order is bottom-up, including 1bpp.
  const bottomUp = true;

  for (let y = 0; y < height; y++) {
    const maskY = bottomUp ? (height - 1 - y) : y;
    const andRow = maskY * andStride;
    for (let x = 0; x < width; x++) {
      const andBit = (andRow + (x >>> 3)) < andMask.length
        ? ((andMask[andRow + (x >>> 3)] >>> (7 - (x & 7))) & 1)
        : 1;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 255;

      if (xorBpp === 32) {
        const s = (maskY * width + x) * 4;
        if (s + 3 < xorMask.length) {
          b = xorMask[s];
          g = xorMask[s + 1];
          r = xorMask[s + 2];
          const srcA = xorMask[s + 3];
          a = srcA > 0 ? srcA : (andBit ? 0 : 255);
        } else {
          a = 0;
        }
      } else if (xorBpp === 24) {
        const xorStride = ((width * 3 + 1) >>> 1) * 2;
        const s = maskY * xorStride + x * 3;
        if (s + 2 < xorMask.length) {
          b = xorMask[s];
          g = xorMask[s + 1];
          r = xorMask[s + 2];
        }
        if (andBit && r === 0 && g === 0 && b === 0) a = 0;
      } else if (xorBpp === 16 || xorBpp === 15) {
        const xorStride = width * 2;
        const s = maskY * xorStride + x * 2;
        if (s + 1 < xorMask.length) {
          const v = xorMask[s] | (xorMask[s + 1] << 8);
          const r5 = xorBpp === 16 ? ((v >>> 11) & 0x1f) : ((v >>> 10) & 0x1f);
          const gBits = xorBpp === 16 ? ((v >>> 5) & 0x3f) : ((v >>> 5) & 0x1f);
          const b5 = v & 0x1f;
          r = (r5 << 3) | (r5 >>> 2);
          g = xorBpp === 16 ? ((gBits << 2) | (gBits >>> 4)) : ((gBits << 3) | (gBits >>> 2));
          b = (b5 << 3) | (b5 >>> 2);
        }
        if (andBit && r === 0 && g === 0 && b === 0) a = 0;
      } else if (xorBpp === 1) {
        const xorBit = (andRow + (x >>> 3)) < xorMask.length
          ? ((xorMask[andRow + (x >>> 3)] >>> (7 - (x & 7))) & 1)
          : 0;
        if (andBit && !xorBit) {
          a = 0;
        } else if (xorBit) {
          r = 255; g = 255; b = 255; a = 255;
        } else {
          r = 0; g = 0; b = 0; a = 255;
        }
      }

      const dst = (y * width + x) * 4;
      rgba[dst] = r;
      rgba[dst + 1] = g;
      rgba[dst + 2] = b;
      rgba[dst + 3] = a;
    }
  }

  return {
    hotX: opts.hotX | 0,
    hotY: opts.hotY | 0,
    width,
    height,
    rgba,
  };
}

module.exports = {
  IS_LE,
  packRgba32,
  RGB555_LUT,
  RGB565_LUT,
  PLANAR_DELTA_LUT,
  blitUncompressed,
  blitInterleavedRle,
  blitPlanar,
  blitNsCodec,
  decodeBitmapUpdate,
  decodePointerBitmap,
};
