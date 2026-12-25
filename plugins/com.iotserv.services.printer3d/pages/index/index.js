'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var printer3d = require('../../utils/printer3d_client.js');

var TEXTS = {
  tabControl: { en: 'Control', zh: '控制' },
  tabFiles: { en: 'G-Code Files', zh: '文件' },
  tabSettings: { en: 'Connection', zh: '连接' },
  nozzle: { en: 'Nozzle', zh: '喷头温度' },
  bed: { en: 'Heated Bed', zh: '热床温度' },
  refresh: { en: 'Refresh', zh: '刷新' },
  pause: { en: 'Pause', zh: '暂停' },
  resume: { en: 'Resume', zh: '继续' },
  cancel: { en: 'Cancel', zh: '取消' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  tempPresets: { en: 'Temperature Presets', zh: '温度预设' },
  coolDown: { en: 'Cool Down (0°C)', zh: '关闭加热' },
  motionGcode: { en: 'Homing & G-Code Console', zh: '归零与 G-Code 指令' },
  sendGcode: { en: 'Send G-Code', zh: '发送指令' },
  connect: { en: 'Connect & Refresh', zh: '连接并刷新' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'control',
    busy: false,
    error: '',
    host: '',
    port: '80',
    flavor: 'auto',
    apiKey: '',
    gcode: 'M105',
    status: null,
    files: [],
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = printer3d.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 80),
      flavor: target.flavor || 'auto',
      tab: target.host ? 'control' : 'settings'
    });
    var self = this;
    if (this._link.available && this._link.device) {
      records.opened(this._link).then(function (rec) {
        if (!rec) return;
        return self._link.config.device(rec.id).get('apiKey').catch(function () { return ''; }).then(function (k) {
          var rt = printer3d.inferTarget(oih.endpoint || {}, self._link, rec.hints || {});
          self.setData({
            savedId: rec.id,
            host: rt.host || self.data.host,
            port: String(rt.port || self.data.port),
            flavor: rt.flavor || self.data.flavor,
            apiKey: k || ''
          });
          if (self.data.host) self.onRefresh();
        });
      });
    } else if (target.host) {
      this.onRefresh();
    }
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
      port: Number(this.data.port) || 80,
      flavor: this.data.flavor,
      apiKey: this.data.apiKey.trim(),
      username: 'maker'
    };
  },

  onConnect: function () {
    this.setData({ tab: 'control' });
    this.onRefresh();
  },

  onRefresh: function () {
    var target = this._target();
    if (!target.host) return;
    var self = this;
    this.setData({ busy: true, error: '' });
    printer3d.getStatus(this._net, target).then(function (st) {
      self.setData({ busy: false, status: st, flavor: st.flavor });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onPreset: function (e) {
    var self = this;
    var target = this._target();
    var nz = Number(e.currentTarget.dataset.nozzle);
    var bd = Number(e.currentTarget.dataset.bed);
    this.setData({ busy: true, error: '' });
    printer3d.setTemperature(this._net, target, 'nozzle', nz)
      .then(function () { return printer3d.setTemperature(self._net, target, 'bed', bd); })
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ busy: false, error: err.message || String(err) }); });
  },

  onHome: function (e) {
    var self = this;
    this.setData({ busy: true, error: '' });
    printer3d.homeAxes(this._net, this._target(), e.currentTarget.dataset.axes)
      .then(function () { self.setData({ busy: false }); oih.ui.toast('Homing'); })
      .catch(function (err) { self.setData({ busy: false, error: err.message || String(err) }); });
  },

  onSendGcode: function () {
    var self = this;
    this.setData({ busy: true, error: '' });
    printer3d.sendGcode(this._net, this._target(), this.data.gcode)
      .then(function () { self.setData({ busy: false }); oih.ui.toast('Sent'); })
      .catch(function (err) { self.setData({ busy: false, error: err.message || String(err) }); });
  },

  onJobAction: function (e) {
    var self = this;
    this.setData({ busy: true, error: '' });
    printer3d.controlJob(this._net, this._target(), e.currentTarget.dataset.action)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ busy: false, error: err.message || String(err) }); });
  },

  onLoadFiles: function () {
    var self = this;
    this.setData({ busy: true, error: '' });
    printer3d.listFiles(this._net, this._target())
      .then(function (list) { self.setData({ busy: false, files: list }); })
      .catch(function (err) { self.setData({ busy: false, error: err.message || String(err) }); });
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
      if (t.apiKey) return self._link.config.device(res.record.id).set('apiKey', t.apiKey);
    }).then(function () {
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
