'use strict';

const png = require('./png.js');

// The mini program canvas refuses a bitmap wider than 4096, or a pixel
// upload larger than about two million pixels. A retina desktop is bigger
// than both, so the picture shown on screen is a smaller copy of the
// framebuffer. Pointers are still mapped onto the real desktop size.

// Default limits for legacy/putImageData uploads where pixels cross the bridge
// as a JSON array of channel values.
const MAX_SIDE = 480;
const MAX_PIXELS = 480 * 270;
const MAX_UPLOAD_PIXELS = 64 * 1024;

// Higher-resolution limits when rendering through compressed image drawImage
// uploads (PNG/JPEG data URLs), which are 5x-50x smaller across the bridge.
const HIGH_MAX_SIDE = 960;
const HIGH_MAX_PIXELS = 960 * 540;

function fitSize(width, height, options) {
  const remoteWidth = width | 0;
  const remoteHeight = height | 0;
  if (remoteWidth <= 0 || remoteHeight <= 0) return { width: 1, height: 1 };
  const maxSide = options && options.maxSide > 0 ? options.maxSide : MAX_SIDE;
  const maxPixels = options && options.maxPixels > 0 ? options.maxPixels : MAX_PIXELS;
  const scale = Math.min(maxSide / remoteWidth, maxSide / remoteHeight, 1);
  let viewWidth = Math.max(1, Math.floor(remoteWidth * scale));
  let viewHeight = Math.max(1, Math.floor(remoteHeight * scale));
  if (viewWidth * viewHeight > maxPixels) {
    const shrink = Math.sqrt(maxPixels / (viewWidth * viewHeight));
    viewWidth = Math.max(1, Math.floor(viewWidth * shrink));
    viewHeight = Math.max(1, Math.floor(viewHeight * shrink));
  }
  return { width: viewWidth, height: viewHeight };
}

function shownRect(x0, y0, x1, y1, view) {
  const x = Math.max(0, Math.min(view.width - 1, x0));
  const y = Math.max(0, Math.min(view.height - 1, y0));
  const w = Math.max(1, Math.min(view.width - x, x1 - x0));
  const h = Math.max(1, Math.min(view.height - y, y1 - y0));
  return { x: x, y: y, w: w, h: h };
}

/**
 * Remote rectangle, in framebuffer pixels, as a rectangle of the shown picture.
 * A viewport limits that mapping to the remote window currently on screen.
 * An update outside the window returns null.
 */
function displayRect(remote, view, viewport) {
  if (viewport && viewport.w > 0 && viewport.h > 0) {
    const left = Math.max(remote.x, viewport.x);
    const top = Math.max(remote.y, viewport.y);
    const right = Math.min(remote.x + remote.w, viewport.x + viewport.w);
    const bottom = Math.min(remote.y + remote.h, viewport.y + viewport.h);
    if (right <= left || bottom <= top) return null;
    return shownRect(
      Math.floor(((left - viewport.x) * view.width) / viewport.w),
      Math.floor(((top - viewport.y) * view.height) / viewport.h),
      Math.ceil(((right - viewport.x) * view.width) / viewport.w),
      Math.ceil(((bottom - viewport.y) * view.height) / viewport.h),
      view,
    );
  }
  return shownRect(
    Math.floor((remote.x * view.width) / remote.sw),
    Math.floor((remote.y * view.height) / remote.sh),
    Math.ceil(((remote.x + remote.w) * view.width) / remote.sw),
    Math.ceil(((remote.y + remote.h) * view.height) / remote.sh),
    view,
  );
}

/**
 * Exact destination rectangle (possibly fractional) in canvas coordinates for
 * drawing an incoming JPEG/PNG image rect directly onto the canvas.
 */
function imageDrawRect(remote, view, viewport) {
  const vx = viewport && viewport.w > 0 ? viewport.x : 0;
  const vy = viewport && viewport.h > 0 ? viewport.y : 0;
  const vw = viewport && viewport.w > 0 ? viewport.w : remote.sw;
  const vh = viewport && viewport.h > 0 ? viewport.h : remote.sh;
  const left = Math.max(remote.x, vx);
  const top = Math.max(remote.y, vy);
  const right = Math.min(remote.x + remote.w, vx + vw);
  const bottom = Math.min(remote.y + remote.h, vy + vh);
  if (right <= left || bottom <= top) return null;
  return {
    sx: left - remote.x,
    sy: top - remote.y,
    sw: right - left,
    sh: bottom - top,
    dx: ((left - vx) * view.width) / vw,
    dy: ((top - vy) * view.height) / vh,
    dw: ((right - left) * view.width) / vw,
    dh: ((bottom - top) * view.height) / vh,
  };
}

/** Horizontal strips of a shown rectangle. Each strip stays within the upload limit. */
function tiles(rect, maxPixels) {
  const limit = maxPixels > 0 ? maxPixels : MAX_UPLOAD_PIXELS;
  const width = rect.w | 0;
  const height = rect.h | 0;
  if (width <= 0 || height <= 0) return [];
  const rows = Math.max(1, Math.min(height, Math.floor(limit / width) || 1));
  const parts = [];
  for (let y = 0; y < height; y += rows) {
    parts.push({
      x: rect.x | 0,
      y: (rect.y | 0) + y,
      w: width,
      h: Math.min(rows, height - y),
    });
  }
  return parts;
}

/**
 * RGBA samples of one shown rectangle. Each shown pixel copies the remote
 * pixel under it. A viewport reads that window instead of the whole desktop,
 * so a zoomed picture stays sharp.
 */
function sample(fb, remoteWidth, remoteHeight, view, rect, viewport) {
  const originX = viewport && viewport.w > 0 ? viewport.x : 0;
  const originY = viewport && viewport.h > 0 ? viewport.y : 0;
  const spanW = viewport && viewport.w > 0 ? viewport.w : remoteWidth;
  const spanH = viewport && viewport.h > 0 ? viewport.h : remoteHeight;
  const rw = rect.w | 0;
  const rh = rect.h | 0;
  const packed = new Uint8ClampedArray(rw * rh * 4);
  const dst32 = new Uint32Array(packed.buffer);
  const src32 = (fb.byteOffset & 3) === 0
    ? new Uint32Array(fb.buffer, fb.byteOffset, fb.byteLength >>> 2)
    : null;

  const xMap = new Int32Array(rw);
  const scaleX = spanW / view.width;
  const maxSx = remoteWidth - 1;
  for (let col = 0; col < rw; col++) {
    let sx = Math.floor(originX + (rect.x + col) * scaleX);
    if (sx < 0) sx = 0;
    else if (sx > maxSx) sx = maxSx;
    xMap[col] = sx;
  }

  const scaleY = spanH / view.height;
  const maxSy = remoteHeight - 1;
  if (src32) {
    let dst = 0;
    for (let row = 0; row < rh; row++) {
      let sy = Math.floor(originY + (rect.y + row) * scaleY);
      if (sy < 0) sy = 0;
      else if (sy > maxSy) sy = maxSy;
      const rowBase = sy * remoteWidth;
      for (let col = 0; col < rw; col++) {
        dst32[dst++] = (src32[rowBase + xMap[col]] | 0xff000000) >>> 0;
      }
    }
    return packed;
  }

  let dst = 0;
  for (let row = 0; row < rh; row++) {
    let sy = Math.floor(originY + (rect.y + row) * scaleY);
    if (sy < 0) sy = 0;
    else if (sy > maxSy) sy = maxSy;
    const rowBase = sy * remoteWidth;
    for (let col = 0; col < rw; col++) {
      const source = (rowBase + xMap[col]) * 4;
      packed[dst++] = fb[source];
      packed[dst++] = fb[source + 1];
      packed[dst++] = fb[source + 2];
      packed[dst++] = 255;
    }
  }
  return packed;
}

function sampleRgba(fb, remoteWidth, remoteHeight, view, rect, viewport) {
  const clamped = sample(fb, remoteWidth, remoteHeight, view, rect, viewport);
  return new Uint8Array(clamped.buffer, clamped.byteOffset, clamped.byteLength);
}

/**
 * Samples one shown rectangle directly into either a solid fill colour (when
 * every sampled pixel matches) or a compressed PNG data URL for fast canvas
 * drawImage upload.
 */
function sampleForDraw(fb, remoteWidth, remoteHeight, view, rect, viewport) {
  const originX = viewport && viewport.w > 0 ? viewport.x : 0;
  const originY = viewport && viewport.h > 0 ? viewport.y : 0;
  const spanW = viewport && viewport.w > 0 ? viewport.w : remoteWidth;
  const spanH = viewport && viewport.h > 0 ? viewport.h : remoteHeight;
  const rw = rect.w | 0;
  const rh = rect.h | 0;
  const rowStride = 1 + rw * 3;
  const raw = new Uint8Array(rowStride * rh);

  const xMap = new Int32Array(rw);
  const scaleX = spanW / view.width;
  const maxSx = remoteWidth - 1;
  for (let col = 0; col < rw; col++) {
    let sx = Math.floor(originX + (rect.x + col) * scaleX);
    if (sx < 0) sx = 0;
    else if (sx > maxSx) sx = maxSx;
    xMap[col] = sx * 4;
  }

  const scaleY = spanH / view.height;
  const maxSy = remoteHeight - 1;
  let solid = true;
  let r0 = -1;
  let g0 = -1;
  let b0 = -1;
  let dst = 0;

  for (let row = 0; row < rh; row++) {
    let sy = Math.floor(originY + (rect.y + row) * scaleY);
    if (sy < 0) sy = 0;
    else if (sy > maxSy) sy = maxSy;
    const rowByteBase = sy * remoteWidth * 4;
    raw[dst++] = 0; // PNG filter: None
    for (let col = 0; col < rw; col++) {
      const s = rowByteBase + xMap[col];
      const r = fb[s];
      const g = fb[s + 1];
      const b = fb[s + 2];
      if (solid) {
        if (r0 < 0) {
          r0 = r;
          g0 = g;
          b0 = b;
        } else if (r !== r0 || g !== g0 || b !== b0) {
          solid = false;
        }
      }
      raw[dst++] = r;
      raw[dst++] = g;
      raw[dst++] = b;
    }
  }

  if (solid && r0 >= 0) {
    return { solid: true, color: 'rgb(' + r0 + ',' + g0 + ',' + b0 + ')' };
  }
  const bytes = png.encodeScanlines(raw, rw, rh, rowStride);
  return { solid: false, url: png.dataUrl('image/png', bytes), bytes: bytes.length };
}

module.exports = {
  MAX_SIDE: MAX_SIDE,
  MAX_PIXELS: MAX_PIXELS,
  MAX_UPLOAD_PIXELS: MAX_UPLOAD_PIXELS,
  HIGH_MAX_SIDE: HIGH_MAX_SIDE,
  HIGH_MAX_PIXELS: HIGH_MAX_PIXELS,
  fitSize: fitSize,
  displayRect: displayRect,
  imageDrawRect: imageDrawRect,
  tiles: tiles,
  sample: sample,
  sampleRgba: sampleRgba,
  sampleForDraw: sampleForDraw,
};
