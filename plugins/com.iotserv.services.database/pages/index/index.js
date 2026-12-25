'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var dbClient = require('../../utils/db_client.js');

var ENGINES = ['auto', 'redis', 'postgres', 'mysql', 'mongodb', 'influxdb', 'couchdb', 'clickhouse'];

var TEXTS = {
  refresh: { en: 'Refresh', zh: '刷新' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  tabConsole: { en: 'Query Console', zh: '查询终端' },
  tabDbs: { en: 'Databases / Keys', zh: '库与键列表' },
  tabSettings: { en: 'Connection', zh: '连接与认证' },
  execute: { en: 'Execute Query', zh: '执行查询' },
  connect: { en: 'Connect', zh: '连接' }
};

Page({
  data: {
    style: '',
    t: {},
    tab: 'console',
    busy: false,
    error: '',
    engines: ENGINES,
    engineIdx: 0,
    host: '',
    port: '6379',
    database: '',
    username: '',
    password: '',
    statement: 'PING',
    info: null,
    items: [],
    resultText: '',
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    this._net = net.create(this._link);
    var target = dbClient.inferTarget(oih.endpoint || {}, this._link, {});
    var idx = Math.max(0, ENGINES.indexOf(target.engine));
    var defaultStmt = target.engine === 'postgres' ? 'SELECT version()' : (target.engine === 'mysql' ? 'SHOW DATABASES' : 'PING');
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 6379),
      engineIdx: idx,
      username: target.username || '',
      database: target.database || '',
      statement: defaultStmt,
      tab: target.host ? 'console' : 'settings'
    });
    if (target.host) this.onRefresh();
  },

  onUnload: function () { if (this._net) this._net.close(); },
  onTab: function (e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  onEngineChange: function (e) { this.setData({ engineIdx: Number(e.detail.value) }); },
  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  _target: function () {
    return dbClient.inferTarget(oih.endpoint || {}, this._link, {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 6379,
      engine: ENGINES[this.data.engineIdx],
      username: this.data.username.trim(),
      password: this.data.password,
      database: this.data.database.trim()
    });
  },

  onConnect: function () {
    this.setData({ tab: 'console' });
    this.onRefresh();
  },

  onRefresh: function () {
    var self = this;
    var t = this._target();
    if (!t.host) return;
    this.setData({ busy: true, error: '' });
    dbClient.getInfo(this._link, this._net, t).then(function (info) {
      self.setData({ busy: false, info: info });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onListDbs: function () {
    var self = this;
    dbClient.listDatabases(this._link, this._net, this._target()).then(function (list) {
      self.setData({ items: list });
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  },

  onExecute: function () {
    var self = this;
    this.setData({ busy: true, error: '' });
    dbClient.runQuery(this._link, this._net, this._target(), this.data.statement).then(function (res) {
      self.setData({ busy: false, resultText: JSON.stringify(res, null, 2) });
    }).catch(function (err) {
      self.setData({ busy: false, error: err.message || String(err) });
    });
  },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var t = this._target();
    records.remember(this._link, {
      name: t.engine.toUpperCase() + ' ' + t.host,
      hints: { host: t.host, port: t.port, engine: t.engine, database: t.database },
      keys: [['host', 'port']]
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
