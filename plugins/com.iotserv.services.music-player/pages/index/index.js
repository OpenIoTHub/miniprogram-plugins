'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var audioClient = require('../../utils/audio_client.js');

var PROTOCOLS = ['auto', 'mpd', 'volumio', 'snapcast', 'heos', 'linkplay', 'soundtouch', 'bluos', 'airplay', 'spotify', 'rio'];

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  volume: { en: 'Volume', zh: '音量' },
  tabZones: { en: 'Presets & Zones', zh: '预设与分区' },
  tabSettings: { en: 'Connection', zh: '连接' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'zones',
    busy: false,
    error: '',
    host: '',
    port: '6600',
    protocols: PROTOCOLS,
    protoIdx: 0,
    volume: 50,
    player: null,
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = audioClient.inferTarget(oih.endpoint || {}, this._link, {});
    var idx = Math.max(0, PROTOCOLS.indexOf(target.protocol));
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 6600),
      protoIdx: idx,
      tab: target.host ? 'zones' : 'settings'
    });
    if (target.host) this.onRefresh();
  },

  onUnload: function () { if (this._net) this._net.close(); },
  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  onProtoChange: function (e) { this.setData({ protoIdx: Number(e.detail.value) }); },
  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return audioClient.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 6600,
      protocol: PROTOCOLS[this.data.protoIdx]
    });
  },

  onConnect: function () {
    this.setData({ tab: 'zones' });
    this.onRefresh();
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    audioClient.getStatus(this._link, this._net, t).then(function (st) {
      self.setData({ busy: false, player: st, volume: typeof st.volume === 'number' ? st.volume : 50 });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onTransport: function (e) {
    var self = this;
    audioClient.controlPlayback(this._link, this._net, this._target(), e.currentTarget.dataset.act)
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onVolumeChange: function (e) {
    var self = this;
    var vol = Number(e.detail.value);
    this.setData({ volume: vol });
    audioClient.setVolume(this._link, this._net, this._target(), vol, {})
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onPreset: function (e) {
    var self = this;
    audioClient.selectPreset(this._link, this._net, this._target(), Number(e.currentTarget.dataset.preset))
      .then(function () { self.onRefresh(); })
      .catch(function (err) { self.setData({ error: err.message || String(err) }); });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: (this.data.player && this.data.player.name) || t.host,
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
