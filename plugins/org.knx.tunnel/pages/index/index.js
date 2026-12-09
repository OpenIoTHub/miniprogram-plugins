const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const knx = require('../../utils/libs/protocols/knx/index.js');

const texts = {
  host: { en: 'Tunnel gateway', zh: '隧道网关' },
  port: { en: 'UDP port', zh: 'UDP 端口' },
  table: { en: 'Group addresses', zh: '组地址表' },
  hint: {
    en: 'One line: group, name, data point (1.001 switch, 5.001 percent, 9.001 temperature). Add ,ro for a sensor.',
    zh: '一行一个：组地址,名称,数据点（1.001 开关、5.001 百分比、9.001 温度）。传感器在末尾加 ,ro。',
  },
  save: { en: 'Connect', zh: '连接' },
  reading: { en: 'Connecting…', zh: '正在连接…' },
  live: { en: 'Tunnel open', zh: '隧道已打开' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

Page({
  data: { style: '', locale: 'en', t: {}, host: '', port: '3671', table: '', groups: [], busy: false, error: '', status: '' },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      this.link = linkClient.of(oih.context);
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      return this.link.config.get('connection');
    }).then((saved) => {
      if (!saved) return;
      this.setData({ host: saved.host || '', port: String(saved.port || 3671), table: saved.table || '' });
      if (saved.host && saved.table) this.connect(saved);
    }).catch((error) => this.setData({ error: error.message }));
  },
  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },
  onInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
  },
  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => this.setData({ error: error.message }));
  },
  onSave() {
    const saved = { host: this.data.host.trim(), port: Number(this.data.port) || 3671, table: this.data.table };
    this.setData({ busy: true, error: '' });
    this.link.config.set('connection', saved).then(() => this.connect(saved)).catch((error) => {
      this.setData({ busy: false, error: error.message });
    });
  },
  connect(saved) {
    if (this.hub) this.hub.close();
    this.hub = knx.createHub({ link: this.link, store: this.store });
    this.hub.configure(saved);
    this.setData({ status: this.data.t.reading, busy: true, error: '' });
    return this.hub.start().then(() => {
      this.setData({ busy: false, status: this.data.t.live });
    }).catch((error) => {
      this.setData({ busy: false, error: error.message, status: '' });
    });
  },
});
