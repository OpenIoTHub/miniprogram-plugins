const oih = require('../../utils/oih.js');
const ssh = require('../../utils/client.js');
const term = require('../../utils/term.js');
const text = require('../../utils/text.js');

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
    username: '',
    password: '',
    busy: false,
    fingerprint: '',
    screen: '',
    typed: '',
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
    this._socket = null;
    this._client = null;
    this._term = null;
    this._mods = { ctrl: false, alt: false, shift: false };
    this._typed = '';
    this._trust = null;
    oih
      .ready(query)
      .then(() => {
        const txt = oih.endpoint.txt || {};
        oih.ui.setTitle(t('title')).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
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
        page._term.write(value);
        page.setData({ screen: page._term.lines().join('\n') });
      },
      onReady: function () {
        clearTimeout(page._timer);
        page.setData({ phase: 'live', busy: false, screen: page._term.lines().join('\n') });
      },
      onClose: function () {
        if (page.data.phase === 'live') page.setData({ phase: 'closed' });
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
      if (page.data.phase === 'live') page.setData({ phase: 'closed' });
      else if (page.data.phase !== 'login') page._fail(t('failed'));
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
    this.setData({ phase: 'login', busy: false, error: message });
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
    this.setData({ phase: 'login', error: '', screen: '', password: '' });
  },

  onMod(event) {
    const name = event.currentTarget.dataset.key;
    const down = !this._mods[name];
    this._mods[name] = down;
    const patch = {};
    patch[name + 'On'] = down;
    this.setData(patch);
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
    this._typed = value;
    this.setData({ typed: value });
    if (value.length < previous.length) {
      this._send('\x7f');
      return;
    }
    this._send(value.slice(previous.length));
  },

  onEnter() {
    this._send('\r');
    this._typed = '';
    this.setData({ typed: '' });
  },
});
