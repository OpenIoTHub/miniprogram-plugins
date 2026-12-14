const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const hap = require('../../utils/libs/protocols/hap/index.js');

const texts = {
  noLink: {
    en: 'This mini program needs a newer OpenIoTHub app (the link).',
    zh: '这个小程序需要更新版本的 OpenIoTHub 应用（link）。',
  },
  found: { en: 'HomeKit accessories on the network', zh: '网络中的 HomeKit 配件' },
  saved: { en: 'Paired accessories', zh: '已配对的配件' },
  none: { en: 'No HomeKit accessory found.', zh: '没有找到 HomeKit 配件。' },
  searching: { en: 'Searching…', zh: '正在搜索…' },
  search: { en: 'Search again', zh: '重新搜索' },
  unpaired: { en: 'ready to pair', zh: '可配对' },
  pairedElsewhere: { en: 'paired with another controller', zh: '已与其他控制器配对' },
  added: { en: 'paired here', zh: '已在这里配对' },
  pairTitle: { en: 'Pair {name}', zh: '配对 {name}' },
  codeHint: {
    en: 'Enter the 8-digit setup code on the accessory, its box or its manual (XXX-XX-XXX).',
    zh: '输入配件、包装或说明书上的 8 位设置码（XXX-XX-XXX）。',
  },
  allowInsecure: { en: 'Pair anyway (this code is not secure)', zh: '仍然配对（这个设置码不安全）' },
  pair: { en: 'Pair', zh: '配对' },
  cancel: { en: 'Cancel', zh: '取消' },
  identify: { en: 'Identify', zh: '识别' },
  identifying: { en: 'The accessory should blink or beep now.', zh: '配件现在应该会闪烁或发出声音。' },
  m1: { en: 'Starting to pair…', zh: '开始配对…' },
  srp: { en: 'Checking the setup code (this can take a few seconds)…', zh: '正在验证设置码（可能需要几秒）…' },
  m3: { en: 'Sending the proof…', zh: '正在发送证明…' },
  m5: { en: 'Exchanging keys…', zh: '正在交换密钥…' },
  m6: { en: 'Checking the accessory…', zh: '正在验证配件…' },
  saving: { en: 'Saving the pairing…', zh: '正在保存配对…' },
  connecting: { en: 'Connecting to {name}…', zh: '正在连接 {name}…' },
  online: { en: 'Connected', zh: '已连接' },
  offline: { en: 'Disconnected, trying again…', zh: '已断开，正在重试…' },
  forgotten: {
    en: 'The accessory no longer knows this pairing. Remove it here and pair it again.',
    zh: '配件已不认识这个配对，请在这里移除后重新配对。',
  },
  noPairing: { en: 'The pairing of this accessory is missing; remove it and pair it again.', zh: '这个配件的配对信息丢失，请移除后重新配对。' },
  back: { en: 'All accessories', zh: '所有配件' },
  refresh: { en: 'Refresh', zh: '刷新' },
  unpair: { en: 'Remove pairing', zh: '取消配对' },
  unpairConfirm: {
    en: 'Remove the pairing with {name}? The accessory can then be paired again.',
    zh: '取消与 {name} 的配对？之后配件可以重新配对。',
  },
  forgetConfirm: {
    en: '{name} cannot be reached, so it keeps the pairing until it is reset. Remove it here anyway?',
    zh: '无法连接 {name}，配件会保留这个配对直到被重置。仍然在这里移除？',
  },
  gone: { en: 'This accessory was removed.', zh: '这个配件已被移除。' },
  alreadyPaired: {
    en: '{name} is paired with another controller. Remove it from that home (or reset it) first.',
    zh: '{name} 已与其他控制器配对，请先从那个家庭中移除（或重置配件）。',
  },
  bad_code: { en: 'A setup code is 8 digits: XXX-XX-XXX.', zh: '设置码是 8 位数字：XXX-XX-XXX。' },
  insecure_code: { en: 'This setup code is too simple to be secure.', zh: '这个设置码过于简单，不安全。' },
  authentication: { en: 'The setup code is wrong.', zh: '设置码不正确。' },
  unavailable: { en: 'The accessory is already paired with another controller.', zh: '配件已与其他控制器配对。' },
  max_tries: { en: 'Too many wrong codes; restart the accessory and try again.', zh: '错误次数过多，请重启配件后再试。' },
  max_peers: { en: 'The accessory cannot take more controllers.', zh: '配件无法再添加控制器。' },
  busy: { en: 'The accessory is pairing with another controller; try again later.', zh: '配件正在与其他控制器配对，请稍后再试。' },
  backoff: { en: 'The accessory asks to wait {delay} s before trying again.', zh: '配件要求等待 {delay} 秒后再试。' },
  no_random: {
    en: 'Pairing needs secure random numbers this app cannot give; update the app.',
    zh: '配对需要安全随机数，当前应用无法提供，请更新应用。',
  },
  unreachable: { en: 'The accessory does not answer: {message}', zh: '配件没有响应：{message}' },
};
const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

function messageOf(error) {
  if (!error) return '';
  if (error.code === 'backoff') return t('backoff', { delay: error.retryDelay || '?' });
  if (texts[error.code]) return t(error.code);
  if (error.code === 'unreachable' || error.code === 'timeout' || error.code === 'closed') {
    return t('unreachable', { message: error.message });
  }
  return error.message;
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
    pairTitle: '',
    code: '',
    insecure: false,
    allowInsecure: false,
    pairError: '',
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
    this.closeAccessory();
  },

  onShow() {
    if (this.controller && this.controller.state === 'disconnected') this.controller.reconnectSoon();
  },

  start() {
    if (this.closed) return null;
    this.link = linkClient.of(oih.context);
    const labels = {};
    ['found', 'saved', 'none', 'searching', 'search', 'codeHint', 'allowInsecure', 'pair', 'cancel', 'identify', 'back', 'refresh', 'unpair'].forEach(
      (key) => {
        labels[key] = t(key);
      },
    );
    this.setData({ style: oih.themeStyle(), locale: oih.locale, labels });
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return null;
    }
    if (this.link.device) return this.openRecordById(this.link.device);
    const launched = hap.discovery.fromEndpoint(oih.endpoint);
    return this.showList().then(() => {
      if (!launched) return null;
      return this.choose(launched);
    });
  },

  // ------------------------------------------------------------ the list

  showList() {
    this.closeAccessory();
    this.setData({ view: 'list' });
    oih.ui.setTitle('HomeKit');
    return hap.storage
      .listPaired(this.link)
      .then((list) => {
        this.paired = list;
        this.setData({
          saved: list.map((entry) => ({
            id: entry.record.id,
            name: entry.record.name,
            subtitle: [entry.record.room, (entry.record.hints || {}).host].filter(Boolean).join(' · '),
          })),
        });
        return this.search();
      })
      .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  search() {
    this.setData({ searching: true });
    return hap
      .browse(this.link, { timeout: 3000 })
      .then((list) => {
        this.candidates = list;
        this.setData({
          searching: false,
          found: list.map((item, index) => ({
            index,
            title: item.name,
            subtitle: [item.model, item.categoryName, item.host].filter(Boolean).join(' · '),
            tag: this.entryOf(item.id) ? t('added') : item.paired ? t('pairedElsewhere') : t('unpaired'),
          })),
        });
      })
      .catch((error) => {
        this.setData({ searching: false });
        oih.ui.toast(messageOf(error), { error: true });
      });
  },

  /** The paired entry ({ record, pairing }) of an accessory id, or null. */
  entryOf(accessoryId) {
    const wanted = String(accessoryId || '').toLowerCase();
    return (this.paired || []).find((entry) => String((entry.record.hints || {}).id || '').toLowerCase() === wanted) || null;
  },

  onSearch() {
    if (!this.data.searching) this.search();
  },

  onPickFound(event) {
    const candidate = this.candidates[event.currentTarget.dataset.index];
    if (candidate) this.choose(candidate);
  },

  onPickSaved(event) {
    const entry = (this.paired || []).find((item) => item.record.id === event.currentTarget.dataset.id);
    if (entry) this.openEntry(entry);
  },

  onBack() {
    this.showList();
  },

  choose(candidate) {
    const entry = this.entryOf(candidate.id);
    if (entry) return this.openEntry(entry);
    if (candidate.paired) {
      oih.ui.toast(t('alreadyPaired', { name: candidate.name }), { error: true });
      return null;
    }
    this.askCode(candidate);
    return null;
  },

  // ------------------------------------------------------------- pairing

  askCode(candidate) {
    this.candidate = candidate;
    this.setData({
      view: 'pair',
      pairTitle: t('pairTitle', { name: candidate.name }),
      code: '',
      insecure: false,
      allowInsecure: false,
      pairError: '',
      busy: false,
    });
    oih.ui.setTitle(candidate.name);
  },

  onCodeInput(event) {
    this.setData({ code: event.detail.value, pairError: '', insecure: false, allowInsecure: false });
  },

  onToggleInsecure() {
    if (!this.data.busy) this.setData({ allowInsecure: !this.data.allowInsecure });
  },

  onPairCancel() {
    this.showList();
  },

  onIdentifyUnpaired() {
    const candidate = this.candidate;
    hap
      .identify({ link: this.link, host: candidate.host, port: candidate.port })
      .then(() => oih.ui.toast(t('identifying')))
      .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  onPairConfirm() {
    const candidate = this.candidate;
    let pin;
    try {
      pin = hap.setupCode(this.data.code, this.data.allowInsecure);
    } catch (error) {
      this.setData({ pairError: messageOf(error), insecure: error.code === 'insecure_code' });
      return;
    }
    this.setData({ busy: true, pairError: '', status: t('m1') });
    hap.storage
      .identity(this.link)
      .then((identity) =>
        hap.pair({
          link: this.link,
          host: candidate.host,
          port: candidate.port,
          pin,
          identity,
          withAuth: hap.discovery.pairWithAuth(candidate.featureFlags),
          onProgress: (step) => this.setData({ status: t(step) }),
        }),
      )
      .then((result) => {
        this.setData({ status: t('saving') });
        return hap.storage.savePairing(this.link, result, candidate, candidate.name).then((record) => ({ record, pairing: result }));
      })
      .then((entry) => {
        this.paired = (this.paired || []).concat([entry]);
        return this.openEntry(entry);
      })
      .catch((error) => {
        this.setData({ busy: false, pairError: messageOf(error) });
      });
  },

  // --------------------------------------------------- a paired accessory

  openRecordById(id) {
    return this.link.devices.get(id).then((record) => {
      if (!record) {
        this.setData({ error: t('gone') });
        return null;
      }
      return hap.storage.loadPairing(this.link, record.id).then((pairing) => this.openEntry({ record, pairing }));
    });
  },

  openEntry(entry) {
    if (this.closed) return null;
    this.closeAccessory();
    const record = entry.record;
    this.record = record;
    this.store = entities.createStore({ optimistic: true });
    this.binding = entities.attach(this, this.store, { locale: oih.locale });
    this.setData({ view: 'device', name: record.name, status: t('connecting', { name: record.name }), groups: [] });
    oih.ui.setTitle(record.name);
    if (!entry.pairing) {
      this.setData({ status: t('noPairing') });
      return null;
    }
    this.bridge = hap.bridge.create(this.store);
    this.controller = hap.controllerFor(this.link, record, entry.pairing);
    this.bridge.add(this.controller, { id: entry.pairing.AccessoryPairingID, name: record.name });
    this.controller.on('state', (event) => this.showState(event));
    this.controller.start();
    return null;
  },

  showState(event) {
    if (event.state === 'connected') this.setData({ status: t('online') });
    else if (event.state === 'connecting') this.setData({ status: t('connecting', { name: this.data.name }) });
    else if (event.state === 'unpaired') this.setData({ status: t('forgotten') });
    else if (event.state === 'disconnected') {
      this.setData({ status: event.error ? `${t('offline')} (${messageOf(event.error)})` : t('offline') });
    }
  },

  onIdentify() {
    if (!this.controller) return;
    this.controller
      .identify()
      .then(() => oih.ui.toast(t('identifying')))
      .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  onRefresh() {
    if (!this.controller) return;
    if (this.controller.state !== 'connected') {
      this.controller.reconnectSoon();
      return;
    }
    this.controller.refresh().catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  onUnpair() {
    const record = this.record;
    const controller = this.controller;
    const connected = controller && controller.state === 'connected';
    const forgotten = controller && controller.state === 'unpaired';
    wx.showModal({
      content: t(connected || forgotten ? 'unpairConfirm' : 'forgetConfirm', { name: record.name }),
      success: (result) => {
        if (!result.confirm) return;
        const told = connected ? controller.unpair() : Promise.resolve();
        told
          .then(() => hap.storage.forget(this.link, record.id))
          .then(() => {
            this.paired = (this.paired || []).filter((entry) => entry.record.id !== record.id);
            return this.showList();
          })
          .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
      },
    });
  },

  closeAccessory() {
    if (this.binding) this.binding.detach();
    this.binding = null;
    if (this.controller) this.controller.close();
    this.controller = null;
    this.bridge = null;
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },
});
