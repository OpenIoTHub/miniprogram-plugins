const oih = require('../../utils/oih.js');
const bytes = require('../../utils/bytes.js');

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD'];
const MAX_BODY_SHOWN = 8192;
const MAX_LOG_LINES = 100;

const texts = {
  http: { en: 'HTTP', zh: 'HTTP' },
  tcp: { en: 'TCP', zh: 'TCP' },
  udp: { en: 'UDP', zh: 'UDP' },
  context: { en: 'Context', zh: '初始化参数' },
  send: { en: 'Send', zh: '发送' },
  tls: { en: 'HTTPS', zh: 'HTTPS' },
  bodyHint: { en: 'Request body (POST, PUT)', zh: '请求体（POST、PUT）' },
  hex: { en: 'Hex', zh: '十六进制' },
  newline: { en: 'Append a line break', zh: '末尾加换行' },
  connect: { en: 'Connect', zh: '连接' },
  disconnect: { en: 'Disconnect', zh: '断开' },
  connected: { en: 'connected', zh: '已连接' },
  connecting: { en: 'connecting…', zh: '连接中…' },
  closed: { en: 'not connected', zh: '未连接' },
  badHex: { en: 'That is not hex, for example: 48 65 6c 6c 6f', zh: '不是十六进制，例如：48 65 6c 6c 6f' },
  copy: { en: 'Copy', zh: '复制' },
  address: { en: 'Address', zh: '地址' },
  through: { en: 'Reached through', zh: '经由' },
  protocol: { en: 'Protocol', zh: '协议' },
  model: { en: 'Model', zh: '型号' },
  mdnsType: { en: 'mDNS type', zh: 'mDNS 类型' },
  origin: { en: 'Origin', zh: '来源' },
  matched: { en: 'Opened by', zh: '匹配方式' },
  bytes: { en: '{n} bytes', zh: '{n} 字节' },
};
const t = (key, n) => oih.localize(texts[key]).replace('{n}', n);

/** What the endpoint is, as label and value rows. */
function factsOf(endpoint, match) {
  const host = endpoint.remoteHost !== null ? endpoint.remoteHost : endpoint.host;
  const port = endpoint.remotePort !== null ? endpoint.remotePort : endpoint.port;
  const facts = [
    { label: t('address'), value: `${host}:${port}` },
    endpoint.origin === 'tunnel' ? { label: t('through'), value: `${endpoint.host}:${endpoint.port}` } : null,
    { label: t('protocol'), value: endpoint.protocol },
    { label: t('origin'), value: endpoint.origin },
    { label: t('matched'), value: match },
    endpoint.model ? { label: t('model'), value: endpoint.model } : null,
    endpoint.mdnsType ? { label: t('mdnsType'), value: endpoint.mdnsType } : null,
  ];
  return facts.filter(Boolean);
}

Page({
  data: {
    error: '',
    style: '',
    name: '',
    facts: [],
    tabs: [],
    tab: '',
    t: {},
    methods: METHODS,
    methodIndex: 0,
    path: '/',
    https: false,
    body: '',
    answer: '',
    tcpState: 'closed',
    tcpInput: '',
    tcpHex: false,
    tcpNewline: true,
    tcpLog: '',
    udpInput: '',
    udpHex: false,
    udpLog: '',
    contextText: '',
  },

  onLoad(query) {
    this.logs = { tcpLog: [], udpLog: [] };
    this.tcp = null;
    this.udp = null;
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: error.message }));
  },

  onUnload() {
    if (this.tcp) this.tcp.close();
    if (this.udp) this.udp.close();
  },

  start() {
    const endpoint = oih.endpoint;
    // A UDP port only has the UDP tab, a TCP port has HTTP and TCP.
    const available = endpoint.protocol === 'udp' ? ['udp', 'context'] : ['http', 'tcp', 'context'];
    const labels = {};
    for (const key of Object.keys(texts)) labels[key] = t(key);
    this.setData({
      style: oih.themeStyle(),
      name: endpoint.name,
      facts: factsOf(endpoint, oih.context.match),
      tabs: available.map((id) => ({ id, label: t(id) })),
      tab: available[0],
      t: labels,
      contextText: JSON.stringify(oih.context, null, 2),
    });
    // Come back to the tab that was used last, if this endpoint has it.
    oih.storage.get('tab').then((tab) => {
      if (available.indexOf(tab) >= 0) this.setData({ tab });
    });
  },

  failed(error) {
    oih.ui.toast(String((error && error.message) || error), { error: true });
  },

  append(key, line) {
    const lines = this.logs[key];
    lines.push(line);
    if (lines.length > MAX_LOG_LINES) lines.shift();
    this.setData({ [key]: lines.join('\n') });
  },

  /** The bytes for what was typed, or null (after telling the user) when it is not hex. */
  payload(text, hex, newline) {
    if (!hex) return bytes.fromText(newline ? `${text}\n` : text);
    const parsed = bytes.fromHex(text);
    if (!parsed) this.failed(new Error(t('badHex')));
    return parsed;
  },

  onTab(event) {
    const tab = event.currentTarget.dataset.tab;
    this.setData({ tab });
    oih.storage.set('tab', tab);
  },

  // ---- HTTP

  onMethod(event) {
    this.setData({ methodIndex: Number(event.detail.value) });
  },
  onPath(event) {
    this.setData({ path: event.detail.value });
  },
  onHttps(event) {
    this.setData({ https: event.detail.value });
  },
  onBody(event) {
    this.setData({ body: event.detail.value });
  },

  onHttpSend() {
    const method = METHODS[this.data.methodIndex];
    const withBody = method !== 'GET' && method !== 'HEAD' && this.data.body !== '';
    const started = Date.now();
    this.setData({ answer: '…' });
    oih.device
      .request(
        this.data.path,
        { method, data: withBody ? this.data.body : undefined, responseType: 'arraybuffer' },
        { https: this.data.https },
      )
      .then((result) => {
        const body = bytes.of(result.data);
        const headers = Object.keys(result.header || {})
          .map((name) => `${name}: ${result.header[name]}`)
          .join('\n');
        this.setData({
          answer:
            `HTTP ${result.statusCode}  ·  ${t('bytes', body.length)}  ·  ${Date.now() - started} ms\n` +
            `${headers}\n\n${bytes.describe(body.subarray(0, MAX_BODY_SHOWN))}`,
        });
      })
      .catch((error) => {
        this.setData({ answer: '' });
        this.failed(error);
      });
  },

  // ---- TCP

  connectTcp() {
    return new Promise((resolve, reject) => {
      let socket;
      try {
        socket = oih.device.tcp();
      } catch (error) {
        reject(error);
        return;
      }
      this.tcp = socket;
      this.setData({ tcpState: 'connecting' });
      socket.onConnect(() => {
        this.setData({ tcpState: 'connected' });
        resolve(socket);
      });
      socket.onMessage((result) => this.append('tcpLog', `< ${bytes.describe(bytes.of(result.message))}`));
      socket.onError((result) => {
        this.append('tcpLog', `! ${result.errMsg || 'error'}`);
        reject(new Error(result.errMsg || 'error'));
      });
      socket.onClose(() => {
        if (this.tcp === socket) this.tcp = null;
        this.setData({ tcpState: 'closed' });
      });
    });
  },

  onTcpConnect() {
    if (this.tcp) {
      this.tcp.close();
      this.tcp = null;
      this.setData({ tcpState: 'closed' });
    } else {
      this.connectTcp().catch((error) => this.failed(error));
    }
  },
  onTcpInput(event) {
    this.setData({ tcpInput: event.detail.value });
  },
  onTcpHex(event) {
    this.setData({ tcpHex: event.detail.value });
  },
  onTcpNewline(event) {
    this.setData({ tcpNewline: event.detail.value });
  },

  onTcpSend() {
    const data = this.payload(this.data.tcpInput, this.data.tcpHex, this.data.tcpNewline);
    if (!data) return;
    const ready = this.tcp && this.data.tcpState === 'connected' ? Promise.resolve(this.tcp) : this.connectTcp();
    ready
      .then((socket) => {
        socket.write(bytes.toArrayBuffer(data));
        this.append('tcpLog', `> ${bytes.describe(data)}`);
      })
      .catch((error) => this.failed(error));
  },

  // ---- UDP: one socket for the life of the page, one message is one datagram

  openUdp() {
    if (this.udp) return this.udp;
    const udp = oih.device.udp();
    udp.socket.onMessage((result) => this.append('udpLog', `< ${bytes.describe(bytes.of(result.message))}`));
    udp.socket.onError((result) => this.append('udpLog', `! ${result.errMsg || 'error'}`));
    this.udp = udp;
    return udp;
  },

  onUdpInput(event) {
    this.setData({ udpInput: event.detail.value });
  },
  onUdpHex(event) {
    this.setData({ udpHex: event.detail.value });
  },

  onUdpSend() {
    const data = this.payload(this.data.udpInput, this.data.udpHex, false);
    if (!data) return;
    try {
      this.openUdp().send(bytes.toArrayBuffer(data));
      this.append('udpLog', `> ${bytes.describe(data)}`);
    } catch (error) {
      this.failed(error);
    }
  },

  // ---- Context

  onCopy() {
    oih.ui.copy(this.data.contextText).catch((error) => this.failed(error));
  },
});
