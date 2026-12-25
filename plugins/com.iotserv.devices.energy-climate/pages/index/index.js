'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var energy = require('../../utils/energy_client.js');

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  settings: { en: 'Connection', zh: '连接' },
  connect: { en: 'Connect & Read', zh: '连接并读取' }
};

Page({
  data: {
    style: '',
    t: {},
    error: '',
    host: '',
    port: '80',
    flavor: 'auto',
    status: null,
    coapPath: '/.well-known/core',
    coapPayload: '',
    coapOut: '',
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = energy.inferTarget(oih.endpoint || {}, this._link, {});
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
    return energy.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 80,
      flavor: this.data.flavor
    });
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ error: '' });
    energy.getStatus(this._link, this._net, t).then(function (st) {
      self.setData({ status: st, flavor: st.flavor });
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  },

  onToggleSocket: function () {
    var self = this;
    var next = !(this.data.status && this.data.status.powerOn);
    energy.setSwitch(this._link, this._net, this._target(), next, '')
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onEv: function (e) {
    var self = this;
    energy.controlEvCharger(this._net, this._target(), e.currentTarget.dataset.act)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onDaikin: function (e) {
    var self = this;
    var pow = e.currentTarget.dataset.pow === '1';
    var mode = e.currentTarget.dataset.mode;
    energy.setDaikinClimate(this._net, this._target(), { power: pow, mode: mode, targetTemp: mode === 'heat' ? 22 : 24 })
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onCoap: function (e) {
    var self = this;
    energy.coapRequest(this._link, this._target(), {
      method: e.currentTarget.dataset.method,
      path: this.data.coapPath,
      payload: this.data.coapPayload
    }).then(function (res) {
      self.setData({ coapOut: '[' + res.code + '] ' + res.payloadText });
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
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
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
