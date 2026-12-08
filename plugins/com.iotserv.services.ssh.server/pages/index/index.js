const oih = require('../../utils/oih.js');
const ssh = require('../../utils/client.js');
const term = require('../../utils/term.js');
const keys = require('../../utils/keys.js');
const select = require('../../utils/select.js');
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

function repeatBackspace(count) {
  let out = '';
  for (let i = 0; i < count; i++) out += '\u007f';
  return out;
}

function touchPoint(event) {
  const touches = event && (event.touches || event.changedTouches);
  const point = (touches && touches[0]) || (event && event.detail) || {};
  return {
    x: point.clientX || point.pageX || point.x || 0,
    y: point.clientY || point.pageY || point.y || 0,
  };
}

function showRuns(runs) {
  const out = [];
  for (let i = 0; i < runs.length; i++) out.push({ text: runs[i].text, style: runs[i].style });
  return out;
}

function hasRange(range) {
  return !!range && (range.start.row !== range.end.row || range.start.col !== range.end.col);
}

Page({
  data: {
    pageStyle: '',
    phase: 'login',
    error: '',
    username: '',
    password: '',
    busy: false,
    fingerprint: '',
    lines: [],
    cursorLeft: 0,
    alt: false,
    scrollable: true,
    scrollInto: '',
    hasSelection: false,
    typed: '',
    inputFocus: false,
    ctrlOn: false,
    altOn: false,
    shiftOn: false,
    usernameLabel: '',
    passwordLabel: '',
    connectLabel: '',
    trustTitle: '',
    trustLabel: '',
    closedLabel: '',
    backLabel: '',
    ctrlLabel: '',
    altLabel: '',
    shiftLabel: '',
    escLabel: '',
    tabLabel: '',
    bsLabel: '',
    copyLabel: '',
    pasteLabel: '',
  },

  onLoad(query) {
    const page = this;
    this._socket = null;
    this._client = null;
    this._term = null;
    this._mods = { ctrl: false, alt: false, shift: false };
    this._typed = '';
    this._trust = null;
    this._focused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._lastKeyboard = 0;
    this._theme = '';
    this._sel = null;
    this._word = null;
    this._press = null;
    this._selecting = false;
    this._ignoreTap = false;
    this._cols = 40;
    this._rows = 16;
    this._phase = 'login';
    this._onKeyboard = function (res) {
      page._applyKeyboard(res && res.height);
    };
    try {
      if (typeof wx !== 'undefined' && wx.onKeyboardHeightChange) {
        wx.onKeyboardHeightChange(this._onKeyboard);
      }
    } catch (error) { /* focus still reserves room */ }
    oih
      .ready(query)
      .then(function () {
        const txt = oih.endpoint.txt || {};
        oih.ui.setTitle(t('title')).catch(function () {});
        page._theme = oih.themeStyle();
        page.setData({
          pageStyle: page._theme,
          username: txt.username || '',
          usernameLabel: t('username'),
          passwordLabel: t('password'),
          connectLabel: t('connect'),
          trustTitle: t('trustTitle'),
          trustLabel: t('trust'),
          closedLabel: t('closed'),
          backLabel: t('back'),
          ctrlLabel: t('ctrl'),
          altLabel: t('alt'),
          shiftLabel: t('shift'),
          escLabel: t('esc'),
          tabLabel: t('tab'),
          bsLabel: t('bs'),
          copyLabel: t('copy'),
          pasteLabel: t('paste'),
        });
      })
      .catch(function (error) { page.setData({ error: messageOf(error) }); });
  },

  onUnload() {
    try {
      if (typeof wx !== 'undefined' && wx.offKeyboardHeightChange) {
        wx.offKeyboardHeightChange(this._onKeyboard);
      }
    } catch (error) { /* page is leaving */ }
    clearTimeout(this._followTimer);
    clearTimeout(this._keyHoldTimer);
    this._close();
  },

  onUsername(event) {
    this.setData({ username: event.detail.value });
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onConnect() {
    const username = this.data.username.trim();
    if (!username || !this.data.password) {
      this.setData({ error: t('failed') });
      return;
    }
    this.setData({ busy: true, error: '' });
    this._open(username, this.data.password);
  },

  _size(inset) {
    const metrics = this._metrics();
    return {
      cols: Math.max(20, Math.floor((metrics.width - term.PAD_X) / term.CELL_W)),
      rows: Math.max(8, Math.floor((metrics.height - inset - 132) / term.CELL_H)),
    };
  },

  _open(username, password) {
    const page = this;
    const size = this._size(0);
    this._cols = size.cols;
    this._rows = size.rows;
    this._term = term.createTerm(size.cols, size.rows, {
      onTitle: function (title) {
        oih.ui.setTitle(title).catch(function () {});
      },
    });
    const client = ssh.createClient({
      username: username,
      password: password,
      cols: size.cols,
      rows: size.rows,
      write: function (bytes) {
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        if (page._socket) page._socket.write(copy);
      },
      onHostKey: function (fingerprint) {
        return oih.storage.device.get('hostkey').then(function (saved) {
          if (saved === fingerprint) return true;
          if (saved) return Promise.reject(new Error('host key changed'));
          page._phase = 'trust';
          page.setData({ phase: 'trust', fingerprint: fingerprint, busy: false });
          return new Promise(function (resolve) { page._trust = resolve; });
        });
      },
      onData: function (value) {
        if (page._term) page._term.write(value);
        page._paint();
      },
      onReady: function () {
        clearTimeout(page._timer);
        page._phase = 'live';
        page.setData({ phase: 'live', busy: false });
        page._syncSize();
        page._paint();
      },
      onClose: function () {
        if (page.data.phase === 'live') page._showClosed();
      },
      onError: function (error) {
        page._fail(messageOf(error));
      },
    });
    this._client = client;
    let socket;
    try {
      socket = oih.device.tcp();
    } catch (error) {
      this._fail(messageOf(error));
      return;
    }
    this._socket = socket;
    this._timer = setTimeout(function () {
      if (page.data.phase === 'login' || page.data.phase === 'trust') page._fail(t('unreachable'));
    }, 10000);
    socket.onConnect(function () { client.start(); });
    socket.onMessage(function (result) { client.receive(result.message); });
    socket.onError(function (result) { page._fail(messageOf(result)); });
    socket.onClose(function () {
      if (page.data.phase === 'live') page._showClosed();
      else if (page.data.busy) page._fail(t('unreachable'));
    });
  },

  onTrust() {
    const fingerprint = this.data.fingerprint;
    const resolve = this._trust;
    this._trust = null;
    oih.storage.device.set('hostkey', fingerprint).catch(function () {});
    if (resolve) resolve(true);
    this.setData({ busy: true });
  },

  _fail(message) {
    clearTimeout(this._timer);
    this._close();
    this._focused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._phase = 'login';
    this._sel = null;
    this.setData({
      phase: 'login',
      busy: false,
      error: message,
      inputFocus: false,
      hasSelection: false,
      pageStyle: this._pageStyle(0),
    });
  },

  _showClosed() {
    this._focused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._phase = 'closed';
    this._sel = null;
    this.setData({
      phase: 'closed',
      inputFocus: false,
      hasSelection: false,
      pageStyle: this._pageStyle(0),
    });
  },

  _close() {
    clearTimeout(this._timer);
    const client = this._client;
    this._client = null;
    if (client) {
      try { client.close(); } catch (error) { /* already closed */ }
    }
    const socket = this._socket;
    this._socket = null;
    if (socket) {
      try { socket.close(); } catch (error) { /* already closed */ }
    }
  },

  onAgain() {
    this._typed = '';
    this._focused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._phase = 'login';
    this._sel = null;
    this._term = null;
    this.setData({
      phase: 'login',
      error: '',
      password: '',
      lines: [],
      typed: '',
      inputFocus: false,
      hasSelection: false,
      pageStyle: this._pageStyle(0),
    });
  },

  _pageStyle(inset) {
    const theme = this._theme || '';
    if (!inset) return theme;
    return theme + ';padding-bottom:' + inset + 'px';
  },

  _metrics() {
    if (this._metricsCache) return this._metricsCache;
    let height = 640;
    let width = 360;
    let platform = '';
    try {
      const info = wx.getSystemInfoSync() || {};
      if (info.windowHeight) height = info.windowHeight;
      if (info.windowWidth) width = info.windowWidth;
      platform = info.platform || '';
    } catch (error) { /* use the fallback */ }
    this._metricsCache = {
      height: height,
      width: width,
      reserve: term.reserveFor(height, platform),
    };
    return this._metricsCache;
  },

  _syncSize() {
    if (!this._term || this._phase !== 'live') return;
    const size = this._size(this._inset);
    if (size.cols === this._cols && size.rows === this._rows) return;
    this._cols = size.cols;
    this._rows = size.rows;
    this._term.resize(size.cols, size.rows);
    if (this._client) this._client.resize(size.cols, size.rows);
  },

  _applyKeyboard(reported) {
    if (this._phase !== 'live') return;
    const height = Math.max(0, Math.round(Number(reported) || 0));
    this._lastKeyboard = height;
    if (height >= 80) this._sawKeyboard = true;
    else if (!this._focused) this._sawKeyboard = false;
    const metrics = this._metrics();
    let inset = term.keyboardInset(height, this._focused, metrics.reserve, this._sawKeyboard);
    const cap = Math.round(metrics.height * 0.72);
    if (inset > cap) inset = cap;
    if (inset !== this._inset) {
      this._inset = inset;
      this.setData({ pageStyle: this._pageStyle(inset) });
      this._syncSize();
    }
    this._paint();
  },

  onKeyboard(event) {
    const detail = event && event.detail ? event.detail : {};
    this._applyKeyboard(detail.height);
  },

  onCompose() {
    if (this.data.phase !== 'live' || this._focused) return;
    this.setData({ inputFocus: true });
  },

  onInputFocus() {
    this._focused = true;
    this.setData({ inputFocus: true });
    this._applyKeyboard(this._lastKeyboard || 0);
  },

  onInputBlur() {
    this._focused = false;
    this.setData({ inputFocus: false });
    if (this._keyHold) {
      this._keepFocus();
      return;
    }
    this._applyKeyboard(this._lastKeyboard || 0);
  },

  _armKey() {
    const page = this;
    this._keyHold = true;
    clearTimeout(this._keyHoldTimer);
    this._keyHoldTimer = setTimeout(function () {
      page._keyHold = false;
    }, 400);
  },

  _fresh(name) {
    const now = Date.now();
    if (this._lastPress && this._lastPress.name === name && now - this._lastPress.time < 400) return false;
    this._lastPress = { name: name, time: now };
    return true;
  },

  _datasetKey(event) {
    const current = event && event.currentTarget && event.currentTarget.dataset;
    const target = event && event.target && event.target.dataset;
    return (current && current.key) || (target && target.key) || '';
  },

  _keepFocus() {
    if (this.data.phase !== 'live') return;
    const page = this;
    setTimeout(function () {
      if (page._focused || page.data.phase !== 'live') return;
      page.setData({ inputFocus: true });
    }, 40);
  },

  _sendRaw(text) {
    if (text && this._client) this._client.send(text);
  },

  _paint() {
    const view = this._term;
    if (!view) return;
    const snap = view.snapshot(hasRange(this._sel) ? this._sel : null);
    const lines = [];
    for (let i = 0; i < snap.history.length; i++) {
      lines.push({ runs: showRuns(snap.history[i].runs), cursor: false });
    }
    for (let y = 0; y < snap.rows.length; y++) {
      lines.push({
        runs: showRuns(snap.rows[y].runs),
        cursor: snap.cursorVisible && y === snap.cursor.y,
      });
    }
    this._cursorId = 'line-' + (snap.history.length + snap.cursor.y);
    this.setData({
      lines: lines,
      cursorLeft: snap.cursor.x,
      alt: snap.alt,
      scrollable: !snap.alt && !this._selecting,
      hasSelection: hasRange(this._sel),
    });
    if (!snap.alt && !this._selecting) this._follow();
  },

  _follow() {
    const page = this;
    if (page._followTimer) return;
    page._followTimer = setTimeout(function () {
      page._followTimer = null;
      page.setData({ scrollInto: page._cursorId || 'cursor-line' });
      setTimeout(function () {
        if (page.data.scrollInto) page.setData({ scrollInto: '' });
      }, 60);
    }, 16);
  },

  _column(x) {
    return Math.max(0, Math.floor((x - 20) / term.CELL_W));
  },

  _clampRow(row) {
    const count = this._term ? this._term.lineCount() : 1;
    if (row < 0) return 0;
    if (row > count - 1) return Math.max(0, count - 1);
    return row;
  },

  onRowTap(event) {
    if (this._ignoreTap) {
      this._ignoreTap = false;
      return;
    }
    if (this.data.phase !== 'live') return;
    const row = Number(event.currentTarget.dataset.index);
    if (!isFinite(row)) return;
    const now = Date.now();
    const col = this._column(touchPoint(event).x);
    if (this._lastTap && now - this._lastTap.time < 300 && this._lastTap.row === row) {
      this._selectWord(row, col);
      this._lastTap = null;
      return;
    }
    this._lastTap = { time: now, row: row };
    if (this._sel) {
      this._sel = null;
      this._word = null;
      this._paint();
      return;
    }
    this.onCompose();
  },

  onRowLong(event) {
    if (this.data.phase !== 'live' || !this._term) return;
    this._ignoreTap = true;
    this._selecting = true;
    const row = Number(event.currentTarget.dataset.index);
    if (!isFinite(row)) return;
    const point = touchPoint(event);
    const col = this._column(point.x);
    this._press = { x: point.x, y: point.y, row: row, col: col };
    this._selectWord(row, col);
  },

  _selectWord(row, col) {
    const word = this._term.wordAt(this._clampRow(row), col);
    this._word = word;
    this._sel = select.cover(word, { row: word.row, col: word.start });
    this._paint();
  },

  onTouchStart(event) {
    const point = touchPoint(event);
    this._drag = { y: point.y, sent: 0 };
  },

  onTouchMove(event) {
    const point = touchPoint(event);
    if (this._selecting && this._press && this._word && this._term) {
      const row = this._clampRow(this._press.row + Math.round((point.y - this._press.y) / term.CELL_H));
      const col = Math.max(0, this._press.col + Math.round((point.x - this._press.x) / term.CELL_W));
      this._sel = select.cover(this._word, { row: row, col: col });
      this._paint();
      return;
    }
    this._altDrag(point);
  },

  onTouchEnd() {
    this._selecting = false;
    this._drag = null;
    if (this._term && this.data.phase === 'live') {
      this.setData({ scrollable: !this._term.state().alt });
    }
  },

  _altDrag(point) {
    if (!this._term || !this._term.state().alt) return;
    if (!this._drag) this._drag = { y: point.y, sent: 0 };
    const lines = Math.trunc((point.y - this._drag.y) / term.CELL_H);
    while (this._drag.sent < lines) {
      this._wheel(true);
      this._drag.sent += 1;
    }
    while (this._drag.sent > lines) {
      this._wheel(false);
      this._drag.sent -= 1;
    }
  },

  _wheel(down) {
    const state = this._term.state();
    if (state.mouse) this._sendRaw(this._term.pointer(down ? 65 : 64, true, 0, 0));
    else this._sendRaw(keys.encodeKey(down ? 'down' : 'up', this._mods, state.appCursor));
  },

  onCopy() {
    if (!this._fresh('copy')) return;
    this._armKey();
    if (!this._sel || !this._term) return;
    const value = this._term.copy(this._sel.start, this._sel.end);
    try {
      if (typeof wx !== 'undefined' && wx.setClipboardData) wx.setClipboardData({ data: value });
    } catch (error) { /* clipboard is unavailable */ }
  },

  onPaste() {
    if (!this._fresh('paste')) return;
    this._armKey();
    const page = this;
    if (typeof wx === 'undefined' || !wx.getClipboardData) return;
    wx.getClipboardData({
      success: function (res) {
        const value = res && res.data ? String(res.data) : '';
        if (!value || !page._term) return;
        const state = page._term.state();
        page._sendRaw(state.bracketed ? keys.bracketPaste(value) : value);
      },
    });
  },

  onMod(event) {
    const name = this._datasetKey(event);
    if (!name || !Object.prototype.hasOwnProperty.call(this._mods, name)) return;
    if (!this._fresh('mod-' + name)) return;
    this._armKey();
    const down = !this._mods[name];
    this._mods[name] = down;
    const patch = {};
    patch[name + 'On'] = down;
    this.setData(patch);
    this._keepFocus();
  },

  onKey(event) {
    const name = this._datasetKey(event);
    if (!name || !this._term) return;
    if (!this._fresh('key-' + name)) return;
    this._armKey();
    this._sendRaw(keys.encodeKey(name, this._mods, this._term.state().appCursor));
    this._keepFocus();
  },

  onType(event) {
    const raw = event.detail.value || '';
    let fresh = raw;
    if (this._clearing) {
      if (raw.startsWith(this._clearing)) fresh = raw.slice(this._clearing.length);
      else if (this._clearing.startsWith(raw)) {
        this._sendRaw(repeatBackspace(this._clearing.length - raw.length));
        this._clearing = raw;
        this._typed = '';
        this.setData({ typed: '' });
        return;
      }
    }
    if (fresh) this._sendRaw(keys.encodeText(fresh, this._mods));
    this._clearing = raw;
    this._typed = '';
    this.setData({ typed: '' });
  },

  onEnter() {
    this._sendRaw(keys.encodeKey('enter', this._mods, false));
    this._typed = '';
    this.setData({ typed: '' });
    this._paint();
  },
});
