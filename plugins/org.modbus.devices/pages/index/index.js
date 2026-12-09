const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const modbus = require('../../utils/libs/protocols/modbus/index.js');

const texts = {
  host: { en: 'Host', zh: '主机' },
  port: { en: 'TCP port', zh: 'TCP 端口' },
  unit: { en: 'Unit id', zh: '从站号' },
  serial: { en: 'Serial port (RTU, instead of TCP)', zh: '串口（RTU，填了就不用 TCP）' },
  table: { en: 'Registers', zh: '寄存器表' },
  hint: {
    en: 'One line: name, address, coil|discrete|holding|input, data type, scale, unit. Add ,ro to keep a holding register read-only.',
    zh: '一行一个：名称,地址,coil|discrete|holding|input,数据类型,比例,单位。保持寄存器只读时末尾加 ,ro。',
  },
  save: { en: 'Save and read', zh: '保存并读取' },
  reading: { en: 'Reading…', zh: '正在读取…' },
  live: { en: 'Read every 5 seconds', zh: '每 5 秒读一次' },
};
const tOf = (locale) => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value, locale)]));

Page({
  data: { style: '', locale: 'en', t: {}, host: '', port: '502', unit: '1', serial: '', table: '', groups: [], busy: false, error: '', status: '' },
  onLoad(query) {
    oih.ready(query).then(() => {
      const locale = oih.locale || 'en';
      this.setData({ style: oih.themeStyle(), locale, t: tOf(locale) });
      this.link = linkClient.of(oih.context);
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale });
      return this.link.config.get('connection');
    }).then((saved) => {
      if (!saved) return;
      this.setData({
        host: saved.host || '',
        port: String(saved.port || 502),
        unit: String(saved.unit === undefined ? 1 : saved.unit),
        serial: saved.serial || '',
        table: saved.table || '',
      });
      if (saved.table && (saved.host || saved.serial)) this.connect(saved);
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
    const saved = {
      host: this.data.host.trim(),
      port: Number(this.data.port) || 502,
      unit: Number(this.data.unit) || 0,
      serial: this.data.serial.trim(),
      table: this.data.table,
    };
    this.setData({ busy: true, error: '' });
    this.link.config.set('connection', saved).then(() => this.connect(saved)).catch((error) => {
      this.setData({ busy: false, error: error.message });
    });
  },
  connect(saved) {
    if (this.hub) this.hub.close();
    this.hub = modbus.createHub({ link: this.link, store: this.store });
    this.hub.configure(saved);
    this.setData({ status: this.data.t.reading, busy: true, error: '' });
    return this.hub.start().then(() => {
      this.setData({ busy: false, status: this.data.t.live });
    }).catch((error) => {
      this.setData({ busy: false, error: error.message, status: '' });
    });
  },
});
