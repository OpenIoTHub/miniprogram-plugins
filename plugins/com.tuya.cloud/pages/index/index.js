const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const cloud = require('../../utils/libs/cloud/index.js');
const tuya = require('../../utils/libs/protocols/tuya-cloud/index.js');

const texts = {
  noLink: {
    en: 'This mini program reaches the Tuya cloud through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问涂鸦云，请更新应用。',
  },
  intro: {
    en: 'Create a cloud project on the Tuya Developer Platform (platform.tuya.com), link your Smart Life or Tuya Smart account to it under Devices, then enter the project\'s Access ID, Access Secret and data centre.',
    zh: '在涂鸦开发者平台（platform.tuya.com）建一个云项目，在「设备」里关联你的「智能生活」或「涂鸦智能」账号，再填入项目的 Access ID、Access Secret 和数据中心。',
  },
  clientId: { en: 'Access ID', zh: 'Access ID' },
  secret: { en: 'Access Secret', zh: 'Access Secret' },
  region: { en: 'Data centre', zh: '数据中心' },
  signIn: { en: 'Sign in', zh: '登录' },
  checking: { en: 'Checking the project…', zh: '正在检查项目…' },
  missing: { en: 'Enter both the Access ID and the Access Secret.', zh: '请填入 Access ID 和 Access Secret。' },
  unauthorized: { en: 'Tuya refused the Access ID and Access Secret.', zh: '涂鸦拒绝了 Access ID 和 Access Secret。' },
  wrong_region: { en: 'The project is in another data centre: choose another one.', zh: '项目在另一个数据中心，请换一个。' },
  permission_denied: {
    en: 'The project may not read this. Link the app account under Devices and authorise IoT Core for the project.',
    zh: '项目没有权限。请在「设备」里关联 App 账号，并为项目授权 IoT Core。',
  },
  not_subscribed: {
    en: 'The project has not subscribed to the API it needs (IoT Core), or its plan has expired.',
    zh: '项目没有订阅需要的接口（IoT Core），或套餐已过期。',
  },
  bad_time: { en: 'The clock of the phone is wrong.', zh: '手机的时间不对。' },
  offline: { en: 'The device is offline.', zh: '设备离线。' },
  noAccount: {
    en: 'This device belongs to a Tuya project that is not signed in here. Sign in again.',
    zh: '这台设备所属的涂鸦项目不在这里，请重新登录。',
  },
  devices: { en: 'Devices of the linked accounts', zh: '关联账号里的设备' },
  loading: { en: 'Loading the devices…', zh: '正在读取设备…' },
  none: { en: 'No devices: link an app account to the project under Devices.', zh: '没有设备：请在项目的「设备」里关联 App 账号。' },
  offlineMark: { en: '{detail} · offline', zh: '{detail} · 离线' },
  show: { en: 'Show', zh: '显示' },
  hide: { en: 'Hide', zh: '隐藏' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备里' },
  added: { en: 'Added to my devices', zh: '已添加到我的设备' },
  nothing: { en: 'This device has no data points to show.', zh: '这台设备没有可显示的功能点。' },
  change: { en: 'Change project', zh: '更换项目' },
  forget: { en: 'Sign out', zh: '退出登录' },
  empty: { en: 'Tap Show on a device to control it here.', zh: '点设备的「显示」在这里控制它。' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : String(values[name])));

function describe(error) {
  if (error && texts[error.code]) return t(error.code);
  return (error && error.message) || String(error);
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    t: {},
    mode: 'loading',
    clientId: '',
    secret: '',
    regions: [],
    regionIndex: 0,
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
    for (const key of ['intro', 'clientId', 'secret', 'region', 'signIn', 'devices', 'show', 'hide', 'remember', 'remembered', 'change', 'forget']) labels[key] = t(key);
    const regions = tuya.REGIONS.map((region) => oih.localize(region.name));
    this.setData({ style: oih.themeStyle(), locale: oih.locale, t: labels, empty: t('empty'), regions, regionIndex: oih.locale.indexOf('zh') === 0 ? 0 : 3 });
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
    if (!stored || !stored.clientId || !stored.secret || !tuya.regionOf(stored.region)) {
      this.setData({ mode: 'account', status: this.record ? t('noAccount') : '' });
      return;
    }
    this.setData({ clientId: stored.clientId, secret: stored.secret, regionIndex: tuya.REGIONS.indexOf(tuya.regionOf(stored.region)) });
    this.useAccount(stored);
    if (this.record) await this.openRecord(this.record);
    else await this.listDevices();
  },

  useAccount(stored) {
    if (this.hub) this.hub.close();
    this.store.listDevices().forEach((device) => this.store.removeDevice(device.deviceId));
    this.shown = {};
    this.api = tuya.api(this.client, { clientId: stored.clientId, secret: stored.secret, region: stored.region, link: this.link });
    this.hub = tuya.createHub({
      api: this.api,
      store: this.store,
      onError: (error) => this.setData({ status: describe(error) }),
    });
  },

  /** A launch from a saved device: only that device, from its hints. */
  async openRecord(record) {
    const hints = record.hints || {};
    const item = { id: String(hints.id), name: record.name, category: hints.category || '', product: hints.product || '' };
    this.setData({ mode: 'device', status: '' });
    try {
      const added = await this.hub.add(item);
      if (added.entities.length === 0) this.setData({ status: t('nothing') });
    } catch (error) {
      this.setData({ status: describe(error) });
      if (error.code === 'unauthorized') this.setData({ mode: 'account' });
    }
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
      if (error.code === 'unauthorized' || error.code === 'wrong_region') this.setData({ mode: 'account' });
    }
  },

  async savedIds() {
    const list = await this.link.devices.list().catch(() => []);
    const ids = {};
    for (const record of list) if (records.sameRoute(this.link, record) && record.hints && record.hints.id) ids[String(record.hints.id)] = true;
    return ids;
  },

  itemOf(item, saved) {
    const detail = item.product || item.category;
    return { id: item.id, name: item.name, detail: item.online ? detail : t('offlineMark', { detail }), saved: !!saved[item.id], shown: !!this.shown[item.id] };
  },

  refreshItems() {
    this.savedIds().then((saved) => this.setData({ items: (this.list || []).map((item) => this.itemOf(item, saved)) }));
  },

  onInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
  },

  onRegion(event) {
    this.setData({ regionIndex: Number(event.detail.value) });
  },

  async onSignIn() {
    const clientId = String(this.data.clientId || '').trim();
    const secret = String(this.data.secret || '').trim();
    const region = (tuya.REGIONS[this.data.regionIndex] || tuya.REGIONS[0]).id;
    if (!clientId || !secret) {
      this.setData({ status: t('missing') });
      return;
    }
    this.setData({ busy: true, status: t('checking') });
    try {
      const api = tuya.api(this.client, { clientId, secret, region, link: this.link });
      const list = await api.devices();
      await cloud.account.write(this.link, this.label, { clientId, secret, region });
      this.useAccount({ clientId, secret, region });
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
      this.setData({ mode: 'account', clientId: '', secret: '', items: [], status: '' });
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
      try {
        const added = await this.hub.add(item);
        if (added.entities.length === 0) this.setData({ status: t('nothing') });
      } catch (error) {
        delete this.shown[item.id];
        this.setData({ status: describe(error) });
      }
    }
    this.refreshItems();
  },

  async onRemember(event) {
    const item = this.itemById(event.currentTarget.dataset.id);
    if (!item) return;
    try {
      const saved = await records.remember(this.link, {
        name: item.name,
        hints: { account: this.label, id: item.id, category: item.category, product: item.product },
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
