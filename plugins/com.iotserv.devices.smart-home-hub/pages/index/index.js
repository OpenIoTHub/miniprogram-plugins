'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var hub = require('../../utils/hub_client.js');

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  settings: { en: 'Connection & Token', zh: '连接与令牌' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    error: '',
    host: '',
    port: '80',
    flavor: 'auto',
    token: '',
    status: null,
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = hub.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 80),
      flavor: target.flavor || 'auto'
    });
    if (target.host) this.onRefresh();
  },

  onUnload: function () { if (this._net) this._net.close(); },
  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return hub.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 80,
      flavor: this.data.flavor,
      token: this.data.token.trim()
    });
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ error: '' });
    hub.getStatus(this._net, t).then(function (st) {
      self.setData({ status: st, flavor: st.flavor, token: st.token || self.data.token });
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  },

  onAction: function (e) {
    var self = this;
    hub.controlDevice(this._net, this._target(), e.currentTarget.dataset.act, e.currentTarget.dataset.id, 300)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onPosition: function (e) {
    var self = this;
    hub.setPosition(this._net, this._target(), Number(e.currentTarget.dataset.pos), e.currentTarget.dataset.id)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onTvKey: function (e) {
    var self = this;
    hub.sendTvKey(this._net, this._target(), e.currentTarget.dataset.key)
      .then(function () { oih.ui.toast('OK'); })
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
      if (t.token) return self._link.config.device(res.record.id).set('token', t.token);
    }).then(function () {
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
