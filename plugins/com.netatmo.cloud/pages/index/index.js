const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const cloud = require('../../utils/libs/cloud/index.js');
const netatmo = require('../../utils/libs/protocols/netatmo/index.js');

const REDIRECT = 'http://127.0.0.1:8765/netatmo';

const texts = {
  noLink: {
    en: 'This mini program reaches the Netatmo cloud through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问 Netatmo 云，请更新应用。',
  },
  intro: {
    en: 'Create an app under My apps at dev.netatmo.com, add the redirect URI below to it, then enter its client ID and client secret. You sign in to Netatmo in the browser.',
    zh: '在 dev.netatmo.com 的 My apps 里建一个应用，把下面的回调地址加到应用里，再填入它的 Client ID 和 Client secret。登录 Netatmo 在浏览器里完成。',
  },
  clientId: { en: 'Client ID', zh: 'Client ID' },
  clientSecret: { en: 'Client secret', zh: 'Client secret' },
  redirect: { en: 'Redirect URI', zh: '回调地址（Redirect URI）' },
  signIn: { en: 'Sign in with Netatmo', zh: '登录 Netatmo' },
  missing: { en: 'Enter the client ID, the client secret and the redirect URI.', zh: '请填入 Client ID、Client secret 和回调地址。' },
  badRedirect: { en: 'The redirect URI is an http or https address.', zh: '回调地址是 http 或 https 地址。' },
  opening: { en: 'Sign in in the browser that opened; this page goes on by itself afterwards.', zh: '请在打开的浏览器里登录，登录后这个页面会自动继续。' },
  notListening: {
    en: 'Sign in in the browser. Afterwards it shows an address that may not load: copy the whole address and paste it below.',
    zh: '请在浏览器里登录。登录后浏览器显示的地址可能打不开：复制完整地址，粘贴到下面。',
  },
  openByHand: { en: 'If no browser opened, open this address:', zh: '如果没有打开浏览器，请打开这个地址：' },
  paste: { en: 'Address after the sign-in', zh: '登录后的地址' },
  finish: { en: 'Finish', zh: '完成' },
  cancel: { en: 'Cancel', zh: '取消' },
  expired: { en: 'The sign-in expired or was replaced. Sign in again.', zh: '登录已过期或被新的登录取代，请重新登录。' },
  denied: { en: 'The sign-in was refused in the browser.', zh: '浏览器里拒绝了登录。' },
  bad_state: { en: 'This address is from another sign-in. Sign in again.', zh: '这个地址来自另一次登录，请重新登录。' },
  login_required: { en: 'Netatmo no longer accepts this sign-in. Sign in again.', zh: 'Netatmo 不再接受这次登录，请重新登录。' },
  unsupported: { en: 'This app cannot open a sign-in page. Update the OpenIoTHub app.', zh: '这个应用不能打开登录页面，请更新 OpenIoTHub 应用。' },
  permission_denied: { en: 'The sign-in does not include the rights for this. Sign in again.', zh: '这次登录没有包含需要的权限，请重新登录。' },
  busy: { en: 'Too many requests to Netatmo. Try again later.', zh: '对 Netatmo 的请求过多，请稍后再试。' },
  noAccount: {
    en: 'This device belongs to a Netatmo account that is not signed in here. Sign in again.',
    zh: '这台设备所属的 Netatmo 账号不在这里，请重新登录。',
  },
  gone: { en: 'Netatmo no longer lists this.', zh: 'Netatmo 里已经没有这个了。' },
  devices: { en: 'Netatmo devices', zh: 'Netatmo 设备' },
  loading: { en: 'Loading…', zh: '正在读取…' },
  none: { en: 'This account has nothing this mini program shows.', zh: '这个账号里没有这个小程序能显示的设备。' },
  thermostat: { en: 'Thermostat', zh: '温控器' },
  valves: { en: 'Radiator valves', zh: '散热器阀门' },
  station: { en: 'Weather station', zh: '气象站' },
  coach: { en: 'Home Coach', zh: '空气质量监测' },
  camera: { en: 'Camera', zh: '摄像头' },
  doorbell: { en: 'Doorbell', zh: '门铃' },
  door: { en: 'Door tag', zh: '门磁' },
  siren: { en: 'Siren', zh: '警报器' },
  smoke: { en: 'Smoke alarm', zh: '烟雾报警器' },
  co: { en: 'CO alarm', zh: '一氧化碳报警器' },
  light: { en: 'Light', zh: '灯' },
  switch: { en: 'Switch', zh: '开关' },
  cover: { en: 'Shutter', zh: '卷帘' },
  fan: { en: 'Fan', zh: '风扇' },
  snapshot: { en: 'Latest picture', zh: '最近的画面' },
  noPicture: { en: 'No picture yet.', zh: '还没有画面。' },
  show: { en: 'Show', zh: '显示' },
  hide: { en: 'Hide', zh: '隐藏' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备里' },
  added: { en: 'Added to my devices', zh: '已添加到我的设备' },
  change: { en: 'Change account', zh: '更换账号' },
  forget: { en: 'Sign out', zh: '退出登录' },
  saveError: {
    en: 'The renewed Netatmo sign-in could not be saved; it is tried again. If this page is closed before that works, you may have to sign in again.',
    zh: '续期后的 Netatmo 登录没能保存，会再试。如果在保存成功前关闭这个页面，之后可能要重新登录。',
  },
  empty: { en: 'Tap Show on a device to see it here.', zh: '点设备的「显示」在这里查看。' },
};
/** Whether the stored token is still the one a refresh started from. */
const sameSignIn = (stored, previous) => !stored || !previous || stored.refresh_token === previous.refresh_token;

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
    clientSecret: '',
    redirect: REDIRECT,
    loginUrl: '',
    listening: false,
    pasted: '',
    busy: false,
    status: '',
    items: [],
    groups: [],
    empty: '',
    shots: [],
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: describe(error) }));
  },

  onUnload() {
    this.cancelLogin();
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
    if (this.client) this.client.close();
  },

  async start() {
    const labels = {};
    for (const key of ['intro', 'clientId', 'clientSecret', 'redirect', 'signIn', 'opening', 'notListening', 'openByHand', 'paste', 'finish', 'cancel', 'devices', 'show', 'hide', 'remember', 'remembered', 'change', 'forget']) labels[key] = t(key);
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
    const stored = (await cloud.account.read(this.link, this.label)) || {};
    this.setData({ clientId: stored.clientId || '', clientSecret: stored.clientSecret || '', redirect: stored.redirect || REDIRECT });
    if (!stored.clientId || !stored.clientSecret || !stored.token) {
      this.setData({ mode: 'account', status: this.record ? t('noAccount') : '' });
      return;
    }
    this.useAccount(stored);
    await this.showAccount();
  },

  useAccount(stored) {
    if (this.hub) this.hub.close();
    this.store.listDevices().forEach((device) => this.store.removeDevice(device.deviceId));
    this.list = null;
    this.shown = {};
    this.shots = {};
    const api = netatmo.api(this.client, {
      clientId: stored.clientId,
      clientSecret: stored.clientSecret,
      token: stored.token,
      // Netatmo renews the refresh token on every refresh: the old one stops working.
      // A sign-out or another sign-in since then is kept.
      save: (token, previous) =>
        this.api === api
          ? cloud.account.update(this.link, this.label, { token }, (current) => !!current && sameSignIn(current.token, previous))
          : null,
      onSaveError: () => {
        if (this.api === api) this.setData({ status: t('saveError') });
      },
    });
    this.api = api;
    this.hub = netatmo.createHub({
      api: this.api,
      store: this.store,
      onError: (error) => this.failed(error),
    });
  },

  showAccount() {
    return this.record ? this.openRecord(this.record) : this.listDevices();
  },

  failed(error) {
    this.setData({ status: describe(error) });
    if (error && error.code === 'login_required') this.setData({ mode: 'account' });
  },

  /** A launch from a saved room or station: only that one, found again by its id. */
  async openRecord(record) {
    const id = String((record.hints || {}).id || '');
    this.setData({ mode: 'device', status: t('loading') });
    try {
      const item = (await this.api.list()).find((candidate) => candidate.id === id);
      if (!item) {
        this.setData({ status: t('gone') });
        return;
      }
      this.shown[item.id] = true;
      await this.hub.add(item);
      this.setData({ status: '' });
      await this.pictures([item]);
    } catch (error) {
      this.failed(error);
    }
  },

  async listDevices() {
    this.setData({ mode: 'devices', status: t('loading') });
    try {
      this.list = await this.api.list();
      const saved = await this.savedIds();
      this.setData({ items: this.list.map((item) => this.itemOf(item, saved)), status: this.list.length === 0 ? t('none') : '' });
    } catch (error) {
      this.failed(error);
    }
  },

  async savedIds() {
    const list = await this.link.devices.list().catch(() => []);
    const ids = {};
    for (const record of list) if (records.sameRoute(this.link, record) && record.hints && record.hints.id) ids[String(record.hints.id)] = true;
    return ids;
  },

  kindOf(item) {
    if (item.kind === 'room') return item.valves ? t('valves') : t('thermostat');
    if (item.kind === 'camera' && !item.hls) return t('doorbell');
    return t(item.kind);
  },

  itemOf(item, saved) {
    const kind = this.kindOf(item);
    return { id: item.id, name: item.name, detail: item.place ? `${item.place} · ${kind}` : kind, saved: !!saved[item.id], shown: !!this.shown[item.id] };
  },

  refreshItems() {
    this.savedIds().then((saved) => this.setData({ items: (this.list || []).map((item) => this.itemOf(item, saved)) }));
  },

  onInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
  },

  async onSignIn() {
    const clientId = String(this.data.clientId || '').trim();
    const clientSecret = String(this.data.clientSecret || '').trim();
    const redirect = String(this.data.redirect || '').trim();
    if (!clientId || !clientSecret || !redirect) {
      this.setData({ status: t('missing') });
      return;
    }
    if (!/^https?:\/\/\S+$/.test(redirect)) {
      this.setData({ status: t('badRedirect') });
      return;
    }
    this.cancelLogin();
    this.setData({ busy: true, status: '' });
    try {
      const login = await netatmo.login(this.link, this.client, { clientId, clientSecret, redirect });
      this.login = login;
      this.signingIn = { clientId, clientSecret, redirect };
      this.setData({ mode: 'login', loginUrl: login.url, listening: login.listening, pasted: '' });
      login.wait().then(
        (token) => {
          if (this.login !== login) return null;
          if (token) return this.finishLogin(login, token);
          if (login.listening) this.setData({ status: t('expired') });
          return null;
        },
        (error) => {
          if (this.login === login) this.setData({ status: describe(error) });
        }
      );
    } catch (error) {
      this.setData({ status: describe(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onPaste() {
    const login = this.login;
    const address = String(this.data.pasted || '').trim();
    if (!login || !address) return;
    this.setData({ busy: true, status: '' });
    try {
      await this.finishLogin(login, await login.paste(address));
    } catch (error) {
      this.setData({ status: describe(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  /** Keeps the account once, whether the browser came back or the address was pasted. */
  async finishLogin(login, token) {
    if (this.login !== login) return;
    this.login = null;
    const account = Object.assign({}, this.signingIn, { token });
    try {
      await cloud.account.write(this.link, this.label, account);
    } catch (error) {
      this.setData({ mode: 'account', status: describe(error) });
      return;
    }
    this.useAccount(account);
    await this.showAccount();
  },

  cancelLogin() {
    const login = this.login;
    this.login = null;
    if (login) login.cancel().catch(() => {});
  },

  onCancelLogin() {
    this.cancelLogin();
    this.setData({ mode: 'account', status: '' });
  },

  onChangeAccount() {
    this.setData({ mode: 'account', status: '' });
  },

  async onForget() {
    try {
      await cloud.account.remove(this.link, this.label);
      if (this.hub) this.hub.close();
      this.hub = null;
      this.api = null;
      this.shown = {};
      this.shots = {};
      this.store.listDevices().forEach((device) => this.store.removeDevice(device.deviceId));
      this.setData({ mode: 'account', clientSecret: '', items: [], shots: [], status: '' });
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
      delete this.shots[item.id];
      this.hub.remove(item.id);
      this.showShots();
    } else {
      this.shown[item.id] = true;
      try {
        await this.hub.add(item);
        await this.pictures([item]);
      } catch (error) {
        delete this.shown[item.id];
        this.failed(error);
      }
    }
    this.refreshItems();
  },

  /** The latest picture of the cameras that are shown, as data URLs. */
  async pictures(items) {
    const cameras = items.filter((item) => item.kind === 'camera' && this.shown[item.id]);
    const events = {};
    for (const item of cameras) {
      try {
        const bytes = await this.pictureOf(item, events);
        if (bytes) this.shots[item.id] = { name: item.name, src: `data:image/jpeg;base64,${bytesToBase64(bytes)}` };
      } catch (error) {
        this.failed(error);
      }
    }
    if (cameras.length > 0) this.showShots();
  },

  /**
   * A camera's live snapshot, or the picture of its latest event when there
   * is no live address this page may fetch (a local one, say).
   */
  async pictureOf(item, events) {
    const home = await this.api.homeStatus(item.home);
    const live = netatmo.devices.snapshotOf(item, home);
    const shot = live ? await this.api.picture(live) : null;
    if (shot) return shot;
    if (!events[item.home]) events[item.home] = await this.api.events(item.home).catch(() => []);
    const picture = (netatmo.devices.latestEvent(events[item.home], item.module) || {}).picture;
    if (!picture) return null;
    const hosted = picture.url ? await this.api.picture(picture.url) : null;
    if (hosted) return hosted;
    if (picture.id) return this.api.cameraPicture(picture.id, picture.key);
    return null;
  },

  showShots() {
    this.setData({ shots: Object.keys(this.shots).map((id) => ({ id, ...this.shots[id] })) });
  },

  hintsOf(item) {
    const hints = { account: this.label, id: item.id, kind: item.kind };
    if (item.kind === 'room') return { ...hints, home: item.home, room: item.room };
    if (item.kind === 'station') return { ...hints, station: item.station };
    if (item.kind === 'coach') return { ...hints, coach: item.coach };
    return { ...hints, home: item.home, module: item.module };
  },

  async onRemember(event) {
    const item = this.itemById(event.currentTarget.dataset.id);
    if (!item) return;
    const hints = this.hintsOf(item);
    try {
      const saved = await records.remember(this.link, { name: item.name, room: item.kind === 'room' ? item.name : undefined, hints, keys: [['id']] });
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

/** Bytes as base64, for a picture shown as a data URL. */
function bytesToBase64(data) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < data.length; i += 3) {
    const a = data[i];
    const b = i + 1 < data.length ? data[i + 1] : 0;
    const c = i + 2 < data.length ? data[i + 2] : 0;
    out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)] + (i + 1 < data.length ? alphabet[((b & 15) << 2) | (c >> 6)] : '=') + (i + 2 < data.length ? alphabet[c & 63] : '=');
  }
  return out;
}
