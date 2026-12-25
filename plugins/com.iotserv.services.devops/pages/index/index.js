'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var devopsClient = require('../../utils/devops_client.js');

var SERVICES = ['auto', 'docker', 'prometheus', 'metrics', 'consul', 'etcd', 'rsync', 'afp', 'ntp', 'dns', 'https', 'synology', 'workstation'];

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  settings: { en: 'Connection & Service Type', zh: '连接与服务类型' },
  connect: { en: 'Connect & Probe', zh: '连接并检测' }
};

Page({
  data: {
    style: '',
    t: {},
    busy: false,
    error: '',
    services: SERVICES,
    svcIdx: 0,
    host: '',
    port: '80',
    mac: '',
    status: null,
    summaryJson: '',
    toolInput: 'up',
    toolOut: '',
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = devopsClient.inferTarget(oih.endpoint || {}, this._link, {});
    var idx = Math.max(0, SERVICES.indexOf(target.service));
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 80),
      mac: target.mac || '',
      svcIdx: idx
    });
    if (target.host) this.onRefresh();
  },

  onUnload: function () { if (this._net) this._net.close(); },
  onSvcChange: function (e) { this.setData({ svcIdx: Number(e.detail.value) }); },
  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return devopsClient.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 80,
      service: SERVICES[this.data.svcIdx],
      mac: this.data.mac
    });
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    devopsClient.getStatus(this._link, this._net, t).then(function (st) {
      self.setData({
        busy: false,
        status: st,
        mac: st.mac || self.data.mac,
        summaryJson: JSON.stringify(st, null, 2)
      });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onDocker: function (e) {
    var self = this;
    devopsClient.dockerAction(this._net, this._target(), e.currentTarget.dataset.id, e.currentTarget.dataset.act)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onPromQuery: function () {
    var self = this;
    devopsClient.prometheusQuery(this._net, this._target(), this.data.toolInput)
      .then(function (res) { self.setData({ toolOut: JSON.stringify(res, null, 2) }); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onDnsQuery: function () {
    var self = this;
    devopsClient.dnsLookup(this._link, this._target(), this.data.toolInput || 'example.com', 'A')
      .then(function (res) { self.setData({ toolOut: JSON.stringify(res, null, 2) }); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onNtpCheck: function () {
    var self = this;
    devopsClient.checkNtp(this._link, this._target())
      .then(function (res) { self.setData({ toolOut: JSON.stringify(res, null, 2) }); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onWol: function () {
    var self = this;
    devopsClient.wakeOnLan(this._link, this._target(), this.data.mac)
      .then(function () { oih.ui.toast('WOL Sent'); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onWolInput: function () {
    var self = this;
    devopsClient.wakeOnLan(this._link, this._target(), this.data.toolInput)
      .then(function (res) { self.setData({ toolOut: JSON.stringify(res, null, 2) }); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onOpenHttps: function () {
    var t = this._target();
    oih.ui.openExternal('https://' + t.realHost + ':' + t.port + '/').catch(function () {});
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: t.service.toUpperCase() + ' ' + t.host,
      hints: { host: t.host, port: t.port, service: t.service, mac: t.mac },
      keys: [['host', 'port']]
    }).then(function (res) {
      self.setData({ savedId: res.record.id });
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
