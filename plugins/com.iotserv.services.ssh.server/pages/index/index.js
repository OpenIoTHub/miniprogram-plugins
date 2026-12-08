const oih = require('../../utils/oih.js');
const ssh = require('../../utils/client.js');
const term = require('../../utils/term.js');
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

function repeatChar(ch, count) {
  let out = '';
  for (let i = 0; i < count; i++) out += ch;
  return out;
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
    above: [],
    below: [],
    prompt: '',
    typed: '',
    inputFocus: false,
    scrollInto: '',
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
    typeLabel: '',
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
      .then(() => {
        const txt = oih.endpoint.txt || {};
        oih.ui.setTitle(t('title')).catch(() => {});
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
          typeLabel: t('type'),
        });
      })
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  onUnload() {
    try {
      if (typeof wx !== 'undefined' && wx.offKeyboardHeightChange) {
        wx.offKeyboardHeightChange(this._onKeyboard);
      }
    } catch (error) { /* page is leaving */ }
    clearTimeout(this._followTimer);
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

  _open(username, password) {
    const page = this;
    const info = wx.getSystemInfoSync();
    const cols = Math.max(40, Math.floor((info.windowWidth - 24) / 7));
    const rows = Math.max(16, Math.floor((info.windowHeight - 160) / 16));
    this._term = term.createTerm(cols, rows);
    const client = ssh.createClient({
      username: username,
      password: password,
      cols: cols,
      rows: rows,
      write: function (bytes) {
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        if (page._socket) page._socket.write(copy);
      },
      onHostKey: function (fingerprint) {
        return oih.storage.device.get('hostkey').then(function (saved) {
          if (saved === fingerprint) return true;
          if (saved) return Promise.reject(new Error('host key changed'));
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
        page.setData({ phase: 'live', busy: false });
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
    this.setData({
      phase: 'login',
      busy: false,
      error: message,
      inputFocus: false,
      pageStyle: this._pageStyle(0),
    });
  },

  _showClosed() {
    this._focused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this.setData({
      phase: 'closed',
      inputFocus: false,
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
    this._term = null;
    this.setData({
      phase: 'login',
      error: '',
      password: '',
      above: [],
      below: [],
      prompt: '',
      typed: '',
      inputFocus: false,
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
    let platform = '';
    try {
      const info = wx.getSystemInfoSync() || {};
      if (info.windowHeight) height = info.windowHeight;
      platform = info.platform || '';
    } catch (error) { /* use the fallback */ }
    this._metricsCache = {
      height: height,
      reserve: term.reserveFor(height, platform),
    };
    return this._metricsCache;
  },

  _applyKeyboard(reported) {
    if (this.data.phase !== 'live') return;
    const height = Math.max(0, Math.round(Number(reported) || 0));
    this._lastKeyboard = height;
    if (height >= 80) this._sawKeyboard = true;
    else if (!this._focused) this._sawKeyboard = false;
    const metrics = this._metrics();
    let inset = term.keyboardInset(height, this._focused, metrics.reserve, this._sawKeyboard);
    const cap = Math.round(metrics.height * 0.72);
    if (inset > cap) inset = cap;
    if (inset === this._inset) {
      this._follow();
      return;
    }
    this._inset = inset;
    this.setData({ pageStyle: this._pageStyle(inset) });
    this._follow();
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
    this._applyKeyboard(this._lastKeyboard || 0);
  },

  _keepFocus() {
    if (this.data.phase !== 'live') return;
    const page = this;
    setTimeout(function () {
      if (page._focused || page.data.phase !== 'live') return;
      page.setData({ inputFocus: true });
    }, 40);
  },

  _paint() {
    const screen = this._term;
    if (!screen) return;
    const view = term.present(screen.snapshot(), this._typed);
    const patch = {
      above: view.above,
      below: view.below,
      prompt: view.prompt,
    };
    if (this.data.typed !== this._typed) patch.typed = this._typed;
    this.setData(patch);
    this._follow();
  },

  _follow() {
    const page = this;
    if (page._followTimer) return;
    page._followTimer = setTimeout(function () {
      page._followTimer = null;
      page.setData({ scrollInto: 'cursor-line' });
      setTimeout(function () {
        if (page.data.scrollInto === 'cursor-line') page.setData({ scrollInto: '' });
      }, 60);
    }, 16);
  },

  onMod(event) {
    const name = event.currentTarget.dataset.key;
    if (!name || !Object.prototype.hasOwnProperty.call(this._mods, name)) return;
    const down = !this._mods[name];
    this._mods[name] = down;
    const patch = {};
    patch[name + 'On'] = down;
    this.setData(patch);
    this._keepFocus();
  },

  _send(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
      let code = text.charCodeAt(i);
      if (this._mods.ctrl && code >= 64 && code < 128) code = code & 31;
      out += String.fromCharCode(code);
    }
    if (this._client) this._client.send(out);
  },

  onType(event) {
    const value = event.detail.value || '';
    const previous = this._typed;
    if (value === previous) return;
    const added = value.length > previous.length ? value.slice(previous.length) : '';
    if (this._mods.ctrl && added) {
      this._send(added);
      this._typed = previous;
      this.setData({ typed: previous });
      return;
    }
    this._typed = value;
    if (previous.startsWith(value)) {
      this._send(repeatChar('\x7f', previous.length - value.length));
    } else if (value.startsWith(previous)) {
      this._send(value.slice(previous.length));
    } else {
      this._send(repeatChar('\x7f', previous.length) + value);
    }
    this._paint();
  },

  onEnter() {
    this._send('\r');
    this._typed = '';
    this._paint();
  },
});
