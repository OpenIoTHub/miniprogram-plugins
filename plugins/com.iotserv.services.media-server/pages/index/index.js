'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var mediaClient = require('../../utils/media_client.js');

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  tabRemote: { en: 'Remote', zh: '遥控器' },
  tabLibrary: { en: 'Library', zh: '媒体库' },
  tabSettings: { en: 'Connection', zh: '连接' },
  search: { en: 'Search / Browse', zh: '搜索与浏览' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'remote',
    busy: false,
    error: '',
    host: '',
    port: '8096',
    flavor: 'auto',
    token: '',
    username: '',
    password: '',
    searchQuery: '',
    status: null,
    items: [],
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = mediaClient.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 8096),
      flavor: target.flavor || 'auto',
      tab: target.host ? 'remote' : 'settings'
    });
    if (target.host) this.onRefresh();
  },

  onUnload: function () { if (this._net) this._net.close(); },
  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return {
      host: this.data.host.trim(),
      realHost: this.data.host.trim(),
      port: Number(this.data.port) || 8096,
      flavor: this.data.flavor,
      token: this.data.token.trim(),
      username: this.data.username.trim(),
      password: this.data.password
    };
  },

  onConnect: function () {
    this.setData({ flavor: 'auto', tab: 'remote' });
    this.onRefresh();
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    mediaClient.getStatus(this._link, this._net, t).then(function (st) {
      self.setData({ busy: false, status: st, flavor: st.flavor });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onPlayback: function (e) {
    var self = this;
    mediaClient.controlPlayback(this._link, this._net, this._target(), e.currentTarget.dataset.act, {})
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onNav: function (e) {
    var self = this;
    mediaClient.navigateKodi(this._link, this._net, this._target(), e.currentTarget.dataset.key)
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onSearch: function () {
    var self = this;
    mediaClient.searchLibrary(this._link, this._net, this._target(), this.data.searchQuery)
      .then(function (list) { self.setData({ items: list }); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: (this.data.status && this.data.status.name) || t.host,
      hints: { host: t.host, port: t.port, flavor: t.flavor },
      keys: [['host', 'port']]
    }).then(function (res) {
      self.setData({ savedId: res.record.id });
      if (t.token || t.username || t.password) {
        return self._link.config.device(res.record.id).set('creds', {
          token: t.token,
          username: t.username,
          password: t.password
        });
      }
    }).then(function () {
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
