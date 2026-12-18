const oih = require('../../utils/oih.js');
const rfb = require('../../utils/rfb.js');
const screen = require('../../utils/screen.js');
const png = require('../../utils/png.js');
const webgl = require('../../utils/webgl.js');
const touch = require('../../utils/touch.js');
const keys = require('../../utils/keys.js');
const text = require('../../utils/text.js');

const IMG_POOL_SIZE = 4;
const DRAW_PACE_MS = 16;
const CURSOR_PACE_MS = 25;
const ZOOM_SETTLE_MS = 140;
const SMALL_PUT_PIXELS = 2048;

function t(key) {
  return oih.localize(text.texts[key]);
}

function buildLabels() {
  const out = {};
  const names = Object.keys(text.texts);
  for (let i = 0; i < names.length; i++) {
    out[names[i]] = t(names[i]);
  }
  return out;
}

function messageOf(error) {
  const message = error
    ? String(error.message || error.errMsg || '')
    : '';
  if (!message || message === 'unreachable') return t('unreachable');
  return message;
}

function haptic() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.vibrateShort === 'function') {
      wx.vibrateShort({ type: 'light' });
    }
  } catch (error) {
    // ignore on platforms without vibration
  }
}

function hasNativeCanvasBinary() {
  try {
    return typeof DiminaServiceBridge !== 'undefined'
      && DiminaServiceBridge
      && DiminaServiceBridge.canvasSyncSupported === true
      && typeof DiminaServiceBridge.encodeCanvasArrayBuffer === 'function';
  } catch (error) {
    return false;
  }
}

Page({
  data: {
    style: '',
    t: {},
    phase: 'login',
    error: '',
    password: '',
    remember: true,
    busy: false,
    loadingFrame: false,
    renderMode: 'webgl', // 'webgl', '2d', 'legacy'
    fbWidth: 1,
    fbHeight: 1,
    resText: '',
    encText: '',
    zoomText: '',
    boxStyle: '',
    cursorOn: false,
    cursorX: 0,
    cursorY: 0,
    touchMode: 'direct',
    mouse: 'left',
    viewOnly: false,
    quality: 'balanced',
    drawer: '', // '', 'input', 'keys', 'more'
    keysTab: 'nav', // 'nav', 'fn', 'combos'
    inputFocus: false,
    typed: keys.INPUT_SENTINEL,
    ctrlOn: false,
    altOn: false,
    shiftOn: false,
    winOn: false,
  },

  onLoad(query) {
    this._socket = null;
    this._session = null;
    this._ctx = null;
    this._gl = null;
    this._node = null;
    this._canImage = false;
    this._imgPool = [];
    this._imgQueue = [];
    this._boxInFlight = false;
    this._hasFrame = false;
    this._hasImageEncoding = false;
    this._mods = { ctrl: false, alt: false, shift: false, win: false };
    this._button = 'left';
    this._touchMode = 'direct';
    this._quality = 'balanced';
    this._viewOnly = false;
    this._typed = keys.INPUT_SENTINEL;
    this._queue = [];
    this._drawQueued = false;
    this._drawTimer = null;
    this._zoomTimer = null;
    this._longPressTimer = null;
    this._cursorTimer = null;
    this._cursorPending = null;
    this._lastZoomText = '';
    this._lastEncText = '';
    this._stopped = false;

    oih
      .ready(query)
      .then(() => {
        if (this._stopped) return;
        const labels = buildLabels();
        oih.ui.setTitle(labels.title).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          t: labels,
        });
        return this._loadPrefs();
      })
      .catch((error) => {
        this.setData({ t: buildLabels(), error: messageOf(error) });
      });
  },

  onUnload() {
    this._stopped = true;
    this._close();
  },

  _loadPrefs() {
    const page = this;
    return Promise.all([
      oih.storage.device.get('password').catch(() => null),
      oih.storage.get('touchMode').catch(() => null),
      oih.storage.get('quality').catch(() => null),
    ]).then((res) => {
      if (page._stopped) return;
      const savedPass = res[0];
      const savedMode = res[1];
      const savedQuality = res[2];
      const patch = {};
      if (typeof savedPass === 'string' && savedPass.length > 0) {
        patch.password = savedPass;
        patch.remember = true;
      }
      if (savedMode === 'direct' || savedMode === 'trackpad') {
        page._touchMode = savedMode;
        patch.touchMode = savedMode;
      }
      if (savedQuality && rfb.QUALITY_PRESETS[savedQuality]) {
        page._quality = savedQuality;
        patch.quality = savedQuality;
      }
      if (Object.keys(patch).length > 0) page.setData(patch);
    });
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onToggleRemember() {
    const next = !this.data.remember;
    this.setData({ remember: next });
    if (!next) {
      oih.storage.device.remove('password').catch(() => {});
    }
  },

  onSelectQualityLogin(event) {
    const mode = event.currentTarget.dataset.quality;
    if (!rfb.QUALITY_PRESETS[mode]) return;
    this._quality = mode;
    this.setData({ quality: mode });
    oih.storage.set('quality', mode).catch(() => {});
  },

  onSelectModeLogin(event) {
    const mode = event.currentTarget.dataset.mode;
    if (mode !== 'direct' && mode !== 'trackpad') return;
    this._touchMode = mode;
    this.setData({ touchMode: mode });
    oih.storage.set('touchMode', mode).catch(() => {});
  },

  onConnect() {
    if (this.data.busy) return;
    if (this.data.remember && this.data.password) {
      oih.storage.device.set('password', this.data.password).catch(() => {});
    } else if (!this.data.remember) {
      oih.storage.device.remove('password').catch(() => {});
    }
    this.setData({ busy: true, error: '' });
    this._open();
  },

  _viewOptions() {
    if (this._gl || this._canImage) {
      return { maxSide: screen.HIGH_MAX_SIDE, maxPixels: screen.HIGH_MAX_PIXELS };
    }
    return null;
  },

  _open() {
    const page = this;
    this._shown = false;
    this._canvasReady = false;
    this._hasFrame = false;
    this._hasImageEncoding = false;
    this._box = null;
    this._queue = [];
    this._imgQueue = [];
    this._boxInFlight = false;
    this._drawQueued = false;
    this._drawTries = 0;
    this._bindTries = 0;
    this._ctx = null;
    if (this._gl) {
      this._gl.dispose();
      this._gl = null;
    }
    this._node = null;
    this._canImage = false;
    this._imgPool = [];
    this._lastZoomText = '';
    this._lastEncText = '';

    const preferWebGL = hasNativeCanvasBinary();
    const session = rfb.createSession({
      password: this.data.password,
      quality: this._quality,
      cooperative: true,
      bandScan: !preferWebGL,
      onResize(w, h) {
        page._view = screen.fitSize(w, h, page._viewOptions());
        page._touch = touch.createTouch({
          remoteWidth: w,
          remoteHeight: h,
          button: page._button || 'left',
          mode: page._touchMode || 'direct',
        });
        page._viewport = page._touch.viewport;
        page._box = null;
        page._imgQueue = [];
        page._glUvActive = true;
        if (page._gl && page._canvasReady) {
          page._gl.resize(page._view.width, page._view.height);
          page._layout();
        } else if (page._node && page._canvasReady) {
          page._node.width = page._view.width;
          page._node.height = page._view.height;
          page._layout();
        }
        page._mark(0, 0, w, h);
        page.setData({
          resText: w + '×' + h,
          zoomText: '',
        });
      },
      onFrame(x, y, w, h) {
        page._onFirstPixel();
        page._mark(x, y, w, h);
      },
      onImage(x, y, w, h, mime, bytes) {
        page._onFirstPixel();
        page._hasImageEncoding = true;
        page._drawEncodedRect(x, y, w, h, mime, bytes);
      },
      onClipboard(value) {
        wx.setClipboardData({
          data: value,
          success: () => oih.ui.toast(t('clipboardRecv')).catch(() => {}),
        });
      },
      onBell() {
        haptic();
      },
      onError(error) {
        page._fail(messageOf(error));
      },
    });
    this._session = session;
    let socket;
    try {
      socket = oih.device.tcp();
    } catch (error) {
      this._fail(messageOf(error));
      return;
    }
    this._socket = socket;
    this._timer = setTimeout(() => {
      if (!session.ready) page._fail(t('unreachable'));
    }, 12000);
    socket.onConnect(() => {});
    socket.onMessage((result) => {
      if (page._session !== session) return;
      session.push(result.message);
      page._afterData();
    });
    socket.onError((result) => {
      if (page._session !== session) return;
      page._fail(messageOf(result));
    });
    socket.onClose(() => {
      if (page._session !== session) return;
      if (!session.ready && page.data.busy) {
        page._fail(t('unreachable'));
      } else if (page.data.phase === 'live') {
        page._fail(t('disconnected'));
      }
    });
  },

  _onFirstPixel() {
    if (!this._hasFrame) {
      this._hasFrame = true;
      if (this.data.loadingFrame) this.setData({ loadingFrame: false });
    }
    const enc = this._session && this._session.lastEncoding;
    if (enc && enc !== this._lastEncText) {
      this._lastEncText = enc;
      this.setData({ encText: enc });
    }
  },

  _fail(message) {
    this._close();
    this.setData({ phase: 'login', busy: false, loadingFrame: false, error: message });
  },

  _clearTimers() {
    clearTimeout(this._timer);
    clearTimeout(this._drawTimer);
    clearTimeout(this._zoomTimer);
    clearTimeout(this._longPressTimer);
    clearTimeout(this._cursorTimer);
    this._timer = null;
    this._drawTimer = null;
    this._zoomTimer = null;
    this._longPressTimer = null;
    this._cursorTimer = null;
  },

  _close() {
    this._clearTimers();
    this._session = null;
    this._drawQueued = false;
    this._boxInFlight = false;
    this._imgQueue = [];
    this._imgPool = [];
    if (this._gl) {
      this._gl.dispose();
      this._gl = null;
    }
    const socket = this._socket;
    this._socket = null;
    if (socket) {
      try { socket.close(); } catch (error) { /* already closed */ }
    }
  },

  _afterData() {
    const session = this._session;
    if (!session) return;
    this._flush();
    this._scheduleDraw();
    if (session.ready && !this._shown) {
      clearTimeout(this._timer);
      this._shown = true;
      if (session.name) oih.ui.setTitle(session.name).catch(() => {});
      this._show();
    }
    if (!session.pending()) return;
    const page = this;
    setTimeout(() => {
      if (page._session !== session) return;
      session.work();
      page._afterData();
    }, 0);
  },

  _scheduleDraw() {
    if (this._drawQueued || !this._box) return;
    this._drawQueued = true;
    const page = this;
    this._drawTimer = setTimeout(() => {
      page._drawQueued = false;
      page._drawTimer = null;
      if (page._canvasReady) page._flushDraw();
    }, DRAW_PACE_MS);
  },

  _flush() {
    const session = this._session;
    const socket = this._socket;
    if (!session || !socket) return;
    const out = session.takeOutput();
    if (!out.length) return;
    const copy = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    socket.write(copy);
  },

  _show() {
    const page = this;
    const view = this._view || { width: 1, height: 1 };
    const initialMode = hasNativeCanvasBinary() ? 'webgl' : '2d';
    this.setData({
      phase: 'live',
      busy: false,
      loadingFrame: !this._hasFrame,
      renderMode: initialMode,
      fbWidth: view.width,
      fbHeight: view.height,
      drawer: '',
      inputFocus: false,
      typed: keys.INPUT_SENTINEL,
    }, () => page._bindCanvas());
  },

  _fallback2d() {
    const page = this;
    this._bindTries = 0;
    this.setData({ renderMode: '2d' }, () => page._bindCanvas());
  },

  _bindCanvas() {
    const page = this;
    const session = this._session;
    if (!session) return;
    const mode = this.data.renderMode;
    const query = wx.createSelectorQuery();
    query.select('#screen').fields({ node: true, size: true }).exec((res) => {
      if (page._session !== session) return;
      const hit = res && res[0];
      const node = hit && hit.node;
      const laidOut = hit && hit.width > 0 && hit.height > 0;
      if (!node || !laidOut) {
        if (page._bindTries < 20) {
          page._bindTries += 1;
          setTimeout(() => page._bindCanvas(), 25);
          return;
        }
        if (mode === 'webgl') {
          page._fallback2d();
          return;
        }
        page.setData({ renderMode: 'legacy' }, () => {
          page._canvasReady = true;
          page._paintAll();
          page._layout(() => page._drain());
        });
        return;
      }

      if (mode === 'webgl') {
        const gl = webgl.createRenderer(node);
        if (!gl) {
          page._fallback2d();
          return;
        }
        page._node = node;
        page._gl = gl;
        page._ctx = null;
        page._canImage = typeof node.createImage === 'function';
        page._imgPool = [];
        if (page._canImage) {
          for (let i = 0; i < IMG_POOL_SIZE; i++) {
            page._imgPool.push({ img: node.createImage(), busy: false });
          }
        }
        page._view = screen.fitSize(session.width, session.height, page._viewOptions());
        gl.resize(page._view.width, page._view.height);
        page._canvasReady = true;
        page._layout(() => {
          page._drain();
          page._syncCursor(true);
        });
        if (page._hasFrame) page._paintAll();
        page._pumpImageQueue();
        return;
      }

      const ctx = typeof node.getContext === 'function' ? node.getContext('2d') : null;
      if (!ctx) {
        page.setData({ renderMode: 'legacy' }, () => {
          page._canvasReady = true;
          page._paintAll();
          page._layout(() => page._drain());
        });
        return;
      }
      page._node = node;
      page._ctx = ctx;
      page._gl = null;
      page._canImage = typeof node.createImage === 'function';
      page._imgPool = [];
      if (page._canImage) {
        page._view = screen.fitSize(session.width, session.height, page._viewOptions());
        for (let i = 0; i < IMG_POOL_SIZE; i++) {
          page._imgPool.push({ img: node.createImage(), busy: false });
        }
      }
      const view = page._view;
      node.width = view.width;
      node.height = view.height;
      page._canvasReady = true;
      page._layout(() => {
        page._drain();
        page._syncCursor(true);
      });
      if (page._hasFrame) page._paintAll();
      page._pumpImageQueue();
    });
  },

  _layout(done) {
    const page = this;
    const query = wx.createSelectorQuery();
    query.select('#stage').boundingClientRect();
    query.select(this.data.renderMode === 'legacy' ? '#legacy' : '#screen').boundingClientRect();
    query.exec((res) => {
      const stage = res && res[0];
      const canvas = res && res[1];
      if (stage && stage.width) page._stage = stage;
      if (canvas && canvas.width) page._rect = canvas;
      const session = page._session;
      if (page.data.renderMode !== 'legacy' && stage && stage.width > 0 && stage.height > 0 && session && session.width) {
        const box = touch.letterbox(stage.width, stage.height, session.width, session.height);
        page._image = box;
        const style = 'left:' + box.x + 'px;top:' + box.y + 'px;width:' + box.width + 'px;height:' + box.height + 'px;';
        if (style !== page.data.boxStyle) page.setData({ boxStyle: style });
      }
      if (done) done();
    });
  },

  _frame() {
    if (this.data.renderMode !== 'legacy' && this._stage && this._image) {
      return { left: this._stage.left, top: this._stage.top, image: this._image };
    }
    const rect = this._rect;
    if (!rect || !rect.width || !rect.height) return null;
    return {
      left: rect.left,
      top: rect.top,
      image: { x: 0, y: 0, width: rect.width, height: rect.height },
    };
  },

  _ratio() {
    if (this._pixelRatio) return this._pixelRatio;
    let ratio = 1;
    try {
      const info = wx.getSystemInfoSync();
      ratio = info && info.pixelRatio ? info.pixelRatio : 1;
    } catch (error) {
      ratio = 1;
    }
    this._pixelRatio = ratio;
    return ratio;
  },

  _viewportForDraw() {
    if (this._gl) return null;
    const session = this._session;
    const viewport = this._viewport;
    if (!session || !viewport || viewport.zoom <= 1) return null;
    return viewport;
  },

  _mark(x, y, w, h) {
    const session = this._session;
    const view = this._view;
    if (!session || !view || !w || !h) return;
    const rect = screen.displayRect(
      { x: x, y: y, w: w, h: h, sw: session.width, sh: session.height },
      view,
      this._viewportForDraw(),
    );
    if (!rect) return;
    const box = this._box;
    if (!box) {
      this._box = rect;
      return;
    }
    const x1 = Math.min(box.x, rect.x);
    const y1 = Math.min(box.y, rect.y);
    const x2 = Math.max(box.x + box.w, rect.x + rect.w);
    const y2 = Math.max(box.y + box.h, rect.y + rect.h);
    this._box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  },

  _paintAll() {
    const view = this._view;
    if (!view) return;
    this._box = { x: 0, y: 0, w: view.width, h: view.height };
    this._flushDraw();
  },

  _drawEncodedRect(x, y, w, h, mime, bytes) {
    const session = this._session;
    const view = this._view;
    if (!session || !view || !bytes || !bytes.length) return;
    const rect = screen.imageDrawRect(
      { x: x, y: y, w: w, h: h, sw: session.width, sh: session.height },
      view,
      this._viewportForDraw(),
    );
    if (!rect) return;
    const url = png.dataUrl(mime, bytes);
    const cropped = rect.sx !== 0 || rect.sy !== 0 || rect.sw !== w || rect.sh !== h;
    this._enqueueImageDraw({
      url: url,
      cropped: cropped,
      sx: rect.sx,
      sy: rect.sy,
      sw: rect.sw,
      sh: rect.sh,
      dx: rect.dx,
      dy: rect.dy,
      dw: rect.dw,
      dh: rect.dh,
      isBox: false,
    });
  },

  _enqueueImageDraw(job) {
    if (!job.isBox && this._imgQueue.length >= 24) {
      this._imgQueue.shift();
    }
    this._imgQueue.push(job);
    this._pumpImageQueue();
  },

  _pumpImageQueue() {
    if (!this._canvasReady || !this._canImage || (!this._ctx && !this._gl) || !this._imgQueue.length) return;
    const page = this;
    const ctx = this._ctx;
    const gl = this._gl;
    for (let i = 0; i < this._imgPool.length && this._imgQueue.length > 0; i++) {
      const slot = this._imgPool[i];
      if (slot.busy) continue;
      const job = this._imgQueue.shift();
      slot.busy = true;
      const img = slot.img;
      img.onload = () => {
        slot.busy = false;
        try {
          if (gl && page._gl === gl) {
            gl.drawImageRect(
              img,
              job.cropped ? job.sx : 0,
              job.cropped ? job.sy : 0,
              job.cropped ? job.sw : img.width,
              job.cropped ? job.sh : img.height,
              img.width,
              img.height,
              job.dx,
              job.dy,
              job.dw,
              job.dh,
            );
          } else if (ctx && page._ctx === ctx) {
            if (job.cropped) {
              ctx.drawImage(img, job.sx, job.sy, job.sw, job.sh, job.dx, job.dy, job.dw, job.dh);
            } else {
              ctx.drawImage(img, job.dx, job.dy, job.dw, job.dh);
            }
          }
        } catch (error) {
          // ignore draw race during resize/teardown
        }
        if (job.isBox) {
          page._boxInFlight = false;
          if (page._box && page._canvasReady) page._flushDraw();
        }
        page._pumpImageQueue();
      };
      img.onerror = () => {
        slot.busy = false;
        if (job.isBox) {
          page._boxInFlight = false;
        }
        page._pumpImageQueue();
      };
      img.src = job.url;
    }
  },

  _flushDraw() {
    const session = this._session;
    const view = this._view;
    const box = this._box;
    if (!this._canvasReady || !session || !session.fb || !view || !box) return;

    // Fast path: WebGL binary rle32-v1 texture upload (zero PNG, zero Base64, zero JSON pixel arrays).
    if (this._gl) {
      this._box = null;
      if (this._viewport && this._viewport.zoom > 1) {
        const pixels = screen.sampleRgba(session.fb, session.width, session.height, view, { x: 0, y: 0, w: view.width, h: view.height }, this._viewport);
        this._gl.uploadFull(pixels, view.width, view.height);
        this._gl.setUv(0, 0, 1, 1);
        this._glUvActive = false;
      } else {
        const pixels = screen.sampleRgba(session.fb, session.width, session.height, view, box, null);
        this._gl.uploadRect(box.x, box.y, box.w, box.h, pixels);
        this._glUvActive = true;
      }
      return;
    }

    const ctx = this._ctx;
    if (ctx && this._canImage) {
      if (this._boxInFlight) return;
      this._box = null;
      const pixels = box.w * box.h;
      if (pixels <= SMALL_PUT_PIXELS && typeof ctx.createImageData === 'function') {
        try {
          this._put(ctx, session, view, box);
        } catch (error) {
          this._box = this._box || box;
        }
        return;
      }
      const sampled = screen.sampleForDraw(
        session.fb, session.width, session.height, view, box, this._viewportForDraw(),
      );
      if (sampled.solid) {
        ctx.fillStyle = sampled.color;
        ctx.fillRect(box.x, box.y, box.w, box.h);
        return;
      }
      this._boxInFlight = true;
      this._enqueueImageDraw({
        url: sampled.url,
        cropped: false,
        dx: box.x,
        dy: box.y,
        dw: box.w,
        dh: box.h,
        isBox: true,
      });
      return;
    }

    this._box = null;
    const parts = screen.tiles(box);
    if (ctx && typeof ctx.createImageData === 'function') {
      try {
        for (let i = 0; i < parts.length; i++) this._put(ctx, session, view, parts[i]);
      } catch (error) {
        this._box = this._box || box;
        this.setData({ error: t('drawing') });
      }
      return;
    }
    this._putLegacy(session, view, parts, box);
  },

  _put(ctx, session, view, tile) {
    const packed = screen.sample(
      session.fb, session.width, session.height, view, tile, this._viewportForDraw(),
    );
    const image = ctx.createImageData(tile.w, tile.h);
    image.data.set(packed);
    ctx.putImageData(image, tile.x, tile.y);
  },

  _putLegacy(session, view, parts, box) {
    const page = this;
    for (let i = 0; i < parts.length; i++) {
      const tile = parts[i];
      const packed = screen.sample(
        session.fb, session.width, session.height, view, tile, page._viewportForDraw(),
      );
      wx.canvasPutImageData({
        canvasId: 'legacy',
        x: tile.x,
        y: tile.y,
        width: tile.w,
        height: tile.h,
        data: packed,
        fail: () => {
          page._box = page._box || box;
          if (page._drawTries >= 3) {
            page.setData({ error: t('drawing') });
            return;
          }
          page._drawTries += 1;
          setTimeout(() => page._flushDraw(), 50);
        },
      });
    }
  },

  _scheduleZoomRefresh() {
    clearTimeout(this._zoomTimer);
    const page = this;
    this._zoomTimer = setTimeout(() => {
      page._zoomTimer = null;
      const session = page._session;
      const vp = page._viewport;
      if (!session || !session.ready || !vp) return;
      if (page._gl && page._view) {
        const pixels = screen.sampleRgba(session.fb, session.width, session.height, page._view, { x: 0, y: 0, w: page._view.width, h: page._view.height }, vp);
        page._gl.uploadFull(pixels, page._view.width, page._view.height);
        page._gl.setUv(0, 0, 1, 1);
        page._glUvActive = false;
      }
      if (page._hasImageEncoding) {
        session.requestRect(vp.x, vp.y, vp.w, vp.h, false);
        page._flush();
      }
    }, ZOOM_SETTLE_MS);
  },

  _apply(actions) {
    const session = this._session;
    if (!session || !actions || !actions.length) return;
    let viewportChanged = false;
    let pointerMoved = false;
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      if (action.type === 'pointer') {
        if (!this._viewOnly) session.pointer(action.x, action.y, action.mask);
        pointerMoved = true;
      } else if (action.type === 'wheel') {
        if (!this._viewOnly) {
          session.pointer(action.x, action.y, action.mask);
          session.pointer(action.x, action.y, 0);
        }
      } else if (action.type === 'viewport') {
        this._viewport = action.viewport;
        viewportChanged = true;
      } else if (action.type === 'haptic') {
        if (!this._viewOnly) haptic();
      }
    }
    this._flush();
    if (viewportChanged) {
      const vp = this._viewport;
      const zoom = vp ? vp.zoom : 1;
      const zoomText = zoom > 1.03 ? zoom.toFixed(1) + 'x' : '';
      if (zoomText !== this._lastZoomText) {
        this._lastZoomText = zoomText;
        this.setData({ zoomText: zoomText });
      }
      if (this._gl && vp && session.width > 0 && session.height > 0 && this._view) {
        if (this._glUvActive !== true) {
          // Ensure mainTex currently holds full desktop before live GPU UV zooming
          const full = screen.sampleRgba(session.fb, session.width, session.height, this._view, { x: 0, y: 0, w: this._view.width, h: this._view.height }, null);
          this._gl.uploadFull(full, this._view.width, this._view.height);
          this._glUvActive = true;
        }
        // 60fps GPU UV pan/zoom without re-uploading any pixels!
        this._gl.setUv(
          vp.x / session.width,
          vp.y / session.height,
          vp.w / session.width,
          vp.h / session.height,
        );
      } else if (this._view) {
        this._box = { x: 0, y: 0, w: this._view.width, h: this._view.height };
        this._scheduleDraw();
      }
      this._scheduleZoomRefresh();
      this._syncCursor(false);
    } else if (pointerMoved) {
      this._syncCursor(false);
    }
  },

  _syncCursor(immediate) {
    const pointer = this._touch;
    const frame = this._frame();
    if (!pointer || !frame || !this._viewport) return;
    const pos = touch.remoteToStage(pointer.cursor, frame.image, this._viewport);
    if (!pos) return;
    const show = this._touchMode === 'trackpad' || this._cursorActive;
    const next = {
      cursorOn: show && pos.visible,
      cursorX: Math.round(pos.x),
      cursorY: Math.round(pos.y),
    };
    if (immediate) {
      clearTimeout(this._cursorTimer);
      this._cursorTimer = null;
      this._cursorPending = null;
      this.setData(next);
      return;
    }
    this._cursorPending = next;
    if (this._cursorTimer) return;
    const page = this;
    this._cursorTimer = setTimeout(() => {
      page._cursorTimer = null;
      const pending = page._cursorPending;
      page._cursorPending = null;
      if (pending) page.setData(pending);
    }, CURSOR_PACE_MS);
  },

  _copyTouches(list) {
    const out = [];
    const src = list || [];
    for (let i = 0; i < src.length; i++) {
      out.push({
        identifier: src[i].identifier,
        clientX: src[i].clientX,
        clientY: src[i].clientY,
      });
    }
    return out;
  },

  _cancelLongPress() {
    if (this._longPressTimer) {
      clearTimeout(this._longPressTimer);
      this._longPressTimer = null;
    }
  },

  _enqueue(kind, event) {
    const touches = this._copyTouches(event.touches);
    const changed = this._copyTouches(event.changedTouches);
    const point = touches[0] || changed[0] || {};
    const mark = kind + ':' + (event.timeStamp || 0) + ':' + touches.length + ':' + point.identifier + ':' + point.clientX + ':' + point.clientY;
    if (this._lastTouch === mark) return;
    this._lastTouch = mark;

    if (kind === 'down') {
      this._cursorActive = true;
      this._cancelLongPress();
      if (this._touchMode === 'trackpad' && touches.length === 1 && !this._viewOnly) {
        const page = this;
        this._longPressTimer = setTimeout(() => {
          page._longPressTimer = null;
          if (page._touch) page._apply(page._touch.longPress());
        }, touch.LONG_PRESS_MS);
      }
    } else if (kind === 'move') {
      if (touches.length !== 1) this._cancelLongPress();
    } else {
      this._cancelLongPress();
      if (touches.length === 0) this._cursorActive = false;
    }

    this._queue.push({
      kind: kind,
      touches: touches,
      changed: changed,
      now: Date.now(),
      ratio: this._ratio(),
    });
    if (this._touch && this._frame()) {
      this._drain();
      return;
    }
    this._layout(() => this._drain());
  },

  _drain() {
    const pointer = this._touch;
    const frame = this._frame();
    if (!pointer || !frame || !this._queue.length) return;
    const queue = this._queue;
    this._queue = [];
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      let actions = [];
      if (item.kind === 'down') {
        actions = pointer.down(item.touches, frame, item.now, item.ratio);
      } else if (item.kind === 'move') {
        actions = pointer.move(item.touches, frame);
        if (actions.length > 0) this._cancelLongPress();
      } else {
        actions = pointer.up(item.touches, item.changed, frame, item.now);
      }
      this._apply(actions);
    }
  },

  onDown(event) {
    this._enqueue('down', event);
  },

  onMove(event) {
    this._enqueue('move', event);
  },

  onUp(event) {
    this._enqueue('up', event);
  },

  // ---------------- Toolbar & Controls ----------------

  onToggleTouchMode() {
    const next = this._touchMode === 'trackpad' ? 'direct' : 'trackpad';
    this._touchMode = next;
    if (this._touch) this._touch.setMode(next);
    oih.storage.set('touchMode', next).catch(() => {});
    this.setData({ touchMode: next }, () => this._syncCursor(true));
  },

  onMouse(event) {
    const name = event.currentTarget.dataset.mouse;
    if (touch.BUTTON[name] === undefined) return;
    this._button = name;
    if (this._touch) {
      this._touch.setButton(name);
      if (this._touchMode === 'trackpad' && name !== 'move') {
        this._apply(this._touch.click(name));
      }
    }
    this.setData({ mouse: name });
  },

  onToggleDrawer(event) {
    const name = event.currentTarget.dataset.drawer;
    const next = this.data.drawer === name ? '' : name;
    const patch = {
      drawer: next,
      inputFocus: next === 'input',
    };
    if (next === 'input') {
      this._typed = keys.INPUT_SENTINEL;
      patch.typed = keys.INPUT_SENTINEL;
    }
    this.setData(patch, () => {
      setTimeout(() => this._layout(() => this._syncCursor(true)), 60);
    });
  },

  onKeysTab(event) {
    const tab = event.currentTarget.dataset.tab;
    if (!tab) return;
    this.setData({ keysTab: tab });
  },

  onMod(event) {
    if (this._viewOnly) return;
    const name = event.currentTarget.dataset.key;
    if (keys.KEY[name] === undefined || !this._session) return;
    const down = !this._mods[name];
    this._mods[name] = down;
    this._session.key(keys.KEY[name], down);
    this._flush();
    const patch = {};
    patch[name + 'On'] = down;
    this.setData(patch);
  },

  onTapKey(event) {
    if (this._viewOnly) return;
    const name = event.currentTarget.dataset.key;
    if (keys.KEY[name] === undefined) return;
    this._tap(keys.KEY[name]);
  },

  onShortcut(event) {
    if (this._viewOnly || !this._session) return;
    const name = event.currentTarget.dataset.shortcut;
    const events = keys.shortcut(name, this._mods);
    if (!events.length) return;
    for (let i = 0; i < events.length; i++) {
      this._session.key(events[i][0], events[i][1]);
    }
    this._flush();
  },

  onCad() {
    if (this._viewOnly || !this._session) return;
    const events = keys.ctrlAltDel(this._mods);
    for (let i = 0; i < events.length; i++) this._session.key(events[i][0], events[i][1]);
    this._flush();
  },

  onType(event) {
    if (this._viewOnly) return;
    const value = event.detail.value || '';
    const diff = keys.diffInput(this._typed, value, keys.INPUT_SENTINEL);
    for (let i = 0; i < diff.backspaces; i++) this._tap(keys.KEY.backspace);
    for (let i = 0; i < diff.keysyms.length; i++) this._tap(diff.keysyms[i]);
    if (diff.reset) {
      const next = keys.INPUT_SENTINEL + value;
      this._typed = next;
      this.setData({ typed: next });
    } else {
      this._typed = value;
    }
  },

  onEnter() {
    if (this._viewOnly) return;
    this._tap(keys.KEY.enter);
    this._typed = keys.INPUT_SENTINEL;
    this.setData({ typed: keys.INPUT_SENTINEL });
  },

  onInputBlur() {
    this.setData({ inputFocus: false });
  },

  _tap(keysym) {
    if (!this._session || this._viewOnly) return;
    this._session.key(keysym, true);
    this._session.key(keysym, false);
    this._flush();
  },

  onPasteClipboard() {
    if (this._viewOnly || !this._session) return;
    const page = this;
    wx.getClipboardData({
      success: (result) => {
        const value = result.data || '';
        if (!value || !page._session) return;
        page._session.clipboard(value);
        page._flush();
        oih.ui.toast(t('clipboardSent')).catch(() => {});
      },
    });
  },

  onTypeClipboard() {
    if (this._viewOnly || !this._session) return;
    const page = this;
    wx.getClipboardData({
      success: (result) => {
        const value = result.data || '';
        if (!value || !page._session) return;
        page._session.clipboard(value);
        const symbols = keys.keysymsOf(value);
        for (let i = 0; i < symbols.length; i++) {
          page._session.key(symbols[i], true);
          page._session.key(symbols[i], false);
        }
        page._flush();
      },
    });
  },

  onResetZoom() {
    if (!this._touch) return;
    this._apply(this._touch.resetZoom());
  },

  onZoomStep(event) {
    if (!this._touch) return;
    const delta = Number(event.currentTarget.dataset.delta) || 0;
    const current = this._viewport ? this._viewport.zoom : 1;
    const next = Math.max(touch.MIN_ZOOM, Math.min(touch.MAX_ZOOM, current + delta));
    this._apply(this._touch.zoomTo(next));
  },

  onRefresh() {
    if (!this._session) return;
    this._session.refresh();
    this._flush();
  },

  onQualityChange(event) {
    const mode = event.currentTarget.dataset.quality;
    if (!rfb.QUALITY_PRESETS[mode]) return;
    this._quality = mode;
    this.setData({ quality: mode });
    oih.storage.set('quality', mode).catch(() => {});
    if (this._session) {
      this._session.setQuality(mode);
      this._flush();
    }
  },

  onToggleViewOnly() {
    const next = !this._viewOnly;
    this._viewOnly = next;
    this.setData({ viewOnly: next });
  },

  onDisconnect() {
    this._close();
    this._canvasReady = false;
    this._shown = false;
    this._touch = null;
    this._mods = { ctrl: false, alt: false, shift: false, win: false };
    this._typed = keys.INPUT_SENTINEL;
    oih.ui.setTitle(t('title')).catch(() => {});
    this.setData({
      phase: 'login',
      busy: false,
      loadingFrame: false,
      error: '',
      resText: '',
      encText: '',
      zoomText: '',
      drawer: '',
      inputFocus: false,
      typed: keys.INPUT_SENTINEL,
      cursorOn: false,
      ctrlOn: false,
      altOn: false,
      shiftOn: false,
      winOn: false,
    });
  },
});
