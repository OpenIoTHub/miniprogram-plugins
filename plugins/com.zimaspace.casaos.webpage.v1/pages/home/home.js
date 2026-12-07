const oih = require('../../utils/oih.js');
const api = require('../../utils/api.js');
const client = require('../../utils/client.js');
const text = require('../../utils/text.js');

function t(key) {
  return oih.localize(text.texts[key] || key);
}

Page({
  data: {
    style: '',
    tab: 'apps',
    tabs: [],
    error: '',
    apps: [],
    store: [],
    shownStore: [],
    query: '',
    files: [],
    path: '',
    shortcuts: [],
    system: null,
    version: [],
    usb: false,
    labels: {},
  },

  onLoad() {
    const which = api.variant;
    this._path = api.homePath(which);
    this.setData({
      style: oih.themeStyle(),
      path: this._path,
      shortcuts: api.shortcuts(which).map((item) => ({ key: item[0], path: item[1], label: t(item[0]) })),
      labels: {
        start: t('start'), stop: t('stop'), restart: t('restart'), upgrade: t('upgrade'),
        remove: t('remove'), install: t('install'), installed: t('installed'),
        search: t('search'), open: t('open'), cpu: t('cpu'), memory: t('memory'),
        disk: t('disk'), version: t('version'), usb: t('usb'), powerOff: t('powerOff'),
        up: t('up'), empty: t('empty'),
      },
      tabs: ['apps', 'store', 'files', 'system', 'settings'].map((id) => ({ id: id, label: t(id) })),
    });
    this.reload();
  },

  onShow() {
    this._visible = true;
    this._arm();
  },
  onHide() { this._visible = false; this._disarm(); },
  onUnload() { this._visible = false; this._disarm(); },

  onTab(event) {
    this.setData({ tab: event.currentTarget.dataset.id, error: '' });
    this.reload();
  },

  reload() {
    const tab = this.data.tab;
    const run = tab === 'apps' ? this._apps()
      : tab === 'store' ? this._store()
      : tab === 'files' ? this._files(this._path)
      : tab === 'system' ? this._system()
      : Promise.resolve();
    return run.catch((error) => this.setData({ error: error.message || String(error) }));
  },

  _apps() { return client.apps().then((apps) => this.setData({ apps: apps, error: '' })); },
  _store() {
    return client.store().then((store) => {
      this._storeAll = store;
      this.setData({ store: store, shownStore: this._filter(store, this.data.query), error: '' });
    });
  },
  _files(path) {
    this._path = path;
    return client.files(path).then((files) => this.setData({ files: files, path: path, error: '' }));
  },
  _system() {
    return Promise.all([client.utilization(), client.version()]).then((pair) => {
      this.setData({
        system: pair[0],
        version: pair[1].map((row) => ({ key: row[0], label: t(row[0]), value: row[1] })),
        error: '',
      });
    });
  },

  onSearch(event) {
    const query = event.detail.value || '';
    this.setData({ query: query, shownStore: this._filter(this._storeAll || [], query) });
  },
  _filter(list, query) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return list;
    return list.filter((item) => item.name.toLowerCase().indexOf(needle) >= 0 || item.category.toLowerCase().indexOf(needle) >= 0);
  },

  onApp(event) {
    const action = event.currentTarget.dataset.action;
    const name = event.currentTarget.dataset.name;
    const port = Number(event.currentTarget.dataset.port);
    if (action === 'open') {
      client.openPort(port).catch((error) => oih.ui.toast(error.message, { error: true }));
      return;
    }
    const go = action === 'remove'
      ? this._confirm(name).then((ok) => ok && client.removeApp(name))
      : action === 'upgrade' ? client.upgradeApp(name)
      : client.setAppStatus(name, action);
    Promise.resolve(go).then((value) => {
      if (value === false) return;
      oih.ui.toast(t('done'));
      return this._apps();
    }).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onInstall(event) {
    client.installStore(event.currentTarget.dataset.name).then(() => {
      oih.ui.toast(t('done'));
      return this._store();
    }).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onShortcut(event) { this._files(event.currentTarget.dataset.path).catch((error) => this.setData({ error: error.message })); },
  onUp() {
    const path = this._path || '/';
    if (path === '/' || path === api.homePath(api.variant)) return;
    const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
    const idx = trimmed.lastIndexOf('/');
    this._files(idx <= 0 ? '/' : trimmed.slice(0, idx)).catch((error) => this.setData({ error: error.message }));
  },
  onFile(event) {
    const item = this.data.files[event.currentTarget.dataset.index];
    if (!item) return;
    if (item.isDir) {
      this._files(item.path).catch((error) => this.setData({ error: error.message }));
      return;
    }
    const kind = api.kindOf(item.name);
    if (kind === 'file') {
      oih.ui.toast(t('noPreview'));
      return;
    }
    const path = kind === 'image'
      ? api.imagePath(item.path, client.token(), api.variant)
      : api.videoPath(item.path, client.token(), api.variant);
    wx.navigateTo({
      url: '/pages/preview/preview?kind=' + kind + '&src=' + encodeURIComponent(oih.device.url(path)) + '&title=' + encodeURIComponent(item.name),
    });
  },
  onDelete(event) {
    const item = this.data.files[event.currentTarget.dataset.index];
    if (!item) return;
    this._confirm(item.name).then((ok) => {
      if (!ok) return;
      return client.deleteFiles([item.path]).then(() => this._files(this._path));
    }).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onUsb(event) {
    const on = Boolean(event.detail.value);
    this.setData({ usb: on });
    client.usb(on).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
  onPower(event) {
    const kind = event.currentTarget.dataset.kind;
    this._confirm(t(kind === 'off' ? 'powerOff' : 'restart')).then((ok) => {
      if (!ok) return;
      return client.power(kind).then(() => oih.ui.toast(t('done')));
    }).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  _confirm(content) {
    return new Promise((resolve) => {
      wx.showModal({ title: t('confirm'), content: content, success: (result) => resolve(Boolean(result.confirm)) });
    });
  },

  _arm() {
    if (this._timer || !this._visible) return;
    this._timer = setInterval(() => {
      if (this.data.tab === 'apps' || this.data.tab === 'system') this.reload();
    }, this.data.tab === 'system' ? 3000 : 5000);
  },
  _disarm() {
    if (!this._timer) return;
    clearInterval(this._timer);
    this._timer = null;
  },
});
