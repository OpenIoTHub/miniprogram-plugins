const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const shelly = require('../../utils/libs/protocols/shelly/index.js');

const AUTH_KEY = 'auth';

const texts = {
  failed: { en: 'The device cannot be opened', zh: '无法打开设备' },
  retry: { en: 'Try again', zh: '重试' },
  notShelly: { en: 'No Shelly device answers at {address}: {message}', zh: '{address} 上没有 Shelly 设备响应：{message}' },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
  online: { en: 'Connected', zh: '已连接' },
  offline: { en: 'The device does not answer: {message}', zh: '设备没有响应：{message}' },
  auth: { en: 'A password is needed', zh: '需要密码' },
  websocket: { en: 'live updates', zh: '实时更新' },
  multicast: { en: 'CoIoT updates as they happen', zh: 'CoIoT 实时更新' },
  coiot: { en: 'CoIoT updates every few seconds', zh: 'CoIoT 每隔几秒更新' },
  http: { en: 'updated every few seconds', zh: '每隔几秒更新' },
  generation: { en: 'Gen {gen}', zh: '第 {gen} 代' },
  authTitle: { en: 'Password', zh: '密码' },
  authHint: {
    en: 'The device is protected. The password is kept with your account for this device only.',
    zh: '设备设置了密码。密码只为这台设备保存在你的账号里。',
  },
  authLocal: {
    en: 'The device is protected. The password is kept on this phone.',
    zh: '设备设置了密码。密码保存在这台手机上。',
  },
  username: { en: 'User name (admin)', zh: '用户名（admin）' },
  password: { en: 'Password', zh: '密码' },
  save: { en: 'Save and connect', zh: '保存并连接' },
  empty: { en: 'No entities yet', zh: '还没有实体' },
  add: { en: 'Add to my devices', zh: '添加到我的设备' },
  added: { en: 'Added to your devices', zh: '已添加到你的设备' },
  forget: { en: 'Forget the password', zh: '忘记密码' },
  remove: { en: 'Remove from my devices', zh: '从我的设备移除' },
  removed: { en: 'Removed from your devices', zh: '已从你的设备移除' },
  update: { en: 'This version of the app has no link; update it to reach Shelly devices behind a gateway.', zh: '当前应用没有 link，请更新应用以访问网关后的 Shelly 设备。' },
};

const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

/** The page was closed while a connection was on its way. */
const closedError = () => Object.assign(new Error('the page was closed'), { code: 'closed' });

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    texts: {},
    groups: [],
    title: '',
    subtitle: '',
    status: '',
    gen: 0,
    askAuth: false,
    username: 'admin',
    password: '',
    canRecord: false,
    recordId: '',
  },

  onLoad(query) {
    const localized = {};
    Object.keys(texts).forEach((key) => {
      localized[key] = oih.localize(texts[key]);
    });
    this.setData({ texts: localized });
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    this.closed = true;
    this.stop();
    if (this.view) this.view.detach();
    if (this.client) this.client.close();
  },

  stop() {
    if (this.device) this.device.close();
    this.device = null;
  },

  start() {
    if (this.closed) return null;
    this.link = linkClient.of(oih.context);
    this.client = net.create(this.link, { maxSockets: 1 });
    this.store = entities.createStore({ optimistic: true });
    this.store.handle((call) => {
      if (!this.device) throw new Error(t('connecting'));
      return this.device.handle(call);
    });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.address = shelly.addressOf(oih.endpoint);
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      title: oih.endpoint.name || 'Shelly',
      status: t('connecting'),
      canRecord: this.link.available,
    });
    if (!this.link.available) this.setData({ subtitle: t('update') });
    return this.findRecord()
      .then((record) => {
        // A record whose device the app could not map arrives with port 0; its hints still have the address.
        const hints = record && record.hints;
        if (!oih.endpoint.port && hints && shelly.isDeviceAddress(hints.host)) {
          this.address = { host: hints.host, port: hints.port || 80, coapHost: hints.host };
        }
        return this.open(this.address);
      })
      .catch((error) => {
        if (!this.closed) this.setData({ error: error.message });
      });
  },

  /** The device record this launch was opened from, if any. */
  findRecord() {
    if (!this.link.available || !this.link.device) return Promise.resolve(null);
    return this.link.devices.get(this.link.device).then(
      (record) => this.useRecord(record),
      () => null,
    );
  },

  useRecord(record) {
    this.record = record || null;
    this.setData({ recordId: record ? record.id : '' });
    return this.record;
  },

  /** The credentials saved for this device: with the account when there is a record, else on this phone. */
  loadAuth() {
    if (this.record) return this.link.config.device(this.record.id).get(AUTH_KEY).catch(() => null);
    return oih.storage.device.get(AUTH_KEY).catch(() => null);
  },

  saveAuth(auth) {
    if (!this.link.available) return oih.storage.device.set(AUTH_KEY, auth);
    return this.ensureRecord().then((record) => this.link.config.device(record.id).set(AUTH_KEY, auth));
  },

  /** Connects to `address`; when nothing answers and a record knows the device, finds it again with mDNS. */
  open(address, retried) {
    const name = oih.endpoint.name || undefined;
    return this.loadAuth()
      .then((auth) => {
        if (this.closed) throw closedError();
        return shelly.connect({
          client: this.client,
          store: this.store,
          link: this.link.available ? this.link : null,
          host: address.host,
          port: address.port,
          coapHost: address.coapHost,
          auth: auth || null,
          name,
          onState: (state) => this.showState(state),
        });
      })
      .then((device) => {
        if (this.closed) {
          device.close();
          throw closedError();
        }
        this.device = device;
        this.showInfo(device.info);
        return this.matchRecord(device);
      })
      .catch((error) => {
        if (this.closed) throw closedError();
        const hints = this.record && this.record.hints;
        if (!retried && hints && this.link.available) {
          return shelly.discover(this.link, { mac: hints.mac, instance: hints.instance }).then((found) => {
            if (!found) throw error;
            return this.open({ host: found.host, port: found.port, coapHost: found.host }, true);
          });
        }
        throw new Error(t('notShelly', { address: `${address.host}:${address.port}`, message: error.message }));
      });
  },

  /** Without a record of its own, the launch may still be for a device the user added: find it by MAC. */
  matchRecord(device) {
    if (this.record || !this.link.available) return null;
    const mac = shelly.macKey(device.info.mac);
    return this.link.devices
      .list()
      .then((records) => {
        const record = records.find((item) => item.hints && shelly.macKey(item.hints.mac) === mac);
        if (!record) return null;
        this.useRecord(record);
        if (device.state.phase !== 'auth') return null;
        return this.loadAuth().then((auth) => (auth ? device.setAuth(auth) : null));
      })
      .catch(() => null);
  },

  showInfo(info) {
    const parts = [info.app || info.model, t('generation', { gen: info.gen }), info.firmware].filter(Boolean);
    this.setData({ subtitle: parts.join(' · '), gen: info.gen });
  },

  showState(state) {
    let status = t(state.phase === 'offline' ? 'offline' : state.phase, {
      message: state.error ? state.error.message : '',
    });
    if (state.phase === 'online') status += ` · ${t(state.transport)}`;
    this.setData({ status, askAuth: state.phase === 'auth' });
    if (state.phase === 'auth') {
      this.setData({ 'texts.authHint': t(this.link && this.link.available ? 'authHint' : 'authLocal') });
    }
  },

  hints() {
    const endpoint = oih.endpoint;
    const txt = endpoint.txt || {};
    const info = this.device ? this.device.info : {};
    return {
      mdnsType: endpoint.mdnsType || txt['ha.type'] || '',
      instance: txt['ha.name'] || txt.instance || '',
      host: this.address.coapHost || txt['ha.host'] || '',
      port: Number(txt['ha.port']) || endpoint.remotePort || this.address.port,
      mac: info.mac || '',
      gen: info.gen || 0,
      model: info.model || '',
    };
  },

  ensureRecord() {
    if (this.record) return Promise.resolve(this.record);
    const name = (this.data.title || 'Shelly').slice(0, 64);
    return this.link.devices.add({ name, hints: this.hints() }).then((record) => this.useRecord(record));
  },

  onUsername(event) {
    this.setData({ username: event.detail.value });
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onSaveAuth() {
    if (!this.device) return;
    const auth = { username: this.data.username || 'admin', password: this.data.password };
    this.saveAuth(auth)
      .then(() => {
        this.setData({ password: '' });
        return this.device.setAuth(auth);
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onForgetAuth() {
    if (!this.record) return;
    this.link.config
      .device(this.record.id)
      .remove(AUTH_KEY)
      .then(() => (this.device ? this.device.setAuth(null) : null))
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onAddRecord() {
    this.ensureRecord()
      .then(() => oih.ui.toast(t('added')))
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRemoveRecord() {
    if (!this.record) return;
    this.link.devices
      .remove(this.record.id)
      .then(() => {
        this.useRecord(null);
        oih.ui.toast(t('removed'));
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRetry() {
    this.stop();
    this.setData({ error: '', status: t('connecting') });
    this.open(this.address).catch((error) => this.setData({ error: error.message }));
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
