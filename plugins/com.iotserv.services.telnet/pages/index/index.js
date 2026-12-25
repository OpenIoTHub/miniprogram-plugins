'use strict';

var oih = require('../../utils/oih.js');
var linkClient = require('../../utils/link.js');
var bytes = require('../../utils/libs/bytes/bytes.js');
var net = require('../../utils/libs/net/index.js');
var records = require('../../utils/libs/records/records.js');
var telnetProto = require('../../utils/telnet_proto.js');

var TEXTS = {
  placeholder: { en: 'Tap Connect to open live Telnet console…', zh: '点击“连接”打开实时 Telnet 终端…' },
  connect: { en: 'Connect', zh: '连接' },
  reconnect: { en: 'Reconnect', zh: '重连' },
  send: { en: 'Send', zh: '发送' },
  clear: { en: 'Clear', zh: '清屏' },
  save: { en: 'Save', zh: '保存' },
  saved: { en: 'Saved', zh: '已保存' },
  settings: { en: 'Connection & RFC 2217 Serial', zh: '连接与 RFC 2217 串口设置' }
};

Page({
  data: {
    style: '',
    t: {},
    error: '',
    host: '',
    port: '23',
    baudRate: '',
    cmd: '',
    screen: '',
    connected: false,
    savedId: ''
  },

  onLoad: function (query) {
    try { oih.init(query); } catch (e) {}
    var t = {};
    Object.keys(TEXTS).forEach(function (k) { t[k] = oih.localize(TEXTS[k]); });
    this._link = linkClient.of(oih.context || {});
    var target = telnetProto.inferTarget(oih.endpoint || {}, this._link, {});
    this.setData({
      style: oih.themeStyle(),
      t: t,
      host: target.host || '',
      port: String(target.port || 23)
    });
    if (target.host) this.onConnectSession();
  },

  onUnload: function () {
    if (this._conn) this._conn.close();
  },

  onInput: function (e) {
    var o = {};
    o[e.currentTarget.dataset.field] = e.detail.value;
    this.setData(o);
  },

  onConnectSession: function () {
    if (this._conn) this._conn.close();
    var host = this.data.host.trim();
    var port = Number(this.data.port) || 23;
    if (!host) return;
    var self = this;
    var parse = telnetProto.createParser();
    this.setData({ error: '', connected: false });
    var conn = net.connect(this._link, host, port, { timeout: 8000 });
    this._conn = conn;

    conn.on('connect', function () {
      self.setData({ connected: true });
      if (Number(self.data.baudRate) > 0) {
        conn.write(telnetProto.buildRfc2217BaudRate(Number(self.data.baudRate)));
      }
    });

    conn.on('data', function (chunk) {
      var parsed = parse(chunk);
      if (parsed.reply) conn.write(parsed.reply);
      if (parsed.data.length > 0) {
        var next = (self.data.screen + telnetProto.stripAnsi(bytes.decodeText(parsed.data))).slice(-12000);
        self.setData({ screen: next });
      }
    });

    conn.on('close', function (ev) {
      self.setData({
        connected: false,
        error: ev && ev.error ? (ev.error.message || String(ev.error)) : ''
      });
    });
  },

  onSend: function () {
    if (!this._conn || !this.data.connected) this.onConnectSession();
    if (!this._conn) return;
    var line = this.data.cmd;
    this._conn.write(telnetProto.escapeIacData(bytes.fromText(line + '\r\n')));
    this.setData({ cmd: '' });
  },

  onSendCtrlC: function () {
    if (this._conn && this.data.connected) this._conn.write(new Uint8Array([3]));
  },

  onClear: function () { this.setData({ screen: '' }); },

  onSave: function () {
    if (!this._link.available) return;
    var self = this;
    var h = this.data.host.trim();
    var p = Number(this.data.port) || 23;
    records.remember(this._link, {
      name: 'Telnet ' + h,
      hints: { host: h, port: p, baudRate: Number(this.data.baudRate) || 0 },
      keys: [['host', 'port']]
    }).then(function (res) {
      self.setData({ savedId: res.record.id });
      oih.ui.toast(self.data.t.saved);
    }).catch(function (err) {
      self.setData({ error: err.message || String(err) });
    });
  }
});
