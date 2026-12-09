const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const zwavejs = require('../../utils/libs/protocols/zwavejs/index.js');

const SERVER_KEY = 'server';
const { NODE_STATUS, INCLUSION_STRATEGY, EXCLUSION_STRATEGY } = zwavejs.constants;

const texts = {
  failed: { en: 'Z-Wave JS Server cannot be opened', zh: '无法打开 Z-Wave JS Server' },
  retry: { en: 'Try again', zh: '重试' },
  connecting: { en: 'Connecting to {address}…', zh: '正在连接 {address}…' },
  ready: { en: 'Connected', zh: '已连接' },
  waiting: { en: 'No connection ({message}); trying again…', zh: '连接断开（{message}），正在重试…' },
  closed: { en: 'Disconnected: {message}', zh: '已断开：{message}' },
  schema: {
    en: 'This server speaks another version of the API ({message}). Update Z-Wave JS Server (or Z-Wave JS UI).',
    zh: '该服务器的 API 版本不兼容（{message}）。请更新 Z-Wave JS Server（或 Z-Wave JS UI）。',
  },
  versions: { en: 'Driver {driver} · server {server} · home {home}', zh: '驱动 {driver} · 服务 {server} · 网络 {home}' },
  tabEntities: { en: 'Entities', zh: '实体' },
  tabNodes: { en: 'Devices', zh: '设备' },
  tabAdd: { en: 'Add or remove', zh: '添加或移除' },
  empty: { en: 'No entities yet', zh: '还没有实体' },
  noNodes: { en: 'No devices in this network', zh: '网络中没有设备' },
  controller: { en: 'Controller', zh: '控制器' },
  statusUnknown: { en: 'Unknown', zh: '未知' },
  statusAsleep: { en: 'Asleep', zh: '休眠' },
  statusAwake: { en: 'Awake', zh: '唤醒' },
  statusDead: { en: 'Dead', zh: '失联' },
  statusAlive: { en: 'Alive', zh: '在线' },
  interviewing: { en: 'Interviewing {stage}', zh: '正在采访 {stage}' },
  ping: { en: 'Ping', zh: '探测' },
  pingOk: { en: 'Node {id} answered', zh: '节点 {id} 有响应' },
  pingNo: { en: 'Node {id} did not answer', zh: '节点 {id} 没有响应' },
  refresh: { en: 'Re-read values', zh: '重新读取' },
  refreshing: { en: 'Reading the values of node {id}', zh: '正在读取节点 {id} 的数值' },
  removeFailed: { en: 'Remove dead device', zh: '移除失联设备' },
  removeFailedAsk: {
    en: 'Remove node {id} from the network without the device? Do this only for a device that is broken or gone.',
    zh: '不经设备确认就把节点 {id} 移出网络？仅用于已损坏或已不存在的设备。',
  },
  removedFailed: { en: 'Node {id} removed', zh: '节点 {id} 已移除' },
  addTitle: { en: 'Add a device', zh: '添加设备' },
  addHint: {
    en: 'Choose the security, start, then put the device into inclusion mode (usually by pressing its button as its manual says).',
    zh: '选择安全方式并开始，然后让设备进入入网模式（通常按说明书按设备上的按键）。',
  },
  strategyDefault: { en: 'Secure (S2 when the device has it)', zh: '安全（设备支持时用 S2）' },
  strategyS0: { en: 'Legacy security (S0)', zh: '旧式安全（S0）' },
  strategyInsecure: { en: 'No security', zh: '不加密' },
  include: { en: 'Start adding', zh: '开始添加' },
  removeTitle: { en: 'Remove a device', zh: '移除设备' },
  removeHint: {
    en: 'Start, then put the device into exclusion mode. Any device can be removed this way, also one of another network.',
    zh: '开始后让设备进入退网模式。任何设备都可以这样移除，包括其他网络的设备。',
  },
  exclude: { en: 'Start removing', zh: '开始移除' },
  starting: { en: 'Starting…', zh: '正在启动…' },
  including: { en: 'Waiting for the device: put it into inclusion mode now.', zh: '正在等待设备：请现在让设备进入入网模式。' },
  found: { en: 'Device found; setting up security…', zh: '已找到设备，正在协商安全…' },
  grantTitle: { en: 'Security classes', zh: '安全等级' },
  grantHint: {
    en: 'The device asks for these security classes. Keep those you grant.',
    zh: '设备请求以下安全等级，保留你授予的。',
  },
  grant: { en: 'Grant', zh: '授予' },
  dskTitle: { en: 'Device key (DSK)', zh: '设备密钥（DSK）' },
  dskHint: {
    en: 'Compare the key with the one on the device or its box, and enter its first five digits (the PIN, often underlined).',
    zh: '核对设备或包装上的密钥，并输入其前五位数字（PIN，通常带下划线）。',
  },
  pin: { en: 'Five digits', zh: '五位数字' },
  confirm: { en: 'Confirm', zh: '确认' },
  pinInvalid: { en: 'The PIN is five digits', zh: 'PIN 为五位数字' },
  interviewingNode: { en: 'Added node {id} ({name}); reading what it can do… {stage}', zh: '已添加节点 {id}（{name}），正在读取其功能… {stage}' },
  done: { en: 'Node {id} ({name}) is ready.', zh: '节点 {id}（{name}）已就绪。' },
  lowSecurity: {
    en: 'The device was added with less security than requested.',
    zh: '设备加入时的安全等级低于请求的等级。',
  },
  excluding: { en: 'Waiting for the device: put it into exclusion mode now.', zh: '正在等待设备：请现在让设备进入退网模式。' },
  removed: { en: 'Node {id} ({name}) was removed.', zh: '节点 {id}（{name}）已移除。' },
  removedOther: { en: 'A device of another network was reset.', zh: '已重置一台其他网络的设备。' },
  flowFailed: { en: 'It did not work: {message}', zh: '未成功：{message}' },
  stopped: { en: 'Stopped.', zh: '已停止。' },
  cancel: { en: 'Cancel', zh: '取消' },
  close: { en: 'Close', zh: '关闭' },
  serverTitle: { en: 'Server address', zh: '服务器地址' },
  serverHint: {
    en: 'Where Z-Wave JS Server listens (Z-Wave JS UI: its WS server port, 3000 by default).',
    zh: 'Z-Wave JS Server 的监听地址（Z-Wave JS UI：其 WS 服务端口，默认 3000）。',
  },
  host: { en: 'Host', zh: '主机' },
  port: { en: 'Port', zh: '端口' },
  saveServer: { en: 'Save and connect', zh: '保存并连接' },
  editServer: { en: 'Change the address', zh: '修改地址' },
  add: { en: 'Add to my devices', zh: '添加到我的设备' },
  added: { en: 'Added to your devices', zh: '已添加到你的设备' },
  remove: { en: 'Remove from my devices', zh: '从我的设备移除' },
  removedRecord: { en: 'Removed from your devices', zh: '已从你的设备移除' },
  update: {
    en: 'This version of the app has no link; update it to reach a server behind a gateway.',
    zh: '当前应用没有 link，请更新应用以访问网关后的服务器。',
  },
};

const t = (key, values = {}) =>
  oih.localize(texts[key]).replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined ? match : values[name]));

const STATUS_TEXT = {
  [NODE_STATUS.UNKNOWN]: 'statusUnknown',
  [NODE_STATUS.ASLEEP]: 'statusAsleep',
  [NODE_STATUS.AWAKE]: 'statusAwake',
  [NODE_STATUS.DEAD]: 'statusDead',
  [NODE_STATUS.ALIVE]: 'statusAlive',
};

function confirm(title, content) {
  return new Promise((resolve) => {
    if (typeof wx === 'undefined' || !wx.showModal) {
      resolve(false);
      return;
    }
    wx.showModal({ title, content, success: (result) => resolve(Boolean(result.confirm)), fail: () => resolve(false) });
  });
}

function hex(value) {
  if (typeof value !== 'number') return '?';
  return `0x${`00000000${value.toString(16)}`.slice(-8)}`;
}

Page({
  data: {
    error: '',
    style: '',
    locale: 'en',
    texts: {},
    groups: [],
    title: 'Z-Wave JS',
    subtitle: '',
    status: '',
    connected: false,
    tab: 'entities',
    nodes: [],
    strategies: [],
    strategy: INCLUSION_STRATEGY.DEFAULT,
    flow: { phase: 'idle' },
    flowText: '',
    flowWarning: '',
    classes: [],
    dsk: '',
    pin: '',
    editServer: false,
    serverHost: '',
    serverPort: '',
    canRecord: false,
    recordId: '',
  },

  onLoad(query) {
    const localized = {};
    Object.keys(texts).forEach((key) => {
      localized[key] = oih.localize(texts[key]);
    });
    this.setData({
      texts: localized,
      strategies: [
        { id: INCLUSION_STRATEGY.DEFAULT, name: localized.strategyDefault },
        { id: INCLUSION_STRATEGY.SECURITY_S0, name: localized.strategyS0 },
        { id: INCLUSION_STRATEGY.INSECURE, name: localized.strategyInsecure },
      ],
    });
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    this.stop();
    if (this.view) this.view.detach();
  },

  start() {
    this.link = linkClient.of(oih.context);
    this.store = entities.createStore({ optimistic: true });
    this.view = entities.attach(this, this.store, { locale: oih.locale });
    this.setData({
      style: oih.themeStyle(),
      locale: oih.locale,
      title: oih.endpoint.name || 'Z-Wave JS',
      canRecord: this.link.available,
    });
    if (!this.link.available) this.setData({ subtitle: t('update') });
    return this.findRecord()
      .then(() => this.addressToUse())
      .then((address) => this.openOrAsk(address));
  },

  /** Opens `address`, or asks for the server's address when there is none (a setup launch). */
  openOrAsk(address) {
    if (address) return this.open(address);
    this.setData({ editServer: true, serverPort: String(zwavejs.DEFAULT_PORT), status: '' });
    return null;
  },

  stop() {
    if (this.flow) this.flow.dispose();
    if (this.bridge) this.bridge.close();
    if (this.connection) this.connection.close();
    clearTimeout(this.nodesTimer);
    this.flow = null;
    this.bridge = null;
    this.connection = null;
  },

  /** A saved address first, then the endpoint the app opened, then the record's hints. */
  addressToUse() {
    return oih.storage.device
      .get(SERVER_KEY)
      .catch(() => null)
      .then((saved) => {
        if (saved && saved.host) return { host: saved.host, port: Number(saved.port) || zwavejs.DEFAULT_PORT };
        const endpoint = oih.endpoint;
        const hints = this.record && this.record.hints;
        if (endpoint.host && endpoint.port) return { host: endpoint.host, port: endpoint.port };
        if (hints && hints.host) return { host: hints.host, port: Number(hints.port) || zwavejs.DEFAULT_PORT };
        if (oih.context.match === 'setup') return null;
        return { host: endpoint.host || '127.0.0.1', port: endpoint.port || zwavejs.DEFAULT_PORT };
      });
  },

  open(address) {
    this.stop();
    this.address = address;
    this.searched = false;
    this.setData({ error: '', status: t('connecting', { address: `${address.host}:${address.port}` }), connected: false });
    const connection = zwavejs.connect({
      link: this.link.available ? this.link : null,
      host: address.host,
      port: address.port,
      userAgent: { 'oih-io.zwave-js.server': '0.1.0' },
    });
    this.connection = connection;
    this.bridge = zwavejs.bind(connection, this.store);
    this.flow = zwavejs.inclusion(connection);
    this.flow.onChange((state) => this.showFlow(state));
    connection.on('state', (event) => this.showState(event));
    connection.on('ready', () => {
      this.showServer();
      this.showNodes();
      this.matchRecord();
    });
    connection.on('change', () => this.scheduleNodes());
  },

  showState(event) {
    const message = event.error ? event.error.message : '';
    if (event.state === 'ready') {
      this.setData({ status: t('ready'), connected: true });
      return;
    }
    this.setData({ connected: false });
    if (event.state === 'connecting') return;
    if (event.error && event.error.code === 'schema') {
      this.setData({ status: t('schema', { message }) });
      return;
    }
    this.setData({ status: t(event.state === 'waiting' ? 'waiting' : 'closed', { message }) });
    if (event.state === 'waiting') this.searchAgain();
  },

  /** When the server does not answer and a record knows it, finds it again with mDNS by its home id. */
  searchAgain() {
    const hints = this.record && this.record.hints;
    if (this.searched || !hints || !this.link.available || !this.link.has('mdns')) return;
    this.searched = true;
    this.link
      .mdns(zwavejs.SERVICE_TYPE, { timeout: 3000 })
      .then((services) => {
        const found = services.find((service) => {
          const text = service.text || {};
          if (hints.homeId && String(text.homeId) === String(hints.homeId)) return true;
          return !!hints.instance && service.name === hints.instance;
        });
        if (!found) return;
        const host = found.addripv4 && found.addripv4.length ? found.addripv4[0] : found.hostname;
        if (host === this.address.host && found.port === this.address.port) return;
        this.open({ host, port: found.port || zwavejs.DEFAULT_PORT });
        this.searched = true;
      })
      .catch(() => null);
  },

  showServer() {
    const connection = this.connection;
    const version = connection.version || {};
    const network = connection.network;
    this.setData({
      subtitle: t('versions', {
        driver: version.driverVersion || '?',
        server: version.serverVersion || '?',
        home: hex(network ? network.homeId() : version.homeId),
      }),
    });
  },

  scheduleNodes() {
    if (this.nodesTimer) return;
    this.nodesTimer = setTimeout(() => {
      this.nodesTimer = null;
      this.showNodes();
    }, 300);
  },

  showNodes() {
    const network = this.connection && this.connection.network;
    if (!network) return;
    const nodes = network.list().map((node) => {
      const config = node.data.deviceConfig || {};
      const status = node.status();
      const interviewing = node.data.ready === false;
      return {
        id: node.id,
        name: node.title(),
        product: [config.manufacturer, config.label].filter(Boolean).join(' · '),
        location: node.data.location || '',
        controller: node.isController(),
        status: interviewing
          ? t('interviewing', { stage: node.data.interviewStage || '' })
          : t(STATUS_TEXT[status] || 'statusUnknown'),
        dead: status === NODE_STATUS.DEAD,
        tone: status === NODE_STATUS.DEAD ? 'bad' : interviewing ? 'busy' : 'good',
      };
    });
    this.setData({ nodes });
  },

  showFlow(state) {
    const node = state.node || {};
    const names = { id: node.id || '?', name: node.name || '', stage: state.stage || '' };
    let flowText = '';
    let flowWarning = '';
    const patch = { flow: state };
    switch (state.phase) {
      case 'starting':
        flowText = t('starting');
        break;
      case 'including':
        flowText = t('including');
        break;
      case 'found':
        flowText = t('found');
        break;
      case 'grant':
        patch.classes = zwavejs.securityClassNames(state.requested.securityClasses).map((item) => ({
          id: item.id,
          name: item.name,
          checked: true,
        }));
        break;
      case 'dsk':
        patch.dsk = `•••••${state.dsk && state.dsk.charAt(0) === '-' ? '' : '-'}${state.dsk || ''}`;
        patch.pin = '';
        break;
      case 'interviewing':
        flowText = t('interviewingNode', names);
        break;
      case 'done':
        flowText = t('done', names);
        break;
      case 'excluding':
        flowText = t('excluding');
        break;
      case 'removed':
        flowText = node.id ? t('removed', names) : t('removedOther');
        break;
      case 'failed':
        flowText = t('flowFailed', { message: state.error || '' });
        break;
      case 'stopped':
        flowText = t('stopped');
        break;
      default:
        break;
    }
    if (state.lowSecurity) flowWarning = t('lowSecurity');
    patch.flowText = flowText;
    patch.flowWarning = flowWarning;
    this.setData(patch);
  },

  onTab(event) {
    this.setData({ tab: event.currentTarget.dataset.tab });
  },

  onStrategy(event) {
    this.setData({ strategy: Number(event.currentTarget.dataset.id) });
  },

  onInclude() {
    if (!this.flow) return;
    this.flow.include({ strategy: this.data.strategy }).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onExclude() {
    if (!this.flow) return;
    this.flow
      .exclude({ strategy: EXCLUSION_STRATEGY.EXCLUDE_ONLY })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onToggleClass(event) {
    const id = Number(event.currentTarget.dataset.id);
    this.setData({
      classes: this.data.classes.map((item) => (item.id === id ? Object.assign({}, item, { checked: !item.checked }) : item)),
    });
  },

  onGrant() {
    const granted = this.data.classes.filter((item) => item.checked).map((item) => item.id);
    this.flow.grant(granted).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onPin(event) {
    this.setData({ pin: event.detail.value });
  },

  onEnterPin() {
    if (!/^\d{5}$/.test(this.data.pin)) {
      oih.ui.toast(t('pinInvalid'), { error: true });
      return;
    }
    this.flow.enterPin(this.data.pin).catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onCancelFlow() {
    if (!this.flow) return;
    this.flow.cancel().catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onCloseFlow() {
    if (this.flow) this.flow.reset();
  },

  onPing(event) {
    const id = Number(event.currentTarget.dataset.id);
    this.connection
      .ping(id)
      .then((answered) => oih.ui.toast(t(answered ? 'pingOk' : 'pingNo', { id }), { error: !answered }))
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRefresh(event) {
    const id = Number(event.currentTarget.dataset.id);
    this.connection
      .refreshValues(id)
      .then(() => oih.ui.toast(t('refreshing', { id })))
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRemoveFailed(event) {
    const id = Number(event.currentTarget.dataset.id);
    confirm(t('removeFailed'), t('removeFailedAsk', { id }))
      .then((yes) => {
        if (!yes) return null;
        return this.connection.removeFailedNode(id).then(() => oih.ui.toast(t('removedFailed', { id })));
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onEditServer() {
    this.setData({
      editServer: !this.data.editServer,
      serverHost: this.address ? this.address.host : '',
      serverPort: String(this.address ? this.address.port : zwavejs.DEFAULT_PORT),
    });
  },

  onServerHost(event) {
    this.setData({ serverHost: event.detail.value.trim() });
  },

  onServerPort(event) {
    this.setData({ serverPort: event.detail.value.trim() });
  },

  onSaveServer() {
    const host = this.data.serverHost;
    const port = Number(this.data.serverPort) || zwavejs.DEFAULT_PORT;
    if (!host) return;
    oih.storage.device
      .set(SERVER_KEY, { host, port })
      .catch(() => null)
      .then(() => {
        this.setData({ editServer: false });
        this.open({ host, port });
      });
  },

  onRetry() {
    this.addressToUse()
      .then((address) => this.openOrAsk(address))
      .catch((error) => this.setData({ error: error.message }));
  },

  /** The device record this launch was opened from, if any. */
  findRecord() {
    if (!this.link.available || !this.link.device) return Promise.resolve(null);
    return this.link.devices.get(this.link.device).then(
      (record) => this.useRecord(record),
      () => null,
    );
  },

  useRecord(record) {
    this.record = record || null;
    this.setData({ recordId: record ? record.id : '' });
    return this.record;
  },

  /** Without a record of its own, the launch may still be for a server the user added: find it by home id. */
  matchRecord() {
    if (this.record || !this.link.available) return null;
    const homeId = this.connection && this.connection.network ? this.connection.network.homeId() : null;
    if (homeId === null || homeId === undefined) return null;
    return this.link.devices
      .list()
      .then((records) => {
        const record = records.find((item) => item.hints && String(item.hints.homeId) === String(homeId));
        if (record) this.useRecord(record);
      })
      .catch(() => null);
  },

  hints() {
    const endpoint = oih.endpoint;
    const txt = endpoint.txt || {};
    const network = this.connection && this.connection.network;
    return {
      mdnsType: zwavejs.SERVICE_TYPE,
      instance: txt['ha.name'] || txt.instance || '',
      host: txt['ha.host'] || endpoint.remoteHost || this.address.host,
      port: Number(txt['ha.port']) || endpoint.remotePort || this.address.port,
      homeId: network ? network.homeId() : null,
    };
  },

  onAddRecord() {
    if (this.record) return;
    const name = (this.data.title || 'Z-Wave JS').slice(0, 64);
    this.link.devices
      .add({ name, hints: this.hints() })
      .then((record) => {
        this.useRecord(record);
        oih.ui.toast(t('added'));
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onRemoveRecord() {
    if (!this.record) return;
    this.link.devices
      .remove(this.record.id)
      .then(() => {
        this.useRecord(null);
        oih.ui.toast(t('removedRecord'));
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },

  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
