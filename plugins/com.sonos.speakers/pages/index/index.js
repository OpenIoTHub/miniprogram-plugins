const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const upnp = require('../../utils/libs/protocols/upnp/index.js');
const sonos = require('../../utils/sonos.js');

const KEYS = [['udn'], ['host']];

const texts = {
  loading: { en: 'Reading the speakers…', zh: '正在读取音箱…' },
  unreachable: { en: 'The speaker does not answer: {message}', zh: '音箱没有响应：{message}' },
  noAddress: { en: 'The launch names no Sonos speaker.', zh: '启动参数里没有 Sonos 音箱的地址。' },
  standalone: { en: 'Not grouped', zh: '不编组' },
  others: {
    en: 'The other speakers of the household are reached through the gateway; update the app if they stay unavailable.',
    zh: '家里的其他音箱经网关访问；如果它们一直不可用，请更新应用。',
  },
  polling: {
    en: 'The state is read every few seconds: Sonos events need a callback the app does not offer yet.',
    zh: '状态每隔几秒读取一次：Sonos 的事件需要回调地址，应用暂不提供。',
  },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备中' },
  added: { en: 'Added', zh: '已添加' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    groups: [],
    note: '',
    canRemember: false,
    remembered: false,
    t: {},
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    if (this.household) this.household.stop();
    if (this.view) this.view.detach();
    if (this.client) this.client.close();
  },

  start() {
    this.link = linkClient.of(oih.context);
    this.client = net.create(this.link);
    this.found = upnp.context.fromContext(oih.context);
    if (!this.found.host) {
      this.setData({ error: t('noAddress') });
      return;
    }
    this.store = entities.createStore({ optimistic: true });
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      note: this.link.available && this.link.has('tcp') ? t('polling') : `${t('polling')} ${t('others')}`,
      t: { loading: t('loading'), remember: t('remember'), remembered: t('remembered') },
    });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    let reported = false;
    this.household = new sonos.Household({
      client: this.client,
      reach: this.found.reach,
      host: this.found.host,
      store: this.store,
      texts: { standalone: t('standalone') },
      onError: (error) => {
        if (reported) return;
        reported = true;
        oih.ui.toast(t('unreachable', { message: error.message }), { error: true });
      },
    }).start();
    this.store.handle((call) => this.household.handle(call));
    this.findRecord().then((record) => this.setData({ canRemember: this.link.available, remembered: !!record }));
  },

  /** The speaker's hints: its UDN (once the household is read) finds it again when its address changes. */
  hints() {
    const speaker = this.household ? this.household.visible().find((one) => one.host === this.found.host) : null;
    const txt = (oih.endpoint && oih.endpoint.txt) || {};
    const udn = speaker && speaker.uuid ? `uuid:${speaker.uuid}` : txt['ha.udn'] || '';
    return { host: this.found.host, port: sonos.PORT, udn };
  },

  findRecord() {
    if (!this.link.available) return Promise.resolve(null);
    const hints = this.hints();
    return records.find(this.link, hints, KEYS).then(
      (record) => {
        if (record) records.refresh(this.link, record, hints).catch(() => null);
        return record;
      },
      () => null,
    );
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRemember() {
    const speaker = this.household.visible().find((one) => one.host === this.found.host);
    const name = (speaker && speaker.name) || oih.endpoint.name || 'Sonos';
    records
      .remember(this.link, { name, hints: this.hints(), keys: KEYS })
      .then(() => {
        this.setData({ remembered: true });
        return oih.ui.toast(t('added'));
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
