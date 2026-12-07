const oih = require('../../utils/oih.js');
const bytes = require('../../utils/bytes.js');

// The TCP console of the demo device. It is not the port the mini program was
// opened for, so it is listed in permissions.ports of oih.plugin.json and the
// app hands over where to reach it (oih.device.address({ port })).
const CONSOLE_PORT = 8267;
const RECONNECT_MS = 3000;
const MAX_LOG_LINES = 50;

const texts = {
  on: { en: 'On', zh: '已开启' },
  off: { en: 'Off', zh: '已关闭' },
  brightness: { en: 'Brightness {n}%', zh: '亮度 {n}%' },
  live: { en: 'Live updates', zh: '实时更新' },
  connected: { en: 'connected', zh: '已连接' },
  disconnected: { en: 'disconnected', zh: '已断开' },
  uptime: { en: 'Uptime', zh: '运行时间' },
  seconds: { en: '{n} s', zh: '{n} 秒' },
  matched: { en: 'Opened by', zh: '匹配方式' },
  mdnsType: { en: 'mDNS type', zh: 'mDNS 类型' },
  txt: { en: 'TXT record', zh: 'TXT 记录' },
  manual: { en: 'your choice', zh: '手动选择' },
  console: { en: 'TCP console (port {n})', zh: 'TCP 控制台（端口 {n}）' },
  send: { en: 'Send', zh: '发送' },
  rename: { en: 'Rename', zh: '改名' },
  details: { en: 'Device details', zh: '设备详情' },
  unreachable: { en: 'The device does not answer', zh: '设备没有响应' },
};
const t = (key, n) => oih.localize(texts[key]).replace('{n}', n);

Page({
  data: {
    error: '',
    style: '',
    on: false,
    brightness: 0,
    command: 'status',
    log: '',
    name: '',
    t: {},
  },

  onLoad(query) {
    this.lines = [];
    this.socket = null;
    this.tcp = null;
    this.unloaded = false;
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    this.unloaded = true;
    clearTimeout(this.reconnect);
    if (this.socket) this.socket.close({});
    if (this.tcp) this.tcp.close();
  },

  start() {
    this.setData({
      style: oih.themeStyle(),
      name: oih.endpoint.name,
      t: {
        state: '',
        brightness: '',
        uptime: '',
        live: t('disconnected'),
        liveLabel: t('live'),
        uptimeLabel: t('uptime'),
        matchedLabel: t('matched'),
        matched: t(oih.context.match),
        console: t('console', CONSOLE_PORT),
        send: t('send'),
        rename: t('rename'),
        details: t('details'),
      },
    });
    oih.device.json('/api/status').then((status) => this.show(status), (error) => this.failed(error));
    this.listen();
  },

  show(status) {
    this.setData({
      on: status.on,
      brightness: status.brightness,
      't.state': t(status.on ? 'on' : 'off'),
      't.brightness': t('brightness', status.brightness),
      't.uptime': t('seconds', status.uptime),
    });
  },

  failed(error) {
    oih.ui.toast(error.code === 'unreachable' ? t('unreachable') : error.message, { error: true });
  },

  post(path, data) {
    return oih.device
      .json(path, { method: 'POST', data, header: { 'content-type': 'application/json' } })
      .then((status) => this.show(status), (error) => this.failed(error));
  },

  // ---- HTTP: read and change the state

  onToggle() {
    this.post('/api/switch', { on: !this.data.on });
  },

  onBrightnessChanging(event) {
    this.setData({ 't.brightness': t('brightness', event.detail.value) });
  },

  onBrightnessChange(event) {
    this.post('/api/brightness', { value: event.detail.value });
  },

  // ---- WebSocket: the device pushes its state on every change

  listen() {
    if (this.unloaded) return;
    const socket = oih.device.webSocket('/events');
    this.socket = socket;
    socket.onOpen(() => this.setData({ 't.live': t('connected') }));
    socket.onMessage((message) => {
      const text = typeof message.data === 'string' ? message.data : bytes.toText(bytes.of(message.data));
      this.show(JSON.parse(text));
    });
    socket.onClose(() => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.setData({ 't.live': t('disconnected') });
      this.reconnect = setTimeout(() => this.listen(), RECONNECT_MS);
    });
  },

  // ---- TCP: a line-based console on another port (permissions.ports)

  append(line) {
    this.lines.push(line);
    if (this.lines.length > MAX_LOG_LINES) this.lines.shift();
    this.setData({ log: this.lines.join('\n') });
  },

  console() {
    if (this.tcp) return Promise.resolve(this.tcp);
    return new Promise((resolve, reject) => {
      let socket;
      try {
        socket = oih.device.tcp({ port: CONSOLE_PORT });
      } catch (error) {
        reject(error);
        return;
      }
      socket.onConnect(() => {
        this.tcp = socket;
        resolve(socket);
      });
      socket.onMessage((result) => this.append(`< ${bytes.describe(bytes.of(result.message)).trimEnd()}`));
      socket.onError((result) => {
        this.append(`! ${result.errMsg || 'error'}`);
        reject(new Error(result.errMsg || 'error'));
      });
      socket.onClose(() => {
        if (this.tcp === socket) this.tcp = null;
      });
    });
  },

  onCommandInput(event) {
    this.setData({ command: event.detail.value });
  },

  onSend() {
    const line = this.data.command.trim();
    if (!line) return;
    this.console()
      .then((socket) => {
        this.append(`> ${line}`);
        socket.write(`${line}\n`);
      })
      .catch((error) => this.failed(error));
  },

  // ---- The app: rename and the device page

  onNameInput(event) {
    this.setData({ name: event.detail.value });
  },

  onRename() {
    const name = this.data.name.trim();
    if (!name) return;
    // The app stores the name and shows it in its lists.
    oih.device.rename(name).then((stored) => this.setData({ name: stored }), (error) => this.failed(error));
  },

  onDetails() {
    oih.ui.showDeviceInfo().catch((error) => this.failed(error));
  },
});
