const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const deconz = require('../../utils/deconz.js');

const KEY = 'apikey';
const DEVICE_TYPE = 'OpenIoTHub#miniprogram';
const PAIR_TRIES = 30;
const PAIR_EVERY_MS = 2000;

const texts = {
  loading: { en: 'Connecting to the gateway…', zh: '正在连接网关…' },
  unreachable: { en: 'The gateway does not answer: {message}', zh: '网关没有响应：{message}' },
  notDeconz: {
    en: 'This is not a deCONZ gateway (model {model}). A Philips Hue bridge has a mini program of its own.',
    zh: '这不是 deCONZ 网关（型号 {model}）。飞利浦 Hue 桥有自己的小程序。',
  },
  pairTitle: { en: 'Allow this phone', zh: '允许这台手机' },
  pairSteps: {
    en: 'Open the Phoscon app, go to Gateway → Advanced, tap "Authenticate app", then tap Connect here within 60 seconds.',
    zh: '打开 Phoscon 应用，进入「网关 → 高级」，点「Authenticate app」，然后在 60 秒内点这里的「连接」。',
  },
  connect: { en: 'Connect', zh: '连接' },
  waiting: { en: 'Waiting for the gateway to be unlocked… ({left} s)', zh: '正在等待网关解锁…（{left} 秒）' },
  timedOut: { en: 'The gateway was not unlocked. Unlock it in Phoscon and try again.', zh: '网关没有解锁。请在 Phoscon 中解锁后重试。' },
  live: { en: 'Changes arrive as they happen.', zh: '变化实时到达。' },
  polling: { en: 'The state is read every few seconds (the event socket is not reachable).', zh: '状态每隔几秒读取一次（事件通道无法连接）。' },
  forget: { en: 'Forget the API key', zh: '忘记 API 密钥' },
  retry: { en: 'Try again', zh: '重试' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

Page({
  data: {
    phase: 'loading',
    error: '',
    style: '',
    locale: 'en',
    groups: [],
    pairing: false,
    pairStatus: '',
    note: '',
    t: {},
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ phase: 'error', error: error.message }));
  },

  onUnload() {
    this.unloaded = true;
    if (this.gateway) this.gateway.close();
    if (this.view) this.view.detach();
    if (this.client) this.client.close();
  },

  start() {
    const endpoint = oih.endpoint;
    const txt = endpoint.txt || {};
    this.link = linkClient.of(oih.context);
    this.client = net.create(this.link);
    this.deviceHost = txt['ha.host'] || endpoint.remoteHost || endpoint.host;
    this.devicePort = Number(txt['ha.port']) || endpoint.remotePort || endpoint.port;
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      t: {
        loading: t('loading'),
        pairTitle: t('pairTitle'),
        pairSteps: t('pairSteps'),
        connect: t('connect'),
        forget: t('forget'),
        retry: t('retry'),
      },
    });
    this.probe();
  },

  newGateway() {
    if (this.gateway) this.gateway.close();
    this.store = entities.createStore({ optimistic: true });
    if (this.view) this.view.detach();
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.gateway = new deconz.Gateway({
      client: this.client,
      host: oih.endpoint.host,
      port: oih.endpoint.port,
      deviceHost: this.deviceHost,
      store: this.store,
      openSocket: (port) => this.socketTarget(port),
      onStatus: (status) => {
        if (this.unloaded) return;
        this.setData({ note: status.live ? t('live') : t('polling') });
        if (status.error && !this.reported) {
          this.reported = true;
          oih.ui.toast(t('unreachable', { message: status.error.message }), { error: true });
        }
      },
    });
    return this.gateway;
  },

  /** Where the WebSocket port is reached: through the link at the gateway's own address, else a port the app maps. */
  socketTarget(port) {
    const direct = this.link.available && this.link.has('tcp') && this.deviceHost && !net.isLoopback(this.deviceHost);
    const address = direct ? Promise.resolve({ host: this.deviceHost, port }) : oih.device.reach(port);
    return address.then((target) => (target ? { open: () => this.client.webSocket({ host: target.host, port: target.port, path: '/' }) } : null));
  },

  probe() {
    this.setData({ phase: 'loading', error: '' });
    const gateway = this.newGateway();
    gateway
      .probe()
      .then((config) => {
        const model = (config && config.modelid) || '';
        if (model && !/deconz/i.test(model)) {
          this.setData({ phase: 'error', error: t('notDeconz', { model }) });
          return null;
        }
        this.bridge = config || {};
        return this.findKey().then((key) => (key ? this.run(key) : this.setData({ phase: 'pair' })));
      })
      .catch((error) => this.setData({ phase: 'error', error: t('unreachable', { message: error.message }) }));
  },

  run(key) {
    return this.gateway.start(key).then(
      () => this.setData({ phase: 'ready' }),
      (error) => {
        if (error.code !== 'unauthorized') throw error;
        return this.forgetKey().then(() => {
          this.newGateway();
          this.setData({ phase: 'pair' });
        });
      },
    );
  },

  // ------------------------------------------------------------ the key

  /** The device record of this gateway: the one launched from, else the one with its bridge id. */
  findRecord() {
    if (!this.link.available) return Promise.resolve(null);
    return this.link.devices.list().then(
      (records) =>
        records.find((record) => record.id === this.link.device) ||
        records.find((record) => record.hints && this.bridge.bridgeid && record.hints.bridgeid === this.bridge.bridgeid) ||
        null,
      () => null,
    );
  },

  findKey() {
    return this.findRecord().then((record) => {
      this.record = record;
      const synced = record ? this.link.config.device(record.id).get(KEY).catch(() => null) : Promise.resolve(null);
      return synced.then((key) => key || oih.storage.device.get(KEY));
    });
  },

  /** Keeps the key on this phone and, with the link, in the gateway's device record (synced to the user's phones). */
  saveKey(key) {
    const local = oih.storage.device.set(KEY, key);
    if (!this.link.available) return local;
    const record = this.record
      ? Promise.resolve(this.record)
      : this.link.devices.add({
          name: String(this.bridge.name || 'deCONZ').slice(0, 64),
          hints: { host: this.deviceHost, port: this.devicePort, bridgeid: this.bridge.bridgeid || '' },
        });
    return Promise.all([
      local,
      record.then((added) => {
        this.record = added;
        return this.link.config.device(added.id).set(KEY, key);
      }),
    ]).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  forgetKey() {
    const local = oih.storage.device.remove(KEY);
    const synced = this.record ? this.link.config.device(this.record.id).remove(KEY).catch(() => {}) : Promise.resolve();
    return Promise.all([local, synced]);
  },

  onConnect() {
    if (this.data.pairing) return;
    this.setData({ pairing: true, pairStatus: t('waiting', { left: (PAIR_TRIES * PAIR_EVERY_MS) / 1000 }) });
    let tries = 0;
    const attempt = () => {
      if (this.unloaded) return;
      tries += 1;
      this.gateway
        .pair(DEVICE_TYPE)
        .then((key) =>
          this.saveKey(key).then(() => {
            this.setData({ pairing: false, pairStatus: '', phase: 'loading' });
            return this.run(key);
          }),
        )
        .catch((error) => {
          if (error.code === 'link_button' && tries < PAIR_TRIES) {
            this.setData({ pairStatus: t('waiting', { left: ((PAIR_TRIES - tries) * PAIR_EVERY_MS) / 1000 }) });
            setTimeout(attempt, PAIR_EVERY_MS);
            return;
          }
          this.setData({ pairing: false, pairStatus: error.code === 'link_button' ? t('timedOut') : error.message });
        });
    };
    attempt();
  },

  onForget() {
    this.forgetKey().then(() => {
      this.newGateway();
      this.setData({ phase: 'pair', note: '' });
    });
  },

  onRetry() {
    this.reported = false;
    this.probe();
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
