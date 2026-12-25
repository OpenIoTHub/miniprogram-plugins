'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var records = require('../../utils/libs/records/records.js');
var upsClient = require('../../utils/ups_client.js');

var TEXTS = {
  battery: { en: 'Battery', zh: '电池电量' },
  load: { en: 'Load', zh: '当前负载' },
  runtime: { en: 'Est. Runtime', zh: '预计续航' },
  voltage: { en: 'In / Out V', zh: '输入/输出电压' },
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  settings: { en: 'UPS Server & NUT Credentials', zh: '连接与认证' },
  connect: { en: 'Connect & Read UPS', zh: '连接并读取' }
};

Page({
  data: {
    style: '',
    t: {},
    busy: false,
    error: '',
    host: '',
    port: '3493',
    upsName: '',
    username: '',
    password: '',
    ups: null,
    runtimeMin: '—',
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    var target = upsClient.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 3493)
    });
    if (target.host) this.onRefresh();
  },

  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return upsClient.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 3493,
      upsName: this.data.upsName.trim(),
      username: this.data.username.trim(),
      password: this.data.password
    });
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    upsClient.getStatus(this._link, t).then(function (st) {
      var rt = st.runtimeSec !== null ? (Math.round(st.runtimeSec / 6) / 10 + ' min') : '—';
      self.setData({ busy: false, ups: st, upsName: st.upsName || self.data.upsName, runtimeMin: rt });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onCmd: function (e) {
    var self = this;
    upsClient.runInstCmd(this._link, this._target(), e.currentTarget.dataset.cmd)
      .then(function () { oih.ui.toast('Command OK'); self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: (this.data.ups && this.data.ups.model) || t.host,
      hints: { host: t.host, port: t.port, upsName: t.upsName },
      keys: [['host', 'port']]
    }).then(function (res) {
      self.setData({ savedId: res.record.id });
      if (t.username || t.password) {
        return self._link.config.device(res.record.id).set('creds', { username: t.username, password: t.password });
      }
    }).then(function () {
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
