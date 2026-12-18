'use strict';

// Touch & trackpad gestures aligned with mainstream VNC clients (noVNC, RealVNC,
// Jump Desktop):
// - Direct Touch mode: tap to click, double-tap snaps to the same remote pixel,
//   drag with active mouse button, Move mode pans when zoomed, 2-finger tap
//   right-clicks, 2-finger drag scrolls, 2-finger pinch zooms and pans, 3-finger
//   tap middle-clicks.
// - Trackpad mode: 1-finger drag moves remote cursor relatively (with gentle
//   acceleration and edge auto-pan when zoomed), 1-finger tap left-clicks,
//   double-tap-and-drag drags with left button held, long-press or 2-finger tap
//   right-clicks, 2-finger drag scrolls, 2-finger pinch zooms and pans, 3-finger
//   tap middle-clicks.

const DOUBLE_MS = 500;
const DOUBLE_DISTANCE = 20;
const TAP_MS = 320;
const TAP_SLOP = 10;
const LONG_PRESS_MS = 480;
const WHEEL_STEP = 10;
const PAN_DISTANCE = 10;
const PAIR_TRAVEL = 8;
const PINCH_LEAD = 12;
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

const BUTTON = { move: 0, left: 1, middle: 2, right: 4 };
const WHEEL = { up: 8, down: 16, left: 32, right: 64 };
const MODES = { direct: true, trackpad: true };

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

/** Converts a remote framebuffer point to stage-relative CSS pixels. */
function remoteToStage(remote, image, viewport) {
  if (!remote || !image || !viewport || viewport.w <= 0 || viewport.h <= 0) return null;
  const fx = (remote.x - viewport.x) / viewport.w;
  const fy = (remote.y - viewport.y) / viewport.h;
  return {
    x: image.x + clamp(fx, 0, 1) * image.width,
    y: image.y + clamp(fy, 0, 1) * image.height,
    visible: fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1,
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
    const t = touches[i];
    list.push({
      id: t.identifier === undefined || t.identifier === null ? i : t.identifier,
      x: t.clientX,
      y: t.clientY,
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
  const remoteWidth = Math.max(1, options.remoteWidth | 0);
  const remoteHeight = Math.max(1, options.remoteHeight | 0);
  let button = BUTTON[options.button] === undefined ? 'left' : options.button;
  let mode = MODES[options.mode] ? options.mode : 'direct';
  let sensitivity = options.sensitivity > 0 ? options.sensitivity : 1.35;
  let viewport = fullViewport(remoteWidth, remoteHeight);
  let cursor = { x: Math.floor(remoteWidth / 2), y: Math.floor(remoteHeight / 2) };

  let phase = 'idle';
  let mask = BUTTON.left;
  let lastRemote = cursor;
  let tapMemory = null;
  let pan = null;
  let multi = null;
  let track = null;
  let lastTrackTapAt = 0;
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
    const rx = clamp(Math.round(remote.x), 0, remoteWidth - 1);
    const ry = clamp(Math.round(remote.y), 0, remoteHeight - 1);
    cursor = { x: rx, y: ry };
    lastRemote = cursor;
    return [{ type: 'pointer', x: rx, y: ry, mask: buttons }];
  }

  function clickAt(remote, clickMask) {
    if (!remote) return [];
    const rx = clamp(Math.round(remote.x), 0, remoteWidth - 1);
    const ry = clamp(Math.round(remote.y), 0, remoteHeight - 1);
    cursor = { x: rx, y: ry };
    lastRemote = cursor;
    return [
      { type: 'pointer', x: rx, y: ry, mask: clickMask },
      { type: 'pointer', x: rx, y: ry, mask: 0 },
    ];
  }

  function release() {
    pan = null;
    if (track && track.dragging) {
      track = null;
      phase = 'idle';
      return [{ type: 'pointer', x: cursor.x, y: cursor.y, mask: 0 }];
    }
    track = null;
    if (phase !== 'mouse' || !lastRemote) {
      phase = 'idle';
      return [];
    }
    const action = { type: 'pointer', x: lastRemote.x, y: lastRemote.y, mask: 0 };
    phase = 'idle';
    return [action];
  }

  function beginPair(pair, frame, now) {
    const first = localOf(pair[0], frame);
    const second = localOf(pair[1], frame);
    const center = midpoint(first, second);
    const anchor = remotePoint(center.x, center.y, frame.image, viewport, remoteWidth, remoteHeight)
      || {
        x: Math.floor(viewport.x + viewport.w / 2),
        y: Math.floor(viewport.y + viewport.h / 2),
      };
    multi = {
      count: pair.length,
      maxCount: pair.length,
      startedAt: now || 0,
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

  function zoomBy(dist, center, frame) {
    const factor = dist / multi.dist;
    // Keep anchor under the moving midpoint so pinch smoothly zooms AND pans.
    const frac = center && frame && frame.image ? fractionOf(center, frame.image) : multi.fraction;
    viewport = placeViewport(remoteWidth, remoteHeight, multi.zoom * factor, multi.anchor, frac);
    return [{ type: 'viewport', viewport: copyViewport(viewport) }];
  }

  function scrollBy(center, frame) {
    const stepped = wheelSteps(center.x - multi.last.x, center.y - multi.last.y, wheelPending);
    multi.last = center;
    wheelPending = stepped.pending;
    const remote = mode === 'trackpad'
      ? cursor
      : (remotePoint(center.x, center.y, frame.image, viewport, remoteWidth, remoteHeight) || multi.anchor);
    const actions = [];
    for (let i = 0; i < stepped.steps.length; i++) {
      actions.push({ type: 'wheel', x: remote.x, y: remote.y, mask: stepped.steps[i] });
    }
    return actions;
  }

  function autoPanForCursor() {
    if (viewport.zoom <= 1) return null;
    const marginX = viewport.w * 0.08;
    const marginY = viewport.h * 0.08;
    let dx = 0;
    let dy = 0;
    if (cursor.x < viewport.x + marginX) dx = cursor.x - (viewport.x + marginX);
    else if (cursor.x > viewport.x + viewport.w - marginX) dx = cursor.x - (viewport.x + viewport.w - marginX);
    if (cursor.y < viewport.y + marginY) dy = cursor.y - (viewport.y + marginY);
    else if (cursor.y > viewport.y + viewport.h - marginY) dy = cursor.y - (viewport.y + viewport.h - marginY);
    if (!dx && !dy) return null;
    const next = panViewport(viewport, remoteWidth, remoteHeight, dx, dy);
    if (Math.abs(next.x - viewport.x) < 0.5 && Math.abs(next.y - viewport.y) < 0.5) return null;
    viewport = next;
    return { type: 'viewport', viewport: copyViewport(viewport) };
  }

  return {
    get viewport() { return viewport; },
    get cursor() { return { x: cursor.x, y: cursor.y }; },
    get mode() { return mode; },
    get button() { return button; },
    get remoteWidth() { return remoteWidth; },
    get remoteHeight() { return remoteHeight; },
    setButton(name) {
      if (BUTTON[name] === undefined) return;
      button = name;
    },
    setMode(nextMode) {
      if (!MODES[nextMode]) return;
      mode = nextMode;
    },
    setSensitivity(value) {
      if (value > 0.2 && value <= 4) sensitivity = value;
    },
    zoomTo(zoom, anchorRemote) {
      const anchor = anchorRemote || cursor || { x: remoteWidth / 2, y: remoteHeight / 2 };
      viewport = placeViewport(remoteWidth, remoteHeight, zoom, anchor, { x: 0.5, y: 0.5 });
      return [{ type: 'viewport', viewport: copyViewport(viewport) }];
    },
    resetZoom() {
      viewport = fullViewport(remoteWidth, remoteHeight);
      return [{ type: 'viewport', viewport: copyViewport(viewport) }];
    },
    click(buttonName) {
      const btn = BUTTON[buttonName] !== undefined ? BUTTON[buttonName] : BUTTON.left;
      return clickAt(cursor, btn || BUTTON.left);
    },
    longPress() {
      if (mode !== 'trackpad' || phase !== 'track' || !track || track.moved || track.dragging) return [];
      track.longPressed = true;
      return [{ type: 'haptic' }].concat(clickAt(cursor, BUTTON.right));
    },
    down(touches, frame, now, ratio) {
      const fingers = fingersOf(touches || []);
      if (!frame || !frame.image || fingers.length === 0) return [];
      const ts = now || 0;
      const dpr = ratio > 0 ? ratio : 1;
      const distance = DOUBLE_DISTANCE * dpr;

      if (fingers.length >= 2) {
        const lifted = release();
        if (phase === 'pair' && multi) {
          multi.maxCount = Math.max(multi.maxCount, fingers.length);
          multi.count = fingers.length;
          return lifted;
        }
        beginPair(fingers, frame, ts);
        return lifted;
      }

      const finger = fingers[0];
      const local = localOf(finger, frame);

      if (mode === 'trackpad') {
        const canDrag = ts > 0 && lastTrackTapAt > 0 && (ts - lastTrackTapAt) <= 350;
        phase = 'track';
        track = {
          start: local,
          last: local,
          startedAt: ts,
          moved: false,
          canDrag: canDrag,
          dragging: false,
          longPressed: false,
          slop: TAP_SLOP * Math.min(dpr, 2),
        };
        return [];
      }

      // Direct touch mode
      const where = hit(finger, frame);
      if (!where.remote) return [];
      if (button === 'move' && viewport.zoom > 1) {
        phase = 'pan';
        pan = { viewport: copyViewport(viewport), local: where.local, moved: false, ratio: dpr };
        cursor = where.remote;
        lastRemote = where.remote;
        return [];
      }
      const snapped = snapTap(tapMemory, where.local, where.remote, ts, distance);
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
          beginPair(fingers, frame, 0);
          return lifted;
        }
        multi.maxCount = Math.max(multi.maxCount, fingers.length);
        const dist = Math.max(1, hypot(second.x - first.x, second.y - first.y));
        const travel = hypot(center.x - multi.centroid.x, center.y - multi.centroid.y);
        const growth = Math.abs(dist - multi.dist);
        if (phase === 'pair') {
          if (growth > PINCH_LEAD && growth > travel) phase = 'pinch';
          else if (travel > PAIR_TRAVEL) phase = 'wheel';
          else return [];
        }
        if (phase === 'pinch') return zoomBy(dist, center, frame);
        return scrollBy(center, frame);
      }

      if (phase === 'track' && track) {
        const local = localOf(fingers[0], frame);
        const totalDist = hypot(local.x - track.start.x, local.y - track.start.y);
        if (!track.moved && totalDist < track.slop) return [];
        const actions = [];
        if (!track.moved) {
          track.moved = true;
          if (track.canDrag) {
            track.dragging = true;
            actions.push({ type: 'pointer', x: cursor.x, y: cursor.y, mask: BUTTON.left });
          }
        }
        const dx = local.x - track.last.x;
        const dy = local.y - track.last.y;
        track.last = local;
        const stepDist = hypot(dx, dy);
        // Gentle acceleration for quick swipes across wide monitors
        const accel = stepDist > 12 ? Math.min(2.2, 1 + (stepDist - 12) * 0.04) : 1;
        const scaleX = (viewport.w / frame.image.width) * sensitivity * accel;
        const scaleY = (viewport.h / frame.image.height) * sensitivity * accel;
        const nextX = clamp(cursor.x + dx * scaleX, 0, remoteWidth - 1);
        const nextY = clamp(cursor.y + dy * scaleY, 0, remoteHeight - 1);
        const dragMask = track.dragging ? BUTTON.left : 0;
        const moveActs = pointer({ x: nextX, y: nextY }, dragMask);
        for (let i = 0; i < moveActs.length; i++) actions.push(moveActs[i]);
        const panned = autoPanForCursor();
        if (panned) actions.push(panned);
        return actions;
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
    up(remaining, changed, frame, now) {
      const fingers = fingersOf(remaining || []);
      const ts = now || 0;
      if (fingers.length >= 2) return [];

      if (phase === 'pair' || phase === 'pinch' || phase === 'wheel') {
        const prevPhase = phase;
        const prevMulti = multi;
        phase = 'idle';
        multi = null;
        wheelPending = { x: 0, y: 0 };
        // Quick multi-finger tap without pinch/scroll -> right-click (2 fingers)
        // or middle-click (3+ fingers)!
        if (prevPhase === 'pair' && prevMulti && fingers.length === 0) {
          const quick = !ts || !prevMulti.startedAt || (ts - prevMulti.startedAt) <= TAP_MS;
          if (quick) {
            const target = mode === 'trackpad' ? cursor : prevMulti.anchor;
            const clickMask = prevMulti.maxCount >= 3 ? BUTTON.middle : BUTTON.right;
            return [{ type: 'haptic' }].concat(clickAt(target, clickMask));
          }
        }
        return [];
      }

      if (phase === 'track' && track) {
        const state = track;
        track = null;
        phase = 'idle';
        if (state.dragging) {
          lastTrackTapAt = 0;
          return [{ type: 'pointer', x: cursor.x, y: cursor.y, mask: 0 }];
        }
        if (state.longPressed || state.moved) {
          lastTrackTapAt = 0;
          return [];
        }
        const quick = !ts || !state.startedAt || (ts - state.startedAt) <= TAP_MS;
        if (!quick) return [];
        lastTrackTapAt = ts;
        const clickMask = BUTTON[button] || BUTTON.left;
        return clickAt(cursor, clickMask);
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
      cursor = remote;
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
  TAP_MS: TAP_MS,
  LONG_PRESS_MS: LONG_PRESS_MS,
  WHEEL_STEP: WHEEL_STEP,
  MIN_ZOOM: MIN_ZOOM,
  MAX_ZOOM: MAX_ZOOM,
  letterbox: letterbox,
  fullViewport: fullViewport,
  placeViewport: placeViewport,
  panViewport: panViewport,
  remotePoint: remotePoint,
  remoteToStage: remoteToStage,
  snapTap: snapTap,
  wheelSteps: wheelSteps,
  createTouch: createTouch,
};
