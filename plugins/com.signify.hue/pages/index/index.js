const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const hue = require('../../utils/libs/protocols/hue/api.js');

const BRIDGE = 'bridge';
const KEYS = [['id'], ['host']];

const texts = {
  needHost: { en: 'Open this from a discovered Hue bridge.', zh: '请从发现到的 Hue 桥打开。' },
  pair: { en: 'I pressed the button', zh: '我已按下按钮' },
  press: { en: 'Press the button on the bridge, then tap below.', zh: '先按桥上的按钮，再点下面。' },
  pairing: { en: 'Asking the bridge for a key…', zh: '正在向桥申请密钥…' },
  live: { en: 'Lights follow the bridge', zh: '灯跟着桥更新' },
  added: { en: 'The bridge is in my devices now', zh: '这个桥已加入我的设备' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function bridgeHost() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

/** The bridge's port the way the app saves it: the far end of a tunnel, the LAN address, else the discovery fields. */
function bridgePort() {
  const endpoint = oih.endpoint || {};
  if (endpoint.origin === 'tunnel' && endpoint.remotePort) return endpoint.remotePort;
  if (endpoint.origin === 'lan' && endpoint.port) return endpoint.port;
  return Number((endpoint.txt || {})['ha.port']) || 443;
}

function hintsOf(host) {
  const txt = (oih.endpoint && oih.endpoint.txt) || {};
  return {
    mdnsType: '_hue._tcp',
    instance: txt['ha.name'] || txt.instance || '',
    host,
    port: bridgePort(),
    id: String(txt.bridgeid || '').toLowerCase(),
  };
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
      return this.loadKey();
    }).then((key) => {
      if (!this.host) return;
      if (key) {
        this.setData({ paired: true, status: this.data.t.live });
        this.start(key);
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
  /** The key of this bridge: kept with its device record, or (older versions) for the whole account. */
  loadKey() {
    const hints = hintsOf(this.host);
    const sameHost = (old) => !!old && old.host === this.host;
    return records
      .find(this.link, hints, KEYS)
      .catch(() => null)
      .then((record) => {
        if (record) {
          this.record = record;
          records.refresh(this.link, record, hints).catch(() => null);
          return records.deviceValue(this.link, record, BRIDGE, { key: BRIDGE, matches: sameHost });
        }
        return this.link.config.get(BRIDGE).then((old) => {
          if (!sameHost(old) || !old.key) return null;
          return this.keep(old.key).catch(() => null).then(() => old);
        });
      })
      .then((saved) => (saved && saved.key) || null);
  },
  /** Saves the bridge as a device record and its key with it. */
  keep(key) {
    const name = (oih.endpoint && oih.endpoint.name) || 'Hue Bridge';
    return records.remember(this.link, { name, hints: hintsOf(this.host), keys: KEYS }).then((saved) => {
      this.record = saved.record;
      return this.link.config
        .device(saved.record.id)
        .set(BRIDGE, { host: this.host, key })
        .then(() => saved.added);
    });
  },
  onPair() {
    this.setData({ busy: true, error: '', status: this.data.t.pairing });
    const client = new hue.Client(this.link, this.host);
    client.pair().then((key) => {
      client.close();
      return this.keep(key).then((added) => {
        this.setData({ busy: false, paired: true, status: this.data.t.live });
        if (added) oih.ui.toast(this.data.t.added).catch(() => null);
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
