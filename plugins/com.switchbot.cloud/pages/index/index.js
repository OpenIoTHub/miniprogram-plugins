const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const cloud = require('../../utils/libs/cloud/index.js');
const switchbot = require('../../utils/libs/protocols/switchbot-cloud/index.js');

const texts = {
  noLink: {
    en: 'This mini program reaches the SwitchBot cloud through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问 SwitchBot 云，请更新应用。',
  },
  intro: {
    en: 'Enter the token and secret of the SwitchBot app: Profile → Preferences → About, tap App Version 10 times, then Developer Options.',
    zh: '填入 SwitchBot 应用里的令牌和密钥：个人主页 → 偏好设置 → 关于，连点「应用版本」10 次，再进入开发者选项。',
  },
  token: { en: 'Token', zh: '令牌' },
  secret: { en: 'Secret', zh: '密钥' },
  signIn: { en: 'Sign in', zh: '登录' },
  checking: { en: 'Checking the account…', zh: '正在检查账号…' },
  missing: { en: 'Enter both the token and the secret.', zh: '请填入令牌和密钥。' },
  unauthorized: {
    en: 'SwitchBot refused the token and secret, or the account has used its 10000 requests of today.',
    zh: 'SwitchBot 拒绝了令牌和密钥，或者这个账号今天的 10000 次请求已经用完。',
  },
  offline: { en: 'The device or its hub is offline.', zh: '设备或它的网关离线。' },
  noAccount: {
    en: 'This device belongs to a SwitchBot account that is not signed in here. Sign in again.',
    zh: '这台设备所属的 SwitchBot 账号不在这里，请重新登录。',
  },
  devices: { en: 'Devices of the account', zh: '账号里的设备' },
  loading: { en: 'Loading the devices…', zh: '正在读取设备…' },
  none: { en: 'The account has no devices.', zh: '账号里没有设备。' },
  show: { en: 'Show', zh: '显示' },
  hide: { en: 'Hide', zh: '隐藏' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备里' },
  added: { en: 'Added to my devices', zh: '已添加到我的设备' },
  remote: { en: 'Infrared remote · {type}', zh: '红外遥控 · {type}' },
  noCloud: { en: '{type} · cloud service off', zh: '{type} · 云服务未开启' },
  custom: {
    en: 'Its buttons were learned in the SwitchBot app; the API cannot list them.',
    zh: '它的按钮是在 SwitchBot 应用里学习的，接口列不出来。',
  },
  nothing: { en: 'Nothing to show for this device.', zh: '这台设备没有可显示的内容。' },
  change: { en: 'Change account', zh: '更换账号' },
  forget: { en: 'Sign out', zh: '退出登录' },
  empty: { en: 'Tap Show on a device to control it here.', zh: '点设备的「显示」在这里控制它。' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : String(values[name])));

function describe(error) {
  if (error && error.code === 'unauthorized') return t('unauthorized');
  if (error && error.code === 'offline') return t('offline');
  return (error && error.message) || String(error);
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    t: {},
    mode: 'loading',
    token: '',
    secret: '',
    busy: false,
    status: '',
    items: [],
    groups: [],
    empty: '',
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: describe(error) }));
  },

  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
    if (this.client) this.client.close();
  },

  async start() {
    const labels = {};
    for (const key of ['intro', 'token', 'secret', 'signIn', 'devices', 'show', 'hide', 'remember', 'remembered', 'change', 'forget']) labels[key] = t(key);
    this.setData({ style: oih.themeStyle(), locale: oih.locale, t: labels, empty: t('empty') });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return;
    }
    this.client = cloud.client(this.link);
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.record = this.link.device ? await this.link.devices.get(this.link.device) : null;
    const hints = (this.record && this.record.hints) || {};
    this.label = typeof hints.account === 'string' ? hints.account : '';
    const stored = await cloud.account.read(this.link, this.label);
    if (!stored || !stored.token || !stored.secret) {
      this.setData({ mode: 'account', status: this.record ? t('noAccount') : '' });
      return;
    }
    this.setData({ token: stored.token, secret: stored.secret });
    this.useAccount(stored);
    if (this.record) await this.openRecord(this.record);
    else await this.listDevices();
  },

  useAccount(stored) {
    if (this.hub) this.hub.close();
    this.store.listDevices().forEach((device) => this.store.removeDevice(device.deviceId));
    this.shown = {};
    this.api = switchbot.api(this.client, { token: stored.token, secret: stored.secret, link: this.link });
    this.hub = switchbot.createHub({
      api: this.api,
      store: this.store,
      onError: (error) => this.setData({ status: describe(error) }),
    });
  },

  /** A launch from a saved device: only that device, from its hints. */
  async openRecord(record) {
    const hints = record.hints || {};
    const item = { id: String(hints.id), name: record.name, type: hints.type || '', remote: hints.remote === true, cloud: true };
    this.setData({ mode: 'device', status: '' });
    const added = await this.hub.add(item);
    if (added.kind === 'custom') this.setData({ status: t('custom') });
    else if (added.entities.length === 0) this.setData({ status: t('nothing') });
  },

  async listDevices(known) {
    this.setData({ mode: 'devices', status: known ? '' : t('loading') });
    try {
      this.list = known || (await this.api.devices());
      const saved = await this.savedIds();
      this.shown = this.shown || {};
      this.setData({ items: this.list.map((item) => this.itemOf(item, saved)), status: this.list.length === 0 ? t('none') : '' });
    } catch (error) {
      this.setData({ status: describe(error) });
      if (error.code === 'unauthorized') this.setData({ mode: 'account' });
    }
  },

  async savedIds() {
    const list = await this.link.devices.list().catch(() => []);
    const ids = {};
    for (const record of list) if (records.sameRoute(this.link, record) && record.hints && record.hints.id) ids[String(record.hints.id)] = true;
    return ids;
  },

  itemOf(item, saved) {
    const kind = switchbot.devices.kindOf(item);
    let detail = item.type;
    if (item.remote) detail = t('remote', { type: item.type });
    else if (item.cloud === false) detail = t('noCloud', { type: item.type });
    return { id: item.id, name: item.name, detail, saved: !!saved[item.id], shown: !!this.shown[item.id], controllable: kind !== 'custom' };
  },

  refreshItems() {
    this.savedIds().then((saved) => this.setData({ items: (this.list || []).map((item) => this.itemOf(item, saved)) }));
  },

  onInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
  },

  async onSignIn() {
    const token = String(this.data.token || '').trim();
    const secret = String(this.data.secret || '').trim();
    if (!token || !secret) {
      this.setData({ status: t('missing') });
      return;
    }
    this.setData({ busy: true, status: t('checking') });
    try {
      const api = switchbot.api(this.client, { token, secret, link: this.link });
      const list = await api.devices();
      await cloud.account.write(this.link, this.label, { token, secret });
      this.useAccount({ token, secret });
      if (this.record) await this.openRecord(this.record);
      else await this.listDevices(list);
    } catch (error) {
      this.setData({ status: describe(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  onChangeAccount() {
    this.setData({ mode: 'account', status: '' });
  },

  async onForget() {
    try {
      await cloud.account.remove(this.link, this.label);
      if (this.hub) this.hub.close();
      this.hub = null;
      this.shown = {};
      this.store.listDevices().forEach((device) => this.store.removeDevice(device.deviceId));
      this.setData({ mode: 'account', token: '', secret: '', items: [], status: '' });
    } catch (error) {
      oih.ui.toast(describe(error), { error: true });
    }
  },

  itemById(id) {
    return (this.list || []).find((item) => item.id === id) || null;
  },

  async onToggleShow(event) {
    const item = this.itemById(event.currentTarget.dataset.id);
    if (!item || !this.hub) return;
    if (this.shown[item.id]) {
      delete this.shown[item.id];
      this.hub.remove(item.id);
    } else {
      this.shown[item.id] = true;
      const added = await this.hub.add(item).catch((error) => {
        delete this.shown[item.id];
        this.setData({ status: describe(error) });
        return null;
      });
      if (added && added.entities.length === 0) this.setData({ status: t('nothing') });
    }
    this.refreshItems();
  },

  async onRemember(event) {
    const item = this.itemById(event.currentTarget.dataset.id);
    if (!item) return;
    try {
      const saved = await records.remember(this.link, {
        name: item.name,
        hints: { account: this.label, id: item.id, type: item.type, remote: item.remote },
        keys: [['id']],
      });
      if (saved.added) oih.ui.toast(t('added'));
      this.refreshItems();
    } catch (error) {
      oih.ui.toast(describe(error), { error: true });
    }
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(describe(error), { error: true }));
  },
});
