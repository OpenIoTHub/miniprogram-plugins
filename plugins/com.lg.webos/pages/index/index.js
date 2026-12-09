const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const webos = require('../../utils/libs/protocols/webos/protocol.js');

const TV = 'tv';
const KEYS = [['udn'], ['host']];

const texts = {
  needHost: { en: 'Open this from a discovered LG TV.', zh: '请从发现到的 LG 电视打开。' },
  pair: { en: 'Pair on the TV', zh: '在电视上配对' },
  accept: { en: 'Accept the prompt on the TV.', zh: '请在电视上接受连接。' },
  pairing: { en: 'Connecting…', zh: '正在连接…' },
  live: { en: 'Volume, inputs and apps', zh: '音量、输入和应用' },
  asleep: { en: 'The TV is off. Power sends a wake packet.', zh: '电视关着。电源键会发唤醒包。' },
  added: { en: 'The TV is in my devices now', zh: '这台电视已加入我的设备' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function tvHost() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

/** The TV's port the way the app saves it: the far end of a tunnel, the LAN address, else the discovery fields. */
function tvPort() {
  const endpoint = oih.endpoint || {};
  if (endpoint.origin === 'tunnel' && endpoint.remotePort) return endpoint.remotePort;
  if (endpoint.origin === 'lan' && endpoint.port) return endpoint.port;
  return Number((endpoint.txt || {})['ha.port']) || 3000;
}

function hintsOf(host) {
  const txt = (oih.endpoint && oih.endpoint.txt) || {};
  return { host, port: tvPort(), udn: String(txt['ha.udn'] || '').toLowerCase() };
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', paired: false, busy: false, groups: [] },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      this.link = linkClient.of(oih.context);
      this.host = tvHost();
      const txt = (oih.endpoint && oih.endpoint.txt) || {};
      this.name = txt['ha.friendlyname'] || txt['ha.name'] || (oih.endpoint && oih.endpoint.name) || 'LG webOS';
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      if (!this.host) {
        this.setData({ status: this.data.t.needHost });
        return null;
      }
      return this.loadTv();
    }).then((saved) => {
      if (!this.host) return;
      if (saved && saved.mac) this.mac = saved.mac;
      if (saved && saved.key) {
        this.setData({ paired: true, status: this.data.t.live });
        this.start(saved.key).catch((error) => this.setData({ paired: false, error: error.message, status: this.data.t.accept }));
        return;
      }
      this.setData({ status: this.data.t.accept });
    }).catch((error) => this.setData({ error: error.message }));
  },
  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },
  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => this.setData({ error: error.message }));
  },
  /** What is kept for this TV (`{ host, key, mac }`): with its device record, or (older versions) for the whole account. */
  loadTv() {
    const hints = hintsOf(this.host);
    const sameHost = (old) => !!old && old.host === this.host;
    return records
      .find(this.link, hints, KEYS)
      .catch(() => null)
      .then((record) => {
        if (record) {
          this.record = record;
          records.refresh(this.link, record, hints).catch(() => null);
          return records.deviceValue(this.link, record, TV, { key: TV, matches: sameHost });
        }
        return this.link.config.get(TV).then((old) => {
          if (!sameHost(old)) return null;
          if (!old.key) return old;
          return this.keep(old).catch(() => null).then(() => old);
        });
      });
  },
  /** Saves the TV as a device record and `{ host, key, mac }` with it. */
  keep(tv) {
    return records.remember(this.link, { name: this.name, hints: hintsOf(this.host), keys: KEYS }).then((saved) => {
      this.record = saved.record;
      return this.link.config
        .device(saved.record.id)
        .set(TV, tv)
        .then(() => saved.added);
    });
  },
  onPair() {
    this.setData({ busy: true, error: '', status: this.data.t.pairing });
    this.start(null).then((key) => {
      if (!key) throw new Error('the TV did not give a key');
      return this.keep({ host: this.host, key: key, mac: this.mac || '' }).then((added) => {
        this.setData({ busy: false, paired: true, status: this.data.t.live });
        if (added) oih.ui.toast(this.data.t.added).catch(() => null);
      });
    }).catch((error) => this.setData({ busy: false, paired: false, error: error.message, status: this.data.t.accept }));
  },
  /** Keeps the MAC for wake-on-LAN once the TV is saved; until then only for this launch. */
  saveMac(mac) {
    this.mac = mac;
    if (!this.record) return Promise.resolve();
    const config = this.link.config.device(this.record.id);
    return config.get(TV).then((saved) => {
      const next = saved && typeof saved === 'object' ? Object.assign({}, saved) : {};
      next.host = this.host;
      next.mac = mac;
      return config.set(TV, next);
    }).catch(() => {});
  },
  start(key) {
    if (this.hub) this.hub.close();
    this.hub = webos.createHub({ link: this.link, store: this.store, host: this.host, name: this.name, mac: this.mac });
    this.hub.onMac = (mac) => this.saveMac(mac);
    this.hub.session.onPrompt = () => this.setData({ status: this.data.t.accept });
    return this.hub.start(key).catch((error) => {
      if (!this.mac && !this.hub.mac) throw error;
      this.hub.mac = this.hub.mac || this.mac;
      this.hub.showOff();
      this.setData({ paired: true, status: this.data.t.asleep, error: '' });
    });
  },
});
