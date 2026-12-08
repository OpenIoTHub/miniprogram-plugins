'use strict';

// Touch gestures for the mini program, matching the web noVNC client:
// one button at a time, a second tap within 500 ms lands on the first point,
// and a wheel step is button 8 / 16 / 32 / 64. A pinch zooms the remote
// window. Move mode pans that window once it is zoomed, which is the web
// client's viewport drag.

const DOUBLE_MS = 500;
const DOUBLE_DISTANCE = 20;
const WHEEL_STEP = 10;
const PAN_DISTANCE = 10;
const PAIR_TRAVEL = 8;
const PINCH_LEAD = 12;
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

const BUTTON = { move: 0, left: 1, middle: 2, right: 4 };
const WHEEL = { up: 8, down: 16, left: 32, right: 64 };

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hypot(dx, dy) {
  return Math.sqrt(dx * dx + dy * dy);
}

function copyViewport(viewport) {
  return { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h, zoom: viewport.zoom };
}

/** Picture rectangle inside a stage, keeping the desktop aspect ratio. */
function letterbox(stageWidth, stageHeight, remoteWidth, remoteHeight) {
  const stageW = Math.max(1, Number(stageWidth) || 1);
  const stageH = Math.max(1, Number(stageHeight) || 1);
  const remoteW = Math.max(1, remoteWidth || 1);
  const remoteH = Math.max(1, remoteHeight || 1);
  const scale = Math.min(stageW / remoteW, stageH / remoteH);
  const width = Math.max(1, Math.round(remoteW * scale));
  const height = Math.max(1, Math.round(remoteH * scale));
  return {
    x: Math.round((stageW - width) / 2),
    y: Math.round((stageH - height) / 2),
    width: width,
    height: height,
  };
}

function fullViewport(remoteWidth, remoteHeight) {
  return { x: 0, y: 0, w: remoteWidth, h: remoteHeight, zoom: 1 };
}

/**
 * Remote window at `zoom`, with `anchor` kept at `fraction` of the window.
 * Zoom 1 shows the whole desktop. The window stays inside the desktop.
 */
function placeViewport(remoteWidth, remoteHeight, zoom, anchor, fraction) {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const w = remoteWidth / z;
  const h = remoteHeight / z;
  const fx = fraction && fraction.x >= 0 ? fraction.x : 0.5;
  const fy = fraction && fraction.y >= 0 ? fraction.y : 0.5;
  const ax = anchor ? anchor.x : remoteWidth / 2;
  const ay = anchor ? anchor.y : remoteHeight / 2;
  return {
    x: clamp(ax - fx * w, 0, Math.max(0, remoteWidth - w)),
    y: clamp(ay - fy * h, 0, Math.max(0, remoteHeight - h)),
    w: w,
    h: h,
    zoom: z,
  };
}

function panViewport(viewport, remoteWidth, remoteHeight, deltaX, deltaY) {
  return {
    x: clamp(viewport.x + deltaX, 0, Math.max(0, remoteWidth - viewport.w)),
    y: clamp(viewport.y + deltaY, 0, Math.max(0, remoteHeight - viewport.h)),
    w: viewport.w,
    h: viewport.h,
    zoom: viewport.zoom || 1,
  };
}

/** Screen point inside the picture, as a framebuffer point. Outside is null. */
function remotePoint(localX, localY, image, viewport, remoteWidth, remoteHeight) {
  if (!image || !viewport || image.width <= 0 || image.height <= 0) return null;
  const x = localX - image.x;
  const y = localY - image.y;
  if (x < 0 || y < 0 || x > image.width || y > image.height) return null;
  return {
    x: clamp(Math.floor(viewport.x + (x / image.width) * viewport.w), 0, Math.max(0, remoteWidth - 1)),
    y: clamp(Math.floor(viewport.y + (y / image.height) * viewport.h), 0, Math.max(0, remoteHeight - 1)),
  };
}

function fractionOf(local, image) {
  return {
    x: clamp((local.x - image.x) / image.width, 0, 1),
    y: clamp((local.y - image.y) / image.height, 0, 1),
  };
}

/**
 * Second tap within 500 ms and `limit` screen pixels reuses the first remote
 * point, so a double-click hits one pixel. Same rule as noVNC.
 */
function snapTap(previous, screen, remote, now, limit) {
  const threshold = limit > 0 ? limit : DOUBLE_DISTANCE;
  if (!remote) return { remote: null, memory: previous };
  if (previous && previous.screen && now - previous.at <= DOUBLE_MS) {
    const dx = screen.x - previous.screen.x;
    const dy = screen.y - previous.screen.y;
    if (hypot(dx, dy) < threshold) {
      return { remote: previous.remote, memory: { screen: screen, remote: previous.remote, at: now } };
    }
  }
  return { remote: remote, memory: { screen: screen, remote: remote, at: now } };
}

/** Finger movement, in screen pixels, as wheel button masks. */
function wheelSteps(deltaX, deltaY, pending) {
  let x = ((pending && pending.x) || 0) + deltaX;
  let y = ((pending && pending.y) || 0) + deltaY;
  const steps = [];
  while (x <= -WHEEL_STEP) {
    steps.push(WHEEL.left);
    x += WHEEL_STEP;
  }
  while (x >= WHEEL_STEP) {
    steps.push(WHEEL.right);
    x -= WHEEL_STEP;
  }
  while (y <= -WHEEL_STEP) {
    steps.push(WHEEL.up);
    y += WHEEL_STEP;
  }
  while (y >= WHEEL_STEP) {
    steps.push(WHEEL.down);
    y -= WHEEL_STEP;
  }
  return { steps: steps, pending: { x: x, y: y } };
}

function fingersOf(touches) {
  const list = [];
  for (let i = 0; i < touches.length; i++) {
    const touch = touches[i];
    list.push({
      id: touch.identifier === undefined || touch.identifier === null ? i : touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
    });
  }
  return list;
}

function localOf(finger, frame) {
  return { x: finger.x - frame.left, y: finger.y - frame.top };
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function createTouch(options) {
  const remoteWidth = options.remoteWidth | 0;
  const remoteHeight = options.remoteHeight | 0;
  let button = BUTTON[options.button] === undefined ? 'left' : options.button;
  let viewport = fullViewport(remoteWidth, remoteHeight);
  let phase = 'idle';
  let mask = BUTTON.left;
  let lastRemote = null;
  let tapMemory = null;
  let pan = null;
  let multi = null;
  let wheelPending = { x: 0, y: 0 };

  function hit(finger, frame) {
    const local = localOf(finger, frame);
    return {
      local: local,
      remote: remotePoint(local.x, local.y, frame.image, viewport, remoteWidth, remoteHeight),
    };
  }

  function pointer(remote, buttons) {
    if (!remote) return [];
    lastRemote = remote;
    return [{ type: 'pointer', x: remote.x, y: remote.y, mask: buttons }];
  }

  function release() {
    pan = null;
    if (phase !== 'mouse' || !lastRemote) {
      phase = 'idle';
      return [];
    }
    const action = { type: 'pointer', x: lastRemote.x, y: lastRemote.y, mask: 0 };
    phase = 'idle';
    return [action];
  }

  function beginPair(pair, frame) {
    const first = localOf(pair[0], frame);
    const second = localOf(pair[1], frame);
    const center = midpoint(first, second);
    const anchor = remotePoint(center.x, center.y, frame.image, viewport, remoteWidth, remoteHeight)
      || {
        x: Math.floor(viewport.x + viewport.w / 2),
        y: Math.floor(viewport.y + viewport.h / 2),
      };
    multi = {
      dist: Math.max(1, hypot(second.x - first.x, second.y - first.y)),
      zoom: viewport.zoom,
      centroid: center,
      last: center,
      anchor: anchor,
      fraction: fractionOf(center, frame.image),
    };
    wheelPending = { x: 0, y: 0 };
    phase = 'pair';
  }

  function zoomBy(dist) {
    const factor = dist / multi.dist;
    viewport = placeViewport(remoteWidth, remoteHeight, multi.zoom * factor, multi.anchor, multi.fraction);
    return [{ type: 'viewport', viewport: copyViewport(viewport) }];
  }

  function scrollBy(center, frame) {
    const stepped = wheelSteps(center.x - multi.last.x, center.y - multi.last.y, wheelPending);
    multi.last = center;
    wheelPending = stepped.pending;
    const remote = remotePoint(center.x, center.y, frame.image, viewport, remoteWidth, remoteHeight) || multi.anchor;
    const actions = [];
    for (let i = 0; i < stepped.steps.length; i++) {
      actions.push({ type: 'wheel', x: remote.x, y: remote.y, mask: stepped.steps[i] });
    }
    return actions;
  }

  return {
    get viewport() { return viewport; },
    get remoteWidth() { return remoteWidth; },
    get remoteHeight() { return remoteHeight; },
    setButton(name) {
      if (BUTTON[name] === undefined) return;
      button = name;
    },
    down(touches, frame, now, ratio) {
      const fingers = fingersOf(touches || []);
      if (!frame || !frame.image || fingers.length === 0) return [];
      const distance = DOUBLE_DISTANCE * (ratio > 0 ? ratio : 1);
      if (fingers.length >= 2) {
        const lifted = release();
        beginPair(fingers, frame);
        return lifted;
      }
      const finger = fingers[0];
      const where = hit(finger, frame);
      if (!where.remote) return [];
      if (button === 'move' && viewport.zoom > 1) {
        phase = 'pan';
        pan = { viewport: copyViewport(viewport), local: where.local, moved: false, ratio: ratio > 0 ? ratio : 1 };
        lastRemote = where.remote;
        return [];
      }
      const snapped = snapTap(tapMemory, where.local, where.remote, now || 0, distance);
      tapMemory = snapped.memory;
      phase = 'mouse';
      mask = BUTTON[button];
      return pointer(snapped.remote, mask);
    },
    move(touches, frame) {
      const fingers = fingersOf(touches || []);
      if (!frame || !frame.image || fingers.length === 0) return [];
      if (fingers.length >= 2) {
        const first = localOf(fingers[0], frame);
        const second = localOf(fingers[1], frame);
        const center = midpoint(first, second);
        if (phase !== 'pair' && phase !== 'pinch' && phase !== 'wheel') {
          const lifted = release();
          beginPair(fingers, frame);
          return lifted;
        }
        const dist = Math.max(1, hypot(second.x - first.x, second.y - first.y));
        const travel = hypot(center.x - multi.centroid.x, center.y - multi.centroid.y);
        const growth = Math.abs(dist - multi.dist);
        if (phase === 'pair') {
          if (growth > PINCH_LEAD && growth > travel) phase = 'pinch';
          else if (travel > PAIR_TRAVEL) phase = 'wheel';
          else return [];
        }
        if (phase === 'pinch') return zoomBy(dist);
        return scrollBy(center, frame);
      }
      const where = hit(fingers[0], frame);
      if (phase === 'pan' && pan) {
        const dx = where.local.x - pan.local.x;
        const dy = where.local.y - pan.local.y;
        const threshold = PAN_DISTANCE * pan.ratio;
        if (!pan.moved && hypot(dx, dy) < threshold) return [];
        pan.moved = true;
        const remoteDx = (dx / frame.image.width) * pan.viewport.w;
        const remoteDy = (dy / frame.image.height) * pan.viewport.h;
        viewport = panViewport(pan.viewport, remoteWidth, remoteHeight, -remoteDx, -remoteDy);
        return [{ type: 'viewport', viewport: copyViewport(viewport) }];
      }
      if (phase !== 'mouse' || !where.remote) return [];
      return pointer(where.remote, mask);
    },
    up(remaining, changed, frame) {
      const fingers = fingersOf(remaining || []);
      if (fingers.length >= 2) return [];
      if (phase === 'pair' || phase === 'pinch' || phase === 'wheel') {
        phase = 'idle';
        multi = null;
        wheelPending = { x: 0, y: 0 };
        return [];
      }
      if (phase === 'pan' && pan) {
        const moved = pan.moved;
        const local = pan.local;
        pan = null;
        phase = 'idle';
        if (moved || !frame) return [];
        const remote = remotePoint(local.x, local.y, frame.image, viewport, remoteWidth, remoteHeight);
        return pointer(remote, 0);
      }
      if (phase !== 'mouse') return [];
      let remote = lastRemote;
      const lifted = fingersOf(changed || []);
      if (frame && lifted.length) {
        const where = hit(lifted[0], frame);
        if (where.remote) remote = where.remote;
      }
      phase = 'idle';
      if (!remote) return [];
      lastRemote = remote;
      return [{ type: 'pointer', x: remote.x, y: remote.y, mask: 0 }];
    },
  };
}

module.exports = {
  BUTTON: BUTTON,
  WHEEL: WHEEL,
  DOUBLE_MS: DOUBLE_MS,
  DOUBLE_DISTANCE: DOUBLE_DISTANCE,
  WHEEL_STEP: WHEEL_STEP,
  letterbox: letterbox,
  fullViewport: fullViewport,
  placeViewport: placeViewport,
  panViewport: panViewport,
  remotePoint: remotePoint,
  snapTap: snapTap,
  wheelSteps: wheelSteps,
  createTouch: createTouch,
};
