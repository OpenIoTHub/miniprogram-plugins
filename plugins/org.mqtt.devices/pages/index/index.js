const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const mqtt = require('../../utils/libs/protocols/mqtt/index.js');
const brokers = require('../../utils/brokers.js');
const session = require('../../utils/session.js');
const { t, messageOf } = require('../../utils/texts.js');

const TRANSPORT_BY_PORT = { 1883: 'tcp', 8883: 'tls', 8083: 'ws', 8084: 'wss', 8080: 'ws', 443: 'wss', 80: 'ws' };

/** The broker the app opened this mini program for (an mDNS `_mqtt._tcp` service or a mapped port), or null. */
function launchedBroker() {
  const endpoint = oih.endpoint;
  if (!endpoint) return null;
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || endpoint.host;
  const port = Number(txt['ha.port'] || endpoint.remotePort || endpoint.port);
  const isMqtt = endpoint.mdnsType === mqtt.SERVICE_TYPE || txt['ha.type'] === mqtt.SERVICE_TYPE || oih.context.match === 'zeroconf';
  if (!host || !port || (!isMqtt && !TRANSPORT_BY_PORT[port])) return null;
  return { host, port, transport: TRANSPORT_BY_PORT[port] || 'tcp', name: endpoint.name || host };
}

/** A view of the store with the entities of one device only, for entities.attach. */
function onlyDevice(store, deviceId) {
  return {
    groups: () => store.groups().filter((group) => group.device && group.device.deviceId === deviceId),
    get: (id) => store.get(id),
    subscribe: (listener) => store.subscribe(listener),
  };
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    view: 'loading',
    labels: {},
    brokerList: [],
    brokerName: '',
    address: '',
    status: '',
    canRetry: false,
    counts: '',
    skipped: '',
    empty: false,
    single: false,
    groups: [],
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  onShow() {
    // Back from the broker settings: the list or the settings may have changed.
    if (this.shown) this.refresh(this.broker ? this.broker.id : '').catch((error) => this.setData({ error: messageOf(error) }));
    if (this.session) this.session.client.reconnectNow();
  },

  onUnload() {
    this.closed = true;
    this.detach();
    session.close();
  },

  start() {
    if (this.closed) return null;
    this.link = linkClient.of(oih.context);
    const labels = {};
    ['setupTitle', 'setupHint', 'addBroker', 'brokers', 'settings', 'devices', 'noEntities', 'retry', 'waitingDevice'].forEach((key) => {
      labels[key] = t(key);
    });
    this.setData({ style: oih.themeStyle(), locale: oih.locale, labels });
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return null;
    }
    this.shown = true;
    if (this.link.device) {
      return this.link.devices.get(this.link.device).then((record) => {
        if (!record) {
          this.setData({ error: t('gone') });
          return null;
        }
        const hints = record.hints || {};
        this.record = record;
        this.deviceId = hints.deviceId || '';
        oih.ui.setTitle(record.name).catch(() => null);
        return this.refresh(hints.broker || '', true);
      });
    }
    const launched = launchedBroker();
    return this.refresh('', false, launched);
  },

  /** Loads the brokers and shows `preferred`, the last one shown, or the first. */
  refresh(preferred, strict, launched) {
    return Promise.all([brokers.list(this.link), brokers.current(this.link)]).then(([list, last]) => {
      if (this.closed) return null;
      this.brokers = list;
      let broker = null;
      if (launched) {
        broker = list.find((item) => item.host === launched.host && Number(item.port) === launched.port) || null;
        if (!broker) {
          this.setData({ view: 'setup' });
          const query = Object.keys(launched)
            .map((key) => key + '=' + encodeURIComponent(launched[key]))
            .join('&');
          wx.navigateTo({ url: '/pages/broker/broker?' + query });
          return null;
        }
      }
      if (!broker) broker = list.find((item) => item.id === preferred) || null;
      if (!broker && strict) {
        this.setData({ error: t('brokerGone') });
        return null;
      }
      if (!broker) broker = list.find((item) => item.id === last) || list[0] || null;
      if (!broker) {
        this.detach();
        session.close();
        this.broker = null;
        this.setData({ view: 'setup', brokerList: [] });
        return null;
      }
      this.show(broker);
      return null;
    });
  },

  show(broker) {
    this.broker = broker;
    const opened = session.open(this.link, broker);
    if (opened !== this.session) {
      this.detach();
      this.session = opened;
      const view = this.deviceId ? onlyDevice(opened.store, this.deviceId) : opened.store;
      this.binding = entities.attach(this, view, { locale: oih.locale });
      this.unsubscribe = opened.subscribe(() => this.render());
    }
    if (!this.deviceId) brokers.setCurrent(this.link, broker.id);
    this.setData({
      view: 'main',
      single: !!this.deviceId,
      brokerName: broker.name || broker.host,
      address: brokers.addressOf(broker),
      brokerList: this.deviceId
        ? []
        : this.brokers.map((item) => ({ id: item.id, name: item.name || item.host, active: item.id === broker.id })),
    });
    this.render();
  },

  render() {
    const s = this.session;
    if (!s) return;
    const name = this.data.brokerName;
    let status;
    if (s.state === 'connected') status = t('connected', { name });
    else if (s.state === 'waiting') status = t('waiting', { message: messageOf(s.error), s: s.retryIn });
    else if (s.state === 'closed') status = t('closed', { message: messageOf(s.error) || t('idle') });
    else status = t('connecting', { name });
    const devices = this.deviceId ? s.devices().filter((item) => item.deviceId === this.deviceId) : s.devices();
    const entityCount = this.deviceId ? s.store.list({ deviceId: this.deviceId }).length : s.store.list().length;
    const skipped = this.deviceId ? 0 : s.discovery.skipped().length;
    this.setData({
      status,
      canRetry: s.state === 'closed' || s.state === 'waiting',
      counts: this.deviceId ? '' : t('counts', { devices: devices.length, entities: entityCount }),
      skipped: skipped ? t('skipped', { n: skipped }) : '',
      empty: s.state === 'connected' && entityCount === 0,
    });
  },

  detach() {
    if (this.binding) this.binding.detach();
    this.binding = null;
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    this.session = null;
  },

  onRetry() {
    const s = this.session;
    if (!s) return;
    if (s.state === 'closed') {
      this.detach();
      session.close();
      this.show(this.broker);
    } else {
      s.client.reconnectNow();
    }
  },

  onPickBroker(event) {
    const broker = (this.brokers || []).find((item) => item.id === event.currentTarget.dataset.id);
    if (broker && (!this.broker || broker.id !== this.broker.id)) this.show(broker);
  },

  onSettings() {
    if (this.broker) wx.navigateTo({ url: '/pages/broker/broker?id=' + encodeURIComponent(this.broker.id) });
  },

  onAddBroker() {
    wx.navigateTo({ url: '/pages/broker/broker' });
  },

  onDevices() {
    wx.navigateTo({ url: '/pages/devices/devices' });
  },

  onEntityCall(event) {
    if (!this.session) return;
    entities.handleCall(this.session.store, event).catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },
});
