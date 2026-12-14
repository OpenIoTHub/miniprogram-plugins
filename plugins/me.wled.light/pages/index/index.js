const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const wled = require('../../utils/wled.js');

const texts = {
  finding: { en: 'Looking for the WLED device…', zh: '正在查找 WLED 设备…' },
  live: { en: 'Live updates over the WebSocket', zh: '经 WebSocket 实时更新' },
  polling: { en: 'Updated every 10 seconds', zh: '每 10 秒更新一次' },
  offline: { en: 'The device does not answer: {message}', zh: '设备没有响应：{message}' },
  notFound: { en: 'No WLED device answers here: {message}', zh: '这里没有 WLED 设备响应：{message}' },
  tooOld: { en: 'Update the firmware of this WLED device: {message}', zh: '请更新这台 WLED 设备的固件：{message}' },
  otherDevice: {
    en: 'Another WLED device answers at the saved address: {message}',
    zh: '保存的地址上是另一台 WLED 设备：{message}',
  },
  retry: { en: 'Try again', zh: '重试' },
  add: { en: 'Add to my devices', zh: '添加到我的设备' },
  added: { en: 'In your devices', zh: '已在我的设备中' },
  addedToast: { en: 'Added to your devices', zh: '已添加到我的设备' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

/**
 * The device's address in its own network: what discovery saw (ha.host), the
 * far end of a tunnel, or the endpoint itself when it is not a tunnel of the app.
 */
function ownAddress(endpoint) {
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || (net.isLoopback(endpoint.host) ? '' : endpoint.host);
  const port = Number(txt['ha.port']) || endpoint.remotePort || endpoint.port || 80;
  return { host: host || '', port };
}

function errorText(error) {
  const message = (error && error.message) || String(error);
  if (error && error.code === 'unsupported_version') return t('tooOld', { message });
  if (error && error.code === 'mac_mismatch') return t('otherDevice', { message });
  return t('notFound', { message });
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    groups: [],
    finding: true,
    status: '',
    canAdd: false,
    added: false,
    adding: false,
    t: {},
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => {
        this.setData({
          style: oih.themeStyle(),
          locale: oih.locale,
          t: { finding: t('finding'), retry: t('retry'), add: t('add'), added: t('added') },
        });
        return this.start();
      })
      .catch((error) => this.setData({ error: error.message, finding: false }));
  },

  onUnload() {
    this.closed = true;
    this.stop();
  },

  start() {
    if (this.closed) return null;
    this.link = linkClient.of(oih.context);
    // Devices on the gateway's network go through the link; the endpoint, a
    // tunnel of the app on 127.0.0.1 or the device on the phone's network,
    // is reached directly.
    this.client = net.create(this.link);
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    const client = this.client;
    // A page closed or retried meanwhile has another client, or none.
    const current = () => !this.closed && this.client === client;
    return this.find()
      .then((found) => (current() ? this.follow(found) : null))
      .catch((error) => {
        if (current()) this.setData({ error: errorText(error), finding: false });
      });
  },

  stop() {
    if (this.device) this.device.close();
    if (this.view) this.view.detach();
    if (this.client) this.client.close();
    this.device = null;
    this.view = null;
    this.client = null;
  },

  /**
   * Opened from a device record, the endpoint is what the app found from its
   * hints; the hints themselves and an mDNS browse for the same MAC follow.
   */
  find() {
    const link = this.link;
    const record = link.available && link.device ? link.devices.get(link.device).catch(() => null) : Promise.resolve(null);
    return record.then((saved) => {
      this.record = saved;
      const hints = (saved && saved.hints) || {};
      const endpoint = oih.endpoint;
      const addresses = [];
      if (endpoint.host && endpoint.port > 0) addresses.push({ host: endpoint.host, port: endpoint.port });
      if (hints.host) addresses.push({ host: hints.host, port: hints.port || 80 });
      const own = ownAddress(endpoint);
      if (own.host) addresses.push(own);
      return wled.locate({ client: this.client, link, addresses, mac: hints.mac, instance: hints.instance });
    });
  },

  follow(found) {
    this.found = found;
    this.device = wled.connect({
      client: this.client,
      store: this.store,
      host: found.host,
      port: found.port,
      mac: found.info.mac,
      onStatus: (status) => this.showStatus(status),
    });
    this.device.ready
      .then((info) => this.offerRecord(info))
      .catch((error) => {
        if (error.code === 'unsupported_version' || error.code === 'mac_mismatch') {
          this.stop();
          this.setData({ error: errorText(error) });
        }
      });
  },

  showStatus({ reachable, live, error }) {
    let status = live ? t('live') : t('polling');
    if (!reachable) status = t('offline', { message: (error && error.message) || '' });
    this.setData({ status, finding: false });
  },

  /** What finds the device again on any phone of the account (STANDARD.md 4.4). */
  hintsOf(info) {
    const endpoint = oih.endpoint;
    const txt = endpoint.txt || {};
    const saved = (this.record && this.record.hints) || {};
    let own = ownAddress(endpoint);
    if (!own.host && !net.isLoopback(this.found.host)) own = { host: this.found.host, port: this.found.port };
    if (!own.host && info.ip) own = { host: info.ip, port: 80 };
    return {
      mdnsType: wled.MDNS_TYPE,
      instance: txt.instance || txt['ha.name'] || saved.instance || '',
      host: own.host,
      port: own.port,
      mac: wled.normalizeMac(info.mac),
    };
  },

  offerRecord(info) {
    const link = this.link;
    if (!link.available) return null;
    const hints = this.hintsOf(info);
    if (this.record) {
      this.setData({ canAdd: true, added: true });
      const saved = this.record.hints || {};
      // The address moved, or the record came from an older version: keep the hints current.
      if (saved.host !== hints.host || saved.port !== hints.port || saved.mac !== hints.mac || (!saved.instance && hints.instance)) {
        return link.devices.update(this.record.id, { hints }).catch(() => null);
      }
      return null;
    }
    return link.devices
      .list()
      .then((records) => {
        const known = records.some((record) => record.hints && record.hints.mac === hints.mac);
        this.setData({ canAdd: true, added: known });
      })
      .catch(() => null);
  },

  onAdd() {
    const info = this.device && this.device.info();
    if (!info || this.data.adding) return;
    this.setData({ adding: true });
    this.link.devices
      .add({ name: String(info.name || 'WLED').slice(0, 64), hints: this.hintsOf(info) })
      .then((record) => {
        this.record = record;
        this.setData({ added: true, adding: false });
        oih.ui.toast(t('addedToast'));
      })
      .catch((error) => {
        this.setData({ adding: false });
        oih.ui.toast(error.message, { error: true });
      });
  },

  onRetry() {
    this.stop();
    this.setData({ error: '', finding: true, status: '' });
    this.start();
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
