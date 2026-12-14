const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const bytes = require('../../utils/libs/bytes/bytes.js');
const entities = require('../../utils/libs/entities/index.js');
const midea = require('../../utils/libs/protocols/midea/index.js');

const SECRET_NAME = 'midea';

const texts = {
  noLink: {
    en: 'This mini program reaches the appliances through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问家电，请更新应用。',
  },
  scan: { en: 'Search the network', zh: '搜索网络' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  connecting: { en: 'Connecting to {name}…', zh: '正在连接 {name}…' },
  found: { en: '{n} found on the network', zh: '网络里找到 {n} 台' },
  none: { en: 'No Midea appliance answered.', zh: '没有美的家电响应。' },
  noBroadcast: {
    en: 'This gateway cannot send broadcasts. Enter the address of the appliance, or update the gateway.',
    zh: '这个网关发不了广播。请输入家电的地址，或升级网关。',
  },
  address: { en: 'IP address of an appliance', zh: '家电的 IP 地址' },
  add: { en: 'Open', zh: '打开' },
  save: { en: 'Add to my devices', zh: '添加到我的设备' },
  saved: { en: 'In my devices', zh: '已在我的设备里' },
  unreachable: { en: '{name} does not answer: {message}', zh: '{name} 没有响应：{message}' },
  empty: { en: 'No appliance yet. Search the network or enter an address.', zh: '还没有家电，请搜索网络或输入地址。' },
  needsToken: { en: '{name} uses protocol 3', zh: '{name} 使用协议 3' },
  tokenHelp: {
    en: 'Enter the token (128 hexadecimal digits) and key (64 digits) of this appliance. They come from the Midea cloud, for example with the midea-local command line tool; this mini program does not log in to the cloud. They are kept with the device in your account.',
    zh: '请填写这台家电的 token（128 位十六进制）与 key（64 位）。它们来自美的云，例如用 midea-local 的命令行工具取得；本小程序不登录美的云。填写后随设备保存在你的账号里。',
  },
  token: { en: 'Token', zh: 'Token' },
  key: { en: 'Key', zh: 'Key' },
  connect: { en: 'Connect', zh: '连接' },
  cancel: { en: 'Cancel', zh: '取消' },
  others: { en: 'Not supported yet', zh: '暂不支持' },
  other: { en: '{host}: appliance type 0x{type} ({model})', zh: '{host}：家电类型 0x{type}（{model}）' },
  ac: { en: 'Air conditioner', zh: '空调' },
  a1: { en: 'Dehumidifier', zh: '除湿机' },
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

/** The discovery answer a broadcast launch carries in `ha.payload`, or null. */
function answerOf(endpoint) {
  const txt = endpoint.txt || {};
  if (oih.context.match !== 'broadcast' || !txt['ha.payload'] || !txt['ha.host']) return null;
  try {
    return midea.parseDiscovery(bytes.fromHex(txt['ha.payload']), txt['ha.host']);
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
    pending: null,
    token: '',
    key: '',
    others: [],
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
    const labels = {};
    ['scan', 'save', 'saved', 'address', 'add', 'tokenHelp', 'token', 'key', 'connect', 'cancel', 'others'].forEach((key) => (labels[key] = t(key)));
    this.setData({ style: oih.themeStyle(), locale: oih.locale, labels, empty: t('empty') });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return;
    }
    this.records = [];
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.hub = midea.createHub({
      link: this.link,
      store: this.store,
      interval: 30000,
      credentials: {
        load: (deviceId) => {
          const record = this.recordOf(deviceId);
          return record ? this.link.config.device(record.id).get(SECRET_NAME) : null;
        },
        save: (deviceId, value) => {
          const record = this.recordOf(deviceId);
          return record ? this.link.config.device(record.id).set(SECRET_NAME, value) : null;
        },
      },
      onError: (error, entry) => this.setData({ status: t('unreachable', { name: this.nameOf(entry.info), message: error.message }) }),
    });
    this.openTarget().catch((error) => this.setData({ status: error.message }));
  },

  nameOf(info) {
    return info.name || (midea.supported(info.type) ? t(midea.supported(info.type)) : 'Midea') + ' ' + (info.host || '');
  },

  recordOf(deviceId) {
    return this.records.find((item) => item.hints && String(item.hints.deviceId) === String(deviceId)) || null;
  },

  /** Opens an appliance; protocol 3 without a stored token shows the form. */
  async open(info) {
    try {
      const entry = await this.hub.add({ ...info, name: info.name || this.nameOf(info) });
      if (!this.primary) {
        this.primary = entry;
        this.checkSaved();
      }
      return entry;
    } catch (error) {
      if (error.code === 'needs_token') {
        this.setData({ pending: { info, title: t('needsToken', { name: this.nameOf(info) }) }, token: '', key: '' });
        return null;
      }
      if (error.code === 'unsupported') {
        this.showOther(info);
        return null;
      }
      throw error;
    }
  },

  showOther(info) {
    if (this.data.others.some((item) => item.deviceId === info.deviceId)) return;
    const text = t('other', { host: info.host, type: info.type, model: info.model || '?' });
    this.setData({ others: this.data.others.concat([{ deviceId: info.deviceId, text }]) });
  },

  /** Opens the device of the launch (a record, a discovered appliance, a mapping), or searches. */
  async openTarget() {
    this.records = await this.link.devices.list().catch(() => []);
    let record = null;
    if (this.link.device) record = await this.link.devices.get(this.link.device);
    const hints = (record && record.hints) || {};
    const answer = answerOf(oih.endpoint);
    const host = hints.host || targetOf(oih.endpoint);
    if (!host) return this.scan();
    const name = record ? record.name : oih.endpoint.name;
    this.setData({ status: t('connecting', { name: name || host }) });
    let info;
    if (record && hints.deviceId) {
      info = { host, port: hints.tcpPort, deviceId: hints.deviceId, type: hints.type, protocol: hints.protocol, model: hints.model, name };
    } else if (answer) {
      info = { ...answer, name };
    } else {
      info = { ...(await this.hub.identify(host)), name };
    }
    try {
      await this.open(info);
    } catch (error) {
      if (!record || error.code !== 'timeout') throw error;
      // The address of a saved appliance may have changed: find it by its device id.
      const found = (await this.hub.discover().catch(() => [])).find((item) => item.deviceId === String(hints.deviceId));
      if (!found) throw error;
      await this.open({ ...found, name });
      await this.link.devices.update(record.id, { hints: { ...hints, host: found.host } });
    }
    this.record = record;
    this.setData({ status: '' });
    this.checkSaved();
  },

  checkSaved() {
    if (!this.primary) return;
    const saved = !!this.record || !!this.recordOf(this.primary.deviceId);
    this.setData({ canSave: !saved, saved });
  },

  async onScan() {
    if (this.data.busy) return;
    this.setData({ busy: true, status: t('scanning') });
    try {
      const found = await this.hub.discover();
      this.setData({ status: found.length > 0 ? t('found', { n: found.length }) : t('none') });
      for (const item of found) {
        const record = this.recordOf(item.deviceId);
        await this.open({ ...item, name: record ? record.name : undefined }).catch((error) =>
          this.setData({ status: t('unreachable', { name: this.nameOf(item), message: error.message }) }),
        );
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
    this.setData({ busy: true, status: t('connecting', { name: host }) });
    try {
      const info = await this.hub.identify(host);
      await this.open(info);
      this.setData({ status: '' });
    } catch (error) {
      this.setData({ status: t('unreachable', { name: host, message: error.message }) });
    } finally {
      this.setData({ busy: false });
    }
  },

  onToken(event) {
    this.setData({ token: String(event.detail.value || '').trim() });
  },

  onKey(event) {
    this.setData({ key: String(event.detail.value || '').trim() });
  },

  async onConnectToken() {
    const pending = this.data.pending;
    if (!pending || this.data.busy) return;
    this.setData({ busy: true, status: t('connecting', { name: this.nameOf(pending.info) }) });
    try {
      await this.open({ ...pending.info, token: this.data.token, key: this.data.key });
      this.setData({ pending: null, token: '', key: '', status: '' });
    } catch (error) {
      this.setData({ status: error.message });
    } finally {
      this.setData({ busy: false });
    }
  },

  onCancelToken() {
    this.setData({ pending: null, token: '', key: '' });
  },

  async onSave() {
    if (!this.primary) return;
    const info = this.primary.info;
    try {
      const record = await this.link.devices.add({
        name: this.primary.name || this.nameOf(info),
        hints: {
          host: info.host,
          port: info.answerPort || midea.DISCOVERY_PORTS[0],
          tcpPort: info.port || midea.TCP_PORT,
          deviceId: String(info.deviceId),
          type: info.type,
          protocol: info.protocol,
          mac: info.mac || '',
          model: info.model || '',
        },
      });
      this.records.push(record);
      const secret = this.hub.secretOf(info.deviceId);
      if (secret) await this.link.config.device(record.id).set(SECRET_NAME, secret);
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
