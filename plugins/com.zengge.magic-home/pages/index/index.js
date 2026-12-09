const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const bytes = require('../../utils/libs/bytes/bytes.js');
const fluxled = require('../../utils/libs/protocols/fluxled/index.js');

const texts = {
  noLink: {
    en: 'This mini program reaches the LED controllers through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问灯带控制器与灯泡，请更新应用。',
  },
  scan: { en: 'Search the network', zh: '搜索网络' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  found: { en: '{n} found on the network', zh: '网络里找到 {n} 台' },
  none: { en: 'No Magic Home device answered.', zh: '没有 Magic Home 设备响应。' },
  noBroadcast: {
    en: 'This gateway cannot send broadcasts. Open a device the app found, or update the gateway.',
    zh: '这个网关发不了广播。请从应用找到的设备打开，或升级网关。',
  },
  save: { en: 'Add to my devices', zh: '添加到我的设备' },
  saved: { en: 'In my devices', zh: '已在我的设备里' },
  unreachable: { en: '{name} does not answer: {message}', zh: '{name} 没有响应：{message}' },
  empty: { en: 'No device yet. Search the network.', zh: '还没有设备，请搜索网络。' },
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
      labels: { scan: t('scan'), save: t('save'), saved: t('saved') },
      empty: t('empty'),
    });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return;
    }
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.hub = fluxled.createHub({
      link: this.link,
      store: this.store,
      onError: (error, device) => this.setData({ status: t('unreachable', { name: device.name, message: error.message }) }),
    });
    this.openTarget().catch((error) => this.setData({ status: error.message }));
  },

  /** Opens the device of the launch (a record, a discovered device, a mapping), or searches. */
  async openTarget() {
    let record = null;
    if (this.link.device) record = await this.link.devices.get(this.link.device);
    const hints = (record && record.hints) || {};
    const host = hints.host || targetOf(oih.endpoint);
    if (!host) return this.scan();
    const name = record ? record.name : oih.endpoint.name;
    // A device found by the app's broadcast carries its answer: "ip,MAC,model".
    const answer = fluxled.protocol.parseDiscovery(bytes.fromHex((oih.endpoint.txt || {})['ha.payload'] || '') || new Uint8Array(0));
    const mac = hints.mac || (answer && answer.mac);
    const model = answer ? answer.model : hints.model;
    try {
      this.primary = await this.hub.add({ host, mac, model, name });
    } catch (error) {
      if (!hints.mac) throw error;
      // The address of a saved device may have changed: find it by its MAC.
      const found = (await this.hub.discover()).find((item) => item.mac === hints.mac);
      if (!found) throw error;
      this.primary = await this.hub.add({ host: found.host, mac: found.mac, name });
      await this.link.devices.update(record.id, { hints: { ...hints, host: found.host } });
    }
    this.record = record;
    await this.checkSaved();
  },

  /** Whether the primary device is one of the user's devices already. */
  async checkSaved() {
    if (!this.primary) return;
    if (this.record) {
      this.setData({ canSave: false, saved: true });
      return;
    }
    const records = await this.link.devices.list().catch(() => []);
    const saved = records.some((item) => item.hints && item.hints.mac === this.primary.mac);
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
      this.setData({ status: error.code === 'unsupported' ? t('noBroadcast') : error.message });
    } finally {
      this.setData({ busy: false });
    }
  },

  scan() {
    return this.onScan();
  },

  async onSave() {
    if (!this.primary) return;
    try {
      await this.link.devices.add({
        name: this.primary.name,
        hints: { host: this.primary.host, port: fluxled.DISCOVERY_PORT, mac: this.primary.mac, model: this.primary.model },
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
