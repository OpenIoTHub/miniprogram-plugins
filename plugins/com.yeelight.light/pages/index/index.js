const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const entities = require('../../utils/libs/entities/index.js');
const yeelight = require('../../utils/libs/protocols/yeelight/index.js');

const texts = {
  needsLink: {
    en: 'This mini program needs a newer OpenIoTHub app (the link).',
    zh: '这个小程序需要更新版本的 OpenIoTHub 应用（link）。',
  },
  myLamps: { en: 'My lamps', zh: '我的灯' },
  found: { en: 'On the network', zh: '网络中的灯' },
  scan: { en: 'Search again', zh: '重新搜索' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  noneFound: {
    en: 'No lamp answered. Turn on "LAN control" for the lamp in the Yeelight app.',
    zh: '没有灯响应。请在 Yeelight App 里为这盏灯打开「局域网控制」。',
  },
  noMulticast: {
    en: 'This gateway does not send multicast. Add the lamp by its address.',
    zh: '这个网关不能发送组播，请按地址添加灯。',
  },
  byAddress: { en: 'Add by address', zh: '按地址添加' },
  open: { en: 'Open', zh: '打开' },
  saved: { en: 'Saved', zh: '已保存' },
  addTitle: { en: 'Lamp by address', zh: '按地址打开灯' },
  host: { en: 'IP address', zh: 'IP 地址' },
  connect: { en: 'Connect', zh: '连接' },
  cancel: { en: 'Cancel', zh: '取消' },
  badHost: { en: 'Enter the IPv4 address of the lamp.', zh: '请输入灯的 IPv4 地址。' },
  back: { en: 'Lamps', zh: '灯列表' },
  save: { en: 'Save to my devices', zh: '保存到我的设备' },
  remove: { en: 'Remove from my devices', zh: '从我的设备移除' },
  removeConfirm: { en: 'Remove {name}?', zh: '移除 {name}？' },
  offline: {
    en: 'The lamp cannot be reached. It may be off, or its "LAN control" is disabled in the Yeelight app.',
    zh: '连不上这盏灯：可能已断电，或者在 Yeelight App 里没有打开「局域网控制」。',
  },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
};

function t(key, values = {}) {
  return oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));
}

function isIPv4(text) {
  return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(text);
}

/** The model in a `_miio._udp` instance name of a lamp: `yeelink-light-color1_miio123` → `color1`. */
function modelOfInstance(name) {
  const match = /^yeelink-light-([a-z0-9]+)_miio[0-9]+$/i.exec(name || '');
  return match ? match[1].toLowerCase() : '';
}

function titleOf(lamp) {
  return lamp.name || `Yeelight ${lamp.model || lamp.host}`;
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    t: {},
    mode: 'list',
    records: [],
    found: [],
    scanning: false,
    scanNote: '',
    form: { host: '' },
    formError: '',
    groups: [],
    control: { name: '', detail: '', note: '', saved: false },
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    this.closeControl();
    if (this.transport) this.transport.close();
    if (this.net) this.net.close();
    this.transport = null;
  },

  start() {
    const labels = {};
    Object.keys(texts).forEach((key) => {
      labels[key] = oih.localize(texts[key]);
    });
    this.setData({ style: oih.themeStyle(), locale: oih.locale, t: labels });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('needsLink') });
      return null;
    }
    this.net = net.create(this.link, { keepAlive: false });
    this.foundList = [];
    return yeelight
      .open(this.link)
      .then(
        (transport) => {
          this.transport = transport;
        },
        () => {
          this.transport = null;
        },
      )
      .then(() => this.loadRecords())
      .then(() => {
        if (this.link.device) return this.openRecord(this.link.device);
        const candidate = this.candidate();
        if (candidate) {
          const record = this.recordFor(candidate);
          this.showControl(candidate, record || null);
          return null;
        }
        return this.scan();
      });
  },

  /** The lamp the app found for this launch (a discovery rule), if any. */
  candidate() {
    const match = oih.context.match;
    if (match !== 'broadcast' && match !== 'zeroconf') return null;
    const endpoint = oih.endpoint;
    const txt = endpoint.txt || {};
    const answer = txt['ha.payload'] ? yeelight.parseAnswer(txt['ha.payload']) : null;
    if (answer) return answer;
    const host = txt['ha.host'] || endpoint.remoteHost || endpoint.host;
    if (!host || !isIPv4(host)) return null;
    return { id: '', host, port: yeelight.CONTROL_PORT, model: modelOfInstance(txt['ha.name']), support: [], name: '' };
  },

  recordFor(lamp) {
    return (this.records || []).find(
      (record) => record.hints && ((lamp.id && record.hints.id === lamp.id) || (!lamp.id && record.hints.host === lamp.host)),
    );
  },

  loadRecords() {
    return this.link.devices.list().then((records) => {
      this.records = records;
      this.setData({
        records: records.map((record) => ({
          id: record.id,
          name: record.name,
          detail: [record.room, (record.hints && record.hints.model) || '', (record.hints && record.hints.host) || '']
            .filter((part) => part)
            .join(' · '),
        })),
      });
      this.markFound();
    });
  },

  markFound() {
    this.setData({
      found: (this.foundList || []).map((lamp) => {
        const record = this.recordFor(lamp);
        return {
          key: lamp.id,
          title: titleOf(lamp),
          detail: [lamp.model, lamp.host, lamp.power === 'on' ? '●' : ''].filter((part) => part).join(' · '),
          recordId: record ? record.id : '',
        };
      }),
    });
  },

  scan() {
    if (this.data.scanning) return null;
    if (!this.transport || this.transport.multicast === false) {
      this.setData({ scanNote: t('noMulticast') });
      return null;
    }
    this.foundList = [];
    this.setData({ scanning: true, scanNote: '', found: [] });
    return yeelight
      .search(this.transport, {
        timeout: 3000,
        onFound: (lamp) => {
          this.foundList.push(lamp);
          this.markFound();
        },
      })
      .catch(() => [])
      .then(() => {
        this.setData({ scanning: false, scanNote: this.foundList.length === 0 ? t('noneFound') : '' });
      });
  },

  onScan() {
    this.scan();
  },

  onFoundTap(event) {
    const lamp = this.foundList[event.currentTarget.dataset.index];
    if (lamp) this.showControl(lamp, this.recordFor(lamp) || null);
  },

  onRecordTap(event) {
    this.openRecord(event.currentTarget.dataset.id);
  },

  onAddByAddress() {
    this.setData({ mode: 'add', formError: '', form: { host: '' } });
  },

  onInput(event) {
    this.setData({ [`form.${event.currentTarget.dataset.field}`]: event.detail.value });
  },

  onCancel() {
    this.setData({ mode: 'list' });
  },

  onConnect() {
    const host = this.data.form.host.trim();
    if (!isIPv4(host)) {
      this.setData({ formError: t('badHost') });
      return;
    }
    const lamp = { id: '', host, port: yeelight.CONTROL_PORT, model: '', support: [], name: '' };
    this.showControl(lamp, this.recordFor(lamp) || null);
  },

  openRecord(id) {
    return this.link.devices
      .get(id)
      .then((record) => {
        if (!record) throw new Error('the device record is gone');
        const hints = record.hints || {};
        const lamp = {
          id: hints.id || '',
          host: hints.host,
          port: hints.port || yeelight.CONTROL_PORT,
          model: hints.model || '',
          support: typeof hints.support === 'string' ? hints.support.split(' ').filter((name) => name) : [],
          name: record.name,
        };
        this.showControl(lamp, record);
      })
      .catch((error) => {
        oih.ui.toast(error.message, { error: true });
        this.scan();
      });
  },

  showControl(lamp, record) {
    this.closeControl();
    this.lamp = lamp;
    this.record = record;
    this.movedSearch = false;
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    const name = record ? record.name : titleOf(lamp);
    this.driver = yeelight.attach({
      net: this.net,
      store: this.store,
      host: lamp.host,
      port: lamp.port,
      id: lamp.id,
      model: lamp.model,
      support: lamp.support,
      name,
      room: record ? record.room : '',
      onState: (state) => this.onLampState(state),
    });
    this.setData({
      mode: 'control',
      control: { name, detail: [lamp.model, lamp.host].filter((part) => part).join(' · '), note: t('connecting'), saved: !!record },
    });
    oih.ui.setTitle(name).catch(() => {});
  },

  onLampState(state) {
    if (state === 'online') this.setData({ 'control.note': '' });
    if (state !== 'offline') return;
    this.setData({ 'control.note': t('offline') });
    // A saved lamp may have a new address: search for its id once.
    const lamp = this.lamp;
    if (!lamp || !lamp.id || this.movedSearch || !this.transport || this.transport.multicast === false) return;
    this.movedSearch = true;
    yeelight
      .search(this.transport, { timeout: 3000 })
      .then((lamps) => {
        const moved = lamps.find((other) => other.id === lamp.id && other.host !== lamp.host);
        if (!moved || this.lamp !== lamp) return null;
        const record = this.record;
        const update = record
          ? this.link.devices.update(record.id, { hints: Object.assign({}, record.hints, { host: moved.host, port: moved.port }) })
          : Promise.resolve(null);
        return update.then((updated) => this.showControl(Object.assign({}, lamp, { host: moved.host, port: moved.port }), updated || record));
      })
      .catch(() => {});
  },

  closeControl() {
    if (this.driver) this.driver.close();
    if (this.view) this.view.detach();
    this.driver = null;
    this.view = null;
    this.store = null;
    this.lamp = null;
  },

  onBack() {
    this.closeControl();
    this.setData({ mode: 'list', groups: [] });
    this.loadRecords().then(() => {
      if (this.foundList.length === 0) this.scan();
    });
  },

  onEntityCall(event) {
    if (!this.store) return;
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onSave() {
    const lamp = this.lamp;
    if (!lamp || this.record) return;
    const hints = { host: lamp.host, port: lamp.port || yeelight.CONTROL_PORT };
    if (lamp.id) hints.id = lamp.id;
    if (lamp.model) hints.model = lamp.model;
    if (lamp.support && lamp.support.length > 0) hints.support = lamp.support.join(' ');
    this.link.devices
      .add({ name: this.data.control.name.slice(0, 64), hints })
      .then((record) => {
        this.record = record;
        this.setData({ 'control.saved': true });
        return this.loadRecords();
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRemove() {
    const record = this.record;
    if (!record) return;
    wx.showModal({
      content: t('removeConfirm', { name: record.name }),
      success: (result) => {
        if (!result.confirm) return;
        this.link.devices
          .remove(record.id)
          .then(() => this.onBack())
          .catch((error) => oih.ui.toast(error.message, { error: true }));
      },
    });
  },
});
