const oih = require('../../utils/oih.js');
const rpc = require('../../utils/rpc.js');
const text = require('../../utils/text.js');

const POLL_MS = 2000;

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
    error: '',
    loaded: false,
    url: '',
    secret: '',
    urlHint: '',
    addLabel: '',
    secretLabel: '',
    speeds: '',
    tab: 'active',
    tabs: [],
    tasks: [],
    empty: '',
    pauseLabel: '',
    resumeLabel: '',
    removeLabel: '',
  },

  onLoad(query) {
    this._ticket = 0;
    this._visible = false;
    this._snapshot = null;
    oih
      .ready(query)
      .then(() => {
        this._ready = true;
        oih.ui.setTitle('Aria2').catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          urlHint: t('urlHint'),
          addLabel: t('add'),
          secretLabel: t('secret'),
          empty: t('empty'),
          pauseLabel: t('pause'),
          resumeLabel: t('resume'),
          removeLabel: t('remove'),
        });
        this._paint();
        this.refresh();
        this._arm();
      })
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  onShow() {
    this._visible = true;
    this._arm();
  },

  onHide() {
    this._visible = false;
    this._disarm();
  },

  onUnload() {
    this._visible = false;
    this._disarm();
    this._ticket += 1;
  },

  onPullDownRefresh() {
    const done = this._ready ? this.refresh() : Promise.resolve();
    done.then(
      () => wx.stopPullDownRefresh(),
      () => wx.stopPullDownRefresh(),
    );
  },

  onUrl(event) {
    this.setData({ url: event.detail.value });
  },

  onSecret(event) {
    this.setData({ secret: event.detail.value });
  },

  onTab(event) {
    this.setData({ tab: event.currentTarget.dataset.tab });
    this._paint();
  },

  onAdd() {
    const url = this.data.url.trim();
    if (!rpc.isDownloadUrl(url)) {
      oih.ui.toast(t('badUrl'), { error: true });
      return;
    }
    this._call('aria2.addUri', rpc.withSecret(this.data.secret, [[url]])).then((gid) => {
      if (typeof gid !== 'string' || !gid) return;
      this.setData({ url: '' });
      return this.refresh();
    });
  },

  onPause(event) {
    this._gid('aria2.pause', event);
  },

  onResume(event) {
    this._gid('aria2.unpause', event);
  },

  onRemove(event) {
    const method = event.currentTarget.dataset.kind === 'stopped'
      ? 'aria2.removeDownloadResult'
      : 'aria2.remove';
    wx.showModal({
      title: t('removeTitle'),
      content: event.currentTarget.dataset.name || event.currentTarget.dataset.gid,
      success: (result) => {
        if (result.confirm) this._gid(method, event);
      },
    });
  },

  refresh() {
    const secret = this.data.secret;
    return this._call('system.multicall', rpc.withSecret(secret, [rpc.snapshotCalls(secret)])).then((groups) => {
      if (!groups) return;
      this._snapshot = rpc.snapshotOf(groups);
      this._paint();
    }).catch((error) => {
      this.setData({ error: messageOf(error), loaded: true });
    });
  },

  _gid(method, event) {
    const gid = event.currentTarget.dataset.gid;
    if (!gid) return;
    this._call(method, rpc.withSecret(this.data.secret, [gid])).then(() => this.refresh());
  },

  _call(method, params) {
    const ticket = (this._ticket += 1);
    return oih.device
      .request('/jsonrpc', {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        dataType: 'json',
        data: rpc.requestBody(method, params),
      })
      .then((result) => {
        if (ticket !== this._ticket && method === 'system.multicall') return null;
        const data = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
        const value = rpc.resultOf(data);
        if (method === 'system.multicall' && ticket === this._ticket) this.setData({ error: '' });
        return value;
      })
      .catch((error) => {
        if (ticket !== this._ticket) return null;
        const message = messageOf(error);
        if (method === 'system.multicall') this.setData({ error: message, loaded: true });
        else oih.ui.toast(message, { error: true });
        return null;
      });
  },

  _paint() {
    const snapshot = this._snapshot || { down: '', up: '', active: [], waiting: [], stopped: [] };
    const tab = this.data.tab;
    const list = snapshot[tab] || [];
    const speeds = this._ready
      ? t('speeds').replace('{down}', snapshot.down || '0 B/s').replace('{up}', snapshot.up || '0 B/s')
      : '';
    this.setData({
      speeds: speeds,
      tasks: list,
      loaded: this._snapshot !== null || this.data.loaded,
      tabs: [
        { id: 'active', label: t('active') + ' ' + snapshot.active.length, selected: tab === 'active' },
        { id: 'waiting', label: t('waiting') + ' ' + snapshot.waiting.length, selected: tab === 'waiting' },
        { id: 'stopped', label: t('stopped') + ' ' + snapshot.stopped.length, selected: tab === 'stopped' },
      ],
    });
  },

  _arm() {
    if (!this._ready || !this._visible || this._timer) return;
    this._timer = setInterval(() => {
      if (this._ready) this.refresh();
    }, POLL_MS);
  },

  _disarm() {
    if (!this._timer) return;
    clearInterval(this._timer);
    this._timer = null;
  },
});
