const oih = require('../../utils/oih.js');
const ssh = require('../../utils/client.js');
const sftp = require('../../utils/sftp.js');
const term = require('../../utils/term.js');
const keys = require('../../utils/keys.js');
const select = require('../../utils/select.js');
const text = require('../../utils/text.js');

const PAINT_INTERVAL_MS = 24;
const MAX_DOM_HISTORY = 240;
const KEEPALIVE_MS = 30000;
const REPEAT_DELAY_MS = 380;
const REPEAT_STEP_MS = 85;
const MOD_DOUBLE_TAP_MS = 380;
const MAX_TEXT_PREVIEW = 512 * 1024;
const MAX_IMAGE_PREVIEW = 4 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;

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
  } catch (error) { /* unsupported */ }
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
  for (let i = 0; i < runs.length; i++) {
    const style = runs[i].style || '';
    out.push({
      k: i + '|' + style,
      text: runs[i].text,
      style: style,
    });
  }
  return out;
}

function hasRange(range) {
  return !!range && (range.start.row !== range.end.row || range.start.col !== range.end.col);
}

function endpointLabel(ep) {
  if (!ep) return '';
  const host = ep.remoteHost || ep.host || '';
  const port = ep.remotePort != null ? ep.remotePort : ep.port;
  if (!host) return '';
  return port ? host + ':' + port : host;
}

function fontStyles(fontSize) {
  const fm = term.fontMetrics(fontSize);
  return {
    fm: fm,
    rowStyle: 'height:' + fm.cellH + 'px;line-height:' + fm.cellH + 'px;font-size:' + fm.fontSize + 'px;',
  };
}

function badgeForKind(kind, labels) {
  if (kind === 'dir') return labels.sftpKindDir || 'DIR';
  if (kind === 'link') return labels.sftpKindLink || 'LNK';
  if (kind === 'image') return labels.sftpKindImg || 'IMG';
  if (kind === 'text') return labels.sftpKindTxt || 'TXT';
  if (kind === 'archive') return labels.sftpKindArc || 'ZIP';
  if (kind === 'audio') return labels.sftpKindAud || 'AUD';
  if (kind === 'video') return labels.sftpKindVid || 'VID';
  return labels.sftpKindFile || 'FILE';
}

function shellQuote(path) {
  return "'" + String(path || '').replace(/'/g, "'\\''") + "'";
}

function safeLocalName(name) {
  const clean = String(name || 'file').replace(/[\\/:*?"<>|\0]/g, '_').trim();
  return clean || ('file_' + Date.now());
}

Page({
  data: {
    pageStyle: '',
    t: {},
    phase: 'login',
    viewMode: 'term', // 'term' | 'sftp'
    error: '',
    endpointText: '',
    authMode: 'password',
    username: '',
    password: '',
    privateKey: '',
    showPassword: false,
    remember: true,
    busy: false,
    fingerprint: '',
    previousFingerprint: '',
    hostKeyChanged: false,
    lines: [],
    alt: false,
    scrollable: true,
    scrollInto: '',
    showJumpBottom: false,
    hasSelection: false,
    sizeText: '',
    fontSize: term.DEFAULT_FONT_SIZE,
    rowStyle: '',
    typed: keys.INPUT_SENTINEL,
    inputCursor: keys.INPUT_SENTINEL.length,
    inputFocus: false,
    drawer: '', // '', 'keys', 'sym', 'line', 'more'
    keysTab: 'nav', // 'nav', 'combos', 'fn'
    lineDraft: '',
    lineFocus: false,
    ctrlMode: 0, // 0 off, 1 one-shot, 2 locked
    altMode: 0,
    shiftMode: 0,
    mouseTap: true,
    bellHaptic: true,
    symbols: keys.SYMBOLS,

    // SFTP state
    sftpReady: false,
    sftpLoading: false,
    sftpError: '',
    sftpBusyText: '',
    sftpPath: '/',
    sftpHome: '',
    sftpCrumbs: [{ label: '/', path: '/' }],
    sftpShowHidden: false,
    sftpEntries: [],

    // SFTP Preview / Editor modal
    sftpPreviewOpen: false,
    sftpPreviewLoading: false,
    sftpPreviewSaving: false,
    sftpPreviewName: '',
    sftpPreviewPath: '',
    sftpPreviewSize: 0,
    sftpPreviewImgSrc: '',
    sftpPreviewIsText: false,
    sftpPreviewText: '',

    // SFTP Dialog modal (mkdir | newfile | rename | chmod | goto)
    sftpDialogMode: '',
    sftpDialogTitle: '',
    sftpDialogValue: '',
    sftpDialogPh: '',
    sftpDialogBody: '',
    sftpDialogBusy: false,
  },

  onLoad(query) {
    const page = this;
    this._socket = null;
    this._client = null;
    this._sftp = null;
    this._sftpOpening = null;
    this._sftpAllEntries = [];
    this._sftpPreviewBytes = null;
    this._sftpDialogTarget = '';
    this._term = null;
    this._modState = { ctrl: 0, alt: 0, shift: 0 };
    this._lastModTap = { ctrl: 0, alt: 0, shift: 0 };
    this._typed = keys.INPUT_SENTINEL;
    this._sentinelToggle = false;
    this._lastTouch = null;
    this._trust = null;
    this._focused = false;
    this._lineFocused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._lastKeyboard = 0;
    this._theme = '';
    this._defaultTitle = 'SSH';
    this._sel = null;
    this._word = null;
    this._press = null;
    this._selecting = false;
    this._ignoreTap = false;
    this._historyOffset = 0;
    this._atBottom = true;
    this._viewportWidth = 0;
    this._viewportHeight = 0;
    this._fontSize = term.DEFAULT_FONT_SIZE;
    this._fm = term.fontMetrics(this._fontSize);
    this._cols = 40;
    this._rows = 16;
    this._phase = 'login';
    this._paintTimer = null;
    this._paintDirty = false;
    this._lastPaintAt = 0;
    this._repeatDelay = null;
    this._repeatInterval = null;
    this._keepaliveTimer = null;
    this._measureTimer = null;
    this._stopped = false;
    this._mouseTap = true;
    this._bellHaptic = true;
    this._lastCreds = null;

    this._onKeyboard = function (res) {
      page._applyKeyboard(res && res.height);
    };
    try {
      if (typeof wx !== 'undefined' && wx.onKeyboardHeightChange) {
        wx.onKeyboardHeightChange(this._onKeyboard);
      }
    } catch (error) { /* focus still reserves room */ }

    const fs = fontStyles(this._fontSize);
    oih
      .ready(query)
      .then(function () {
        if (page._stopped) return;
        const labels = buildLabels();
        const ep = oih.endpoint || {};
        const txt = ep.txt || {};
        const epLabel = endpointLabel(ep);
        page._defaultTitle = epLabel || labels.title;
        oih.ui.setTitle(page._defaultTitle).catch(function () {});
        page._theme = oih.themeStyle();
        page.setData({
          pageStyle: page._theme,
          t: labels,
          endpointText: epLabel,
          username: txt.username || '',
          fontSize: page._fontSize,
          rowStyle: fs.rowStyle,
        });
        return page._loadPrefs(txt.username || '');
      })
      .catch(function (error) {
        page.setData({ t: buildLabels(), error: messageOf(error) });
      });
  },

  onUnload() {
    this._stopped = true;
    try {
      if (typeof wx !== 'undefined' && wx.offKeyboardHeightChange) {
        wx.offKeyboardHeightChange(this._onKeyboard);
      }
    } catch (error) { /* page is leaving */ }
    this._stopRepeat();
    clearTimeout(this._followTimer);
    clearTimeout(this._keyHoldTimer);
    clearTimeout(this._paintTimer);
    clearTimeout(this._measureTimer);
    this._close();
  },

  _loadPrefs(txtUsername) {
    const page = this;
    return Promise.all([
      oih.storage.device.get('username').catch(function () { return null; }),
      oih.storage.device.get('password').catch(function () { return null; }),
      oih.storage.device.get('privateKey').catch(function () { return null; }),
      oih.storage.device.get('authMode').catch(function () { return null; }),
      oih.storage.get('fontSize').catch(function () { return null; }),
      oih.storage.get('mouseTap').catch(function () { return null; }),
      oih.storage.get('bellHaptic').catch(function () { return null; }),
    ]).then(function (res) {
      if (page._stopped) return;
      const patch = {};
      if (typeof res[0] === 'string' && res[0]) patch.username = res[0];
      else if (txtUsername) patch.username = txtUsername;
      if (typeof res[1] === 'string' && res[1]) patch.password = res[1];
      if (typeof res[2] === 'string' && res[2]) patch.privateKey = res[2];
      if (res[3] === 'password' || res[3] === 'key') patch.authMode = res[3];
      if (typeof res[4] === 'number' && res[4] >= 9 && res[4] <= 20) {
        page._fontSize = res[4];
        const fs = fontStyles(res[4]);
        page._fm = fs.fm;
        patch.fontSize = res[4];
        patch.rowStyle = fs.rowStyle;
      }
      if (typeof res[5] === 'boolean') {
        page._mouseTap = res[5];
        patch.mouseTap = res[5];
      }
      if (typeof res[6] === 'boolean') {
        page._bellHaptic = res[6];
        patch.bellHaptic = res[6];
      }
      if (Object.keys(patch).length > 0) page.setData(patch);
    });
  },

  // ---------------- Input Sentinel Sync ----------------

  _nextSentinel() {
    this._sentinelToggle = !this._sentinelToggle;
    return this._sentinelToggle ? keys.INPUT_SENTINEL_ALT : keys.INPUT_SENTINEL;
  },

  _resetInput(extra) {
    const next = this._nextSentinel();
    this._typed = next;
    const patch = Object.assign({ typed: next, inputCursor: next.length }, extra || {});
    this.setData(patch);
    return next;
  },

  // ---------------- Login & Host Key Trust ----------------

  onAuthMode(event) {
    const mode = event.currentTarget.dataset.mode;
    if (mode !== 'password' && mode !== 'key') return;
    this.setData({ authMode: mode, error: '' });
  },

  onUsername(event) {
    this.setData({ username: event.detail.value });
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onPrivateKey(event) {
    this.setData({ privateKey: event.detail.value });
  },

  onToggleShowPassword() {
    this.setData({ showPassword: !this.data.showPassword });
  },

  onPasteKey() {
    const page = this;
    if (typeof wx === 'undefined' || !wx.getClipboardData) return;
    wx.getClipboardData({
      success: function (res) {
        const value = res && res.data ? String(res.data) : '';
        if (value) page.setData({ privateKey: value });
      },
    });
  },

  onToggleRemember() {
    const next = !this.data.remember;
    this.setData({ remember: next });
    if (!next) {
      oih.storage.device.remove('password').catch(function () {});
      oih.storage.device.remove('privateKey').catch(function () {});
    }
  },

  onConnect() {
    if (this.data.busy) return;
    const username = String(this.data.username || '').trim();
    const authMode = this.data.authMode;
    const password = String(this.data.password || '');
    const privateKey = String(this.data.privateKey || '').trim();

    if (!username) {
      this.setData({ error: t('failed') });
      return;
    }
    if (authMode === 'key' && !privateKey) {
      this.setData({ error: t('keyRequired') });
      return;
    }

    oih.storage.device.set('username', username).catch(function () {});
    oih.storage.device.set('authMode', authMode).catch(function () {});
    if (this.data.remember) {
      if (authMode === 'password' && password) {
        oih.storage.device.set('password', password).catch(function () {});
      } else if (authMode === 'key' && privateKey) {
        oih.storage.device.set('privateKey', privateKey).catch(function () {});
      }
    } else {
      oih.storage.device.remove('password').catch(function () {});
      oih.storage.device.remove('privateKey').catch(function () {});
    }

    const creds = {
      username: username,
      password: authMode === 'password' ? password : '',
      privateKey: authMode === 'key' ? privateKey : '',
    };
    this._lastCreds = creds;
    this.setData({ busy: true, error: '' });
    this._open(creds);
  },

  _size(inset, boxW, boxH) {
    const fm = this._fm || term.fontMetrics(this._fontSize);
    let availW;
    let availH;
    if (boxW > 40 && boxH > 40) {
      availW = boxW - 16;
      availH = boxH - 12;
    } else {
      const metrics = this._metrics();
      availW = metrics.width - 28;
      availH = metrics.height - inset - 140;
    }
    return {
      cols: Math.max(20, Math.floor(availW / fm.cellW)),
      rows: Math.max(6, Math.floor(availH / fm.cellH)),
    };
  },

  _open(creds) {
    const page = this;
    this._close();
    this._sel = null;
    this._word = null;
    this._atBottom = true;
    this._historyOffset = 0;
    this._typed = keys.INPUT_SENTINEL;
    this._sentinelToggle = false;
    this._resetMods(false);

    const size = this._size(0, this._viewportWidth, this._viewportHeight);
    this._cols = size.cols;
    this._rows = size.rows;
    this._term = term.createTerm(size.cols, size.rows, {
      onTitle: function (title) {
        const clean = String(title || '').trim();
        oih.ui.setTitle(clean || page._defaultTitle).catch(function () {});
      },
      onResponse: function (reply) {
        if (reply && page._client) page._client.send(reply);
      },
      onBell: function () {
        if (page._bellHaptic) haptic();
      },
    });

    const client = ssh.createClient({
      username: creds.username,
      password: creds.password,
      privateKey: creds.privateKey,
      cols: size.cols,
      rows: size.rows,
      cellW: Math.round(this._fm.cellW),
      cellH: this._fm.cellH,
      write: function (bytes) {
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        if (page._socket) page._socket.write(copy);
      },
      onHostKey: function (fingerprint) {
        return oih.storage.device.get('hostkey').then(function (saved) {
          if (saved === fingerprint) return true;
          clearTimeout(page._timer);
          page._phase = 'trust';
          page.setData({
            phase: 'trust',
            fingerprint: fingerprint,
            previousFingerprint: saved || '',
            hostKeyChanged: Boolean(saved),
            busy: false,
          });
          return new Promise(function (resolve) { page._trust = resolve; });
        });
      },
      onBanner: function (banner) {
        if (page._term && banner) {
          page._term.write(banner.replace(/\r?\n/g, '\r\n'));
          page._schedulePaint();
        }
      },
      onData: function (value) {
        if (page._term) page._term.write(value);
        page._schedulePaint();
      },
      onReady: function () {
        clearTimeout(page._timer);
        page._phase = 'live';
        page._atBottom = true;
        page._typed = keys.INPUT_SENTINEL;
        page.setData({
          phase: 'live',
          viewMode: 'term',
          busy: false,
          typed: keys.INPUT_SENTINEL,
          inputCursor: keys.INPUT_SENTINEL.length,
          drawer: '',
          showJumpBottom: false,
          sizeText: page._cols + '×' + page._rows,
          sftpReady: false,
          sftpError: '',
          sftpBusyText: '',
          sftpEntries: [],
          sftpPreviewOpen: false,
          sftpDialogMode: '',
        });
        page._startKeepalive();
        page._paintNow();
        page._scheduleMeasure(80);
      },
      onClose: function () {
        if (page._phase === 'live') page._showClosed();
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
      if (page._phase === 'login') page._fail(t('unreachable'));
    }, 12000);

    socket.onConnect(function () {
      if (page._client === client) client.start();
    });
    socket.onMessage(function (result) {
      if (page._client === client) client.receive(result.message);
    });
    socket.onError(function (result) {
      if (page._client === client) page._fail(messageOf(result));
    });
    socket.onClose(function () {
      if (page._client !== client) return;
      if (page._phase === 'live') page._showClosed();
      else if (page.data.busy || page._phase === 'trust') page._fail(t('unreachable'));
    });
  },

  onTrust() {
    const fingerprint = this.data.fingerprint;
    const resolve = this._trust;
    this._trust = null;
    oih.storage.device.set('hostkey', fingerprint).catch(function () {});
    this.setData({ busy: true });
    const page = this;
    clearTimeout(this._timer);
    this._timer = setTimeout(function () {
      if (page._phase === 'trust') page._fail(t('unreachable'));
    }, 12000);
    if (resolve) resolve(true);
  },

  onCancelTrust() {
    const resolve = this._trust;
    this._trust = null;
    if (resolve) resolve(false);
    this._fail('');
  },

  _startKeepalive() {
    clearInterval(this._keepaliveTimer);
    const page = this;
    this._keepaliveTimer = setInterval(function () {
      if (page._phase === 'live' && page._client) page._client.keepalive();
    }, KEEPALIVE_MS);
  },

  _fail(message) {
    clearTimeout(this._timer);
    this._stopRepeat();
    this._close();
    this._focused = false;
    this._lineFocused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._phase = 'login';
    this._sel = null;
    this._resetMods(false);
    oih.ui.setTitle(this._defaultTitle).catch(function () {});
    this.setData({
      phase: 'login',
      viewMode: 'term',
      busy: false,
      error: message || '',
      drawer: '',
      inputFocus: false,
      lineFocus: false,
      hasSelection: false,
      hostKeyChanged: false,
      previousFingerprint: '',
      ctrlMode: 0,
      altMode: 0,
      shiftMode: 0,
      sftpReady: false,
      sftpPreviewOpen: false,
      sftpDialogMode: '',
      pageStyle: this._pageStyle(0),
    });
  },

  _showClosed() {
    this._stopRepeat();
    this._paintNow();
    clearInterval(this._keepaliveTimer);
    this._keepaliveTimer = null;
    this._closeSftp();
    this._focused = false;
    this._lineFocused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._phase = 'closed';
    this._sel = null;
    this.setData({
      phase: 'closed',
      viewMode: 'term',
      drawer: '',
      inputFocus: false,
      lineFocus: false,
      hasSelection: false,
      showJumpBottom: false,
      sftpReady: false,
      sftpPreviewOpen: false,
      sftpDialogMode: '',
      pageStyle: this._pageStyle(0),
    });
  },

  _closeSftp() {
    this._sftpOpening = null;
    this._sftpPreviewBytes = null;
    const sftpClient = this._sftp;
    this._sftp = null;
    if (sftpClient) {
      try { sftpClient.close(); } catch (error) { /* already closed */ }
    }
  },

  _close() {
    clearTimeout(this._timer);
    clearInterval(this._keepaliveTimer);
    this._keepaliveTimer = null;
    this._trust = null;
    this._closeSftp();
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

  onReconnect(event) {
    if (!this._fresh('reconnect', event)) return;
    if (!this._lastCreds) {
      this.onAgain();
      return;
    }
    this._stopRepeat();
    this._close();
    this._phase = 'login';
    this.setData({
      phase: 'login',
      viewMode: 'term',
      busy: true,
      error: '',
      drawer: '',
      inputFocus: false,
      lineFocus: false,
      sftpReady: false,
      sftpPreviewOpen: false,
      sftpDialogMode: '',
      pageStyle: this._pageStyle(0),
    });
    this._open(this._lastCreds);
  },

  onDisconnect(event) {
    if (!this._fresh('disconnect', event)) return;
    this._stopRepeat();
    this._close();
    this.onAgain();
  },

  onAgain() {
    this._stopRepeat();
    this._close();
    this._typed = keys.INPUT_SENTINEL;
    this._focused = false;
    this._lineFocused = false;
    this._sawKeyboard = false;
    this._inset = 0;
    this._phase = 'login';
    this._sel = null;
    this._term = null;
    this._resetMods(false);
    oih.ui.setTitle(this._defaultTitle).catch(function () {});
    this.setData({
      phase: 'login',
      viewMode: 'term',
      error: '',
      busy: false,
      lines: [],
      typed: keys.INPUT_SENTINEL,
      inputCursor: keys.INPUT_SENTINEL.length,
      drawer: '',
      inputFocus: false,
      lineFocus: false,
      hasSelection: false,
      showJumpBottom: false,
      ctrlMode: 0,
      altMode: 0,
      shiftMode: 0,
      sftpReady: false,
      sftpEntries: [],
      sftpPreviewOpen: false,
      sftpDialogMode: '',
      pageStyle: this._pageStyle(0),
    });
  },

  // ---------------- Mode Switch (Terminal <-> SFTP) ----------------

  onViewMode(event) {
    const mode = this._dataset(event, 'mode');
    if (mode !== 'term' && mode !== 'sftp') return;
    if (this._phase !== 'live' || this.data.viewMode === mode) return;
    this._stopRepeat();
    if (mode === 'sftp') {
      this._keyHold = false;
      this._focused = false;
      this._lineFocused = false;
      this._inset = 0;
      this.setData({
        viewMode: 'sftp',
        drawer: '',
        inputFocus: false,
        lineFocus: false,
        pageStyle: this._pageStyle(0),
      });
      this._openSftpView();
    } else {
      this.setData({
        viewMode: 'term',
        sftpPreviewOpen: false,
        sftpDialogMode: '',
      });
      this._scheduleMeasure(60);
    }
  },

  // ---------------- Layout, Viewport & Keyboard Inset ----------------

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

  _scheduleMeasure(delay) {
    const page = this;
    clearTimeout(this._measureTimer);
    this._measureTimer = setTimeout(function () {
      page._measureAndSyncSize();
    }, delay || 50);
  },

  _measureAndSyncSize() {
    if (this._stopped || this._phase !== 'live' || this.data.viewMode !== 'term' || !this._term) return;
    const page = this;
    try {
      if (typeof wx !== 'undefined' && wx.createSelectorQuery) {
        const query = wx.createSelectorQuery();
        query.select('#term-screen').boundingClientRect(function (rect) {
          if (page._stopped || page._phase !== 'live' || page.data.viewMode !== 'term' || !page._term) return;
          if (rect && rect.width > 40 && rect.height > 40) {
            page._viewportWidth = rect.width;
            page._viewportHeight = rect.height;
            page._applySize(page._size(page._inset, rect.width, rect.height));
          } else {
            page._applySize(page._size(page._inset, 0, 0));
          }
        });
        query.exec();
        return;
      }
    } catch (error) { /* fallback below */ }
    this._applySize(this._size(this._inset, 0, 0));
  },

  _applySize(size) {
    if (!this._term || this._phase !== 'live') return;
    if (size.cols === this._cols && size.rows === this._rows) return;
    this._cols = size.cols;
    this._rows = size.rows;
    this._term.resize(size.cols, size.rows);
    if (this._client) {
      this._client.resize(size.cols, size.rows, Math.round(this._fm.cellW), this._fm.cellH);
    }
    this.setData({ sizeText: size.cols + '×' + size.rows });
    this._paintNow();
  },

  _applyKeyboard(reported) {
    if (this._phase !== 'live' || this.data.viewMode !== 'term') return;
    const height = Math.max(0, Math.round(Number(reported) || 0));
    this._lastKeyboard = height;
    const anyFocused = this._focused || this._lineFocused;
    if (height >= 80) this._sawKeyboard = true;
    else if (!anyFocused) this._sawKeyboard = false;
    const metrics = this._metrics();
    let inset = term.keyboardInset(height, anyFocused, metrics.reserve, this._sawKeyboard);
    const cap = Math.round(metrics.height * 0.72);
    if (inset > cap) inset = cap;
    if (inset !== this._inset) {
      this._inset = inset;
      this.setData({ pageStyle: this._pageStyle(inset) });
      this._scheduleMeasure(60);
    }
    if (anyFocused && this._atBottom) this._follow();
  },

  onKeyboard(event) {
    const detail = event && event.detail ? event.detail : {};
    this._applyKeyboard(detail.height);
  },

  onCompose() {
    if (this._phase !== 'live' || this.data.viewMode !== 'term') return;
    if (this.data.drawer === 'line') {
      this.setData({ lineFocus: true });
      return;
    }
    if (!this._focused) {
      this._resetInput({ inputFocus: true });
    }
  },

  onToggleKeyboard(event) {
    if (!this._fresh('toggle-kbd', event)) return;
    this._armKey();
    if (this._phase !== 'live' || this.data.viewMode !== 'term') return;
    if (this.data.drawer === 'line') {
      const nextLine = !this._lineFocused;
      this._lineFocused = nextLine;
      this.setData({ lineFocus: nextLine });
      return;
    }
    if (this._focused) {
      this._keyHold = false;
      this._focused = false;
      this.setData({ inputFocus: false });
      this._applyKeyboard(0);
    } else {
      this._resetInput({ inputFocus: true });
    }
  },

  onInputFocus() {
    this._focused = true;
    this.setData({ inputFocus: true, inputCursor: this._typed.length });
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

  onLineFocus() {
    this._lineFocused = true;
    this.setData({ lineFocus: true });
    this._applyKeyboard(this._lastKeyboard || 0);
  },

  onLineBlur() {
    this._lineFocused = false;
    this.setData({ lineFocus: false });
    this._applyKeyboard(this._lastKeyboard || 0);
  },

  _armKey() {
    const page = this;
    this._keyHold = true;
    clearTimeout(this._keyHoldTimer);
    this._keyHoldTimer = setTimeout(function () {
      page._keyHold = false;
    }, 420);
  },

  /**
   * Deduplicates the synthetic `tap` that follows `touchstart` on the same
   * control without throttling rapid repeated taps or desktop mouse clicks.
   */
  _fresh(name, event) {
    const now = Date.now();
    const type = event && event.type ? event.type : '';
    if (type === 'touchstart') {
      this._lastTouch = { name: name, time: now };
      return true;
    }
    if (type === 'tap') {
      if (this._lastTouch && this._lastTouch.name === name && now - this._lastTouch.time < 480) {
        return false;
      }
      return true;
    }
    if (this._lastPress && this._lastPress.name === name && now - this._lastPress.time < 120) return false;
    this._lastPress = { name: name, time: now };
    return true;
  },

  _dataset(event, prop) {
    const current = event && event.currentTarget && event.currentTarget.dataset;
    const target = event && event.target && event.target.dataset;
    return (current && current[prop]) || (target && target[prop]) || '';
  },

  _keepFocus() {
    if (this._phase !== 'live' || this.data.viewMode !== 'term' || this.data.drawer === 'line') return;
    if (!this._focused && !this._keyHold) return;
    const page = this;
    setTimeout(function () {
      if (page._focused || page._phase !== 'live' || page.data.viewMode !== 'term' || page.data.drawer === 'line') return;
      page.setData({ inputFocus: true, inputCursor: page._typed.length });
    }, 40);
  },

  _sendRaw(data) {
    if (!data || !this._client) return;
    this._client.send(data);
    if (!this._atBottom && this._term && !this._term.state().alt) {
      this._atBottom = true;
      if (this.data.showJumpBottom) this.setData({ showJumpBottom: false });
      this._follow();
    }
  },

  // ---------------- Coalesced Terminal Rendering ----------------

  _schedulePaint() {
    if (this._stopped || !this._term) return;
    this._paintDirty = true;
    if (this._paintTimer) return;
    const now = Date.now();
    const elapsed = now - this._lastPaintAt;
    if (elapsed >= PAINT_INTERVAL_MS) {
      this._paintNow();
      return;
    }
    const page = this;
    this._paintTimer = setTimeout(function () {
      page._paintTimer = null;
      if (page._paintDirty) page._paintNow();
    }, PAINT_INTERVAL_MS - elapsed);
  },

  _paintNow() {
    clearTimeout(this._paintTimer);
    this._paintTimer = null;
    this._paintDirty = false;
    const view = this._term;
    if (!view || this._stopped) return;
    this._lastPaintAt = Date.now();
    const snap = view.snapshot(hasRange(this._sel) ? this._sel : null, {
      maxHistory: MAX_DOM_HISTORY,
    });
    this._historyOffset = snap.historyOffset || 0;
    const lines = [];
    for (let i = 0; i < snap.history.length; i++) {
      lines.push({ k: lines.length, runs: showRuns(snap.history[i].runs) });
    }
    for (let y = 0; y < snap.rows.length; y++) {
      lines.push({ k: lines.length, runs: showRuns(snap.rows[y].runs) });
    }
    this._cursorId = 'line-' + (snap.history.length + snap.cursor.y);
    const patch = {
      lines: lines,
      alt: snap.alt,
      scrollable: !snap.alt && !this._selecting,
      hasSelection: hasRange(this._sel),
    };
    if (snap.alt && this.data.showJumpBottom) patch.showJumpBottom = false;
    this.setData(patch);
    if (!snap.alt && !this._selecting && this._atBottom && this.data.viewMode === 'term') this._follow();
  },

  _follow() {
    const page = this;
    if (page._followTimer) return;
    page._followTimer = setTimeout(function () {
      page._followTimer = null;
      if (page._stopped || page.data.viewMode !== 'term') return;
      page.setData({ scrollInto: page._cursorId || '' });
      setTimeout(function () {
        if (!page._stopped && page.data.scrollInto) page.setData({ scrollInto: '' });
      }, 60);
    }, 16);
  },

  onScreenScroll(event) {
    if (!this._term || this._term.state().alt) return;
    const detail = event && event.detail ? event.detail : {};
    const scrollHeight = detail.scrollHeight || 0;
    const scrollTop = detail.scrollTop || 0;
    const viewH = this._viewportHeight || (this._rows * this._fm.cellH);
    if (!scrollHeight) return;
    const dist = scrollHeight - scrollTop - viewH;
    const atBottom = dist <= 48;
    if (atBottom !== this._atBottom) {
      this._atBottom = atBottom;
      this.setData({ showJumpBottom: !atBottom });
    }
  },

  onJumpBottom() {
    this._atBottom = true;
    this.setData({ showJumpBottom: false });
    this._follow();
  },

  // ---------------- Terminal Touch, Selection & Mouse ----------------

  _column(x) {
    const fm = this._fm || term.fontMetrics(this._fontSize);
    return Math.max(0, Math.floor((x - 14) / fm.cellW));
  },

  _absRow(domRow) {
    if (!this._term) return domRow;
    const offset = this._term.state().alt ? 0 : this._historyOffset;
    return this._clampRow(domRow + offset);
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
    if (this._phase !== 'live' || !this._term) return;
    const domRow = Number(event.currentTarget.dataset.index);
    if (!isFinite(domRow)) return;
    const absRow = this._absRow(domRow);
    const now = Date.now();
    const col = this._column(touchPoint(event).x);

    if (this._lastTap && now - this._lastTap.time < 300 && this._lastTap.row === absRow) {
      this._selectWord(absRow, col);
      this._lastTap = null;
      return;
    }
    this._lastTap = { time: now, row: absRow };

    if (this._sel) {
      this._sel = null;
      this._word = null;
      this._paintNow();
      return;
    }

    const state = this._term.state();
    if (this._mouseTap && state.mouse) {
      const total = this._term.lineCount();
      const viewStart = Math.max(0, total - this._rows);
      const viewRow = Math.max(0, Math.min(this._rows - 1, absRow - viewStart));
      const downSeq = this._term.pointer(0, true, col, viewRow);
      const upSeq = this._term.pointer(0, false, col, viewRow);
      this._sendRaw(downSeq + upSeq);
      return;
    }

    this.onCompose();
  },

  onRowLong(event) {
    if (this._phase !== 'live' || !this._term) return;
    this._ignoreTap = true;
    this._selecting = true;
    const domRow = Number(event.currentTarget.dataset.index);
    if (!isFinite(domRow)) return;
    const absRow = this._absRow(domRow);
    const point = touchPoint(event);
    const col = this._column(point.x);
    this._press = { x: point.x, y: point.y, row: absRow, col: col };
    haptic();
    this._selectWord(absRow, col);
  },

  _selectWord(absRow, col) {
    const word = this._term.wordAt(this._clampRow(absRow), col);
    this._word = word;
    this._sel = select.cover(word, { row: word.row, col: word.start });
    this._paintNow();
  },

  onTouchStart(event) {
    const point = touchPoint(event);
    this._drag = { y: point.y, sent: 0 };
  },

  onTouchMove(event) {
    const point = touchPoint(event);
    const fm = this._fm || term.fontMetrics(this._fontSize);
    if (this._selecting && this._press && this._word && this._term) {
      const row = this._clampRow(this._press.row + Math.round((point.y - this._press.y) / fm.cellH));
      const col = Math.max(0, this._press.col + Math.round((point.x - this._press.x) / fm.cellW));
      this._sel = select.cover(this._word, { row: row, col: col });
      this._paintNow();
      return;
    }
    this._altDrag(point);
  },

  onTouchEnd() {
    this._selecting = false;
    this._drag = null;
    if (this._term && this._phase === 'live') {
      this.setData({ scrollable: !this._term.state().alt });
    }
  },

  _altDrag(point) {
    if (!this._term || !this._term.state().alt) return;
    const fm = this._fm || term.fontMetrics(this._fontSize);
    if (!this._drag) this._drag = { y: point.y, sent: 0 };
    const lines = Math.trunc((point.y - this._drag.y) / fm.cellH);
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
    else this._sendRaw(keys.encodeKey(down ? 'down' : 'up', this._activeMods(), state.appCursor));
  },

  // ---------------- Clipboard Actions ----------------

  onCopy(event) {
    if (!this._fresh('copy', event)) return;
    this._armKey();
    if (!this._sel || !this._term) return;
    const value = this._term.copy(this._sel.start, this._sel.end);
    this._sel = null;
    this._word = null;
    this._paintNow();
    try {
      if (typeof wx !== 'undefined' && wx.setClipboardData) {
        wx.setClipboardData({
          data: value,
          success: function () { oih.ui.toast(t('copied')).catch(function () {}); },
        });
      }
    } catch (error) { /* clipboard unavailable */ }
  },

  onCopyAll(event) {
    if (!this._fresh('copy-all', event)) return;
    this._armKey();
    if (!this._term) return;
    const value = this._term.visibleText();
    if (!value) return;
    try {
      if (typeof wx !== 'undefined' && wx.setClipboardData) {
        wx.setClipboardData({
          data: value,
          success: function () { oih.ui.toast(t('copied')).catch(function () {}); },
        });
      }
    } catch (error) { /* clipboard unavailable */ }
  },

  onPaste(event) {
    if (!this._fresh('paste', event)) return;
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

  // ---------------- Modifiers, Keys, Repeat, Combos & Symbols ----------------

  _activeMods() {
    return {
      ctrl: this._modState.ctrl > 0,
      alt: this._modState.alt > 0,
      shift: this._modState.shift > 0,
    };
  },

  _hasActiveMods() {
    return this._modState.ctrl > 0 || this._modState.alt > 0 || this._modState.shift > 0;
  },

  _resetMods(updateUi) {
    this._modState = { ctrl: 0, alt: 0, shift: 0 };
    if (updateUi) {
      this.setData({ ctrlMode: 0, altMode: 0, shiftMode: 0 });
    }
  },

  _consumeOneShotMods() {
    const patch = {};
    let changed = false;
    const names = ['ctrl', 'alt', 'shift'];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (this._modState[name] === 1) {
        this._modState[name] = 0;
        patch[name + 'Mode'] = 0;
        changed = true;
      }
    }
    if (changed) this.setData(patch);
  },

  onMod(event) {
    const name = this._dataset(event, 'key');
    if (!name || !Object.prototype.hasOwnProperty.call(this._modState, name)) return;
    if (!this._fresh('mod-' + name, event)) return;
    this._armKey();
    const now = Date.now();
    const current = this._modState[name];
    let next;
    if (current === 0) {
      next = 1; // one-shot
    } else if (current === 1 && now - (this._lastModTap[name] || 0) < MOD_DOUBLE_TAP_MS) {
      next = 2; // double-tap lock
    } else {
      next = 0; // release
    }
    this._lastModTap[name] = now;
    this._modState[name] = next;
    const patch = {};
    patch[name + 'Mode'] = next;
    this.setData(patch);
    this._keepFocus();
  },

  _emitKey(name) {
    if (!this._term) return;
    const seq = keys.encodeKey(name, this._activeMods(), this._term.state().appCursor);
    if (seq) this._sendRaw(seq);
    this._consumeOneShotMods();
    if (this._typed !== keys.INPUT_SENTINEL && this._typed !== keys.INPUT_SENTINEL_ALT) {
      this._resetInput();
    }
  },

  _stopRepeat() {
    clearTimeout(this._repeatDelay);
    clearInterval(this._repeatInterval);
    this._repeatDelay = null;
    this._repeatInterval = null;
  },

  onKey(event) {
    const name = this._dataset(event, 'key');
    if (!name || !this._term) return;
    if (!this._fresh('key-' + name, event)) return;
    this._armKey();
    this._emitKey(name);
    if (event && event.type === 'touchstart' && this._dataset(event, 'repeat') === '1') {
      const page = this;
      this._stopRepeat();
      this._repeatDelay = setTimeout(function () {
        page._repeatDelay = null;
        page._repeatInterval = setInterval(function () {
          if (page._phase !== 'live' || page.data.viewMode !== 'term') {
            page._stopRepeat();
            return;
          }
          page._emitKey(name);
        }, REPEAT_STEP_MS);
      }, REPEAT_DELAY_MS);
    }
    this._keepFocus();
  },

  onKeyEnd() {
    this._stopRepeat();
  },

  onCombo(event) {
    const name = this._dataset(event, 'combo');
    if (!name || !this._term) return;
    if (!this._fresh('combo-' + name, event)) return;
    this._armKey();
    const seq = keys.encodeCombo(name);
    if (seq) this._sendRaw(seq);
    this._consumeOneShotMods();
    if (this._typed !== keys.INPUT_SENTINEL && this._typed !== keys.INPUT_SENTINEL_ALT) {
      this._resetInput();
    }
    this._keepFocus();
  },

  onSymbol(event) {
    const sym = this._dataset(event, 'sym');
    if (!sym || !this._term) return;
    if (!this._fresh('sym-' + sym, event)) return;
    this._armKey();
    this._sendRaw(keys.encodeText(sym, this._activeMods()));
    this._consumeOneShotMods();
    if (this._typed !== keys.INPUT_SENTINEL && this._typed !== keys.INPUT_SENTINEL_ALT) {
      this._resetInput();
    }
    this._keepFocus();
  },

  // ---------------- Direct Input & Line Input Drawer ----------------

  onType(event) {
    const detail = (event && event.detail) || {};
    const raw = detail.value != null ? String(detail.value) : '';
    const keyCode = Number(detail.keyCode) || 0;
    const diff = keys.diffInput(this._typed, raw, keys.INPUT_SENTINEL);
    const mods = this._activeMods();
    const hadMods = this._hasActiveMods();

    let backspaces = diff.backspaces;
    let needReset = diff.reset || hadMods || raw.length > 80;
    if (backspaces === 0 && !diff.added && raw === '' && keyCode === 8) {
      backspaces = 1;
      needReset = true;
    }

    if (backspaces > 0) {
      this._sendRaw(repeatBackspace(backspaces));
    }
    if (diff.added) {
      this._sendRaw(keys.encodeText(diff.added, mods));
      if (hadMods) this._consumeOneShotMods();
    }

    if (needReset) {
      const next = this._resetInput();
      return { value: next, cursor: next.length };
    }
    this._typed = raw;
  },

  onEnter() {
    this._sendRaw(keys.encodeKey('enter', this._activeMods(), false));
    this._consumeOneShotMods();
    this._resetInput();
    this._schedulePaint();
  },

  onLineInput(event) {
    this.setData({ lineDraft: (event && event.detail && event.detail.value) || '' });
  },

  onSendLine(event) {
    if (!this._fresh('send-line', event)) return;
    const draft = this.data.lineDraft || '';
    if (draft) {
      this._sendRaw(keys.encodeText(draft, this._activeMods()));
      this._consumeOneShotMods();
      this.setData({ lineDraft: '' });
    }
  },

  onSendLineEnter(event) {
    if (!this._fresh('send-line-enter', event)) return;
    const draft = this.data.lineDraft || '';
    const mods = this._activeMods();
    let payload = '';
    if (draft) payload += keys.encodeText(draft, mods);
    payload += '\r';
    this._sendRaw(payload);
    this._consumeOneShotMods();
    this.setData({ lineDraft: '' });
  },

  // ---------------- Drawers & Terminal Settings ----------------

  onToggleDrawer(event) {
    const name = this._dataset(event, 'drawer');
    if (!name || !this._fresh('drawer-' + name, event)) return;
    this._armKey();
    const next = this.data.drawer === name ? '' : name;
    const patch = { drawer: next };
    if (next === 'line') {
      this._focused = false;
      patch.inputFocus = false;
      patch.lineFocus = true;
    } else if (this.data.drawer === 'line') {
      this._lineFocused = false;
      patch.lineFocus = false;
    }
    this.setData(patch);
    this._scheduleMeasure(70);
  },

  onKeysTab(event) {
    const tab = this._dataset(event, 'tab');
    if (!tab || !this._fresh('ktab-' + tab, event)) return;
    this._armKey();
    this.setData({ keysTab: tab });
    this._scheduleMeasure(50);
  },

  onFontStep(event) {
    const step = Number(this._dataset(event, 'step')) || 0;
    if (!step || !this._fresh('font-' + step, event)) return;
    this._armKey();
    const sizes = term.FONT_SIZES;
    let idx = sizes.indexOf(this._fontSize);
    if (idx < 0) idx = sizes.indexOf(term.DEFAULT_FONT_SIZE);
    const nextIdx = Math.max(0, Math.min(sizes.length - 1, idx + step));
    const nextSize = sizes[nextIdx];
    if (nextSize === this._fontSize) return;
    this._fontSize = nextSize;
    const fs = fontStyles(nextSize);
    this._fm = fs.fm;
    oih.storage.set('fontSize', nextSize).catch(function () {});
    this.setData({
      fontSize: nextSize,
      rowStyle: fs.rowStyle,
    });
    this._scheduleMeasure(50);
  },

  onToggleMouseTap(event) {
    if (!this._fresh('toggle-mouse', event)) return;
    this._armKey();
    const next = !this._mouseTap;
    this._mouseTap = next;
    oih.storage.set('mouseTap', next).catch(function () {});
    this.setData({ mouseTap: next });
  },

  onToggleBell(event) {
    if (!this._fresh('toggle-bell', event)) return;
    this._armKey();
    const next = !this._bellHaptic;
    this._bellHaptic = next;
    oih.storage.set('bellHaptic', next).catch(function () {});
    this.setData({ bellHaptic: next });
  },

  onClearTerm(event) {
    if (!this._fresh('clear-term', event)) return;
    this._armKey();
    if (!this._term) return;
    this._term.clearScrollback();
    this._sendRaw('\u000c');
    this._paintNow();
  },

  onResetTerm(event) {
    if (!this._fresh('reset-term', event)) return;
    this._armKey();
    if (!this._term) return;
    this._term.reset();
    this._sendRaw('\u000c');
    this._paintNow();
  },

  // ---------------- SFTP File Browser & Operations ----------------

  _ensureSftp() {
    const page = this;
    if (this._sftp && !this._sftp.isClosed()) {
      return Promise.resolve(this._sftp);
    }
    if (this._sftpOpening) return this._sftpOpening;
    if (!this._client || this._phase !== 'live') {
      return Promise.reject(new Error(t('closed')));
    }
    this._sftpOpening = this._client
      .openSubsystem('sftp')
      .then(function (channel) {
        if (page._stopped || page._phase !== 'live') {
          channel.close();
          throw new Error(t('closed'));
        }
        const client = sftp.createSftp(channel);
        return client.init().then(function () {
          page._sftp = client;
          page._sftpOpening = null;
          page.setData({ sftpReady: true });
          return client;
        });
      })
      .catch(function (error) {
        page._sftpOpening = null;
        throw error;
      });
    return this._sftpOpening;
  },

  _openSftpView() {
    const page = this;
    this.setData({ sftpLoading: true, sftpError: '' });
    this._ensureSftp()
      .then(function (client) {
        if (page._stopped) return;
        if (page.data.sftpHome) {
          return page._loadSftpDir(page.data.sftpPath || page.data.sftpHome);
        }
        return client.realpath('.').then(function (home) {
          if (page._stopped) return;
          const resolved = home || '/';
          page.setData({ sftpHome: resolved, sftpPath: resolved });
          return page._loadSftpDir(resolved);
        });
      })
      .catch(function (error) {
        if (page._stopped) return;
        page.setData({ sftpLoading: false, sftpError: messageOf(error) });
      });
  },

  _renderSftpEntries() {
    const labels = this.data.t || {};
    const showHidden = this.data.sftpShowHidden;
    const raw = this._sftpAllEntries || [];
    const list = [];
    for (let i = 0; i < raw.length; i++) {
      const e = raw[i];
      if (!showHidden && e.name.charAt(0) === '.') continue;
      const parts = [];
      if (!e.isDir) parts.push(sftp.formatBytes(e.size));
      if (e.permText) parts.push(e.permText);
      const dt = sftp.formatDate(e.mtime);
      if (dt) parts.push(dt);
      list.push({
        name: e.name,
        path: e.path,
        isDir: e.isDir,
        isSymlink: e.isSymlink,
        size: e.size,
        kind: e.kind,
        permOctal: e.permOctal || '',
        badge: badgeForKind(e.kind, labels),
        metaText: parts.join(' · '),
      });
    }
    this.setData({ sftpEntries: list });
  },

  _loadSftpDir(dirPath) {
    const page = this;
    const target = dirPath || '/';
    this.setData({
      sftpLoading: true,
      sftpError: '',
      sftpPath: target,
      sftpCrumbs: sftp.breadcrumbs(target),
    });
    return this._ensureSftp()
      .then(function (client) {
        return client.list(target);
      })
      .then(function (entries) {
        if (page._stopped) return;
        page._sftpAllEntries = entries || [];
        page.setData({
          sftpLoading: false,
          sftpError: '',
          sftpPath: target,
          sftpCrumbs: sftp.breadcrumbs(target),
        });
        page._renderSftpEntries();
      })
      .catch(function (error) {
        if (page._stopped) return;
        page.setData({ sftpLoading: false, sftpError: messageOf(error) });
      });
  },

  onSftpRefresh() {
    if (this.data.sftpLoading) return;
    if (!this._sftp || this._sftp.isClosed()) {
      this._openSftpView();
    } else {
      this._loadSftpDir(this.data.sftpPath || '/');
    }
  },

  onSftpJumpPath(event) {
    const path = this._dataset(event, 'path') || '/';
    this._loadSftpDir(path);
  },

  onSftpGoUp() {
    this._loadSftpDir(sftp.parentPath(this.data.sftpPath));
  },

  onSftpGoHome() {
    this._loadSftpDir(this.data.sftpHome || '/');
  },

  onSftpToggleHidden() {
    this.setData({ sftpShowHidden: !this.data.sftpShowHidden });
    this._renderSftpEntries();
  },

  onSftpTapEntry(event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const path = ds.path;
    if (!path) return;
    if (ds.dir) {
      this._loadSftpDir(path);
      return;
    }
    if (ds.symlink) {
      const page = this;
      this._ensureSftp()
        .then(function (client) { return client.stat(path); })
        .then(function (attrs) {
          if (page._stopped) return;
          if (attrs && attrs.isDir) {
            page._loadSftpDir(path);
          } else {
            const kind = sftp.fileKind({ name: ds.name, isDir: false, isSymlink: false });
            if (kind === 'text' || kind === 'image') {
              page._openSftpPreview(path, ds.name, kind, (attrs && attrs.size) || Number(ds.size) || 0);
            } else {
              page._downloadSftpFile(path, ds.name, (attrs && attrs.size) || Number(ds.size) || 0);
            }
          }
        })
        .catch(function (error) {
          if (!page._stopped) oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
        });
      return;
    }
    const kind = ds.kind || 'file';
    const size = Number(ds.size) || 0;
    if (kind === 'text' || kind === 'image') {
      this._openSftpPreview(path, ds.name, kind, size);
    } else {
      this._downloadSftpFile(path, ds.name, size);
    }
  },

  onSftpPreviewEntry(event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    if (!ds.path) return;
    this._openSftpPreview(ds.path, ds.name, ds.kind, Number(ds.size) || 0);
  },

  _openSftpPreview(path, name, kind, size) {
    const limit = kind === 'image' ? MAX_IMAGE_PREVIEW : MAX_TEXT_PREVIEW;
    if (size > limit) {
      oih.ui.toast(t('sftpTooLargePreview'), { error: true }).catch(function () {});
      return;
    }
    const page = this;
    this._sftpPreviewBytes = null;
    this.setData({
      sftpPreviewOpen: true,
      sftpPreviewLoading: true,
      sftpPreviewSaving: false,
      sftpPreviewName: name || path,
      sftpPreviewPath: path,
      sftpPreviewSize: size,
      sftpPreviewImgSrc: '',
      sftpPreviewIsText: false,
      sftpPreviewText: '',
    });
    this._ensureSftp()
      .then(function (client) {
        return client.readFile(path, { maxBytes: limit, totalSize: size });
      })
      .then(function (bytes) {
        if (page._stopped || !page.data.sftpPreviewOpen) return;
        page._sftpPreviewBytes = bytes;
        if (kind === 'image') {
          page.setData({
            sftpPreviewLoading: false,
            sftpPreviewImgSrc: sftp.imageDataUrl(bytes, name),
          });
        } else {
          page.setData({
            sftpPreviewLoading: false,
            sftpPreviewIsText: true,
            sftpPreviewText: sftp.decodeUtf8(bytes),
          });
        }
      })
      .catch(function (error) {
        if (page._stopped) return;
        page.setData({ sftpPreviewLoading: false });
        oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
      });
  },

  onSftpClosePreview() {
    this._sftpPreviewBytes = null;
    this.setData({
      sftpPreviewOpen: false,
      sftpPreviewLoading: false,
      sftpPreviewSaving: false,
      sftpPreviewImgSrc: '',
      sftpPreviewIsText: false,
      sftpPreviewText: '',
    });
  },

  onSftpPreviewInput(event) {
    this.setData({ sftpPreviewText: (event && event.detail && event.detail.value) || '' });
  },

  onSftpSavePreviewText() {
    if (this.data.sftpPreviewSaving || !this.data.sftpPreviewPath) return;
    const page = this;
    const path = this.data.sftpPreviewPath;
    const bytes = sftp.utf8(this.data.sftpPreviewText || '');
    this.setData({ sftpPreviewSaving: true });
    this._ensureSftp()
      .then(function (client) {
        return client.writeFile(path, bytes);
      })
      .then(function () {
        if (page._stopped) return;
        page.setData({ sftpPreviewSaving: false, sftpPreviewSize: bytes.length });
        oih.ui.toast(t('sftpSaved')).catch(function () {});
        page._loadSftpDir(page.data.sftpPath);
      })
      .catch(function (error) {
        if (page._stopped) return;
        page.setData({ sftpPreviewSaving: false });
        oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
      });
  },

  onSftpCopyPreviewText() {
    oih.ui.copy(this.data.sftpPreviewText || '').then(function () {
      oih.ui.toast(t('copied')).catch(function () {});
    }).catch(function () {});
  },

  onSftpSavePreviewImage() {
    const bytes = this._sftpPreviewBytes;
    const fsMgr = typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    const saveAlbum = typeof wx !== 'undefined' ? wx.saveImageToPhotosAlbum : null;
    const userDir = typeof wx !== 'undefined' && wx.env && wx.env.USER_DATA_PATH;
    if (!bytes || !fsMgr || typeof fsMgr.writeFile !== 'function' || typeof saveAlbum !== 'function' || !userDir) {
      oih.ui.toast(t('sftpUnsupportedFileApi'), { error: true }).catch(function () {});
      return;
    }
    const ext = sftp.extOf(this.data.sftpPreviewName) || 'png';
    const filePath = userDir + '/sftp_' + Date.now() + '.' + ext;
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    fsMgr.writeFile({
      filePath: filePath,
      data: buf,
      success: function () {
        saveAlbum({
          filePath: filePath,
          success: function () { oih.ui.toast(t('sftpSavedAlbum')).catch(function () {}); },
          fail: function (err) { oih.ui.toast(messageOf(err), { error: true }).catch(function () {}); },
        });
      },
      fail: function (err) { oih.ui.toast(messageOf(err), { error: true }).catch(function () {}); },
    });
  },

  onSftpDownloadEntry(event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    if (!ds.path) return;
    this._downloadSftpFile(ds.path, ds.name, Number(ds.size) || 0);
  },

  _downloadSftpFile(remotePath, name, size) {
    if (this.data.sftpBusyText) return;
    if (size > MAX_DOWNLOAD_BYTES) {
      oih.ui.toast(t('sftpTooLargeDownload'), { error: true }).catch(function () {});
      return;
    }
    const fsMgr = typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    const userDir = typeof wx !== 'undefined' && wx.env && wx.env.USER_DATA_PATH;
    if (!fsMgr || typeof fsMgr.writeFile !== 'function' || !userDir) {
      oih.ui.toast(t('sftpUnsupportedFileApi'), { error: true }).catch(function () {});
      return;
    }
    const page = this;
    const labelName = name || remotePath.split('/').pop() || 'file';
    let lastPct = -1;
    this.setData({ sftpBusyText: t('sftpDownloading') + ' ' + labelName });

    this._ensureSftp()
      .then(function (client) {
        return client.readFile(remotePath, {
          maxBytes: MAX_DOWNLOAD_BYTES,
          totalSize: size,
          onProgress: function (done, total) {
            const pct = total > 0 ? Math.min(100, Math.round((done * 100) / total)) : 0;
            if (pct !== lastPct && (pct === 100 || pct - lastPct >= 5)) {
              lastPct = pct;
              page.setData({
                sftpBusyText: t('sftpDownloading') + ' ' + labelName + ' (' + pct + '%)',
              });
            }
          },
        });
      })
      .then(function (bytes) {
        if (page._stopped) return;
        const localPath = userDir + '/' + Date.now() + '_' + safeLocalName(labelName);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        return new Promise(function (resolve, reject) {
          fsMgr.writeFile({
            filePath: localPath,
            data: buf,
            success: function () { resolve(localPath); },
            fail: function (err) { reject(new Error(messageOf(err))); },
          });
        });
      })
      .then(function (localPath) {
        if (page._stopped || !localPath) return;
        page.setData({ sftpBusyText: '' });
        if (typeof wx !== 'undefined' && typeof wx.openDocument === 'function') {
          wx.openDocument({
            filePath: localPath,
            showMenu: true,
            success: function () {},
            fail: function () {
              oih.ui.toast(t('sftpDownloaded') + ': ' + labelName).catch(function () {});
            },
          });
        } else {
          oih.ui.toast(t('sftpDownloaded') + ': ' + labelName).catch(function () {});
        }
      })
      .catch(function (error) {
        if (page._stopped) return;
        page.setData({ sftpBusyText: '' });
        oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
      });
  },

  onSftpUpload() {
    if (this.data.sftpBusyText) return;
    const choose = typeof wx !== 'undefined' ? wx.chooseMessageFile : null;
    const fsMgr = typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    if (typeof choose !== 'function' || !fsMgr || typeof fsMgr.readFile !== 'function') {
      oih.ui.toast(t('sftpUnsupportedFileApi'), { error: true }).catch(function () {});
      return;
    }
    const page = this;
    choose({
      count: 5,
      type: 'all',
      success: function (picked) {
        const files = picked && picked.tempFiles ? picked.tempFiles : [];
        if (!files.length) return;
        page._uploadPickedFiles(files, fsMgr);
      },
    });
  },

  _uploadPickedFiles(files, fsMgr) {
    const page = this;
    const targetDir = this.data.sftpPath || '/';
    let index = 0;

    function next() {
      if (page._stopped) return Promise.resolve();
      if (index >= files.length) {
        page.setData({ sftpBusyText: '' });
        oih.ui.toast(t('sftpUploaded')).catch(function () {});
        return page._loadSftpDir(targetDir);
      }
      const file = files[index++];
      if (!file || !file.path) return next();
      const rawName = file.name || file.path.split('/').pop() || ('file_' + Date.now());
      const cleanName = rawName.replace(/[\\/]/g, '_');
      const destPath = sftp.joinPath(targetDir, cleanName);
      const prefix = files.length > 1 ? '[' + index + '/' + files.length + '] ' : '';
      let lastPct = -1;
      page.setData({ sftpBusyText: t('sftpUploading') + ' ' + prefix + cleanName });

      return new Promise(function (resolve, reject) {
        fsMgr.readFile({
          filePath: file.path,
          success: function (res) { resolve(res.data); },
          fail: function (err) { reject(new Error(messageOf(err))); },
        });
      })
        .then(function (data) {
          return page._ensureSftp().then(function (client) {
            return client.writeFile(destPath, data, {
              onProgress: function (done, total) {
                const pct = total > 0 ? Math.min(100, Math.round((done * 100) / total)) : 100;
                if (pct !== lastPct && (pct === 100 || pct - lastPct >= 5)) {
                  lastPct = pct;
                  page.setData({
                    sftpBusyText: t('sftpUploading') + ' ' + prefix + cleanName + ' (' + pct + '%)',
                  });
                }
              },
            });
          });
        })
        .then(next);
    }

    next().catch(function (error) {
      if (page._stopped) return;
      page.setData({ sftpBusyText: '' });
      oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
    });
  },

  onSftpOpenMkdir() {
    this._sftpDialogTarget = '';
    this.setData({
      sftpDialogMode: 'mkdir',
      sftpDialogTitle: t('sftpNewFolder'),
      sftpDialogValue: '',
      sftpDialogPh: t('sftpFolderPh'),
      sftpDialogBody: '',
      sftpDialogBusy: false,
    });
  },

  onSftpOpenNewFile() {
    this._sftpDialogTarget = '';
    this.setData({
      sftpDialogMode: 'newfile',
      sftpDialogTitle: t('sftpNewFile'),
      sftpDialogValue: 'untitled.txt',
      sftpDialogPh: t('sftpFilePh'),
      sftpDialogBody: '',
      sftpDialogBusy: false,
    });
  },

  onSftpOpenRename(event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    if (!ds.path) return;
    this._sftpDialogTarget = ds.path;
    this.setData({
      sftpDialogMode: 'rename',
      sftpDialogTitle: t('sftpRename'),
      sftpDialogValue: ds.name || '',
      sftpDialogPh: t('sftpRenamePh'),
      sftpDialogBody: '',
      sftpDialogBusy: false,
    });
  },

  onSftpOpenChmod(event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    if (!ds.path) return;
    this._sftpDialogTarget = ds.path;
    this.setData({
      sftpDialogMode: 'chmod',
      sftpDialogTitle: t('sftpChmod') + ': ' + (ds.name || ds.path),
      sftpDialogValue: ds.mode || '644',
      sftpDialogPh: t('sftpModePh'),
      sftpDialogBody: '',
      sftpDialogBusy: false,
    });
  },

  onSftpOpenGoto() {
    this._sftpDialogTarget = '';
    this.setData({
      sftpDialogMode: 'goto',
      sftpDialogTitle: t('sftpGoto'),
      sftpDialogValue: this.data.sftpPath || '/',
      sftpDialogPh: t('sftpGotoPh'),
      sftpDialogBody: '',
      sftpDialogBusy: false,
    });
  },

  onSftpDialogValue(event) {
    this.setData({ sftpDialogValue: (event && event.detail && event.detail.value) || '' });
  },

  onSftpDialogBody(event) {
    this.setData({ sftpDialogBody: (event && event.detail && event.detail.value) || '' });
  },

  onSftpModePreset(event) {
    const mode = this._dataset(event, 'mode');
    if (mode) this.setData({ sftpDialogValue: mode });
  },

  onSftpDialogCancel() {
    this.setData({ sftpDialogMode: '', sftpDialogBusy: false });
  },

  onSftpDialogConfirm() {
    if (this.data.sftpDialogBusy) return;
    const page = this;
    const mode = this.data.sftpDialogMode;
    const value = String(this.data.sftpDialogValue || '').trim();

    if (mode === 'mkdir' || mode === 'newfile') {
      if (!sftp.isValidSegment(value)) {
        oih.ui.toast(t('sftpInvalidName'), { error: true }).catch(function () {});
        return;
      }
      const dest = sftp.joinPath(this.data.sftpPath, value);
      this.setData({ sftpDialogBusy: true });
      this._ensureSftp()
        .then(function (client) {
          if (mode === 'mkdir') return client.mkdir(dest);
          return client.writeFile(dest, sftp.utf8(page.data.sftpDialogBody || ''));
        })
        .then(function () {
          if (page._stopped) return;
          page.setData({ sftpDialogMode: '', sftpDialogBusy: false });
          return page._loadSftpDir(page.data.sftpPath);
        })
        .catch(function (error) {
          if (page._stopped) return;
          page.setData({ sftpDialogBusy: false });
          oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
        });
      return;
    }

    if (mode === 'rename') {
      if (!value) {
        oih.ui.toast(t('sftpInvalidName'), { error: true }).catch(function () {});
        return;
      }
      const fromPath = this._sftpDialogTarget;
      let toPath;
      if (value.charAt(0) === '/') {
        toPath = value;
      } else {
        if (!sftp.isValidSegment(value)) {
          oih.ui.toast(t('sftpInvalidName'), { error: true }).catch(function () {});
          return;
        }
        toPath = sftp.joinPath(sftp.parentPath(fromPath), value);
      }
      if (toPath === fromPath) {
        this.setData({ sftpDialogMode: '', sftpDialogBusy: false });
        return;
      }
      this.setData({ sftpDialogBusy: true });
      this._ensureSftp()
        .then(function (client) { return client.rename(fromPath, toPath); })
        .then(function () {
          if (page._stopped) return;
          page.setData({ sftpDialogMode: '', sftpDialogBusy: false });
          return page._loadSftpDir(page.data.sftpPath);
        })
        .catch(function (error) {
          if (page._stopped) return;
          page.setData({ sftpDialogBusy: false });
          oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
        });
      return;
    }

    if (mode === 'chmod') {
      const octal = sftp.parseOctalMode(value);
      if (octal == null) {
        oih.ui.toast(t('sftpInvalidMode'), { error: true }).catch(function () {});
        return;
      }
      const target = this._sftpDialogTarget;
      this.setData({ sftpDialogBusy: true });
      this._ensureSftp()
        .then(function (client) { return client.chmod(target, octal); })
        .then(function () {
          if (page._stopped) return;
          page.setData({ sftpDialogMode: '', sftpDialogBusy: false });
          return page._loadSftpDir(page.data.sftpPath);
        })
        .catch(function (error) {
          if (page._stopped) return;
          page.setData({ sftpDialogBusy: false });
          oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
        });
      return;
    }

    if (mode === 'goto') {
      if (!value) {
        this.setData({ sftpDialogMode: '', sftpDialogBusy: false });
        return;
      }
      let target = value;
      if (target === '~') target = this.data.sftpHome || '/';
      else if (target.indexOf('~/') === 0) target = sftp.joinPath(this.data.sftpHome || '/', target.slice(2));
      else if (target.charAt(0) !== '/') target = sftp.joinPath(this.data.sftpPath || '/', target);
      this.setData({ sftpDialogBusy: true });
      this._ensureSftp()
        .then(function (client) { return client.realpath(target); })
        .then(function (resolved) {
          if (page._stopped) return;
          page.setData({ sftpDialogMode: '', sftpDialogBusy: false });
          return page._loadSftpDir(resolved || target);
        })
        .catch(function (error) {
          if (page._stopped) return;
          page.setData({ sftpDialogBusy: false });
          oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
        });
    }
  },

  onSftpDeleteEntry(event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    if (!ds.path) return;
    const isDir = Boolean(ds.dir) && !Boolean(ds.symlink);
    const page = this;
    const prompt = (isDir ? t('sftpConfirmDelDir') : t('sftpConfirmDelFile')) + '\n' + (ds.name || ds.path);

    function performDelete() {
      page.setData({ sftpBusyText: t('sftpDelete') + ' ' + (ds.name || ds.path) + '...' });
      page._ensureSftp()
        .then(function (client) {
          return isDir ? client.removeRecursive(ds.path) : client.remove(ds.path);
        })
        .then(function () {
          if (page._stopped) return;
          page.setData({ sftpBusyText: '' });
          return page._loadSftpDir(page.data.sftpPath);
        })
        .catch(function (error) {
          if (page._stopped) return;
          page.setData({ sftpBusyText: '' });
          oih.ui.toast(messageOf(error), { error: true }).catch(function () {});
        });
    }

    if (typeof wx !== 'undefined' && typeof wx.showModal === 'function') {
      wx.showModal({
        title: t('sftpConfirmDelTitle'),
        content: prompt,
        success: function (choice) {
          if (choice && choice.confirm) performDelete();
        },
      });
    } else {
      performDelete();
    }
  },

  onSftpCdTerminal(event) {
    const path = this._dataset(event, 'path');
    if (!path || this._phase !== 'live') return;
    this._sendRaw('cd ' + shellQuote(path) + '\r');
    this.setData({ viewMode: 'term' });
    this._scheduleMeasure(60);
  },

  onSftpCopyPath(event) {
    const path = this._dataset(event, 'path');
    if (!path) return;
    oih.ui.copy(path).then(function () {
      oih.ui.toast(t('copied')).catch(function () {});
    }).catch(function () {});
  },
});
