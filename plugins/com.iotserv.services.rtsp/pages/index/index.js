'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var rtspClient = require('../../utils/rtsp_client.js');

var TEXTS = {
  title: { en: 'RTSP & IP Camera', zh: 'RTSP 与网络摄像机' },
  probeRtsp: { en: 'Probe RTSP / SDP', zh: '探测 RTSP 流' },
  snapshot: { en: 'Capture Snapshot', zh: '实时抓图' },
  copyUrl: { en: 'Copy RTSP URL', zh: '复制流地址' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  tabTracks: { en: 'SDP Tracks', zh: '音视频轨' },
  tabSettings: { en: 'Settings', zh: '连接与认证' },
  openDoor: { en: 'DoorBird Unlock Relay', zh: '触发门禁开锁' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'tracks',
    busy: false,
    error: '',
    host: '',
    rtspPort: '554',
    httpPort: '80',
    path: '/',
    username: '',
    password: '',
    mdnsType: '',
    rtspInfo: null,
    snapshotUri: '',
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = rtspClient.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      rtspPort: String(target.rtspPort || 554),
      httpPort: String(target.httpPort || 80),
      path: target.path || '/',
      mdnsType: target.mdnsType || '',
      tab: target.host ? 'tracks' : 'settings'
    });
    if (target.host) {
      if (target.mdnsType.indexOf('_axis-video._tcp') >= 0 || target.mdnsType.indexOf('_go2rtc._tcp') >= 0) {
        this.onSnapshot();
      } else {
        this.onDescribe();
      }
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
      rtspPort: Number(this.data.rtspPort) || 554,
      httpPort: Number(this.data.httpPort) || 80,
      path: this.data.path || '/',
      username: this.data.username.trim(),
      password: this.data.password,
      mdnsType: this.data.mdnsType
    };
  },

  onDescribe: function () {
    var self = this;
    var target = this._target();
    if (!target.host) return;
    this.setData({ busy: true, error: '', tab: 'tracks' });
    rtspClient.describeRtsp(this._link, target).then(function (info) {
      self.setData({ busy: false, rtspInfo: info, path: info.path || self.data.path });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onSnapshot: function () {
    var self = this;
    var target = this._target();
    if (!target.host) return;
    this.setData({ busy: true, error: '' });
    rtspClient.captureSnapshot(this._net, target).then(function (snap) {
      self.setData({ busy: false, snapshotUri: snap.dataUri });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onPtz: function (e) {
    var self = this;
    rtspClient.ptzMove(this._net, this._target(), e.currentTarget.dataset.dir)
      .then(function () { oih.ui.toast('PTZ OK'); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onOpenDoor: function () {
    var self = this;
    rtspClient.triggerDoorBirdRelay(this._net, this._target(), 1)
      .then(function () { oih.ui.toast('Unlocked'); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onCopyUrl: function () {
    var t = this._target();
    var url = (this.data.rtspInfo && this.data.rtspInfo.rtspUrl) || ('rtsp://' + t.host + ':' + t.rtspPort + t.path);
    oih.ui.copy(url);
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: t.host,
      hints: { host: t.host, rtspPort: t.rtspPort, httpPort: t.httpPort, path: t.path },
      keys: [['host', 'rtspPort']]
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
