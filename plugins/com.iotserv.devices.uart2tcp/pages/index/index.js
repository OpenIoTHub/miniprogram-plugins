const oih = require('../../utils/oih.js');
const frame = require('../../utils/frame.js');

const TEXTS = {
  title: { en: 'UART to TCP', zh: '串口转 TCP' },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
  closed: { en: 'Connection closed', zh: '连接已断开' },
  retry: { en: 'Retry', zh: '重试' },
  send: { en: 'Send', zh: '发送' },
  hint: { en: 'Text to send', zh: '要发送的文本' },
  details: { en: 'Device details', zh: '设备详情' },
};

Page({
  data: {
    error: '',
    style: '',
    connecting: true,
    connected: false,
    lines: [],
    input: '',
    t: {},
  },

  onLoad(query) {
    this.socket = null;
    this.gone = false;
    oih.ready(query).then(
      () => {
        const t = {};
        for (const key of Object.keys(TEXTS)) t[key] = oih.localize(TEXTS[key]);
        this.setData({ style: oih.themeStyle(), t, error: '' });
        oih.ui.setTitle(t.title).catch(() => {});
        this.connect();
      },
      (error) => this.setData({ error: error.message, connecting: false }),
    );
  },

  onUnload() {
    this.gone = true;
    this.close();
  },

  close() {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch (error) {
        // Already closed.
      }
    }
  },

  append(text, mine) {
    const lines = this.data.lines.concat({ text, mine });
    this.setData({ lines: lines.slice(-200) });
  },

  connect() {
    this.close();
    this.setData({ connecting: true, connected: false, error: '' });
    let socket;
    try {
      socket = oih.device.tcp();
    } catch (error) {
      this.setData({ connecting: false, error: error.message });
      return;
    }
    this.socket = socket;
    socket.onConnect(() => {
      if (this.socket !== socket || this.gone) return;
      this.setData({ connecting: false, connected: true });
    });
    socket.onMessage((result) => {
      if (this.socket !== socket) return;
      const message = result && (result.message != null ? result.message : result.data);
      this.append(frame.textOf(message), false);
    });
    socket.onError((result) => {
      if (this.socket !== socket) return;
      this.setData({
        connecting: false,
        connected: false,
        error: (result && result.errMsg) || 'error',
      });
    });
    socket.onClose(() => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.gone) return;
      this.setData({
        connecting: false,
        connected: false,
        error: this.data.error || this.data.t.closed,
      });
    });
  },

  onRetry() {
    this.connect();
  },

  onInput(event) {
    this.setData({ input: event.detail.value });
  },

  onSend() {
    const text = this.data.input;
    const socket = this.socket;
    if (!text || !socket || !this.data.connected) return;
    const bytes = frame.payload(text);
    const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    socket.write(body);
    this.setData({ input: '' });
    this.append(text, true);
  },

  onDetails() {
    oih.ui.showDeviceInfo().catch((error) => oih.ui.toast(error.message, { error: true }));
  },
});
