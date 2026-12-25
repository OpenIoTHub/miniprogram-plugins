'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var scannerClient = require('../../utils/scanner_client.js');

var TEXTS = {
  tabOverview: { en: 'Overview', zh: '概览' },
  tabScan: { en: 'Scan', zh: '扫描' },
  tabConnect: { en: 'Connect', zh: '连接' },
  loading: { en: 'Loading…', zh: '加载中…' },
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save Device', zh: '保存设备' },
  saved: { en: 'Saved', zh: '已保存' },
  empty: { en: 'No scanner connected yet.', zh: '尚未连接扫描仪，请发现或输入地址。' },
  platen: { en: 'Flatbed', zh: '平板' },
  adf: { en: 'ADF Feeder', zh: '输稿器' },
  capabilities: { en: 'Scanner Capabilities', zh: '扫描仪能力' },
  model: { en: 'Model', zh: '型号' },
  serial: { en: 'Serial', zh: '序列号' },
  colorMode: { en: 'Color Mode', zh: '色彩模式' },
  formats: { en: 'Format', zh: '输出格式' },
  activeJobs: { en: 'Active Scan Jobs', zh: '活动任务' },
  cancel: { en: 'Cancel', zh: '取消' },
  scanSettings: { en: 'Document Scan Settings', zh: '扫描参数' },
  source: { en: 'Source', zh: '来源' },
  startScan: { en: 'Start Scan', zh: '开始扫描' },
  scanningDoc: { en: 'Scanning…', zh: '正在扫描…' },
  scanResult: { en: 'Scanned Document', zh: '扫描结果' },
  copyBase64: { en: 'Copy Base64', zh: '复制 Base64' },
  discover: { en: 'mDNS Discovery (_uscan / _sane-port)', zh: 'mDNS 自动发现' },
  scanMdns: { en: 'Scan Network', zh: '扫描局域网' },
  manualConnect: { en: 'Manual Connection', zh: '手动连接' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'overview',
    busy: false,
    error: '',
    host: '',
    port: '80',
    root: '/eSCL',
    protocol: 'escl',
    scanner: null,
    resText: '',
    colorText: '',
    formatText: '',
    sources: ['Platen', 'Feeder'],
    sourceIdx: 0,
    dpis: [150, 300, 600],
    dpiIdx: 1,
    colorModes: ['RGB24', 'Grayscale8', 'BlackAndWhite1'],
    colorIdx: 0,
    formats: ['image/jpeg', 'application/pdf'],
    formatIdx: 0,
    lastScan: null,
    discovered: [],
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = scannerClient.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 80),
      root: target.root || '/eSCL',
      protocol: target.protocol || 'escl',
      tab: target.host ? 'overview' : 'connect'
    });
    var self = this;
    if (this._link.available && this._link.device) {
      records.opened(this._link).then(function (rec) {
        if (rec && rec.hints) {
          var rt = scannerClient.inferTarget(oih.endpoint || {}, self._link, rec.hints);
          self.setData({
            savedId: rec.id,
            host: rt.host || self.data.host,
            port: String(rt.port || self.data.port),
            root: rt.root || self.data.root,
            protocol: rt.protocol || self.data.protocol
          });
        }
        if (self.data.host) self.onRefresh();
      });
    } else if (target.host) {
      this.onRefresh();
    }
  },

  onUnload: function () {
    if (this._net) this._net.close();
  },

  _currentTarget: function () {
    var portNum = Number(this.data.port) || 80;
    var isTls = this.data.protocol === 'escls' || portNum === 443;
    return {
      host: this.data.host.trim(),
      port: portNum,
      realHost: this.data.host.trim(),
      protocol: portNum === 6566 ? 'sane' : (isTls ? 'escls' : 'escl'),
      tls: isTls && this._link.available && this._link.supports('tls') ? 'insecure' : false,
      root: this.data.root || '/eSCL'
    };
  },

  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  onInput: function (e) {
    var obj = {};
    obj[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(obj);
  },
  onSourceChange: function (e) { this.setData({ sourceIdx: Number(e.detail.value) }); },
  onDpiChange: function (e) { this.setData({ dpiIdx: Number(e.detail.value) }); },
  onColorChange: function (e) { this.setData({ colorIdx: Number(e.detail.value) }); },
  onFormatChange: function (e) { this.setData({ formatIdx: Number(e.detail.value) }); },

  onRefresh: function () {
    var target = this._currentTarget();
    if (!target.host) return;
    var self = this;
    this.setData({ busy: true, error: '' });
    scannerClient.getStatus(this._link, this._net, target).then(function (st) {
      var caps = st.capabilities;
      self.setData({
        busy: false,
        scanner: st,
        resText: caps ? caps.resolutions.join(', ') : '',
        colorText: caps ? caps.colorModes.join(', ') : '',
        formatText: caps ? caps.formats.join(', ') : '',
        dpis: caps && caps.resolutions.length ? caps.resolutions : [150, 300, 600],
        dpiIdx: 0
      });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onStartScan: function () {
    var self = this;
    var target = this._currentTarget();
    this.setData({ busy: true, error: '' });
    scannerClient.startScan(this._net, target, {
      source: this.data.sources[this.data.sourceIdx],
      dpi: this.data.dpis[this.data.dpiIdx],
      colorMode: this.data.colorModes[this.data.colorIdx],
      format: this.data.formats[this.data.formatIdx]
    }).then(function (doc) {
      self.setData({ busy: false, lastScan: doc });
      oih.ui.toast('OK');
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onCancelJob: function (e) {
    var self = this;
    scannerClient.cancelJob(this._net, this._currentTarget(), e.currentTarget.dataset.uri).then(function () {
      self.onRefresh();
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  },

  onCopyBase64: function () {
    if (this.data.lastScan && this.data.lastScan.base64) {
      oih.ui.copy(this.data.lastScan.base64);
    }
  },

  onDiscover: function () {
    var self = this;
    this.setData({ busy: true, error: '' });
    scannerClient.discoverScanners(this._link, 2500).then(function (list) {
      self.setData({ busy: false, discovered: list });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onPickDiscovered: function (e) {
    var item = this.data.discovered[Number(e.currentTarget.dataset.idx)];
    if (!item) return;
    this.setData({
      host: item.host,
      port: String(item.port),
      root: item.root || '/eSCL',
      protocol: item.protocol,
      tab: 'overview'
    });
    this.onRefresh();
  },

  onConnectManual: function () {
    this.setData({ tab: 'overview' });
    this.onRefresh();
  },

  onSaveDevice: function () {
    if (!this._link.available) return;
    var self = this;
    var st = this.data.scanner;
    var target = this._currentTarget();
    records.remember(this._link, {
      name: (st && st.name) || target.host,
      hints: { host: target.host, port: target.port, root: target.root, protocol: target.protocol },
      keys: [['host', 'port']]
    }).then(function (res) {
      self.setData({ savedId: res.record.id });
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
