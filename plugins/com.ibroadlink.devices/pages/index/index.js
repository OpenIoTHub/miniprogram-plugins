const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const bytes = require('../../utils/libs/bytes/bytes.js');
const entities = require('../../utils/libs/entities/index.js');
const broadlink = require('../../utils/libs/protocols/broadlink/index.js');

/** The plugin config value that holds the codes of one remote (synced with the account). */
const codesName = (mac) => 'codes.' + mac;

const texts = {
  noLink: {
    en: 'This mini program reaches the devices through the link of the OpenIoTHub app. Update the app.',
    zh: '这个小程序经 OpenIoTHub 应用的 link 访问设备，请更新应用。',
  },
  scan: { en: 'Search the network', zh: '搜索网络' },
  scanning: { en: 'Searching…', zh: '正在搜索…' },
  connecting: { en: 'Connecting to {name}…', zh: '正在连接 {name}…' },
  found: { en: '{n} found on the network', zh: '网络里找到 {n} 台' },
  none: { en: 'No Broadlink device answered.', zh: '没有 Broadlink 设备响应。' },
  unsupported: { en: '{name} ({model}) is not supported yet.', zh: '{name}（{model}）暂不支持。' },
  locked: {
    en: '{name} is locked. Unlock it in the Broadlink app to control it here.',
    zh: '{name} 已锁定。请在 Broadlink 应用里解锁后再控制。',
  },
  noBroadcast: {
    en: 'This gateway cannot send broadcasts. Enter the address of the device, or update the gateway.',
    zh: '这个网关发不了广播。请输入设备的地址，或升级网关。',
  },
  address: { en: 'IP address of a device', zh: '设备的 IP 地址' },
  add: { en: 'Open', zh: '打开' },
  save: { en: 'Add to my devices', zh: '添加到我的设备' },
  saved: { en: 'In my devices', zh: '已在我的设备里' },
  unreachable: { en: '{name} does not answer: {message}', zh: '{name} 没有响应：{message}' },
  empty: { en: 'No device yet. Search the network or enter an address.', zh: '还没有设备，请搜索网络或输入地址。' },
  learnTitle: { en: 'Learn a code', zh: '学习遥控码' },
  remoteName: { en: 'Remote, e.g. Living room TV', zh: '遥控器，如 客厅电视' },
  commandName: { en: 'Command, e.g. Power', zh: '命令，如 电源' },
  learnIr: { en: 'Learn infrared', zh: '学习红外' },
  learnRf: { en: 'Learn radio', zh: '学习射频' },
  cancel: { en: 'Cancel', zh: '取消' },
  remove: { en: 'Remove', zh: '删除' },
  press: { en: 'Point the remote at the device and press the button.', zh: '把遥控器对准设备，按下按键。' },
  sweep: { en: 'Press and hold the button until the frequency is found.', zh: '按住按键，直到找到频率。' },
  foundFrequency: { en: 'Found {frequency} MHz. Release, then press the button once more.', zh: '找到 {frequency} MHz。松开后再按一次按键。' },
  learned: { en: 'Learned {remote} › {command}.', zh: '已学到 {remote} › {command}。' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : String(values[name])));

/** The device address the launch names: a discovery answer, a port mapping, or the device itself. */
function targetOf(endpoint) {
  const txt = endpoint.txt || {};
  if (txt['ha.host']) return txt['ha.host'];
  if (endpoint.remoteHost) return endpoint.remoteHost;
  if (endpoint.origin === 'lan' && !/^127\.|^localhost$|^::1$/.test(endpoint.host)) return endpoint.host;
  return null;
}

/** The hello answer a broadcast launch carries in `ha.payload`, or null. */
function answerOf(endpoint) {
  const txt = endpoint.txt || {};
  if (oih.context.match !== 'broadcast' || !txt['ha.payload'] || !txt['ha.host']) return null;
  try {
    return broadlink.parseHello(bytes.fromHex(txt['ha.payload']), txt['ha.host'], broadlink.PORT);
  } catch (error) {
    return null;
  }
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    groups: [],
    status: '',
    busy: false,
    canSave: false,
    saved: false,
    address: '',
    labels: {},
    empty: '',
    remotes: [],
    remoteIndex: 0,
    remoteName: '',
    commandName: '',
    learning: false,
    learnStatus: '',
    codes: [],
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    if (this.learnRun) this.learnRun.cancel();
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },

  start() {
    const labels = {};
    ['scan', 'save', 'saved', 'address', 'add', 'learnTitle', 'remoteName', 'commandName', 'learnIr', 'learnRf', 'cancel', 'remove'].forEach(
      (key) => (labels[key] = t(key)),
    );
    this.setData({ style: oih.themeStyle(), locale: oih.locale, labels, empty: t('empty') });
    this.link = linkClient.of(oih.context);
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return;
    }
    this.records = [];
    this.store = entities.createStore({ optimistic: false });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.hub = broadlink.createHub({
      link: this.link,
      store: this.store,
      interval: 60000,
      codes: {
        load: (mac) => this.link.config.get(codesName(mac)),
        save: (mac, library) =>
          Object.keys(library).length ? this.link.config.set(codesName(mac), library) : this.link.config.remove(codesName(mac)),
      },
      onError: (error, entry) => this.setData({ status: t('unreachable', { name: this.nameOf(entry), message: error.message }) }),
    });
    this.openTarget().catch((error) => this.setData({ status: error.message }));
  },

  nameOf(entry) {
    return entry.name || (entry.info && entry.info.name) || entry.host;
  },

  recordOf(mac) {
    return this.records.find((item) => item.hints && item.hints.mac === mac) || null;
  },

  /** Opens a device and shows what went wrong in words. */
  async open(target) {
    try {
      const entry = await this.hub.add(target);
      this.showRemotes();
      return entry;
    } catch (error) {
      const name = target.name || target.host;
      if (error.code === 'locked') this.setData({ status: t('locked', { name }) });
      else if (error.code === 'unsupported') this.setData({ status: t('unsupported', { name, model: target.devtype === undefined ? '?' : '0x' + target.devtype.toString(16) }) });
      throw error;
    }
  },

  /** Opens the device of the launch (a record, a discovered device, a mapping), or searches. */
  async openTarget() {
    this.records = await this.link.devices.list().catch(() => []);
    let record = null;
    if (this.link.device) record = await this.link.devices.get(this.link.device);
    const hints = (record && record.hints) || {};
    const answer = answerOf(oih.endpoint);
    const host = hints.host || targetOf(oih.endpoint);
    if (!host) return this.scan();
    const name = record ? record.name : oih.endpoint.name;
    this.setData({ status: t('connecting', { name: name || host }) });
    const target = record
      ? { host, mac: hints.mac, devtype: hints.devtype, name }
      : answer
        ? { ...answer, name: name || answer.name }
        : { host, name };
    try {
      this.primary = await this.open(target);
    } catch (error) {
      if (!hints.mac || error.code !== 'timeout') throw error;
      // The address of a saved device may have changed: find it by its MAC.
      const found = (await this.hub.discover().catch(() => [])).find((item) => item.mac === hints.mac);
      if (!found) throw error;
      this.primary = await this.open({ ...found, name });
      await this.link.devices.update(record.id, { hints: { ...hints, host: found.host } });
    }
    this.setData({ status: '' });
    this.record = record;
    this.checkSaved();
  },

  checkSaved() {
    if (!this.primary) return;
    const saved = !!this.record || !!this.recordOf(this.primary.mac);
    this.setData({ canSave: !saved, saved });
  },

  async onScan() {
    if (this.data.busy) return;
    this.setData({ busy: true, status: t('scanning') });
    try {
      const found = await this.hub.discover();
      const usable = found.filter((item) => item.type);
      this.setData({ status: found.length > 0 ? t('found', { n: found.length }) : t('none') });
      for (const item of usable) {
        const record = this.recordOf(item.mac);
        const entry = await this.open({ ...item, name: record ? record.name : item.name }).catch(() => null);
        if (entry && !this.primary) {
          this.primary = entry;
          this.checkSaved();
        }
      }
    } catch (error) {
      this.setData({ status: error.code === 'unsupported' ? t('noBroadcast') : error.message });
    } finally {
      this.setData({ busy: false });
    }
  },

  scan() {
    return this.onScan();
  },

  onAddress(event) {
    this.setData({ address: String(event.detail.value || '').trim() });
  },

  async onAdd() {
    const host = this.data.address;
    if (!host || this.data.busy) return;
    this.setData({ busy: true, status: t('connecting', { name: host }) });
    try {
      this.primary = await this.open({ host });
      this.record = null;
      this.setData({ status: '' });
      this.checkSaved();
    } catch (error) {
      if (error.code !== 'locked' && error.code !== 'unsupported') this.setData({ status: t('unreachable', { name: host, message: error.message }) });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onSave() {
    if (!this.primary) return;
    try {
      const info = this.primary.info;
      const record = await this.link.devices.add({
        name: this.nameOf(this.primary),
        hints: { host: this.primary.device.host, port: broadlink.PORT, mac: this.primary.mac, devtype: info.devtype, model: this.primary.device.type.model },
      });
      this.records.push(record);
      this.record = record;
      this.setData({ canSave: false, saved: true });
    } catch (error) {
      oih.ui.toast(error.message, { error: true });
    }
  },

  /** The remotes (RM devices) for the learn panel and their stored codes. */
  showRemotes() {
    const remotes = this.hub
      .list()
      .filter((entry) => entry.built && entry.device.type.kind === 'remote')
      .map((entry) => ({ mac: entry.mac, label: this.nameOf(entry) + ' · ' + entry.device.type.model, rf: !!entry.device.type.rf }));
    const remoteIndex = Math.min(this.data.remoteIndex, Math.max(remotes.length - 1, 0));
    this.setData({ remotes, remoteIndex });
    this.showCodes();
  },

  showCodes() {
    const remote = this.data.remotes[this.data.remoteIndex];
    const entry = remote && this.hub.list().find((item) => item.mac === remote.mac);
    const codes = [];
    if (entry) {
      Object.keys(entry.codes).forEach((name) =>
        Object.keys(entry.codes[name] || {}).forEach((command) => codes.push({ key: name + '\u0000' + command, remote: name, command })),
      );
    }
    this.setData({ codes });
  },

  onPickRemote(event) {
    this.setData({ remoteIndex: Number(event.detail.value) || 0 });
    this.showCodes();
  },

  onRemoteName(event) {
    this.setData({ remoteName: String(event.detail.value || '') });
  },

  onCommandName(event) {
    this.setData({ commandName: String(event.detail.value || '') });
  },

  async onLearn(event) {
    const remote = this.data.remotes[this.data.remoteIndex];
    if (!remote || this.data.learning) return;
    const kind = event.currentTarget.dataset.kind === 'rf' ? 'rf' : 'ir';
    const remoteName = this.data.remoteName.trim();
    const commandName = this.data.commandName.trim();
    this.setData({ learning: true, learnStatus: '' });
    this.learnRun = this.hub.learn(remote.mac, {
      kind,
      onStep: (step) => {
        if (step.step === 'press' || step.step === 'press_again') this.setData({ learnStatus: step.step === 'press' ? t('press') : this.data.learnStatus });
        if (step.step === 'sweep') this.setData({ learnStatus: t('sweep') });
        if (step.step === 'found') this.setData({ learnStatus: t('foundFrequency', { frequency: step.frequency }) });
      },
    });
    try {
      const code = await this.learnRun;
      await this.hub.saveCode(remote.mac, remoteName, commandName, code);
      this.setData({ learnStatus: t('learned', { remote: remoteName, command: commandName }), commandName: '' });
      this.showCodes();
    } catch (error) {
      if (error.code !== 'cancelled') this.setData({ learnStatus: error.message });
    } finally {
      this.learnRun = null;
      this.setData({ learning: false });
    }
  },

  onCancelLearn() {
    if (this.learnRun) this.learnRun.cancel();
    this.setData({ learnStatus: '' });
  },

  async onRemoveCode(event) {
    const remote = this.data.remotes[this.data.remoteIndex];
    const { remote: name, command } = event.currentTarget.dataset;
    if (!remote) return;
    try {
      await this.hub.removeCode(remote.mac, name, command);
      this.showCodes();
    } catch (error) {
      oih.ui.toast(error.message, { error: true });
    }
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
