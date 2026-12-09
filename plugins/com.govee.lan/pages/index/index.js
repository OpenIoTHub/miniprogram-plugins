const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const govee = require('../../utils/libs/protocols/govee/index.js');

const texts = {
  noLink: {
    en: 'This mini program reaches the lights through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问灯具，请更新应用。',
  },
  scan: { en: 'Search the network', zh: '搜索网络' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  found: { en: '{n} found on the network', zh: '网络里找到 {n} 台' },
  none: { en: 'No Govee light answered. Is the LAN control switched on in the Govee app?', zh: '没有 Govee 灯响应。Govee 应用里打开局域网控制了吗？' },
  noMulticast: {
    en: 'This gateway cannot send multicast datagrams. Enter the address of the light.',
    zh: '这个网关发不了组播，请输入灯的地址。',
  },
  noReplies: {
    en: 'Govee lights answer on port 4002, which this app cannot receive on yet. Enter the address of the light; its state is the one last set here.',
    zh: 'Govee 灯在 4002 端口应答，这个应用暂时收不到。请输入灯的地址；显示的状态是这里最后设置的状态。',
  },
  assumed: { en: 'The state shown is the one last set here.', zh: '显示的状态是这里最后设置的状态。' },
  address: { en: 'IP address of the light', zh: '灯的 IP 地址' },
  add: { en: 'Add', zh: '添加' },
  badAddress: { en: 'Enter an IPv4 address such as 192.168.1.23.', zh: '请输入 IPv4 地址，例如 192.168.1.23。' },
  save: { en: 'Add to my devices', zh: '添加到我的设备' },
  saved: { en: 'In my devices', zh: '已在我的设备里' },
  unreachable: { en: '{name} does not answer: {message}', zh: '{name} 没有响应：{message}' },
  empty: { en: 'No light yet. Search the network or enter an address.', zh: '还没有灯，请搜索网络或输入地址。' },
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

/** The scan answer of a discovery endpoint, when there is one. */
function scanOf(endpoint) {
  const payload = (endpoint.txt || {})['ha.payload'];
  if (!payload) return null;
  try {
    const data = new Uint8Array(payload.match(/../g).map((pair) => parseInt(pair, 16)));
    return govee.protocol.parseScan(govee.protocol.decode(data)) || null;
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
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.hub = govee.createHub({
      link: this.link,
      store: this.store,
      onError: (error, device) => this.setData({ status: t('unreachable', { name: device.name || device.host, message: error.message }) }),
    });
    this.openTarget().catch((error) => this.setData({ status: error.message }));
  },

  /** Opens the light of the launch (a record, a discovered light, a mapping), or searches. */
  async openTarget() {
    let record = null;
    if (this.link.device) record = await this.link.devices.get(this.link.device);
    const hints = (record && record.hints) || {};
    const scanned = scanOf(oih.endpoint) || {};
    const host = hints.host || targetOf(oih.endpoint);
    if (!host) return this.scan();
    const target = { host, id: hints.mac || scanned.id, sku: hints.model || scanned.sku, firmware: scanned.firmware, name: record ? record.name : undefined };
    this.primary = await this.hub.add(target);
    if (this.primary.assumed) this.setData({ status: t('assumed') });
    this.record = record;
    await this.checkSaved();
  },

  /** Whether the primary light is one of the user's lights already. */
  async checkSaved() {
    if (!this.primary) return;
    if (this.record) {
      this.setData({ canSave: false, saved: true });
      return;
    }
    const records = await this.link.devices.list().catch(() => []);
    const primary = this.primary;
    const saved = records.some((item) => item.hints && (primary.mac ? item.hints.mac === primary.mac : item.hints.host === primary.host));
    this.setData({ canSave: !saved, saved });
  },

  async onScan() {
    if (this.data.busy) return;
    this.setData({ busy: true, status: t('scanning') });
    try {
      const found = await this.hub.discover();
      await Promise.all(found.map((item) => this.hub.add(item).catch(() => null)));
      this.setData({ status: found.length > 0 ? t('found', { n: found.length }) : t('none') });
    } catch (error) {
      if (error.code !== 'unsupported') this.setData({ status: error.message });
      else this.setData({ status: /4002/.test(error.message) ? t('noReplies') : t('noMulticast') });
    } finally {
      this.setData({ busy: false });
    }
  },

  scan() {
    return this.onScan();
  },

  onAddress(event) {
    this.setData({ address: event.detail.value });
  },

  async onAdd() {
    const host = String(this.data.address || '').trim();
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
      oih.ui.toast(t('badAddress'), { error: true });
      return;
    }
    try {
      this.primary = await this.hub.add({ host });
      this.record = null;
      this.setData({ address: '', status: this.primary.assumed ? t('assumed') : '' });
      await this.checkSaved();
    } catch (error) {
      oih.ui.toast(error.message, { error: true });
    }
  },

  async onSave() {
    if (!this.primary) return;
    try {
      await this.link.devices.add({
        name: this.primary.name,
        hints: { host: this.primary.host, port: govee.PORT, mac: this.primary.mac || undefined, model: this.primary.sku || undefined },
      });
      this.setData({ canSave: false, saved: true });
    } catch (error) {
      oih.ui.toast(error.message, { error: true });
    }
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
