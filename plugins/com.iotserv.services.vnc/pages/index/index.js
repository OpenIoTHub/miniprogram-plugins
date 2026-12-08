const oih = require('../../utils/oih.js');
const rfb = require('../../utils/rfb.js');
const screen = require('../../utils/screen.js');
const text = require('../../utils/text.js');

const KEY = { ctrl: 0xffe3, alt: 0xffe9, shift: 0xffe1 };

function t(key) {
  return oih.localize(text.texts[key]);
}

function messageOf(error) {
  const message = error
    ? String(error.message || error.errMsg || '')
    : '';
  if (!message || message === 'unreachable') return t('unreachable');
  return message;
}

Page({
  data: {
    style: '',
    phase: 'login',
    error: '',
    password: '',
    busy: false,
    legacy: false,
    fbWidth: 1,
    fbHeight: 1,
    typed: '',
    ctrlOn: false,
    altOn: false,
    shiftOn: false,
    rightOn: false,
    passwordLabel: '',
    connectLabel: '',
    ctrlLabel: '',
    altLabel: '',
    shiftLabel: '',
    rightLabel: '',
    pasteLabel: '',
    typeLabel: '',
  },

  onLoad(query) {
    this._socket = null;
    this._session = null;
    this._ctx = null;
    this._mods = { ctrl: false, alt: false, shift: false };
    this._typed = '';
    oih
      .ready(query)
      .then(() => {
        oih.ui.setTitle(t('title')).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          passwordLabel: t('password'),
          connectLabel: t('connect'),
          ctrlLabel: t('ctrl'),
          altLabel: t('alt'),
          shiftLabel: t('shift'),
          rightLabel: t('right'),
          pasteLabel: t('paste'),
          typeLabel: t('type'),
        });
      })
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  onUnload() {
    this._close();
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onConnect() {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    this._open();
  },

  _open() {
    const page = this;
    this._shown = false;
    this._canvasReady = false;
    this._box = null;
    this._drawTries = 0;
    this._bindTries = 0;
    this._ctx = null;
    const session = rfb.createSession({
      password: this.data.password,
      onResize(w, h) {
        page._view = screen.fitSize(w, h);
        page._mark(0, 0, w, h);
      },
      onFrame(x, y, w, h) {
        page._mark(x, y, w, h);
      },
      onClipboard(value) {
        wx.setClipboardData({ data: value });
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
    }, 10000);
    socket.onConnect(() => {});
    socket.onMessage((result) => {
      session.push(result.message);
      page._flush();
      if (session.ready && !page._shown) {
        clearTimeout(page._timer);
        page._shown = true;
        page._show();
      } else if (page._canvasReady) {
        page._flushDraw();
      }
    });
    socket.onError((result) => page._fail(messageOf(result)));
    socket.onClose(() => {
      if (!session.ready && page.data.busy) page._fail(t('unreachable'));
    });
  },

  _fail(message) {
    clearTimeout(this._timer);
    this._close();
    this.setData({ phase: 'login', busy: false, error: message });
  },

  _close() {
    clearTimeout(this._timer);
    const socket = this._socket;
    this._socket = null;
    if (socket) {
      try { socket.close(); } catch (error) { /* already closed */ }
    }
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
    this.setData({
      phase: 'live',
      busy: false,
      legacy: false,
      fbWidth: view.width,
      fbHeight: view.height,
    }, () => page._bindCanvas());
  },

  _bindCanvas() {
    const page = this;
    const query = wx.createSelectorQuery();
    query.select('#screen').fields({ node: true, size: true }).exec((res) => {
      const hit = res && res[0];
      const node = hit && hit.node;
      const ctx = node && typeof node.getContext === 'function' ? node.getContext('2d') : null;
      const laidOut = hit && hit.width > 0 && hit.height > 0;
      if (!ctx || !laidOut) {
        if (page._bindTries < 20) {
          page._bindTries += 1;
          setTimeout(() => page._bindCanvas(), 32);
          return;
        }
        if (!ctx) {
          page.setData({ legacy: true }, () => {
            page._canvasReady = true;
            page._paintAll();
            page._refresh();
          });
          return;
        }
      }
      const view = page._view;
      node.width = view.width;
      node.height = view.height;
      page._ctx = ctx;
      page._canvasReady = true;
      // The resize and the pixels share one canvas queue, so the clear from
      // changing the bitmap size happens before the picture is stored.
      // Copying an offscreen canvas instead races that queue: the visible
      // canvas copies it while it is still empty, and a still desktop never
      // sends another frame to try again.
      page._paintAll();
      setTimeout(() => {
        if (page._canvasReady) page._paintAll();
      }, 80);
      page._refresh();
    });
  },

  _mark(x, y, w, h) {
    const session = this._session;
    const view = this._view;
    if (!session || !view || !w || !h) return;
    const rect = screen.displayRect(
      { x: x, y: y, w: w, h: h, sw: session.width, sh: session.height },
      view,
    );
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

  _refresh() {
    const session = this._session;
    if (!session || typeof session.refresh !== 'function') return;
    session.refresh();
    this._flush();
  },

  _flushDraw() {
    const session = this._session;
    const view = this._view;
    const box = this._box;
    if (!this._canvasReady || !session || !session.fb || !view || !box) return;
    this._box = null;
    const parts = screen.tiles(box);
    const ctx = this._ctx;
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
    const packed = screen.sample(session.fb, session.width, session.height, view, tile);
    const image = ctx.createImageData(tile.w, tile.h);
    image.data.set(packed);
    ctx.putImageData(image, tile.x, tile.y);
  },

  _putLegacy(session, view, parts, box) {
    const page = this;
    for (let i = 0; i < parts.length; i++) {
      const tile = parts[i];
      const packed = screen.sample(session.fb, session.width, session.height, view, tile);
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

  _point(touch) {
    const session = this._session;
    if (!session) return { x: 0, y: 0 };
    const query = this._rect;
    const width = query && query.width ? query.width : session.width;
    const height = query && query.height ? query.height : session.height;
    const left = query ? query.left : 0;
    const top = query ? query.top : 0;
    const x = Math.floor(((touch.clientX - left) / width) * session.width);
    const y = Math.floor(((touch.clientY - top) / height) * session.height);
    return {
      x: Math.max(0, Math.min(session.width - 1, x)),
      y: Math.max(0, Math.min(session.height - 1, y)),
    };
  },

  _measure(done) {
    const query = wx.createSelectorQuery();
    query.select(this.data.legacy ? '#legacy' : '#screen').boundingClientRect((rect) => {
      this._rect = rect;
      if (done) done();
    }).exec();
  },

  _pointer(touch, mask) {
    const point = this._point(touch);
    this._session.pointer(point.x, point.y, mask);
    this._flush();
  },

  onDown(event) {
    const touch = event.touches[0];
    this._measure(() => this._pointer(touch, this.data.rightOn ? 4 : 1));
  },

  onMove(event) {
    if (!event.touches.length) return;
    this._pointer(event.touches[0], this.data.rightOn ? 4 : 1);
  },

  onUp(event) {
    const touch = (event.changedTouches && event.changedTouches[0]) || { clientX: 0, clientY: 0 };
    this._pointer(touch, 0);
  },

  onRight() {
    this.setData({ rightOn: !this.data.rightOn });
  },

  onMod(event) {
    const name = event.currentTarget.dataset.key;
    const down = !this._mods[name];
    this._mods[name] = down;
    this._session.key(KEY[name], down);
    this._flush();
    const patch = {};
    patch[name + 'On'] = down;
    this.setData(patch);
  },

  onType(event) {
    const value = event.detail.value || '';
    const previous = this._typed;
    this._typed = value;
    this.setData({ typed: value });
    if (value.length < previous.length) {
      this._tap(0xff08);
      return;
    }
    const added = value.slice(previous.length);
    for (let i = 0; i < added.length; i++) this._tap(added.charCodeAt(i));
  },

  onEnter() {
    this._tap(0xff0d);
    this._typed = '';
    this.setData({ typed: '' });
  },

  _tap(keysym) {
    this._session.key(keysym, true);
    this._session.key(keysym, false);
    this._flush();
  },

  onPaste() {
    wx.getClipboardData({
      success: (result) => {
        const value = result.data || '';
        if (!value || !this._session) return;
        this._session.clipboard(value);
        for (let i = 0; i < value.length; i++) this._session.key(value.charCodeAt(i), true), this._session.key(value.charCodeAt(i), false);
        this._flush();
      },
    });
  },
});
