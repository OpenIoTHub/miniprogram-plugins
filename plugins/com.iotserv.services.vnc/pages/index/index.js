const oih = require('../../utils/oih.js');
const rfb = require('../../utils/rfb.js');
const text = require('../../utils/text.js');

const KEY = { ctrl: 0xffe3, alt: 0xffe9, shift: 0xffe1 };

function t(key) {
  return oih.localize(text.texts[key]);
}

function messageOf(error) {
  const message = error && error.message ? String(error.message) : '';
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
    this._off = null;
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
    const session = rfb.createSession({
      password: this.data.password,
      onResize(w, h) {
        page.setData({ fbWidth: w, fbHeight: h });
        page._prepare(w, h);
      },
      onFrame(x, y, w, h) {
        page._paint(x, y, w, h);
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
      if (session.ready && page.data.phase !== 'live') {
        clearTimeout(page._timer);
        page.setData({ phase: 'live', busy: false });
      }
    });
    socket.onError((result) => page._fail(messageOf(result)));
    socket.onClose(() => {
      if (!session.ready && page.data.phase !== 'login') page._fail(t('failed'));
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

  _prepare(w, h) {
    const page = this;
    const query = wx.createSelectorQuery();
    query.select('#screen').fields({ node: true, size: true }).exec((res) => {
      const node = res && res[0] && res[0].node;
      if (!node || typeof node.getContext !== 'function') {
        page.setData({ legacy: true });
        page._paint(0, 0, w, h);
        return;
      }
      const ctx = node.getContext('2d');
      const width = res[0].width || 300;
      const height = res[0].height || 200;
      node.width = width;
      node.height = height;
      page._ctx = ctx;
      page._view = { width: width, height: height };
      try {
        page._off = wx.createOffscreenCanvas({ type: '2d', width: w, height: h });
        page._offCtx = page._off.getContext('2d');
      } catch (error) {
        page._off = null;
      }
      page._paint(0, 0, w, h);
    });
  },

  _paint(x, y, w, h) {
    const session = this._session;
    if (!session || !session.fb || !w || !h) return;
    const packed = new Uint8ClampedArray(w * h * 4);
    let at = 0;
    for (let row = 0; row < h; row++) {
      const src = ((y + row) * session.width + x) * 4;
      packed.set(session.fb.subarray(src, src + w * 4), at);
      at += w * 4;
    }
    if (this._offCtx && this._ctx) {
      const image = this._offCtx.createImageData(w, h);
      image.data.set(packed);
      this._offCtx.putImageData(image, x, y);
      this._ctx.drawImage(this._off, 0, 0, this._view.width, this._view.height);
      return;
    }
    wx.canvasPutImageData({
      canvasId: 'legacy',
      x: x,
      y: y,
      width: w,
      height: h,
      data: packed,
      fail: () => {
        if (!this._drawFailed) {
          this._drawFailed = true;
          this.setData({ error: t('drawing') });
        }
      },
    });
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
