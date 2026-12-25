'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var lighting = require('../../utils/lighting_client.js');

var TEXTS = {
  turnOn: { en: 'Turn On', zh: '开启' },
  turnOff: { en: 'Turn Off', zh: '关闭' },
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  brightness: { en: 'Brightness', zh: '亮度' },
  kelvin: { en: 'Color Temp', zh: '色温' },
  settings: { en: 'Connection & Token', zh: '连接与令牌' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    error: '',
    host: '',
    port: '9123',
    flavor: 'auto',
    token: '',
    brightness: 50,
    kelvin: 4500,
    light: null,
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = lighting.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 9123),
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
    return lighting.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 9123,
      flavor: this.data.flavor,
      token: this.data.token.trim()
    });
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ error: '' });
    lighting.getStatus(this._link, this._net, t).then(function (st) {
      self.setData({
        light: st,
        flavor: st.flavor,
        brightness: st.brightness || 0,
        kelvin: st.kelvin || 4500
      });
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  },

  onPairNanoleaf: function () {
    var self = this;
    lighting.pairNanoleaf(this._net, this._target()).then(function (res) {
      self.setData({ token: res.authToken });
      oih.ui.toast('Paired!');
      self.onRefresh();
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  },

  onToggle: function () {
    var self = this;
    var next = !(this.data.light && this.data.light.on);
    lighting.setLight(this._link, this._net, this._target(), { on: next })
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onToggleSub: function (e) {
    var self = this;
    var id = e.currentTarget.dataset.id;
    var next = !e.currentTarget.dataset.on;
    lighting.setLight(this._link, this._net, this._target(), { on: next, subId: id })
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onBrightness: function (e) {
    var self = this;
    var val = Number(e.detail.value);
    this.setData({ brightness: val });
    lighting.setLight(this._link, this._net, this._target(), { on: val > 0, brightness: val })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onKelvin: function (e) {
    var self = this;
    var val = Number(e.detail.value);
    this.setData({ kelvin: val });
    lighting.setLight(this._link, this._net, this._target(), { kelvin: val })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onEffect: function (e) {
    var self = this;
    lighting.selectEffect(this._net, this._target(), e.currentTarget.dataset.effect)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: (this.data.light && this.data.light.name) || t.host,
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
