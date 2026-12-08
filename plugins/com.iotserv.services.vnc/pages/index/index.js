const oih = require('../../utils/oih.js');
const rfb = require('../../utils/rfb.js');
const screen = require('../../utils/screen.js');
const touch = require('../../utils/touch.js');
const keys = require('../../utils/keys.js');
const text = require('../../utils/text.js');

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
    boxStyle: '',
    cursorOn: false,
    cursorX: 0,
    cursorY: 0,
    mouse: 'left',
    extraOn: false,
    ctrlOn: false,
    altOn: false,
    shiftOn: false,
    winOn: false,
    passwordLabel: '',
    connectLabel: '',
    ctrlLabel: '',
    altLabel: '',
    shiftLabel: '',
    winLabel: '',
    moveLabel: '',
    leftLabel: '',
    middleLabel: '',
    rightLabel: '',
    tabLabel: '',
    escLabel: '',
    cadLabel: '',
    extraLabel: '',
    pasteLabel: '',
    disconnectLabel: '',
    typeLabel: '',
  },

  onLoad(query) {
    this._socket = null;
    this._session = null;
    this._ctx = null;
    this._mods = { ctrl: false, alt: false, shift: false, win: false };
    this._button = 'left';
    this._typed = '';
    this._queue = [];
    this._drawQueued = false;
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
          winLabel: t('win'),
          moveLabel: t('move'),
          leftLabel: t('left'),
          middleLabel: t('middle'),
          rightLabel: t('right'),
          tabLabel: t('tab'),
          escLabel: t('esc'),
          cadLabel: t('cad'),
          extraLabel: t('extra'),
          pasteLabel: t('paste'),
          disconnectLabel: t('disconnect'),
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
    this._queue = [];
    this._drawQueued = false;
    this._drawTries = 0;
    this._bindTries = 0;
    this._ctx = null;
    const session = rfb.createSession({
      password: this.data.password,
      cooperative: true,
      onResize(w, h) {
        page._view = screen.fitSize(w, h);
        page._touch = touch.createTouch({
          remoteWidth: w,
          remoteHeight: h,
          button: page._button || 'left',
        });
        page._viewport = page._touch.viewport;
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
      page._afterData();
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

  _afterData() {
    const session = this._session;
    if (!session) return;
    this._flush();
    this._scheduleDraw();
    if (session.ready && !this._shown) {
      clearTimeout(this._timer);
      this._shown = true;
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
    if (this._drawQueued) return;
    this._drawQueued = true;
    const page = this;
    setTimeout(() => {
      page._drawQueued = false;
      if (page._canvasReady) page._flushDraw();
    }, 16);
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
            page._layout(() => page._drain());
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
      page._layout(() => page._drain());
      setTimeout(() => {
        if (page._canvasReady) page._paintAll();
      }, 80);
    });
  },

  _layout(done) {
    const page = this;
    const query = wx.createSelectorQuery();
    query.select('#stage').boundingClientRect();
    query.select(this.data.legacy ? '#legacy' : '#screen').boundingClientRect();
    query.exec((res) => {
      const stage = res && res[0];
      const canvas = res && res[1];
      if (stage && stage.width) page._stage = stage;
      if (canvas && canvas.width) page._rect = canvas;
      const session = page._session;
      if (!page.data.legacy && stage && stage.width > 0 && stage.height > 0 && session && session.width) {
        const box = touch.letterbox(stage.width, stage.height, session.width, session.height);
        page._image = box;
        const style = 'left:' + box.x + 'px;top:' + box.y + 'px;width:' + box.width + 'px;height:' + box.height + 'px;';
        if (style !== page.data.boxStyle) page.setData({ boxStyle: style });
      }
      if (done) done();
    });
  },

  _frame() {
    if (!this.data.legacy && this._stage && this._image) {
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

  _apply(actions) {
    const session = this._session;
    if (!session || !actions || !actions.length) return;
    let paint = false;
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      if (action.type === 'pointer') {
        session.pointer(action.x, action.y, action.mask);
      } else if (action.type === 'wheel') {
        session.pointer(action.x, action.y, action.mask);
        session.pointer(action.x, action.y, 0);
      } else if (action.type === 'viewport') {
        this._viewport = action.viewport;
        paint = true;
      }
    }
    this._flush();
    if (paint) this._paintAll();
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

  _placeCursor(list) {
    const point = list && list[0];
    if (!point || !this._stage) return;
    this.setData({
      cursorOn: true,
      cursorX: point.clientX - this._stage.left,
      cursorY: point.clientY - this._stage.top,
    });
  },

  _enqueue(kind, event) {
    const point = (event.touches && event.touches[0]) || (event.changedTouches && event.changedTouches[0]) || {};
    const mark = kind + ':' + (event.timeStamp || 0) + ':' + point.identifier + ':' + point.clientX + ':' + point.clientY;
    if (this._lastTouch === mark) return;
    this._lastTouch = mark;
    this._queue.push({
      kind: kind,
      touches: this._copyTouches(event.touches),
      changed: this._copyTouches(event.changedTouches),
      now: Date.now(),
      ratio: this._ratio(),
    });
    this._placeCursor(event.touches && event.touches.length ? event.touches : event.changedTouches);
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
      if (item.kind === 'down') actions = pointer.down(item.touches, frame, item.now, item.ratio);
      else if (item.kind === 'move') actions = pointer.move(item.touches, frame);
      else actions = pointer.up(item.touches, item.changed, frame);
      this._apply(actions);
      this._placeCursor(item.touches.length ? item.touches : item.changed);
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

  onMouse(event) {
    const name = event.currentTarget.dataset.mouse;
    if (touch.BUTTON[name] === undefined) return;
    this._button = name;
    if (this._touch) this._touch.setButton(name);
    this.setData({ mouse: name });
  },

  onExtra() {
    this.setData({ extraOn: !this.data.extraOn });
  },

  onMod(event) {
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
    const name = event.currentTarget.dataset.key;
    if (keys.KEY[name] === undefined) return;
    this._tap(keys.KEY[name]);
  },

  onCad() {
    if (!this._session) return;
    const events = keys.ctrlAltDel(this._mods);
    for (let i = 0; i < events.length; i++) this._session.key(events[i][0], events[i][1]);
    this._flush();
  },

  onType(event) {
    const value = event.detail.value || '';
    const previous = this._typed;
    this._typed = value;
    this.setData({ typed: value });
    if (value.length < previous.length) {
      const removed = previous.length - value.length;
      for (let i = 0; i < removed; i++) this._tap(keys.KEY.backspace);
      return;
    }
    const symbols = keys.keysymsOf(value.slice(previous.length));
    for (let i = 0; i < symbols.length; i++) this._tap(symbols[i]);
  },

  onEnter() {
    this._tap(keys.KEY.enter);
    this._typed = '';
    this.setData({ typed: '' });
  },

  _tap(keysym) {
    if (!this._session) return;
    this._session.key(keysym, true);
    this._session.key(keysym, false);
    this._flush();
  },

  onPaste() {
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

  onDisconnect() {
    this._close();
    this._canvasReady = false;
    this._shown = false;
    this._touch = null;
    this._mods = { ctrl: false, alt: false, shift: false, win: false };
    this._typed = '';
    this.setData({
      phase: 'login',
      busy: false,
      error: '',
      typed: '',
      cursorOn: false,
      extraOn: false,
      ctrlOn: false,
      altOn: false,
      shiftOn: false,
      winOn: false,
    });
  },
});
