const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const hue = require('../../utils/libs/protocols/hue/api.js');

const texts = {
  needHost: { en: 'Open this from a discovered Hue bridge.', zh: '请从发现到的 Hue 桥打开。' },
  pair: { en: 'I pressed the button', zh: '我已按下按钮' },
  press: { en: 'Press the button on the bridge, then tap below.', zh: '先按桥上的按钮，再点下面。' },
  pairing: { en: 'Asking the bridge for a key…', zh: '正在向桥申请密钥…' },
  live: { en: 'Lights, rooms and scenes update every 5 seconds', zh: '灯、房间和场景每 5 秒更新一次' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function bridgeHost() {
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
      this.host = bridgeHost();
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      if (!this.host) {
        this.setData({ status: this.data.t.needHost });
        return null;
      }
      return this.link.config.get('bridge');
    }).then((saved) => {
      if (!this.host) return;
      if (saved && saved.key && saved.host === this.host) {
        this.setData({ paired: true, status: this.data.t.live });
        this.start(saved.key);
        return;
      }
      this.setData({ status: this.data.t.press });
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
    const client = new hue.Client(this.link, this.host);
    client.pair().then((key) => {
      client.close();
      return this.link.config.set('bridge', { host: this.host, key: key }).then(() => {
        this.setData({ busy: false, paired: true, status: this.data.t.live });
        this.start(key);
      });
    }).catch((error) => {
      client.close();
      this.setData({ busy: false, error: error.message, status: this.data.t.press });
    });
  },
  start(key) {
    if (this.hub) this.hub.close();
    this.hub = hue.createHub({ link: this.link, store: this.store, host: this.host });
    this.hub.setKey(key);
    this.hub.start().catch((error) => this.setData({ error: error.message }));
  },
});
