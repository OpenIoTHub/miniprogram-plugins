const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const miio = require('../../utils/libs/protocols/miio/index.js');

const MDNS_TYPE = '_miio._udp';
const TOKEN_KEY = 'token';

const texts = {
  needsLink: {
    en: 'This mini program needs a newer OpenIoTHub app (the link).',
    zh: '这个小程序需要更新版本的 OpenIoTHub 应用（link）。',
  },
  myDevices: { en: 'My devices', zh: '我的设备' },
  found: { en: 'On the network', zh: '网络中的设备' },
  scan: { en: 'Search again', zh: '重新搜索' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  noneFound: { en: 'No miIO device answered.', zh: '没有找到 miIO 设备。' },
  noBroadcast: {
    en: 'This gateway does not send broadcasts. Add the device by its address.',
    zh: '这个网关不能发送广播，请按地址添加设备。',
  },
  byAddress: { en: 'Add by address', zh: '按地址添加' },
  add: { en: 'Add', zh: '添加' },
  open: { en: 'Open', zh: '打开' },
  added: { en: 'Added', zh: '已添加' },
  addTitle: { en: 'Add a miIO device', zh: '添加 miIO 设备' },
  host: { en: 'IP address', zh: 'IP 地址' },
  token: { en: 'Token (32 hexadecimal digits)', zh: '令牌（32 位十六进制）' },
  tokenHelp: {
    en: 'The device token is not on the network: read it from your Xiaomi account with a token extractor, or from a backup of the Mi Home app. It is stored with your OpenIoTHub account, only for this mini program.',
    zh: '设备令牌不会在网络上出现：请用令牌提取工具从小米账号读出，或从米家 App 的备份中取得。令牌随 OpenIoTHub 账号保存，只有本小程序能读到。',
  },
  tokenGiven: { en: 'The device gave its token away (not set up yet).', zh: '设备尚未配网，已直接给出令牌。' },
  name: { en: 'Name', zh: '名称' },
  connect: { en: 'Connect and save', zh: '连接并保存' },
  cancel: { en: 'Cancel', zh: '取消' },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
  badToken: { en: 'A token is 32 hexadecimal digits.', zh: '令牌是 32 位十六进制数。' },
  badHost: { en: 'Enter the IPv4 address of the device.', zh: '请输入设备的 IPv4 地址。' },
  timeout: {
    en: 'The device does not answer. Check the address and the token.',
    zh: '设备没有响应，请检查地址和令牌。',
  },
  wrongToken: { en: 'The answer does not match the token.', zh: '设备的应答与令牌不符。' },
  back: { en: 'Devices', zh: '设备列表' },
  remove: { en: 'Remove device', zh: '移除设备' },
  removeConfirm: { en: 'Remove {name} and its token?', zh: '移除 {name} 及其令牌？' },
  advanced: { en: 'Commands', zh: '命令' },
  method: { en: 'Method', zh: '方法' },
  params: { en: 'Parameters (JSON)', zh: '参数（JSON）' },
  send: { en: 'Send', zh: '发送' },
  badParams: { en: 'The parameters are not JSON.', zh: '参数不是 JSON。' },
  unknownModel: {
    en: 'There is no description of {model} yet; use the commands below (miIO, or MIoT get_properties / set_properties / action).',
    zh: '还没有 {model} 的描述，可以用下面的命令（miIO，或 MIoT 的 get_properties / set_properties / action）。',
  },
  yeelight: {
    en: 'This is a Yeelight lamp: the Yeelight mini program controls it without a token.',
    zh: '这是 Yeelight 灯，Yeelight 小程序不用令牌就能控制它。',
  },
  model: { en: 'Model', zh: '型号' },
  address: { en: 'Address', zh: '地址' },
};

function t(key, values = {}) {
  return oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));
}

function messageOf(error) {
  if (!error) return '';
  if (error.code === 'timeout') return t('timeout');
  if (error.code === 'checksum') return t('wrongToken');
  if (error.code === 'bad_token') return t('badToken');
  return error.message || String(error);
}

function isIPv4(text) {
  return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(text);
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
    form: { host: '', token: '', name: '', note: '', recordId: '' },
    busy: false,
    formError: '',
    groups: [],
    control: { name: '', model: '', host: '', note: '' },
    raw: { method: 'miIO.info', params: '[]', result: '' },
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  onUnload() {
    this.closeControl();
    if (this.transport) this.transport.close();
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
    this.models = {};
    return miio
      .open(this.link)
      .then((transport) => {
        this.transport = transport;
        return this.loadRecords();
      })
      .then(() => {
        if (this.link.device) return this.openRecord(this.link.device);
        const candidate = this.candidate();
        if (candidate) {
          const record = this.recordFor(candidate);
          if (record) return this.openRecord(record.id);
          this.showAdd(candidate);
          return null;
        }
        return this.scan();
      });
  },

  /** The device the app found for this launch (a discovery rule), if any. */
  candidate() {
    const match = oih.context.match;
    if (match !== 'broadcast' && match !== 'zeroconf') return null;
    const endpoint = oih.endpoint;
    const txt = endpoint.txt || {};
    const host = txt['ha.host'] || endpoint.remoteHost || endpoint.host;
    if (!host || !isIPv4(host)) return null;
    const hello = txt['ha.payload'] ? miio.parseHello(txt['ha.payload']) : null;
    const instance = miio.parseInstance(txt['ha.name'] || txt.instance || '');
    return {
      host,
      deviceId: hello ? hello.deviceId : instance ? instance.deviceId : null,
      token: hello ? hello.token : null,
      model: instance ? instance.model : '',
      instance: txt['ha.name'] || '',
      name: endpoint.name || '',
    };
  },

  recordFor(item) {
    return (this.records || []).find(
      (record) =>
        (item.deviceId !== null && record.hints && record.hints.did === item.deviceId) ||
        (record.hints && record.hints.host === item.host),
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
    const found = (this.foundList || []).map((item) => {
      const record = this.recordFor(item);
      const model = item.model || this.models[item.deviceId] || '';
      return {
        key: String(item.deviceId),
        host: item.host,
        deviceId: item.deviceId,
        model,
        detail: [model, item.host, item.token ? t('tokenGiven') : ''].filter((part) => part).join(' · '),
        recordId: record ? record.id : '',
      };
    });
    this.setData({ found });
  },

  scan() {
    if (!this.transport || this.data.scanning) return null;
    this.foundList = [];
    this.setData({ scanning: true, scanNote: this.transport.broadcast === false ? t('noBroadcast') : '', found: [] });
    const browse = this.link.has('mdns')
      ? this.link.mdns(MDNS_TYPE, { timeout: 3000 }).then(
          (services) => {
            services.forEach((service) => {
              const parsed = miio.parseInstance(service.name);
              if (parsed) this.models[parsed.deviceId] = parsed.model;
            });
          },
          () => {},
        )
      : Promise.resolve();
    const search =
      this.transport.broadcast === false
        ? Promise.resolve([])
        : miio.discover(this.transport, {
            timeout: 3000,
            onFound: (device) => {
              this.foundList.push(device);
              this.markFound();
            },
          });
    return Promise.all([search, browse]).then(() => {
      this.markFound();
      const note = this.data.scanNote || (this.foundList.length === 0 ? t('noneFound') : '');
      this.setData({ scanning: false, scanNote: note });
    });
  },

  onScan() {
    this.scan();
  },

  onFoundTap(event) {
    const item = this.data.found[event.currentTarget.dataset.index];
    if (!item) return;
    if (item.recordId) {
      this.openRecord(item.recordId);
      return;
    }
    const source = (this.foundList || []).find((device) => device.deviceId === item.deviceId) || {};
    this.showAdd({ host: item.host, deviceId: item.deviceId, token: source.token, model: item.model, name: '' });
  },

  onRecordTap(event) {
    this.openRecord(event.currentTarget.dataset.id);
  },

  onAddByAddress() {
    this.showAdd({ host: '', deviceId: null, token: null, model: '', name: '' });
  },

  showAdd(item, recordId) {
    this.pending = item;
    this.setData({
      mode: 'add',
      formError: '',
      form: {
        host: item.host || '',
        token: item.token || '',
        name: item.name || item.model || '',
        note: item.token ? t('tokenGiven') : '',
        recordId: recordId || '',
      },
    });
  },

  onInput(event) {
    this.setData({ [`form.${event.currentTarget.dataset.field}`]: event.detail.value });
  },

  onRawInput(event) {
    this.setData({ [`raw.${event.currentTarget.dataset.field}`]: event.detail.value });
  },

  onCancel() {
    this.setData({ mode: 'list', formError: '' });
    if ((this.foundList || []).length === 0) this.scan();
  },

  onConnect() {
    const form = this.data.form;
    const host = form.host.trim();
    const token = form.token.replace(/[\s:]/g, '').toLowerCase();
    if (!isIPv4(host)) {
      this.setData({ formError: t('badHost') });
      return;
    }
    if (!/^[0-9a-f]{32}$/.test(token)) {
      this.setData({ formError: t('badToken') });
      return;
    }
    const device = new miio.Device({ transport: this.transport, host, token });
    this.setData({ busy: true, formError: '' });
    let info = null;
    device
      .info()
      .then((answer) => {
        info = answer || {};
        const model = info.model || (this.pending && this.pending.model) || '';
        const hints = { host, port: miio.PORT, did: device.deviceId, model };
        if (info.mac) hints.mac = info.mac;
        if (this.pending && this.pending.instance) {
          hints.mdnsType = MDNS_TYPE;
          hints.instance = this.pending.instance;
        }
        const name = form.name.trim() || model || host;
        if (form.recordId) return this.link.devices.update(form.recordId, { name, hints });
        return this.link.devices.add({ name, hints });
      })
      .then((record) => this.link.config.device(record.id).set(TOKEN_KEY, token).then(() => record))
      .then((record) => this.loadRecords().then(() => this.showControl(record, device, info)))
      .catch((error) => {
        device.close();
        this.setData({ formError: messageOf(error) });
      })
      .then(() => this.setData({ busy: false }));
  },

  /** Opens a device record: its token, then the device at its address, or found again by its id. */
  openRecord(id) {
    this.setData({ busy: true });
    let record = null;
    let token = null;
    return this.link.devices
      .get(id)
      .then((found) => {
        record = found;
        if (!record) throw new Error('the device record is gone');
        return this.link.config.device(record.id).get(TOKEN_KEY);
      })
      .then((value) => {
        token = typeof value === 'string' ? value : null;
        const hints = record.hints || {};
        if (!token) {
          this.showAdd({ host: hints.host || '', deviceId: hints.did || null, token: null, model: hints.model || '', name: record.name }, record.id);
          return null;
        }
        return this.reach(record, token).then((reached) => this.showControl(reached.record, reached.device, reached.info));
      })
      .catch((error) => {
        this.setData({ mode: 'list' });
        oih.ui.toast(messageOf(error), { error: true });
        if ((this.foundList || []).length === 0) this.scan();
      })
      .then(() => this.setData({ busy: false }));
  },

  reach(record, token) {
    const hints = record.hints || {};
    const attempt = (host) => {
      const device = new miio.Device({ transport: this.transport, host, token, model: hints.model });
      return device.info().then(
        (info) => ({ device, info }),
        (error) => {
          device.close();
          throw error;
        },
      );
    };
    return attempt(hints.host).then(
      (reached) => ({ record, device: reached.device, info: reached.info }),
      (error) => {
        if (error.code !== 'timeout' || typeof hints.did !== 'number' || this.transport.broadcast === false) throw error;
        // The address may have changed: find the device by its id.
        return miio.discover(this.transport, { timeout: 3000 }).then((devices) => {
          const moved = devices.find((device) => device.deviceId === hints.did && device.host !== hints.host);
          if (!moved) throw error;
          return attempt(moved.host).then((reached) =>
            this.link.devices
              .update(record.id, { hints: Object.assign({}, hints, { host: moved.host }) })
              .then((updated) => ({ record: updated, device: reached.device, info: reached.info })),
          );
        });
      },
    );
  },

  showControl(record, device, info) {
    this.closeControl();
    const hints = record.hints || {};
    const model = (info && info.model) || hints.model || '';
    this.record = record;
    this.device = device;
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.driver = miio.attach({
      device,
      store: this.store,
      model,
      info,
      deviceId: `miio_${device.deviceId}`,
      name: record.name,
      room: record.room,
      onError: (error) => oih.ui.toast(messageOf(error), { error: true }),
    });
    let note = '';
    if (/^yeelink\./.test(model)) note = t('yeelight');
    else if (this.driver.spec === miio.models.GENERIC) note = t('unknownModel', { model: model || '?' });
    this.setData({
      mode: 'control',
      control: { name: record.name, model, host: device.host, note },
      raw: { method: 'miIO.info', params: '[]', result: '' },
    });
    oih.ui.setTitle(record.name).catch(() => {});
    this.driver.refresh().catch(() => {});
  },

  closeControl() {
    if (this.driver) this.driver.close();
    if (this.view) this.view.detach();
    if (this.device) this.device.close();
    this.driver = null;
    this.view = null;
    this.device = null;
    this.store = null;
  },

  onBack() {
    this.closeControl();
    this.setData({ mode: 'list', groups: [] });
    this.loadRecords().then(() => {
      if ((this.foundList || []).length === 0) this.scan();
    });
  },

  onEntityCall(event) {
    if (!this.store) return;
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  onSend() {
    if (!this.device) return;
    let params;
    try {
      params = JSON.parse(this.data.raw.params.trim() || '[]');
    } catch (error) {
      this.setData({ 'raw.result': t('badParams') });
      return;
    }
    const method = this.data.raw.method.trim();
    this.device
      .send(method, params)
      .then((result) => this.setData({ 'raw.result': JSON.stringify(result, null, 2) }))
      .catch((error) => this.setData({ 'raw.result': messageOf(error) }));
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
          .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
      },
    });
  },
});
