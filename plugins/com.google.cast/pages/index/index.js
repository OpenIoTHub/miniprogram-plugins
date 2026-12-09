const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const cast = require('../../utils/libs/protocols/cast/protocol.js');

const texts = {
  needHost: { en: 'Open this from a discovered Cast device.', zh: '请从发现到的 Cast 设备打开。' },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
  live: { en: 'Volume and playback', zh: '音量和播放' },
  playUrl: { en: 'Play this address', zh: '播放这个地址' },
  url: { en: 'https://…', zh: 'https://…' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function target() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  let host = txt['ha.host'] || endpoint.remoteHost || '';
  if (!host && endpoint.host && endpoint.host !== '127.0.0.1') host = endpoint.host;
  const port = endpoint.remotePort || 8009;
  const name = txt.fn || txt['ha.name'] || 'Google Cast';
  return { host, port, name };
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', groups: [], url: '' },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      const found = target();
      this.host = found.host;
      if (!this.host) {
        this.setData({ status: this.data.t.needHost });
        return;
      }
      this.setData({ status: this.data.t.connecting });
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      this.hub = cast.createHub({
        link: linkClient.of(oih.context),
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
});
