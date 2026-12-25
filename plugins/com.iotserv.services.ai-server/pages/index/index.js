'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var aiClient = require('../../utils/ai_client.js');

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  tabChat: { en: 'Playground', zh: '对话与测试' },
  tabModels: { en: 'Models', zh: '模型列表' },
  tabSettings: { en: 'Connection', zh: '连接' },
  send: { en: 'Send Prompt', zh: '发送消息' },
  running: { en: 'Running…', zh: '推理中…' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'chat',
    busy: false,
    error: '',
    host: '',
    port: '11434',
    protocol: 'auto',
    apiKey: '',
    status: null,
    modelNames: [],
    modelIdx: 0,
    prompt: 'Hello! Summarize what you can help with in two sentences.',
    reply: '',
    ttsResult: null,
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = aiClient.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 11434),
      protocol: target.protocol || 'auto',
      tab: target.host ? 'chat' : 'settings'
    });
    if (target.host) this.onRefresh();
  },

  onUnload: function () { if (this._net) this._net.close(); },
  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  onModelChange: function (e) { this.setData({ modelIdx: Number(e.detail.value) }); },
  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return aiClient.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 11434,
      protocol: this.data.protocol,
      apiKey: this.data.apiKey.trim()
    });
  },

  onConnect: function () {
    this.setData({ protocol: 'auto', tab: 'chat' });
    this.onRefresh();
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    aiClient.getStatus(this._link, this._net, t).then(function (st) {
      var names = (st.models || []).map(function (m) { return m.name; });
      self.setData({ busy: false, status: st, protocol: st.protocol, modelNames: names, modelIdx: 0 });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onSendChat: function () {
    var self = this;
    var model = this.data.modelNames[this.data.modelIdx] || '';
    this.setData({ busy: true, error: '' });
    aiClient.chat(this._net, this._target(), { prompt: this.data.prompt, model: model }).then(function (res) {
      self.setData({ busy: false, reply: res.reply });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onSynthesize: function () {
    var self = this;
    var voice = this.data.modelNames[this.data.modelIdx] || '';
    this.setData({ busy: true, error: '' });
    aiClient.wyomingSynthesize(this._link, this._target(), this.data.prompt, voice).then(function (res) {
      self.setData({ busy: false, ttsResult: res });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: (this.data.status && this.data.status.name) || t.host,
      hints: { host: t.host, port: t.port, protocol: t.protocol },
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
