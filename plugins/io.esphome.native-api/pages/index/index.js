const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const esphome = require('../../utils/libs/protocols/esphome/index.js');

const PSK = 'psk';
const texts = {
  noLink: {
    en: 'This mini program needs a newer OpenIoTHub app (the link).',
    zh: '这个小程序需要更新版本的 OpenIoTHub 应用（link）。',
  },
  found: { en: 'ESPHome devices on the network', zh: '网络中的 ESPHome 设备' },
  saved: { en: 'Added devices', zh: '已添加的设备' },
  none: { en: 'No ESPHome device found.', zh: '没有找到 ESPHome 设备。' },
  searching: { en: 'Searching…', zh: '正在搜索…' },
  search: { en: 'Search again', zh: '重新搜索' },
  added: { en: 'added', zh: '已添加' },
  encrypted: { en: 'encrypted', zh: '已加密' },
  keyTitle: { en: 'API encryption key of {name}', zh: '{name} 的 API 加密密钥' },
  keyHint: {
    en: 'The key is in the device\'s YAML under api: encryption: key (44 characters of base64).',
    zh: '密钥在设备 YAML 的 api: encryption: key 下（44 个 base64 字符）。',
  },
  connect: { en: 'Connect', zh: '连接' },
  cancel: { en: 'Cancel', zh: '取消' },
  connecting: { en: 'Connecting to {name}…', zh: '正在连接 {name}…' },
  online: { en: 'Connected', zh: '已连接' },
  offline: { en: 'Disconnected, trying again…', zh: '已断开，正在重试…' },
  failed: { en: 'Not connected: {message}', zh: '未连接：{message}' },
  changeKey: { en: 'Change key', zh: '更改密钥' },
  remove: { en: 'Remove device', zh: '移除设备' },
  removeConfirm: { en: 'Remove {name} and its key?', zh: '移除 {name} 及其密钥？' },
  back: { en: 'All devices', zh: '所有设备' },
  gone: { en: 'This device was removed.', zh: '这个设备已被移除。' },
  requires_encryption: { en: 'The device uses encryption; enter its key.', zh: '设备使用加密，请输入密钥。' },
  invalid_key: { en: 'The device refused this key.', zh: '设备拒绝了这个密钥。' },
  bad_key: { en: 'A key is 44 characters of base64.', zh: '密钥是 44 个 base64 字符。' },
  bad_name: { en: 'Another device answers at this address ({name}).', zh: '这个地址上是另一台设备（{name}）。' },
  no_random: {
    en: 'Encryption needs secure random numbers this app cannot give; update the app.',
    zh: '加密需要安全随机数，当前应用无法提供，请更新应用。',
  },
  api_version: { en: 'The device speaks a newer native API than this mini program.', zh: '设备的原生 API 版本比这个小程序新。' },
  unreachable: { en: 'The device does not answer: {message}', zh: '设备没有响应：{message}' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

function messageOf(error) {
  if (!error) return '';
  if (error.code === 'bad_name') return t('bad_name', { name: error.deviceName || '?' });
  if (texts[error.code]) return t(error.code);
  if (error.code === 'unreachable' || error.code === 'timeout' || error.code === 'closed') {
    return t('unreachable', { message: error.message });
  }
  return error.message;
}

function hintsOf(candidate) {
  return {
    mdnsType: esphome.SERVICE_TYPE,
    instance: candidate.name,
    host: candidate.host,
    port: candidate.port,
    mac: candidate.mac || undefined,
  };
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    view: 'loading',
    found: [],
    saved: [],
    searching: false,
    keyTitle: '',
    keyError: '',
    key: '',
    busy: false,
    name: '',
    status: '',
    groups: [],
    labels: {},
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    this.closed = true;
    this.closeDevice();
  },

  onShow() {
    if (this.device && this.device.status === 'offline') this.device.retry().catch(() => null);
  },

  start() {
    if (this.closed) return null;
    this.link = linkClient.of(oih.context);
    const labels = {};
    ['found', 'saved', 'none', 'searching', 'search', 'added', 'encrypted', 'connect', 'cancel', 'changeKey', 'remove', 'back'].forEach(
      (key) => {
        labels[key] = t(key);
      },
    );
    labels.keyHint = t('keyHint');
    this.setData({ style: oih.themeStyle(), locale: oih.locale, labels });
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return null;
    }
    if (this.link.device) return this.openRecordById(this.link.device);
    const endpoint = oih.endpoint;
    const launched = endpoint && (endpoint.mdnsType === esphome.SERVICE_TYPE || oih.context.match === 'zeroconf');
    return this.showList().then(() => {
      if (!launched) return null;
      const candidate = esphome.describe(endpoint);
      const record = this.recordOf(candidate);
      return record ? this.openRecord(record) : this.choose(candidate);
    });
  },

  // ------------------------------------------------------------ the list

  showList() {
    this.closeDevice();
    this.setData({ view: 'list' });
    return this.link.devices
      .list()
      .then((records) => {
        this.records = records;
        this.setData({ saved: records.map((record) => ({ id: record.id, name: record.name, room: record.room || '' })) });
        return this.search();
      })
      .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  search() {
    this.setData({ searching: true });
    return esphome
      .discover(this.link, { timeout: 3000 })
      .then((list) => {
        this.candidates = list;
        this.setData({
          searching: false,
          found: list.map((item, index) => ({
            index,
            title: item.friendlyName || item.name,
            subtitle: [item.name, item.host].filter(Boolean).join(' · '),
            encrypted: item.encrypted,
            added: !!this.recordOf(item),
          })),
        });
      })
      .catch((error) => {
        this.setData({ searching: false });
        oih.ui.toast(messageOf(error), { error: true });
      });
  },

  recordOf(candidate) {
    return (this.records || []).find(
      (record) =>
        record.hints &&
        ((candidate.name && record.hints.instance === candidate.name) || (candidate.mac && record.hints.mac === candidate.mac)),
    );
  },

  onSearch() {
    if (!this.data.searching) this.search();
  },

  onPickFound(event) {
    const candidate = this.candidates[event.currentTarget.dataset.index];
    if (!candidate) return;
    const record = this.recordOf(candidate);
    if (record) this.openRecord(record);
    else this.choose(candidate);
  },

  onPickSaved(event) {
    const record = (this.records || []).find((item) => item.id === event.currentTarget.dataset.id);
    if (record) this.openRecord(record);
  },

  onBack() {
    this.showList();
  },

  // ------------------------------------------------------- adding a device

  /** Adds a found device: with a key when it says it is encrypted, else tries plaintext first. */
  choose(candidate) {
    this.candidate = candidate;
    this.editing = null;
    if (candidate.encrypted) {
      this.askKey(candidate.friendlyName || candidate.name, '');
      return null;
    }
    return this.probe(candidate, null);
  },

  askKey(name, error) {
    this.setData({ view: 'key', keyTitle: t('keyTitle', { name }), keyError: error, key: '', busy: false });
  },

  onKeyInput(event) {
    this.setData({ key: event.detail.value, keyError: '' });
  },

  onKeyCancel() {
    if (this.editing) this.openRecord(this.editing);
    else this.showList();
  },

  onKeyConfirm() {
    const key = this.data.key.trim();
    if (!esphome.validKey(key)) {
      this.setData({ keyError: t('bad_key') });
      return;
    }
    if (this.editing) {
      this.saveKey(this.editing, key);
      return;
    }
    this.probe(this.candidate, key);
  },

  /** Connects once to check the address and the key, then writes the record and opens it. */
  probe(candidate, psk) {
    const label = candidate.friendlyName || candidate.name || candidate.host;
    this.setData({ busy: true, status: t('connecting', { name: label }) });
    if (this.data.view !== 'key') this.setData({ view: 'loading' });
    const connection = new esphome.Connection({
      link: this.link,
      host: candidate.host,
      port: candidate.port,
      psk,
      expectedName: candidate.name || null,
    });
    return connection
      .open()
      .then(() => connection.deviceInfo())
      .then((info) => {
        connection.disconnect();
        if (this.closed) return null;
        return this.addRecord(candidate, info, psk);
      })
      .then((record) => record && this.openRecord(record))
      .catch((error) => {
        connection.close(null);
        if (this.closed) return null;
        if (error.code === 'plaintext' && psk) return this.probe(candidate, null);
        if (error.code === 'requires_encryption' || error.code === 'invalid_key' || error.code === 'bad_key') {
          this.askKey(label, error.code === 'requires_encryption' && !psk ? '' : messageOf(error));
          return null;
        }
        this.setData({ busy: false });
        oih.ui.toast(messageOf(error), { error: true });
        if (this.data.view !== 'key') return this.showList();
        return null;
      });
  },

  addRecord(candidate, info, psk) {
    const name = info.friendlyName || info.name || candidate.friendlyName || candidate.name;
    const hints = hintsOf({
      name: info.name || candidate.name,
      host: candidate.host,
      port: candidate.port,
      mac: info.macAddress || candidate.mac,
    });
    const room = (info.area && info.area.name) || info.suggestedArea || undefined;
    return this.link.devices.add({ name, room, hints }).then((record) => {
      const stored = psk ? this.link.config.device(record.id).set(PSK, psk) : Promise.resolve();
      return stored.then(() => {
        this.records = (this.records || []).concat([record]);
        return record;
      });
    });
  },

  // ------------------------------------------------------- an added device

  openRecordById(id) {
    return this.link.devices.get(id).then((record) => {
      if (record) return this.openRecord(record);
      this.setData({ error: t('gone') });
      return null;
    });
  },

  openRecord(record) {
    if (this.closed) return null;
    this.closeDevice();
    this.record = record;
    this.store = entities.createStore({ optimistic: true });
    this.binding = entities.attach(this, this.store, { locale: oih.locale });
    this.setData({ view: 'device', name: record.name, status: t('connecting', { name: record.name }), groups: [] });
    oih.ui.setTitle(record.name);
    return this.link.config
      .device(record.id)
      .get(PSK)
      .then((psk) => {
        if (this.closed || this.record !== record) return null;
        const hints = record.hints || {};
        const device = new esphome.Device({
          link: this.link,
          store: this.store,
          deviceId: record.id,
          host: hints.host,
          port: hints.port,
          psk: psk || null,
          name: hints.instance || null,
          resolve: () => this.rediscover(hints),
        });
        this.device = device;
        device.on('status', (event) => this.showStatus(event));
        device.on('info', (info) => this.remember(record, info));
        return device.start().catch(() => null);
      });
  },

  /** Finds the device again over mDNS by its instance name or MAC; null keeps the last address. */
  rediscover(hints) {
    return esphome
      .discover(this.link, { timeout: 2000 })
      .then((list) => {
        const match = list.find((item) => (hints.instance && item.name === hints.instance) || (hints.mac && item.mac === hints.mac));
        return match ? { host: match.host, port: match.port } : null;
      })
      .catch(() => null);
  },

  /** Keeps the record's hints in step with where the device was found. */
  remember(record, info) {
    const device = this.device;
    if (!device || device.host === (record.hints || {}).host) return;
    const hints = Object.assign({}, record.hints, { host: device.host, port: device.port, mac: info.macAddress || record.hints.mac });
    this.link.devices
      .update(record.id, { hints })
      .then((updated) => {
        if (updated) this.record = updated;
      })
      .catch(() => null);
  },

  showStatus(event) {
    if (event.status === 'online') this.setData({ status: t('online') });
    else if (event.status === 'connecting') this.setData({ status: t('connecting', { name: this.data.name }) });
    else if (event.status === 'failed') {
      this.setData({ status: t('failed', { message: messageOf(event.error) }) });
      const code = event.error && event.error.code;
      if (code === 'requires_encryption' || code === 'invalid_key') {
        this.editing = this.record;
        this.askKey(this.data.name, messageOf(event.error));
      }
    } else if (event.error) this.setData({ status: t('offline') });
  },

  onChangeKey() {
    this.editing = this.record;
    this.askKey(this.data.name, '');
  },

  saveKey(record, psk) {
    this.setData({ busy: true });
    this.link.config
      .device(record.id)
      .set(PSK, psk)
      .then(() => this.openRecord(record))
      .catch((error) => {
        this.setData({ busy: false });
        oih.ui.toast(messageOf(error), { error: true });
      });
  },

  onRemove() {
    const record = this.record;
    wx.showModal({
      content: t('removeConfirm', { name: record.name }),
      success: (result) => {
        if (!result.confirm) return;
        this.link.devices
          .remove(record.id)
          .then(() => {
            this.records = (this.records || []).filter((item) => item.id !== record.id);
            return this.showList();
          })
          .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
      },
    });
  },

  closeDevice() {
    if (this.binding) this.binding.detach();
    this.binding = null;
    if (this.device) this.device.stop();
    this.device = null;
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },
});
