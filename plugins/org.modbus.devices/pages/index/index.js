const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const modbus = require('../../utils/libs/protocols/modbus/index.js');

const CONNECTION = 'connection';
const PORT = 502;
// Each unit behind one TCP gateway or on one serial line is a device of its own.
const KEYS = [['host', 'port', 'unit'], ['serial', 'unit']];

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
  added: { en: 'Added to my devices', zh: '已加入我的设备' },
};
const tOf = (locale) => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value, locale)]));

/** The device this launch names: the far end of a tunnel, the LAN address, else the discovery fields; null for a setup launch. */
function launchAddress() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  if (endpoint.origin === 'tunnel' && endpoint.remoteHost) return { host: endpoint.remoteHost, port: endpoint.remotePort || PORT };
  if (endpoint.origin === 'lan' && endpoint.host) return { host: endpoint.host, port: endpoint.port || PORT };
  if (txt['ha.host']) return { host: txt['ha.host'], port: Number(txt['ha.port']) || PORT };
  return null;
}

function hintsOf(saved) {
  if (saved.serial) return { serial: saved.serial, unit: saved.unit };
  return { host: saved.host, port: saved.port, unit: saved.unit };
}

Page({
  data: { style: '', locale: 'en', t: {}, host: '', port: String(PORT), unit: '1', serial: '', table: '', groups: [], busy: false, error: '', status: '' },
  onLoad(query) {
    oih.ready(query).then(() => {
      const locale = oih.locale || 'en';
      this.setData({ style: oih.themeStyle(), locale, t: tOf(locale) });
      this.link = linkClient.of(oih.context);
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale });
      this.launch = launchAddress();
      return this.loadConnection();
    }).then((saved) => {
      if (!saved) {
        if (this.launch) this.setData({ host: this.launch.host, port: String(this.launch.port) });
        return;
      }
      this.setData({
        host: saved.host || '',
        port: String(saved.port || PORT),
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
  /**
   * The connection kept with the device's record. Without a record, the one
   * an older version kept for the whole account, when it is for this
   * address (or the launch names none).
   */
  loadConnection() {
    return records
      .find(this.link, this.launch ? { host: this.launch.host, port: this.launch.port } : {}, [['host', 'port']])
      .catch(() => null)
      .then((record) => {
        if (record) {
          this.record = record;
          const where = record.hints || {};
          const matches = (old) => (where.serial ? old.serial === where.serial : old.host === where.host);
          return records.deviceValue(this.link, record, CONNECTION, { key: CONNECTION, matches });
        }
        return this.link.config.get(CONNECTION).then((old) => {
          if (!old || (this.launch && old.host !== this.launch.host)) return null;
          return old;
        });
      });
  },
  nameFor(saved) {
    const endpoint = oih.endpoint || {};
    const named = oih.context.match !== 'setup' && !saved.serial && this.launch && this.launch.host === saved.host;
    const where = saved.serial || saved.host;
    return (named && endpoint.name) || `Modbus ${where} · ${saved.unit}`;
  },
  /** Saves the connection with the device's record, adding the record the first time it answers. */
  keep(saved) {
    return records
      .remember(this.link, { name: this.nameFor(saved), hints: hintsOf(saved), keys: KEYS })
      .then((result) => {
        this.record = result.record;
        return this.link.config
          .device(result.record.id)
          .set(CONNECTION, saved)
          .then(() => {
            if (result.added) oih.ui.toast(this.data.t.added).catch(() => null);
          });
      })
      .catch((error) => this.setData({ error: error.message }));
  },
  onSave() {
    const saved = {
      host: this.data.host.trim(),
      port: Number(this.data.port) || PORT,
      unit: Number(this.data.unit) || 0,
      serial: this.data.serial.trim(),
      table: this.data.table,
    };
    this.setData({ busy: true, error: '' });
    const sameDevice = this.record && KEYS.some((key) => records.sameDevice(this.record, hintsOf(saved), key));
    // A changed table is kept even when the device does not answer this time.
    const first = sameDevice ? this.link.config.device(this.record.id).set(CONNECTION, saved) : Promise.resolve();
    first.then(() => this.connect(saved)).catch((error) => {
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
      return this.keep(saved);
    }).catch((error) => {
      this.setData({ busy: false, error: error.message, status: '' });
    });
  },
});
