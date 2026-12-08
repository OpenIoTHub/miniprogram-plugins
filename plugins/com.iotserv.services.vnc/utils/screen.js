'use strict';

// The mini program canvas refuses a bitmap wider than 4096, or a pixel
// upload larger than about two million pixels. A retina desktop is bigger
// than both, so the picture shown on screen is a smaller copy of the
// framebuffer. Pointers are still mapped onto the real desktop size.

// The picture is shown at about the size of a phone screen. A larger bitmap
// only makes putImageData copy millions of channel numbers across the bridge,
// which leaves the stage black for seconds.
const MAX_SIDE = 480;
const MAX_PIXELS = 480 * 270;

// putImageData crosses the mini program bridge as a JSON array of channel
// values. One full picture is large enough for that copy to be dropped, and
// the canvas stays on the black it was cleared to. A strip is small enough
// to arrive intact.
const MAX_UPLOAD_PIXELS = 64 * 1024;

function fitSize(width, height) {
  const remoteWidth = width | 0;
  const remoteHeight = height | 0;
  if (remoteWidth <= 0 || remoteHeight <= 0) return { width: 1, height: 1 };
  const scale = Math.min(MAX_SIDE / remoteWidth, MAX_SIDE / remoteHeight, 1);
  let viewWidth = Math.max(1, Math.floor(remoteWidth * scale));
  let viewHeight = Math.max(1, Math.floor(remoteHeight * scale));
  if (viewWidth * viewHeight > MAX_PIXELS) {
    const shrink = Math.sqrt(MAX_PIXELS / (viewWidth * viewHeight));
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
  const packed = new Uint8ClampedArray(rect.w * rect.h * 4);
  for (let row = 0; row < rect.h; row++) {
    const sy = Math.min(
      remoteHeight - 1,
      Math.max(0, Math.floor(originY + ((rect.y + row) * spanH) / view.height)),
    );
    for (let col = 0; col < rect.w; col++) {
      const sx = Math.min(
        remoteWidth - 1,
        Math.max(0, Math.floor(originX + ((rect.x + col) * spanW) / view.width)),
      );
      const source = (sy * remoteWidth + sx) * 4;
      const dest = (row * rect.w + col) * 4;
      packed[dest] = fb[source];
      packed[dest + 1] = fb[source + 1];
      packed[dest + 2] = fb[source + 2];
      packed[dest + 3] = 255;
    }
  }
  return packed;
}

module.exports = {
  MAX_SIDE: MAX_SIDE,
  MAX_PIXELS: MAX_PIXELS,
  MAX_UPLOAD_PIXELS: MAX_UPLOAD_PIXELS,
  fitSize: fitSize,
  displayRect: displayRect,
  tiles: tiles,
  sample: sample,
};
