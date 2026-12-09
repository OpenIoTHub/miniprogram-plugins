const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const upnp = require('../../utils/libs/protocols/upnp/index.js');
const locate = require('../../utils/locate.js');

const POLL_PLAYING = 2000;
const POLL_IDLE = 5000;
const ENTITY = 'media_player.renderer';
const DEVICE = 'renderer';

const texts = {
  loading: { en: 'Reading the device…', zh: '正在读取设备…' },
  unreachable: { en: 'The renderer does not answer: {message}', zh: '渲染器没有响应：{message}' },
  notRenderer: { en: 'This device is not a DLNA media renderer.', zh: '这台设备不是 DLNA 媒体渲染器。' },
  position: { en: 'Position', zh: '进度' },
  playUrl: { en: 'Play a URL', zh: '播放网址' },
  urlHint: { en: 'http://… of a song, video or stream', zh: '歌曲、视频或流的 http://… 网址' },
  play: { en: 'Play', zh: '播放' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备中' },
  added: { en: 'Added', zh: '已添加' },
  polling: {
    en: 'The state is read every few seconds: UPnP events need a callback the app does not offer yet.',
    zh: '状态每隔几秒读取一次：UPnP 事件需要回调地址，应用暂不提供。',
  },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

function clock(seconds) {
  if (typeof seconds !== 'number') return '';
  return upnp.didl.formatDuration(seconds);
}

Page({
  data: {
    error: '',
    loading: true,
    style: '',
    locale: 'en',
    groups: [],
    position: '',
    canPlayMedia: false,
    url: '',
    canRemember: false,
    remembered: false,
    t: {},
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ loading: false, error: error.message }));
  },

  onUnload() {
    this.closed = true;
    if (this.poller) this.poller.stop();
    if (this.view) this.view.detach();
    if (this.client) this.client.close();
  },

  start() {
    this.link = linkClient.of(oih.context);
    this.client = net.create(this.link);
    this.store = entities.createStore({ optimistic: true });
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      t: {
        loading: t('loading'),
        position: t('position'),
        playUrl: t('playUrl'),
        urlHint: t('urlHint'),
        play: t('play'),
        remember: t('remember'),
        remembered: t('remembered'),
        polling: t('polling'),
      },
    });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    return locate
      .locate(oih.context, this.link, this.client, upnp.dmr.MEDIA_RENDERER)
      .then((located) => {
        this.located = located;
        return located.device.load();
      })
      .then((device) => {
        const info = device.info();
        if (!device.findDevice(upnp.dmr.MEDIA_RENDERER) && !device.service(upnp.dmr.AV_TRANSPORT)) {
          throw new Error(t('notRenderer'));
        }
        this.info = info;
        this.renderer = new upnp.Renderer(device);
        return this.renderer.prepare();
      })
      .then(() => this.show())
      .catch((error) => this.setData({ loading: false, error: t('unreachable', { message: error.message }) }));
  },

  show() {
    const info = this.info;
    const name = info.friendlyName || oih.endpoint.name;
    this.store.setDevice({ deviceId: DEVICE, name, manufacturer: info.manufacturer, model: info.modelName || info.modelNumber });
    this.store.add({ entityId: ENTITY, deviceId: DEVICE, name, state: null, attributes: { supported_features: 0 } });
    this.store.handle((call) => this.renderer.handle(call).then(() => this.poller.now()));
    this.poller = new upnp.Poller(() => this.refresh(), {
      interval: POLL_IDLE,
      onError: () => this.store.setAvailable(false, DEVICE),
      onRecover: () => this.store.setAvailable(true, DEVICE),
    }).start();
    this.setData({ loading: false });
    oih.ui.setTitle(name).catch(() => {});
    const found = this.located.found;
    locate.findRecord(this.link, info.udn, found.host, found.port).then((record) => {
      if (!this.closed) this.setData({ canRemember: this.link.available, remembered: !!record });
    });
  },

  refresh() {
    return this.renderer.poll().then((snapshot) => {
      if (this.closed) return;
      const entity = this.renderer.entity(snapshot);
      this.store.update({ entityId: ENTITY, state: entity.state, attributes: entity.attributes, available: true });
      this.poller.interval = entity.state === 'playing' ? POLL_PLAYING : POLL_IDLE;
      const position = clock(snapshot.position);
      const duration = clock(snapshot.duration);
      const features = entity.attributes.supported_features;
      this.setData({
        position: position && duration ? `${position} / ${duration}` : position,
        canPlayMedia: (features & upnp.dmr.FEATURES.PLAY_MEDIA) !== 0,
      });
    });
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onUrlInput(event) {
    this.setData({ url: event.detail.value });
  },

  onPlayUrl() {
    const address = this.data.url.trim();
    if (!/^https?:\/\//i.test(address)) return;
    this.renderer
      .playMedia(address, { title: decodeURIComponent(address.split('/').pop().split('?')[0] || address) })
      .then(() => this.poller.now())
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRemember() {
    const name = this.info.friendlyName || oih.endpoint.name;
    locate
      .addRecord(this.link, name, this.located.found, this.info, this.located.location)
      .then(() => {
        this.setData({ remembered: true });
        return oih.ui.toast(t('added'));
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
