'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var bridge = require('../../utils/localsend_adb.js');

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  pushNow: { en: 'Send via LocalSend', zh: '立即发送' },
  settings: { en: 'Connection', zh: '连接' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'send',
    busy: false,
    error: '',
    host: '',
    port: '53317',
    protocol: 'auto',
    info: null,
    fileName: 'message.txt',
    content: '',
    pin: '',
    adbCmd: 'getprop ro.product.model',
    adbOut: '',
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = bridge.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 53317),
      protocol: target.protocol || 'auto',
      tab: !target.host ? 'settings' : (target.protocol === 'adb' ? 'adb' : 'send')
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
    return bridge.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 53317,
      protocol: this.data.protocol
    });
  },

  onConnect: function () {
    var p = Number(this.data.port) || 53317;
    this.setData({ protocol: 'auto', tab: p === 5555 ? 'adb' : 'send' });
    this.onRefresh();
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    bridge.getInfo(this._link, this._net, t).then(function (info) {
      self.setData({ busy: false, info: info, protocol: info.protocol });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onLocalSend: function () {
    var self = this;
    this.setData({ busy: true, error: '' });
    bridge.localSendPush(this._net, this._target(), {
      content: this.data.content,
      fileName: this.data.fileName,
      pin: this.data.pin
    }).then(function () {
      self.setData({ busy: false });
      oih.ui.toast('Sent');
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onAdbKey: function (e) {
    var self = this;
    bridge.adbKeyEvent(this._link, this._target(), e.currentTarget.dataset.key)
      .then(function () { oih.ui.toast('Key OK'); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onAdbShell: function () {
    var self = this;
    this.setData({ busy: true, error: '' });
    bridge.adbSession(this._link, this._target(), this.data.adbCmd).then(function (res) {
      self.setData({ busy: false, adbOut: res.output || res.banner });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: (this.data.info && (this.data.info.alias || this.data.info.deviceName)) || t.host,
      hints: { host: t.host, port: t.port, protocol: t.protocol },
      keys: [['host', 'port']]
    }).then(function (res) {
      self.setData({ savedId: res.record.id });
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
