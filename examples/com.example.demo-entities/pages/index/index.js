const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const demo = require('../../utils/demo.js');

const texts = {
  unreachable: { en: 'The device does not answer: {message}', zh: '设备没有响应：{message}' },
  via: { en: 'Connected through {route}', zh: '连接方式：{route}' },
  link: { en: 'the link', zh: 'link' },
  direct: { en: 'the container', zh: '容器直连' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    groups: [],
    route: '',
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    if (this.view) this.view.detach();
    if (this.device) this.device.close();
    if (this.client) this.client.close();
  },

  start() {
    // The endpoint is where the app made the device reachable: its address on
    // the local network, or a tunnel on 127.0.0.1, which net always opens
    // directly. Other hosts of the gateway's network would go through the link.
    const { host, port } = oih.endpoint;
    const link = linkClient.of(oih.context);
    this.client = net.create(link);
    this.store = entities.createStore({ optimistic: true });
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      route: t('via', { route: t(this.client.route(host)) }),
    });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.device = demo.connect({
      client: this.client,
      store: this.store,
      host,
      port,
      name: oih.endpoint.name,
      onError: (error) => oih.ui.toast(t('unreachable', { message: error.message }), { error: true }),
    });
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
