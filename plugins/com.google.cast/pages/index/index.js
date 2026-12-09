const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const cast = require('../../utils/libs/protocols/cast/protocol.js');

const KEYS = [['id'], ['host']];

const texts = {
  needHost: { en: 'Open this from a discovered Cast device.', zh: '请从发现到的 Cast 设备打开。' },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
  live: { en: 'Volume and playback', zh: '音量和播放' },
  playUrl: { en: 'Play this address', zh: '播放这个地址' },
  url: { en: 'https://…', zh: 'https://…' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备中' },
  added: { en: 'Added', zh: '已添加' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function target() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  let host = txt['ha.host'] || endpoint.remoteHost || '';
  if (!host && endpoint.host && endpoint.host !== '127.0.0.1') host = endpoint.host;
  const port = endpoint.remotePort || 8009;
  const name = txt.fn || txt['ha.name'] || endpoint.name || 'Google Cast';
  return { host, port, name };
}

/** The record's hints: the Cast id from the mDNS TXT finds the device again when its address changes. */
function hintsOf(found) {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  return {
    mdnsType: '_googlecast._tcp',
    instance: txt['ha.name'] || txt.instance || '',
    host: found.host,
    port: endpoint.origin === 'lan' && endpoint.port ? endpoint.port : found.port,
    id: String(txt.id || '').toLowerCase(),
  };
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', groups: [], url: '', canRemember: false, remembered: false },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      const found = target();
      this.found = found;
      this.host = found.host;
      if (!this.host) {
        this.setData({ status: this.data.t.needHost });
        return;
      }
      this.link = linkClient.of(oih.context);
      this.setData({ status: this.data.t.connecting });
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      this.findRecord();
      this.hub = cast.createHub({
        link: this.link,
        store: this.store,
        host: found.host,
        port: found.port,
        name: found.name,
      });
      return this.hub.start().then(() => this.setData({ status: this.data.t.live }));
    }).catch((error) => this.setData({ error: error.message }));
  },
  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },
  /** Shows whether the device is in my devices, and keeps the record's address current. */
  findRecord() {
    if (!this.link.available) return Promise.resolve(null);
    const hints = hintsOf(this.found);
    return records
      .find(this.link, hints, KEYS)
      .then((record) => {
        this.setData({ canRemember: true, remembered: !!record });
        if (record) records.refresh(this.link, record, hints).catch(() => null);
        return record;
      })
      .catch(() => null);
  },
  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => this.setData({ error: error.message }));
  },
  onUrl(event) {
    this.setData({ url: event.detail.value });
  },
  onPlay() {
    if (!this.hub) return;
    this.hub.session.load(this.data.url).then(() => this.setData({ error: '' })).catch((error) => this.setData({ error: error.message }));
  },
  onRemember() {
    records
      .remember(this.link, { name: this.found.name, hints: hintsOf(this.found), keys: KEYS })
      .then(() => {
        this.setData({ remembered: true });
        return oih.ui.toast(this.data.t.added);
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
