const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const bytes = require('../../utils/libs/bytes/bytes.js');
const entities = require('../../utils/libs/entities/index.js');
const gree = require('../../utils/libs/protocols/gree/index.js');

const KEY_NAME = 'gree';

const texts = {
  noLink: {
    en: 'This mini program reaches the air conditioners through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问空调，请更新应用。',
  },
  scan: { en: 'Search the network', zh: '搜索网络' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  binding: { en: 'Binding {name}…', zh: '正在绑定 {name}…' },
  found: { en: '{n} found on the network', zh: '网络里找到 {n} 台' },
  none: { en: 'No Gree device answered.', zh: '没有格力设备响应。' },
  noBroadcast: {
    en: 'This gateway cannot send broadcasts. Enter the address of the air conditioner, or update the gateway.',
    zh: '这个网关发不了广播。请输入空调的地址，或升级网关。',
  },
  address: { en: 'IP address of an air conditioner', zh: '空调的 IP 地址' },
  add: { en: 'Open', zh: '打开' },
  save: { en: 'Add to my devices', zh: '添加到我的设备' },
  saved: { en: 'In my devices', zh: '已在我的设备里' },
  unreachable: { en: '{name} does not answer: {message}', zh: '{name} 没有响应：{message}' },
  empty: { en: 'No air conditioner yet. Search the network or enter an address.', zh: '还没有空调，请搜索网络或输入地址。' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : String(values[name])));

/** The device address the launch names: a discovery answer, a port mapping, or the device itself. */
function targetOf(endpoint) {
  const txt = endpoint.txt || {};
  if (txt['ha.host']) return txt['ha.host'];
  if (endpoint.remoteHost) return endpoint.remoteHost;
  if (endpoint.origin === 'lan' && !/^127\.|^localhost$|^::1$/.test(endpoint.host)) return endpoint.host;
  return null;
}

/** The scan answer a broadcast launch carries in `ha.payload`, or null. */
function answerOf(endpoint) {
  const txt = endpoint.txt || {};
  if (oih.context.match !== 'broadcast' || !txt['ha.payload'] || !txt['ha.host']) return null;
  try {
    return gree.parseScanReply(bytes.fromHex(txt['ha.payload']), txt['ha.host'], Number(txt['ha.port']) || gree.PORT);
  } catch (error) {
    return null;
  }
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    groups: [],
    status: '',
    busy: false,
    canSave: false,
    saved: false,
    address: '',
    labels: {},
    empty: '',
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },

  start() {
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      labels: { scan: t('scan'), save: t('save'), saved: t('saved'), address: t('address'), add: t('add') },
      empty: t('empty'),
    });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return;
    }
    this.records = [];
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.hub = gree.createHub({
      link: this.link,
      store: this.store,
      interval: 60000,
      keys: {
        load: (mac) => {
          const record = this.recordOf(mac);
          return record ? this.link.config.device(record.id).get(KEY_NAME) : null;
        },
        save: (mac, value) => {
          const record = this.recordOf(mac);
          return record ? this.link.config.device(record.id).set(KEY_NAME, value) : null;
        },
      },
      onError: (error, entry) =>
        this.setData({ status: t('unreachable', { name: entry.name || (entry.info && entry.info.name) || entry.host, message: error.message }) }),
    });
    this.openTarget().catch((error) => this.setData({ status: error.message }));
  },

  recordOf(mac) {
    return this.records.find((item) => item.hints && item.hints.mac === mac) || null;
  },

  /** Opens the device of the launch (a record, a discovered device, a mapping), or searches. */
  async openTarget() {
    this.records = await this.link.devices.list().catch(() => []);
    let record = null;
    if (this.link.device) record = await this.link.devices.get(this.link.device);
    const hints = (record && record.hints) || {};
    const answer = answerOf(oih.endpoint);
    const host = hints.host || targetOf(oih.endpoint);
    if (!host) return this.scan();
    const name = record ? record.name : oih.endpoint.name;
    this.setData({ status: t('binding', { name: name || host }) });
    try {
      this.primary = await this.hub.add(answer && !record ? { ...answer, name } : { host, mac: hints.mac, name });
    } catch (error) {
      if (!hints.mac) throw error;
      // The address of a saved device may have changed: find it by its MAC.
      const found = (await this.hub.discover().catch(() => [])).find((item) => item.mac === hints.mac);
      if (!found) throw error;
      this.primary = await this.hub.add({ ...found, name });
      await this.link.devices.update(record.id, { hints: { ...hints, host: found.host } });
    }
    this.setData({ status: '' });
    this.record = record;
    this.checkSaved();
  },

  /** Whether the primary device is one of the user's devices already. */
  checkSaved() {
    if (!this.primary) return;
    const saved = !!this.record || !!this.recordOf(this.primary.mac);
    this.setData({ canSave: !saved, saved });
  },

  async onScan() {
    if (this.data.busy) return;
    this.setData({ busy: true, status: t('scanning') });
    try {
      const found = await this.hub.discover();
      this.setData({ status: found.length > 0 ? t('found', { n: found.length }) : t('none') });
      for (const item of found) {
        const record = this.recordOf(item.mac);
        const entry = await this.hub.add({ ...item, name: record ? record.name : item.name }).catch(() => null);
        if (entry && !this.primary) {
          this.primary = entry;
          this.checkSaved();
        }
      }
    } catch (error) {
      this.setData({ status: error.code === 'unsupported' ? t('noBroadcast') : error.message });
    } finally {
      this.setData({ busy: false });
    }
  },

  scan() {
    return this.onScan();
  },

  onAddress(event) {
    this.setData({ address: String(event.detail.value || '').trim() });
  },

  async onAdd() {
    const host = this.data.address;
    if (!host || this.data.busy) return;
    this.setData({ busy: true, status: t('binding', { name: host }) });
    try {
      this.primary = await this.hub.add({ host });
      this.record = null;
      this.setData({ status: '' });
      this.checkSaved();
    } catch (error) {
      this.setData({ status: t('unreachable', { name: host, message: error.message }) });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onSave() {
    if (!this.primary) return;
    try {
      const info = this.primary.info || {};
      const record = await this.link.devices.add({
        name: this.primary.name || info.name || 'Gree',
        hints: { host: this.primary.device.host, port: gree.PORT, mac: this.primary.mac, model: info.model || '' },
      });
      this.records.push(record);
      const key = this.hub.keyOf(this.primary.mac);
      if (key) await this.link.config.device(record.id).set(KEY_NAME, key);
      this.record = record;
      this.setData({ canSave: false, saved: true });
    } catch (error) {
      oih.ui.toast(error.message, { error: true });
    }
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
