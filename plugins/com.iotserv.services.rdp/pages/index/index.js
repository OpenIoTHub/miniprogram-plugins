const oih = require('../../utils/oih.js');
const rdp = require('../../utils/rdp.js');
const screen = require('../../utils/screen.js');
const png = require('../../utils/png.js');
const webgl = require('../../utils/webgl.js');
const touch = require('../../utils/touch.js');
const keys = require('../../utils/keys.js');
const text = require('../../utils/text.js');
const cryptoFast = require('../../utils/crypto_fast.js');

const IMG_POOL_SIZE = 4;
const DRAW_PACE_MS = 16;
const CURSOR_PACE_MS = 25;
const ZOOM_SETTLE_MS = 140;
const SMALL_PUT_PIXELS = 2048;
const WORK_BUDGET_MS = 12;
const CONNECT_TIMEOUT_MS = 30000;
const WHEEL_DELTA = 40;
const RECONNECT_TRIES = 3;
// The binary WebGL bridge carries up to about two million pixels per upload.
const GL_VIEW = { maxSide: 2048, maxPixels: 1920 * 1000 };
const RESOLUTIONS = {
  fit: null,
  '1280x720': [1280, 720],
  '1600x900': [1600, 900],
  '1920x1080': [1920, 1080],
};
const SECURITY = { auto: true, nla: true, tls: true, rdp: true };
// Server sent "logged off", "another user connected" and similar: do not reconnect.
const FINAL_ERROR_INFO = { 1: true, 2: true, 3: true, 5: true, 0x0b: true, 0x0c: true };

function t(key) {
  return oih.localize(text.texts[key]);
}

function buildLabels() {
  const out = {};
  const names = Object.keys(text.texts);
  for (let i = 0; i < names.length; i++) out[names[i]] = t(names[i]);
  return out;
}

function messageOf(error) {
  const message = error ? String(error.message || error.errMsg || '') : '';
  if (!message || message === 'unreachable') return t('unreachable');
  return message;
}

function haptic() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light' });
  } catch (error) {
    // no vibration on this platform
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

function confirm(title, content, okText, cancelText) {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || typeof wx.showModal !== 'function') {
      resolve(true);
      return;
    }
    wx.showModal({
      title,
      content,
      confirmText: okText,
      cancelText,
      success: (res) => resolve(!!(res && res.confirm)),
      fail: () => resolve(true),
    });
  });
}

function formatRate(bytesPerSecond) {
  if (bytesPerSecond >= 1048576) return (bytesPerSecond / 1048576).toFixed(1) + ' MB/s';
  if (bytesPerSecond >= 1024) return Math.round(bytesPerSecond / 1024) + ' KB/s';
  return bytesPerSecond + ' B/s';
}

Page({
  data: {
    style: '',
    t: {},
    host: '',
    phase: 'login',
    error: '',
    status: '',
    username: '',
    password: '',
    domain: '',
    remember: true,
    advanced: false,
    security: 'auto',
    resolution: 'fit',
    quality: 'balanced',
    audio: 'off',
    busy: false,
    loadingFrame: false,
    reconnecting: false,
    renderMode: 'webgl',
    fbWidth: 1,
    fbHeight: 1,
    resText: '',
    statsText: '',
    showStats: true,
    zoomText: '',
    boxStyle: '',
    cursorOn: false,
    cursorStyle: '',
    cursorImage: '',
    touchMode: 'direct',
    mouse: 'left',
    viewOnly: false,
    drawer: '',
    keysTab: 'nav',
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
    this._gl = null;
    this._ctx = null;
    this._node = null;
    this._canImage = false;
    this._imgPool = [];
    this._imgQueue = [];
    this._boxInFlight = false;
    this._mods = { ctrl: false, alt: false, shift: false, win: false };
    this._button = 'left';
    this._touchMode = 'direct';
    this._viewOnly = false;
    this._typed = keys.INPUT_SENTINEL;
    this._queue = [];
    this._mask = 0;
    this._cursor = null;
    this._pointer = { x: 0, y: 0 };
    this._stopped = false;
    this._hidden = false;
    this._reconnects = 0;
    this._everLive = false;

    oih
      .ready(query)
      .then(() => {
        if (this._stopped) return null;
        const labels = buildLabels();
        oih.ui.setTitle(oih.endpoint.name || labels.title).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          t: labels,
          host: (oih.endpoint.remoteHost || oih.endpoint.host || '') + ':' + (oih.endpoint.remotePort || oih.endpoint.port || ''),
        });
        return this._loadPrefs();
      })
      .catch((error) => {
        this.setData({ t: buildLabels(), error: messageOf(error) });
      });
  },

  onUnload() {
    this._stopped = true;
    this._close(true);
  },

  onHide() {
    this._hidden = true;
    if (this._session && this._session.ready) {
      this._session.suppress(true);
      this._flush();
    }
  },

  onShow() {
    if (!this._hidden) return;
    this._hidden = false;
    if (this._session && this._session.ready) {
      this._session.suppress(false);
      this._flush();
    }
  },

  onResize() {
    if (this.data.phase !== 'live') return;
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._layout(() => {
        this._syncCursor(true);
        if (this.data.resolution === 'fit') this._fitRemote(false);
      });
    }, 400);
  },

  // ---------------- Preferences ----------------

  _loadPrefs() {
    const page = this;
    const get = (key, device) => (device ? oih.storage.device.get(key) : oih.storage.get(key)).catch(() => null);
    return Promise.all([
      get('username', true),
      get('password', true),
      get('domain', true),
      get('security', true),
      get('resolution'),
      get('quality'),
      get('touchMode'),
      get('audio'),
      get('hwid'),
    ]).then((res) => {
      if (page._stopped) return;
      const patch = {};
      if (typeof res[0] === 'string') patch.username = res[0];
      if (typeof res[1] === 'string' && res[1]) { patch.password = res[1]; patch.remember = true; }
      if (typeof res[2] === 'string') patch.domain = res[2];
      if (SECURITY[res[3]]) patch.security = res[3];
      if (res[4] && Object.prototype.hasOwnProperty.call(RESOLUTIONS, res[4])) patch.resolution = res[4];
      if (rdp.QUALITY_PRESETS[res[5]]) patch.quality = res[5];
      if (res[6] === 'direct' || res[6] === 'trackpad') { patch.touchMode = res[6]; page._touchMode = res[6]; }
      if (res[7] === 'off' || res[7] === 'remote') patch.audio = res[7];
      if (typeof res[8] === 'string' && /^[0-9a-f]{32}$/.test(res[8])) {
        page._hwid = res[8];
      } else {
        page._hwid = Array.from(cryptoFast.randomBytes(16)).map((b) => (b < 16 ? '0' : '') + b.toString(16)).join('');
        oih.storage.set('hwid', page._hwid).catch(() => {});
      }
      if (Object.keys(patch).length) page.setData(patch);
    });
  },

  onField(event) {
    const name = event.currentTarget.dataset.field;
    const patch = {};
    patch[name] = event.detail.value;
    this.setData(patch);
  },

  onToggleRemember() {
    const next = !this.data.remember;
    this.setData({ remember: next });
    if (!next) oih.storage.device.remove('password').catch(() => {});
  },

  onToggleAdvanced() {
    this.setData({ advanced: !this.data.advanced });
  },

  onPick(event) {
    const name = event.currentTarget.dataset.name;
    const value = event.currentTarget.dataset.value;
    const valid = {
      security: SECURITY,
      resolution: RESOLUTIONS,
      quality: rdp.QUALITY_PRESETS,
      audio: { off: true, remote: true },
      touchMode: { direct: true, trackpad: true },
    }[name];
    if (!valid || !Object.prototype.hasOwnProperty.call(valid, value)) return;
    const patch = {};
    patch[name] = value;
    this.setData(patch);
    if (name === 'touchMode') this._touchMode = value;
    if (name === 'security') oih.storage.device.set('security', value).catch(() => {});
    else oih.storage.set(name, value).catch(() => {});
  },

  onConnect() {
    if (this.data.busy) return;
    const d = this.data;
    oih.storage.device.set('username', d.username).catch(() => {});
    oih.storage.device.set('domain', d.domain).catch(() => {});
    if (d.remember && d.password) oih.storage.device.set('password', d.password).catch(() => {});
    else if (!d.remember) oih.storage.device.remove('password').catch(() => {});
    this._reconnects = 0;
    this._security = d.security;
    this.setData({ busy: true, error: '', status: t('connecting') });
    this._open();
  },

  // ---------------- Connection ----------------

  _stageSize() {
    const stage = this._stage;
    if (stage && stage.width > 0 && stage.height > 0) return { width: stage.width, height: stage.height };
    let info = null;
    try {
      info = wx.getSystemInfoSync();
    } catch (error) {
      info = null;
    }
    const w = info && info.windowWidth ? info.windowWidth - 12 : 1280;
    const h = info && info.windowHeight ? info.windowHeight - 60 : 720;
    return { width: w, height: h };
  },

  /** Remote size for "fit": the stage in device pixels (up to 2x) within the upload budget. */
  _fitSize() {
    const stage = this._stageSize();
    const scale = Math.min(2, Math.max(1, this._ratio()));
    let w = Math.round(stage.width * scale);
    let h = Math.round(stage.height * scale);
    const limit = Math.min(1, GL_VIEW.maxSide / Math.max(w, h), Math.sqrt(GL_VIEW.maxPixels / (w * h)));
    w = Math.max(640, Math.round(w * limit)) & ~1;
    h = Math.max(480, Math.round(h * limit));
    return { width: w, height: h, scale: scale >= 2 ? 150 : (scale >= 1.5 ? 125 : 100) };
  },

  _requestedSize() {
    const fixed = RESOLUTIONS[this.data.resolution];
    if (fixed) return { width: fixed[0], height: fixed[1], scale: 100 };
    return this._fitSize();
  },

  _open() {
    const page = this;
    this._resetView();
    const size = this._requestedSize();
    const endpoint = oih.endpoint;
    const remoteHost = endpoint.remoteHost || endpoint.host || '';
    const session = rdp.createSession({
      username: this.data.username,
      password: this.data.password,
      domain: this.data.domain,
      security: this._security || 'auto',
      quality: this.data.quality,
      audio: this.data.audio,
      width: size.width,
      height: size.height,
      scale: size.scale,
      serverName: /^[a-z0-9.-]+$/i.test(remoteHost) && !/^\d+(\.\d+){3}$/.test(remoteHost) ? remoteHost : '',
      clientName: 'OpenIoTHub',
      hardwareId: this._hwid ? cryptoFast.concatBytes([new Uint8Array(this._hwid.match(/../g).map((x) => parseInt(x, 16)))]) : null,
      onStatus(name) {
        if (page._session !== session || page.data.phase === 'live') return;
        if (text.texts[name]) page.setData({ status: t(name) });
      },
      onCertificate(info) { return page._verifyCertificate(info); },
      onWake() { page._flush(); },
      onReady() { page._onReady(); },
      onResize(w, h) { page._onRemoteResize(w, h); },
      onFrame(x, y, w, h) {
        if (!page._hasFrame) {
          page._hasFrame = true;
          if (page.data.loadingFrame) page.setData({ loadingFrame: false });
        }
        page._mark(x, y, w, h);
      },
      onPointer(cursor) { page._onPointer(cursor); },
      onPointerPosition(x, y) {
        page._pointer = { x, y };
        page._syncCursor(false);
      },
      onClipboard(value) {
        wx.setClipboardData({
          data: value,
          success: () => oih.ui.toast(t('clipboardRecv')).catch(() => {}),
        });
      },
      onBell() { haptic(); },
      onError(error) {
        if (page._session !== session) return;
        page._onSessionError(error);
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
      if (page._session === session && !session.ready) page._fail(t('unreachable'));
    }, CONNECT_TIMEOUT_MS);
    socket.onConnect(() => {
      if (page._session !== session) return;
      session.start();
      page._flush();
    });
    socket.onMessage((result) => {
      if (page._session !== session) return;
      session.push(result.message);
      page._afterData();
    });
    socket.onError((result) => {
      if (page._session !== session) return;
      page._onSocketClosed(messageOf(result));
    });
    socket.onClose(() => {
      if (page._session !== session) return;
      page._onSocketClosed(t('disconnected'));
    });
  },

  _verifyCertificate(info) {
    const page = this;
    return oih.storage.device.get('certFingerprint').catch(() => null).then((known) => {
      if (known && known === info.fingerprint) return true;
      const lines = [
        known ? t('certChanged') : t('certNew'),
        t('certName') + ': ' + (info.subject || '?'),
        t('certFingerprint') + ': ' + info.fingerprint,
      ];
      return confirm(t('certTitle'), lines.join('\n'), t('certTrust'), t('certCancel')).then((ok) => {
        if (ok) oih.storage.device.set('certFingerprint', info.fingerprint).catch(() => {});
        else page._userCancelled = true;
        return ok;
      });
    });
  },

  _onSessionError(error) {
    const code = error && error.code;
    // Security fallbacks of mainstream clients: retry on a new connection.
    if (code === 'neg_2' && this._security === 'auto') {
      this._retryWith('rdp');
      return;
    }
    if ((code === 'neg_5' || code === 'neg_6' || code === 'neg_1') && (this._security === 'tls' || this._security === 'rdp')) {
      this._retryWith('auto');
      return;
    }
    if (code === 'nla_credentials') {
      this._fail(t('needCredentials'));
      return;
    }
    if (code === 'disconnected' && this._everLive && this._session && !FINAL_ERROR_INFO[this._session.errorInfo]
      && this._session.errorInfo === 0) {
      this._reconnect();
      return;
    }
    if (this._userCancelled) {
      this._userCancelled = false;
      this._fail('');
      return;
    }
    this._fail(messageOf(error));
  },

  _retryWith(security) {
    this._close(false);
    this._security = security;
    this._open();
  },

  _onSocketClosed(message) {
    const session = this._session;
    if (!session) return;
    if (this._everLive && session.errorInfo === 0 && !this._stopped) {
      this._reconnect();
      return;
    }
    const info = session.errorInfo && rdp.ERROR_INFO[session.errorInfo];
    this._fail(info || (session.ready || this.data.phase === 'live' ? t('disconnected') : message));
  },

  _reconnect() {
    if (this._reconnects >= RECONNECT_TRIES) {
      this._fail(t('disconnected'));
      return;
    }
    this._reconnects += 1;
    this._close(false);
    this.setData({ reconnecting: true });
    const page = this;
    this._reconnectTimer = setTimeout(() => {
      if (page._stopped) return;
      page._open();
    }, 1500 * this._reconnects);
  },

  _onReady() {
    const session = this._session;
    if (!session) return;
    clearTimeout(this._timer);
    this._reconnects = 0;
    this._everLive = true;
    if (this.data.phase === 'live') {
      // Reconnected: bind the canvas again for the new session.
      const page = this;
      this.setData({ reconnecting: false, loadingFrame: !this._hasFrame }, () => page._bindCanvas());
      this._startStats();
      return;
    }
    this._show();
    this._startStats();
  },

  _fail(message) {
    this._close(false);
    this._everLive = false;
    this.setData({
      phase: 'login',
      busy: false,
      loadingFrame: false,
      reconnecting: false,
      status: '',
      error: message,
    });
    oih.ui.setTitle(oih.endpoint ? (oih.endpoint.name || t('title')) : t('title')).catch(() => {});
  },

  _clearTimers() {
    clearTimeout(this._timer);
    clearTimeout(this._drawTimer);
    clearTimeout(this._zoomTimer);
    clearTimeout(this._longPressTimer);
    clearTimeout(this._cursorTimer);
    clearTimeout(this._reconnectTimer);
    clearTimeout(this._resizeTimer);
    clearInterval(this._statsTimer);
    this._timer = null;
    this._drawTimer = null;
    this._zoomTimer = null;
    this._longPressTimer = null;
    this._cursorTimer = null;
    this._statsTimer = null;
  },

  _close(goodbye) {
    this._clearTimers();
    const session = this._session;
    const socket = this._socket;
    this._session = null;
    this._socket = null;
    this._drawQueued = false;
    this._boxInFlight = false;
    this._imgQueue = [];
    if (session && socket) {
      try {
        if (goodbye) {
          session.disconnect();
          const bytes = session.takeOutput();
          if (bytes.length) socket.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        }
      } catch (error) {
        // already closed
      }
    }
    if (this._gl) {
      this._gl.dispose();
      this._gl = null;
    }
    if (socket) {
      try { socket.close(); } catch (error) { /* already closed */ }
    }
  },

  _afterData() {
    const session = this._session;
    if (!session) return;
    session.work(WORK_BUDGET_MS);
    this._flush();
    this._scheduleDraw();
    if (!session.pending() || this._workQueued) return;
    this._workQueued = true;
    const page = this;
    setTimeout(() => {
      page._workQueued = false;
      if (page._session !== session) return;
      page._afterData();
    }, 0);
  },

  _flush() {
    const session = this._session;
    const socket = this._socket;
    if (!session || !socket) return;
    const out = session.takeOutput();
    if (!out.length) return;
    socket.write(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
  },

  _startStats() {
    const page = this;
    let lastBytes = this._session ? this._session.rxBytes : 0;
    clearInterval(this._statsTimer);
    this._statsTimer = setInterval(() => {
      const session = page._session;
      if (!session || !page.data.showStats) return;
      const bytes = session.rxBytes;
      const rate = Math.max(0, bytes - lastBytes);
      lastBytes = bytes;
      const textValue = session.protocol + ' · ' + session.bpp + 'bit · ' + formatRate(rate);
      if (textValue !== page.data.statsText) page.setData({ statsText: textValue });
    }, 1000);
  },

  // ---------------- Rendering (same pipeline as the VNC mini program) ----------------

  _resetView() {
    this._canvasReady = false;
    this._hasFrame = false;
    this._box = null;
    this._queue = [];
    this._imgQueue = [];
    this._boxInFlight = false;
    this._drawQueued = false;
    this._bindTries = 0;
    this._drawTries = 0;
    this._ctx = null;
    if (this._gl) {
      this._gl.dispose();
      this._gl = null;
    }
    this._node = null;
    this._canImage = false;
    this._imgPool = [];
    this._mask = 0;
  },

  _viewOptions() {
    if (this._gl || (this.data.renderMode === 'webgl' && hasNativeCanvasBinary())) return GL_VIEW;
    if (this._canImage) return { maxSide: screen.HIGH_MAX_SIDE, maxPixels: screen.HIGH_MAX_PIXELS };
    return null;
  },

  _onRemoteResize(w, h) {
    this._view = screen.fitSize(w, h, this._viewOptions());
    this._touch = touch.createTouch({
      remoteWidth: w,
      remoteHeight: h,
      button: this._button || 'left',
      mode: this._touchMode || 'direct',
    });
    this._viewport = this._touch.viewport;
    this._pointer = { x: w >> 1, y: h >> 1 };
    this._box = null;
    this._imgQueue = [];
    this._glUvActive = true;
    if (this._gl && this._canvasReady) {
      this._gl.resize(this._view.width, this._view.height);
      this._layout();
    } else if (this._node && this._canvasReady) {
      this._node.width = this._view.width;
      this._node.height = this._view.height;
      this._layout();
    }
    this._mark(0, 0, w, h);
    this.setData({ resText: w + '×' + h, zoomText: '' });
  },

  _show() {
    const page = this;
    const view = this._view || { width: 1, height: 1 };
    const session = this._session;
    oih.ui.setTitle(oih.endpoint.name || t('title')).catch(() => {});
    this.setData({
      phase: 'live',
      busy: false,
      status: '',
      reconnecting: false,
      loadingFrame: !this._hasFrame,
      renderMode: hasNativeCanvasBinary() ? 'webgl' : '2d',
      fbWidth: view.width,
      fbHeight: view.height,
      drawer: '',
      inputFocus: false,
      typed: keys.INPUT_SENTINEL,
      resText: session ? session.width + '×' + session.height : '',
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
          page._view = screen.fitSize(session.width, session.height, null);
          page.setData({ fbWidth: page._view.width, fbHeight: page._view.height });
          page._canvasReady = true;
          page._paintAll();
          page._layout(() => page._drain());
        });
        return;
      }
      page._node = node;
      page._canImage = typeof node.createImage === 'function';
      page._imgPool = [];
      if (page._canImage) {
        for (let i = 0; i < IMG_POOL_SIZE; i++) page._imgPool.push({ img: node.createImage(), busy: false });
      }
      if (mode === 'webgl') {
        const gl = webgl.createRenderer(node);
        if (!gl) {
          page._fallback2d();
          return;
        }
        page._gl = gl;
        page._ctx = null;
        page._view = screen.fitSize(session.width, session.height, GL_VIEW);
        gl.resize(page._view.width, page._view.height);
      } else {
        const ctx = typeof node.getContext === 'function' ? node.getContext('2d') : null;
        if (!ctx) {
          page.setData({ renderMode: 'legacy' }, () => page._bindCanvas());
          return;
        }
        page._ctx = ctx;
        page._gl = null;
        page._view = screen.fitSize(session.width, session.height, page._viewOptions());
        node.width = page._view.width;
        node.height = page._view.height;
      }
      page._canvasReady = true;
      page._layout(() => {
        page._drain();
        page._syncCursor(true);
      });
      page._paintAll();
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
    return { left: rect.left, top: rect.top, image: { x: 0, y: 0, width: rect.width, height: rect.height } };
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
    const viewport = this._viewport;
    if (!viewport || viewport.zoom <= 1) return null;
    return viewport;
  },

  _mark(x, y, w, h) {
    const session = this._session;
    const view = this._view;
    if (!session || !view || !w || !h) return;
    const rect = screen.displayRect(
      { x, y, w, h, sw: session.width, sh: session.height },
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

  _scheduleDraw() {
    if (this._drawQueued || !this._box || this._hidden) return;
    this._drawQueued = true;
    const page = this;
    this._drawTimer = setTimeout(() => {
      page._drawQueued = false;
      page._drawTimer = null;
      if (page._canvasReady) page._flushDraw();
    }, DRAW_PACE_MS);
  },

  _paintAll() {
    const view = this._view;
    if (!view) return;
    this._box = { x: 0, y: 0, w: view.width, h: view.height };
    if (this._canvasReady) this._flushDraw();
  },

  _enqueueImageDraw(job) {
    this._imgQueue.push(job);
    this._pumpImageQueue();
  },

  _pumpImageQueue() {
    if (!this._canvasReady || !this._canImage || !this._ctx || !this._imgQueue.length) return;
    const page = this;
    const ctx = this._ctx;
    for (let i = 0; i < this._imgPool.length && this._imgQueue.length > 0; i++) {
      const slot = this._imgPool[i];
      if (slot.busy) continue;
      const job = this._imgQueue.shift();
      slot.busy = true;
      const img = slot.img;
      img.onload = () => {
        slot.busy = false;
        try {
          if (page._ctx === ctx) ctx.drawImage(img, job.dx, job.dy, job.dw, job.dh);
        } catch (error) {
          // resize or teardown raced the draw
        }
        page._boxInFlight = false;
        if (page._box && page._canvasReady) page._flushDraw();
        page._pumpImageQueue();
      };
      img.onerror = () => {
        slot.busy = false;
        page._boxInFlight = false;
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

    // Fast path: WebGL texture upload through the native binary canvas bridge.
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
      if (box.w * box.h <= SMALL_PUT_PIXELS && typeof ctx.createImageData === 'function') {
        try {
          this._put(ctx, session, view, box);
        } catch (error) {
          this._box = this._box || box;
        }
        return;
      }
      const sampled = screen.sampleForDraw(session.fb, session.width, session.height, view, box, this._viewportForDraw());
      if (sampled.solid) {
        ctx.fillStyle = sampled.color;
        ctx.fillRect(box.x, box.y, box.w, box.h);
        return;
      }
      this._boxInFlight = true;
      this._enqueueImageDraw({ url: sampled.url, dx: box.x, dy: box.y, dw: box.w, dh: box.h });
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
    const packed = screen.sample(session.fb, session.width, session.height, view, tile, this._viewportForDraw());
    const image = ctx.createImageData(tile.w, tile.h);
    image.data.set(packed);
    ctx.putImageData(image, tile.x, tile.y);
  },

  _putLegacy(session, view, parts, box) {
    const page = this;
    for (let i = 0; i < parts.length; i++) {
      const tile = parts[i];
      const packed = screen.sample(session.fb, session.width, session.height, view, tile, page._viewportForDraw());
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
      if (!session || !session.ready || !vp || !page._gl || !page._view) return;
      const pixels = screen.sampleRgba(session.fb, session.width, session.height, page._view, { x: 0, y: 0, w: page._view.width, h: page._view.height }, vp);
      page._gl.uploadFull(pixels, page._view.width, page._view.height);
      page._gl.setUv(0, 0, 1, 1);
      page._glUvActive = false;
    }, ZOOM_SETTLE_MS);
  },

  // ---------------- Remote cursor ----------------

  _onPointer(cursor) {
    if (cursor === null) {
      this._cursor = null;
      this._cursorHidden = true;
    } else if (cursor === 'default') {
      this._cursor = null;
      this._cursorHidden = false;
    } else {
      if (!cursor.url) cursor.url = png.dataUrl('image/png', png.encodeRgba(cursor.rgba, cursor.width, cursor.height));
      this._cursor = cursor;
      this._cursorHidden = false;
    }
    this._syncCursor(true);
  },

  _syncCursor(immediate) {
    const frame = this._frame();
    const session = this._session;
    if (!frame || !this._viewport || !session || !session.width) return;
    const pos = touch.remoteToStage(this._pointer, frame.image, this._viewport);
    if (!pos) return;
    const scale = (frame.image.width / this._viewport.w);
    const cursor = this._cursor;
    let next;
    if (cursor && !this._cursorHidden) {
      const k = Math.max(0.5, scale);
      next = {
        cursorOn: pos.visible,
        cursorImage: cursor.url,
        cursorStyle: 'left:' + Math.round(pos.x - cursor.hotX * k) + 'px;top:' + Math.round(pos.y - cursor.hotY * k)
          + 'px;width:' + Math.round(cursor.width * k) + 'px;height:' + Math.round(cursor.height * k) + 'px;',
      };
    } else {
      const dot = this._touchMode === 'trackpad';
      next = {
        cursorOn: dot && pos.visible,
        cursorImage: '',
        cursorStyle: 'left:' + Math.round(pos.x - 8) + 'px;top:' + Math.round(pos.y - 8) + 'px;',
      };
    }
    if (immediate) {
      clearTimeout(this._cursorTimer);
      this._cursorTimer = null;
      this._cursorPending = null;
      this._setCursor(next);
      return;
    }
    this._cursorPending = next;
    if (this._cursorTimer) return;
    const page = this;
    this._cursorTimer = setTimeout(() => {
      page._cursorTimer = null;
      const pending = page._cursorPending;
      page._cursorPending = null;
      if (pending) page._setCursor(pending);
    }, CURSOR_PACE_MS);
  },

  _setCursor(next) {
    const d = this.data;
    if (d.cursorOn === next.cursorOn && d.cursorImage === next.cursorImage && d.cursorStyle === next.cursorStyle) return;
    this.setData(next);
  },

  // ---------------- Touch → RDP mouse ----------------

  _apply(actions) {
    const session = this._session;
    if (!session || !actions || !actions.length) return;
    let viewportChanged = false;
    let pointerMoved = false;
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      if (action.type === 'pointer') {
        this._pointer = { x: action.x, y: action.y };
        pointerMoved = true;
        if (this._viewOnly) continue;
        const changed = (this._mask ^ action.mask) & 7;
        if (!changed) session.mouseMove(action.x, action.y);
        else {
          if (changed & 1) session.mouseButton(action.x, action.y, 'left', (action.mask & 1) !== 0);
          if (changed & 2) session.mouseButton(action.x, action.y, 'middle', (action.mask & 2) !== 0);
          if (changed & 4) session.mouseButton(action.x, action.y, 'right', (action.mask & 4) !== 0);
        }
        this._mask = action.mask & 7;
      } else if (action.type === 'wheel') {
        if (this._viewOnly) continue;
        if (action.mask === touch.WHEEL.up) session.wheel(action.x, action.y, WHEEL_DELTA, false);
        else if (action.mask === touch.WHEEL.down) session.wheel(action.x, action.y, -WHEEL_DELTA, false);
        else if (action.mask === touch.WHEEL.left) session.wheel(action.x, action.y, -WHEEL_DELTA, true);
        else if (action.mask === touch.WHEEL.right) session.wheel(action.x, action.y, WHEEL_DELTA, true);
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
      if (zoomText !== this.data.zoomText) this.setData({ zoomText });
      if (this._gl && vp && this._view) {
        if (this._glUvActive !== true) {
          const full = screen.sampleRgba(session.fb, session.width, session.height, this._view, { x: 0, y: 0, w: this._view.width, h: this._view.height }, null);
          this._gl.uploadFull(full, this._view.width, this._view.height);
          this._glUvActive = true;
        }
        // GPU pan/zoom without uploading pixels; sharp re-sample after the gesture settles.
        this._gl.setUv(vp.x / session.width, vp.y / session.height, vp.w / session.width, vp.h / session.height);
        this._scheduleZoomRefresh();
      } else if (this._view) {
        this._box = { x: 0, y: 0, w: this._view.width, h: this._view.height };
        this._scheduleDraw();
      }
      this._syncCursor(false);
    } else if (pointerMoved) {
      this._syncCursor(false);
    }
  },

  _copyTouches(list) {
    const out = [];
    const src = list || [];
    for (let i = 0; i < src.length; i++) {
      out.push({ identifier: src[i].identifier, clientX: src[i].clientX, clientY: src[i].clientY });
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
    if (kind === 'down') {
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
    }
    this._queue.push({ kind, touches, changed, now: Date.now(), ratio: this._ratio() });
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
      let actions;
      if (item.kind === 'down') actions = pointer.down(item.touches, frame, item.now, item.ratio);
      else if (item.kind === 'move') {
        actions = pointer.move(item.touches, frame);
        if (actions.length > 0) this._cancelLongPress();
      } else actions = pointer.up(item.touches, item.changed, frame, item.now);
      this._apply(actions);
    }
  },

  onDown(event) { this._enqueue('down', event); },
  onMove(event) { this._enqueue('move', event); },
  onUp(event) { this._enqueue('up', event); },

  // ---------------- Toolbar ----------------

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
      if (this._touchMode === 'trackpad' && name !== 'move') this._apply(this._touch.click(name));
    }
    this.setData({ mouse: name });
  },

  onToggleDrawer(event) {
    const name = event.currentTarget.dataset.drawer;
    const next = this.data.drawer === name ? '' : name;
    const patch = { drawer: next, inputFocus: next === 'input' };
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
    if (tab) this.setData({ keysTab: tab });
  },

  _press(key, down) {
    if (!this._session || !key) return;
    this._session.scancode(key.code, key.extended, down);
  },

  _events(list) {
    if (!this._session || this._viewOnly) return;
    for (let i = 0; i < list.length; i++) this._session.scancode(list[i].code, list[i].extended, list[i].down);
    this._flush();
  },

  onMod(event) {
    if (this._viewOnly || !this._session) return;
    const name = event.currentTarget.dataset.key;
    if (!keys.KEY[name]) return;
    const down = !this._mods[name];
    this._mods[name] = down;
    this._press(keys.KEY[name], down);
    this._flush();
    const patch = {};
    patch[name + 'On'] = down;
    this.setData(patch);
  },

  onTapKey(event) {
    if (this._viewOnly) return;
    const key = keys.KEY[event.currentTarget.dataset.key];
    if (!key) return;
    this._events([{ code: key.code, extended: key.extended, down: true }, { code: key.code, extended: key.extended, down: false }]);
  },

  onShortcut(event) {
    this._events(keys.shortcut(event.currentTarget.dataset.shortcut, this._mods));
  },

  /** Text from the phone keyboard: Unicode events, or scancodes while a modifier is latched. */
  _typeText(value) {
    const session = this._session;
    if (!session || this._viewOnly) return;
    const latched = this._mods.ctrl || this._mods.alt || this._mods.win;
    const points = keys.codePoints(value);
    for (let i = 0; i < points.length; i++) {
      const cp = points[i];
      if (cp === 0x0a || cp === 0x0d) {
        this._press(keys.KEY.enter, true);
        this._press(keys.KEY.enter, false);
        continue;
      }
      if (cp === 0x09) {
        this._press(keys.KEY.tab, true);
        this._press(keys.KEY.tab, false);
        continue;
      }
      const ch = String.fromCodePoint(cp);
      const sc = keys.charScancode(ch);
      if ((latched || !session.unicodeSupported) && sc) {
        const shift = sc.shift && !this._mods.shift;
        if (shift) this._press(keys.KEY.shift, true);
        this._press(sc, true);
        this._press(sc, false);
        if (shift) this._press(keys.KEY.shift, false);
      } else {
        session.unicode(cp);
      }
    }
    this._flush();
  },

  onType(event) {
    if (this._viewOnly) return;
    const value = event.detail.value || '';
    const diff = keys.diffInput(this._typed, value);
    for (let i = 0; i < diff.backspaces; i++) {
      this._press(keys.KEY.backspace, true);
      this._press(keys.KEY.backspace, false);
    }
    if (diff.added) this._typeText(diff.added);
    else this._flush();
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
    this._press(keys.KEY.enter, true);
    this._press(keys.KEY.enter, false);
    this._flush();
    this._typed = keys.INPUT_SENTINEL;
    this.setData({ typed: keys.INPUT_SENTINEL });
  },

  onBackspace() {
    if (this._viewOnly) return;
    this._press(keys.KEY.backspace, true);
    this._press(keys.KEY.backspace, false);
    this._flush();
  },

  onInputBlur() {
    this.setData({ inputFocus: false });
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
        if (value) page._typeText(value);
      },
    });
  },

  onResetZoom() {
    if (this._touch) this._apply(this._touch.resetZoom());
  },

  onZoomStep(event) {
    if (!this._touch) return;
    const delta = Number(event.currentTarget.dataset.delta) || 0;
    const current = this._viewport ? this._viewport.zoom : 1;
    this._apply(this._touch.zoomTo(Math.max(touch.MIN_ZOOM, Math.min(touch.MAX_ZOOM, current + delta))));
  },

  onRefresh() {
    if (!this._session) return;
    this._session.refresh();
    this._flush();
  },

  _fitRemote(explicit) {
    const session = this._session;
    if (!session || !session.ready) return;
    const size = this._fitSize();
    if (Math.abs(size.width - session.width) < 8 && Math.abs(size.height - session.height) < 8) return;
    const sent = session.resize(size.width, size.height, size.scale);
    this._flush();
    if (!sent && explicit) oih.ui.toast(t('resizeUnsupported'), { error: true }).catch(() => {});
  },

  onFitDesktop() {
    this._layout(() => this._fitRemote(true));
  },

  onToggleViewOnly() {
    this._viewOnly = !this._viewOnly;
    this.setData({ viewOnly: this._viewOnly });
  },

  onToggleStats() {
    this.setData({ showStats: !this.data.showStats, statsText: '' });
  },

  onDisconnect() {
    this._close(true);
    this._everLive = false;
    this._touch = null;
    this._mods = { ctrl: false, alt: false, shift: false, win: false };
    this._typed = keys.INPUT_SENTINEL;
    oih.ui.setTitle(oih.endpoint.name || t('title')).catch(() => {});
    this.setData({
      phase: 'login',
      busy: false,
      status: '',
      loadingFrame: false,
      reconnecting: false,
      error: '',
      resText: '',
      statsText: '',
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
