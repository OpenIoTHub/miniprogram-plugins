const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const tplink = require('../../utils/libs/protocols/tplink/index.js');

const CREDENTIALS = 'credentials';

const texts = {
  noLink: {
    en: 'This mini program reaches the devices through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问设备，请更新应用。',
  },
  scan: { en: 'Search the network', zh: '搜索网络' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  found: { en: '{n} found on the network', zh: '网络里找到 {n} 台' },
  none: { en: 'No TP-Link device answered.', zh: '没有 TP-Link 设备响应。' },
  noBroadcast: {
    en: 'This gateway cannot send broadcasts. Open a device the app found, or update the gateway.',
    zh: '这个网关发不了广播。请从应用找到的设备打开，或升级网关。',
  },
  account: { en: 'TP-Link account', zh: 'TP-Link 账号' },
  needAccount: {
    en: '{name} needs the e-mail and password of the TP-Link account it was set up with (Kasa or Tapo app).',
    zh: '{name} 需要设置它时用的 TP-Link 账号（Kasa 或 Tapo 应用）的邮箱和密码。',
  },
  accountNote: {
    en: 'Stored with the settings of this mini program in your OpenIoTHub account, so your other phones can use it.',
    zh: '保存在你 OpenIoTHub 账号里这个小程序的设置中，你的其他手机也能用。',
  },
  username: { en: 'E-mail', zh: '邮箱' },
  password: { en: 'Password', zh: '密码' },
  apply: { en: 'Save and connect', zh: '保存并连接' },
  cancel: { en: 'Cancel', zh: '取消' },
  forget: { en: 'Forget the account', zh: '删除账号' },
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

/** What the discovery answer of the launch tells about the device, when there is one. */
function announcedOf(endpoint, host) {
  const txt = endpoint.txt || {};
  const payload = txt['ha.payload'];
  if (!payload) return null;
  try {
    const data = new Uint8Array(payload.match(/../g).map((pair) => parseInt(pair, 16)));
    return tplink.discovery.parseAny(data, host, Number(txt['ha.port'])) || null;
  } catch (error) {
    return null;
  }
}

function macText(mac) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  return hex.length === 12 ? hex.match(/../g).join(':') : undefined;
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
    asking: false,
    askText: '',
    hasAccount: false,
    username: '',
    password: '',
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

  async start() {
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      labels: {
        scan: t('scan'),
        save: t('save'),
        saved: t('saved'),
        account: t('account'),
        accountNote: t('accountNote'),
        username: t('username'),
        password: t('password'),
        apply: t('apply'),
        cancel: t('cancel'),
        forget: t('forget'),
      },
      empty: t('empty'),
    });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return;
    }
    const credentials = await this.link.config.get(CREDENTIALS).catch(() => null);
    this.setData({ hasAccount: !!(credentials && credentials.username), username: (credentials && credentials.username) || '' });
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.hub = tplink.createHub({
      link: this.link,
      store: this.store,
      credentials,
      onError: (error, device) => this.setData({ status: t('unreachable', { name: device.name || device.host, message: error.message }) }),
    });
    this.waiting = [];
    this.openTarget().catch((error) => this.failed(error, oih.endpoint.name, error.retry));
  },

  /** Shows an error; one that needs the account opens the account form and keeps the device to retry. */
  failed(error, name, retry) {
    if (error.code === 'auth') {
      if (retry) this.waiting.push(retry);
      this.setData({ asking: true, askText: t('needAccount', { name: name || '' }), status: '' });
      return;
    }
    this.setData({ status: error.message });
  },

  /** Opens the device of the launch (a record, a discovered device, a mapping), or searches. */
  async openTarget() {
    let record = null;
    if (this.link.device) record = await this.link.devices.get(this.link.device);
    const hints = (record && record.hints) || {};
    const host = hints.host || targetOf(oih.endpoint);
    if (!host) return this.scan();
    const announced = (!hints.host && announcedOf(oih.endpoint, host)) || {};
    const target = { ...announced, host, name: record ? record.name : undefined };
    const open = async () => {
      this.primary = await this.hub.add(target);
      this.record = record;
      await this.checkSaved();
    };
    try {
      await open();
    } catch (error) {
      // After the account is entered the same device is tried again.
      error.retry = open;
      throw error;
    }
  },

  /** Whether the primary device is one of the user's devices already. */
  async checkSaved() {
    if (!this.primary) return;
    if (this.record) {
      this.setData({ canSave: false, saved: true });
      return;
    }
    const records = await this.link.devices.list().catch(() => []);
    const mac = macText(this.primary.mac);
    const saved = records.some((item) => item.hints && (mac ? item.hints.mac === mac : item.hints.host === this.primary.host));
    this.setData({ canSave: !saved, saved });
  },

  async onScan() {
    if (this.data.busy) return;
    this.setData({ busy: true, status: t('scanning') });
    try {
      const found = await this.hub.discover();
      let locked = null;
      await Promise.all(
        found.map((item) =>
          this.hub.add(item).catch((error) => {
            if (error.code === 'auth') {
              locked = item;
              this.waiting.push(() => this.hub.add(item));
            }
            return null;
          })
        )
      );
      this.setData({ status: found.length > 0 ? t('found', { n: found.length }) : t('none') });
      if (locked) this.setData({ asking: true, askText: t('needAccount', { name: locked.alias || locked.model || locked.host }) });
    } catch (error) {
      this.setData({ status: error.code === 'unsupported' ? t('noBroadcast') : error.message });
    } finally {
      this.setData({ busy: false });
    }
  },

  scan() {
    return this.onScan();
  },

  onAccount() {
    this.setData({ asking: !this.data.asking, askText: '' });
  },

  onUsername(event) {
    this.setData({ username: event.detail.value });
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onCancel() {
    this.setData({ asking: false, password: '' });
  },

  async onApply() {
    const credentials = { username: String(this.data.username || '').trim(), password: String(this.data.password || '') };
    if (!credentials.username) return;
    try {
      await this.link.config.set(CREDENTIALS, credentials);
    } catch (error) {
      oih.ui.toast(error.message, { error: true });
      return;
    }
    this.hub.setCredentials(credentials);
    this.setData({ asking: false, password: '', hasAccount: true });
    const waiting = this.waiting.splice(0);
    for (const retry of waiting) {
      try {
        await retry();
      } catch (error) {
        this.failed(error, '', retry);
      }
    }
    if (waiting.length === 0) this.hub.refresh();
  },

  async onForget() {
    await this.link.config.remove(CREDENTIALS).catch(() => null);
    this.hub.setCredentials(null);
    this.setData({ hasAccount: false, username: '', password: '', asking: false });
  },

  async onSave() {
    if (!this.primary) return;
    const primary = this.primary;
    const port = primary.encryption === 'XOR' ? tplink.PORT : primary.httpPort || 80;
    try {
      await this.link.devices.add({
        name: primary.name,
        hints: { host: primary.host, port, mac: macText(primary.mac), model: primary.model || undefined },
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
