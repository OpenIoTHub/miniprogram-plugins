const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const webos = require('../../utils/libs/protocols/webos/protocol.js');

const texts = {
  needHost: { en: 'Open this from a discovered LG TV.', zh: '请从发现到的 LG 电视打开。' },
  pair: { en: 'Pair on the TV', zh: '在电视上配对' },
  accept: { en: 'Accept the prompt on the TV.', zh: '请在电视上接受连接。' },
  pairing: { en: 'Connecting…', zh: '正在连接…' },
  live: { en: 'Volume, inputs and apps', zh: '音量、输入和应用' },
  asleep: { en: 'The TV is off. Power sends a wake packet.', zh: '电视关着。电源键会发唤醒包。' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function tvHost() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', paired: false, busy: false, groups: [] },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      this.link = linkClient.of(oih.context);
      this.host = tvHost();
      const txt = (oih.endpoint && oih.endpoint.txt) || {};
      this.name = txt['ha.name'] || txt.friendlyName || 'LG webOS';
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      if (!this.host) {
        this.setData({ status: this.data.t.needHost });
        return null;
      }
      return this.link.config.get('tv');
    }).then((saved) => {
      if (!this.host) return;
      if (saved && saved.mac) this.mac = saved.mac;
      if (saved && saved.key && saved.host === this.host) {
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
  onPair() {
    this.setData({ busy: true, error: '', status: this.data.t.pairing });
    this.start(null).then((key) => {
      if (!key) throw new Error('the TV did not give a key');
      return this.link.config.set('tv', { host: this.host, key: key }).then(() => {
        this.setData({ busy: false, paired: true, status: this.data.t.live });
      });
    }).catch((error) => this.setData({ busy: false, paired: false, error: error.message, status: this.data.t.accept }));
  },
  saveMac(mac) {
    this.mac = mac;
    return this.link.config.get('tv').then((saved) => {
      const next = saved && typeof saved === 'object' ? Object.assign({}, saved) : {};
      next.host = this.host;
      next.mac = mac;
      return this.link.config.set('tv', next);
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
