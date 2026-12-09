const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const knx = require('../../utils/libs/protocols/knx/index.js');

const CONNECTION = 'connection';
const PORT = 3671;
const KEYS = [['host', 'port']];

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
  added: { en: 'Added to my devices', zh: '已加入我的设备' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

/** The device this launch names: the far end of a tunnel, the LAN address, else the discovery fields; null for a setup launch. */
function launchAddress() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  if (endpoint.origin === 'tunnel' && endpoint.remoteHost) return { host: endpoint.remoteHost, port: endpoint.remotePort || PORT };
  if (endpoint.origin === 'lan' && endpoint.host) return { host: endpoint.host, port: endpoint.port || PORT };
  if (txt['ha.host']) return { host: txt['ha.host'], port: Number(txt['ha.port']) || PORT };
  return null;
}

const hintsOf = (saved) => ({ host: saved.host, port: saved.port });

Page({
  data: { style: '', locale: 'en', t: {}, host: '', port: String(PORT), table: '', groups: [], busy: false, error: '', status: '' },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      this.link = linkClient.of(oih.context);
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      this.launch = launchAddress();
      return this.loadConnection();
    }).then((saved) => {
      if (!saved) {
        if (this.launch) this.setData({ host: this.launch.host, port: String(this.launch.port) });
        return;
      }
      this.setData({ host: saved.host || '', port: String(saved.port || PORT), table: saved.table || '' });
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
  /**
   * The connection kept with the device's record. Without a record, the one
   * an older version kept for the whole account, when it is for this
   * address (or the launch names none).
   */
  loadConnection() {
    return records
      .find(this.link, this.launch ? hintsOf(this.launch) : {}, KEYS)
      .catch(() => null)
      .then((record) => {
        if (record) {
          this.record = record;
          const where = record.hints || {};
          return records.deviceValue(this.link, record, CONNECTION, { key: CONNECTION, matches: (old) => old.host === where.host });
        }
        return this.link.config.get(CONNECTION).then((old) => {
          if (!old || (this.launch && old.host !== this.launch.host)) return null;
          return old;
        });
      });
  },
  nameFor(saved) {
    const endpoint = oih.endpoint || {};
    const named = oih.context.match !== 'setup' && this.launch && this.launch.host === saved.host;
    return (named && endpoint.name) || `KNX ${saved.host}`;
  },
  /** Saves the connection with the device's record, adding the record the first time the tunnel opens. */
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
    const saved = { host: this.data.host.trim(), port: Number(this.data.port) || PORT, table: this.data.table };
    this.setData({ busy: true, error: '' });
    const where = (this.record && this.record.hints) || {};
    const sameDevice = this.record && where.host === saved.host && Number(where.port) === saved.port;
    // A changed table is kept even when the tunnel does not open this time.
    const first = sameDevice ? this.link.config.device(this.record.id).set(CONNECTION, saved) : Promise.resolve();
    first.then(() => this.connect(saved)).catch((error) => {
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
      return this.keep(saved);
    }).catch((error) => {
      this.setData({ busy: false, error: error.message, status: '' });
    });
  },
});
