const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const net = require('../../utils/libs/net/index.js');
const records = require('../../utils/libs/records/records.js');
const discover = require('../../utils/discover.js');
const printerClient = require('../../utils/printer_client.js');

const CONNECTION_KEY = 'connection';
const CRED_KEY = 'credentials';

const PROTO_VALUES = ['auto', 'ipp', 'ipps', 'raw9100', 'lpd', 'wsd', 'upnp', 'snmp'];
const PROTO_LABELS = {
  auto: 'Auto',
  ipp: 'IPP',
  ipps: 'IPPS',
  raw9100: 'Raw 9100',
  lpd: 'LPD/LPR',
  wsd: 'WSD-Print',
  upnp: 'UPnP',
  snmp: 'SNMP',
};

const FORMAT_VALUES = ['auto', 'pdf', 'text', 'postscript', 'escpos', 'zpl', 'raw'];
const MEDIA_VALUES = [
  'iso_a4_210x297mm',
  'na_letter_8.5x11in',
  'na_legal_8.5x14in',
  'iso_a5_148x210mm',
  'na_index_4x6_4x6in',
];
const SIDES_VALUES = ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge'];
const COLOR_VALUES = ['auto', 'color', 'monochrome'];
const QUALITY_VALUES = ['normal', 'draft', 'high'];

const TEXTS = {
  tabOverview: { en: 'Overview', zh: '概览' },
  tabPrint: { en: 'Print', zh: '打印' },
  tabJobs: { en: 'Jobs', zh: '队列' },
  tabDiscover: { en: 'Discover', zh: '发现' },
  loading: { en: 'Loading…', zh: '加载中…' },
  refresh: { en: 'Refresh', zh: '刷新' },
  identify: { en: 'Identify', zh: '识别定位' },
  pause: { en: 'Pause', zh: '暂停' },
  resume: { en: 'Resume', zh: '恢复' },
  saveDevice: { en: 'Save', zh: '保存设备' },
  saved: { en: 'Saved', zh: '已保存' },
  webAdmin: { en: 'Web UI', zh: '管理页' },
  cupsQueues: { en: 'CUPS printer queues', zh: 'CUPS 打印机队列' },
  pages: { en: 'pages', zh: '页' },
  color: { en: 'Color', zh: '彩色' },
  duplex: { en: 'Duplex', zh: '双面' },
  stateIdle: { en: 'Idle', zh: '空闲就绪' },
  stateProcessing: { en: 'Printing', zh: '打印中' },
  stateStopped: { en: 'Stopped', zh: '已停止/暂停' },
  stateWarmup: { en: 'Warming up', zh: '预热中' },
  stateUnknown: { en: 'Unknown', zh: '未知' },
  noPrinterYet: { en: 'No printer connected yet. Scan the network or enter an IP address.', zh: '尚未连接打印机，请扫描网络发现或手动输入地址。' },
  goDiscover: { en: 'Discover Printers', zh: '发现打印机' },
  supplies: { en: 'Ink & Toner Supplies', zh: '墨盒与碳粉余量' },
  paperTrays: { en: 'Paper Trays', zh: '纸盒状态' },
  printerDetails: { en: 'Printer Details', zh: '设备详情' },
  activeProtocol: { en: 'Active protocol', zh: '当前协议' },
  location: { en: 'Location', zh: '位置' },
  serialNumber: { en: 'Serial number', zh: '序列号' },
  supportedFormats: { en: 'Formats', zh: '支持格式' },
  acceptingJobs: { en: 'Accepting jobs', zh: '接收任务' },
  yes: { en: 'Yes', zh: '是' },
  no: { en: 'No', zh: '否' },
  ready: { en: 'Ready', zh: '就绪' },
  unknown: { en: 'Unknown', zh: '未知' },
  quickActions: { en: 'Quick Print', zh: '快捷打印' },
  printTestPage: { en: 'Print Test Page', zh: '打印测试页' },
  printImage: { en: 'Choose Photo & Print', zh: '选择图片打印' },
  printTextDoc: { en: 'Print Text / Document', zh: '打印文本 / 文档' },
  jobTitle: { en: 'Job title', zh: '任务名称' },
  printContent: { en: 'Content', zh: '打印内容' },
  printContentPlaceholder: { en: 'Enter text, ESC/POS receipt, or ZPL commands to print…', zh: '输入要打印的文本、ESC/POS 小票或 ZPL 标签指令…' },
  format: { en: 'Format', zh: '文档格式' },
  paperSize: { en: 'Paper size', zh: '纸张尺寸' },
  copies: { en: 'Copies', zh: '份数' },
  duplexMode: { en: 'Sides', zh: '单双面' },
  colorMode: { en: 'Color', zh: '色彩模式' },
  quality: { en: 'Quality', zh: '打印质量' },
  printNow: { en: 'Send to Printer', zh: '立即打印' },
  sending: { en: 'Sending…', zh: '发送中…' },
  pjlDisplayTitle: { en: 'Printer Panel Display (PJL)', zh: '打印机面板显示（PJL）' },
  pjlPlaceholder: { en: 'Ready message (max 32 chars)', zh: '面板提示文字（最多 32 字符）' },
  setDisplay: { en: 'Update Display Message', zh: '更新面板文字' },
  printQueue: { en: 'Print Queue', zh: '打印队列' },
  purgeAll: { en: 'Purge All', zh: '清空队列' },
  jobsActive: { en: 'Active', zh: '进行中' },
  jobsCompleted: { en: 'Completed', zh: '已完成' },
  jobsAll: { en: 'All', zh: '全部' },
  noJobs: { en: 'No print jobs in this view.', zh: '当前队列为空。' },
  cancel: { en: 'Cancel', zh: '取消' },
  hold: { en: 'Hold', zh: '挂起' },
  release: { en: 'Release', zh: '释放' },
  restart: { en: 'Restart', zh: '重打' },
  discoverTitle: { en: 'Auto-Discover Network Printers', zh: '自动发现网络打印机' },
  discoverHint: {
    en: 'Scans the local or gateway network via mDNS (IPP/IPPS/JetDirect/LPD), UPnP SSDP, WS-Discovery (WSD-Print), and SNMP Printer-MIB.',
    zh: '同时通过 mDNS（IPP/IPPS/JetDirect/LPD）、UPnP SSDP、WS-Discovery（WSD-Print）与 SNMP Printer-MIB 扫描局域网或远程网关网络。',
  },
  scanNetwork: { en: 'Scan Network for Printers', zh: '扫描网络中的打印机' },
  scanning: { en: 'Scanning…', zh: '正在扫描…' },
  noDiscovered: { en: 'No network printers responded. Try manual connection below.', zh: '未扫描到打印机，可尝试下方手动连接。' },
  connect: { en: 'Connect', zh: '连接' },
  manualConnect: { en: 'Manual Connection', zh: '手动连接' },
  host: { en: 'Host / IP', zh: '主机 / IP' },
  port: { en: 'Port', zh: '端口' },
  protocol: { en: 'Protocol', zh: '协议' },
  pathOrQueue: { en: 'IPP path / LPD queue', zh: 'IPP 路径 / LPD 队列' },
  usernameOptional: { en: 'Username (optional)', zh: '用户名（可选）' },
  passwordOptional: { en: 'Password (optional)', zh: '密码（可选）' },
  snmpCommunity: { en: 'SNMP community', zh: 'SNMP 团体名' },
  probeAndConnect: { en: 'Probe & Connect', zh: '探测并连接' },
  connecting: { en: 'Connecting…', zh: '连接中…' },
  toastSent: { en: 'Print job submitted', zh: '打印任务已提交' },
  toastSaved: { en: 'Saved to My Devices', zh: '已保存到我的设备' },
  toastUpdated: { en: 'Done', zh: '操作成功' },
  errEmptyText: { en: 'Enter text to print first.', zh: '请先输入要打印的内容。' },
  errNoHost: { en: 'Enter a printer host or IP address.', zh: '请输入打印机主机名或 IP 地址。' },
  errNoImageApi: { en: 'Image picker is unavailable in this container.', zh: '当前容器不支持图片选择。' },
};

function localizeMap(locale) {
  const out = {};
  Object.keys(TEXTS).forEach((k) => {
    out[k] = oih.localize(TEXTS[k], locale);
  });
  return out;
}

function stateLabelOf(state, t) {
  if (state === 'idle') return t.stateIdle;
  if (state === 'processing') return t.stateProcessing;
  if (state === 'stopped') return t.stateStopped;
  if (state === 'warmup') return t.stateWarmup;
  return t.stateUnknown;
}

function base64ToUint8Array(b64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const out = new Uint8Array((len * 3) / 4 - pad);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = chars.indexOf(clean.charAt(i));
    const b = chars.indexOf(clean.charAt(i + 1));
    const c = chars.indexOf(clean.charAt(i + 2));
    const d = chars.indexOf(clean.charAt(i + 3));
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    out[p++] = (n >>> 16) & 0xff;
    if (p < out.length) out[p++] = (n >>> 8) & 0xff;
    if (p < out.length) out[p++] = n & 0xff;
  }
  return out;
}

Page({
  data: {
    style: '',
    t: {},
    protoLabels: PROTO_LABELS,
    protocolLabels: PROTO_VALUES.map((k) => PROTO_LABELS[k]),
    formatLabels: ['Auto', 'PDF', 'Plain Text', 'PostScript', 'ESC/POS', 'ZPL', 'Raw'],
    mediaLabels: ['A4', 'Letter', 'Legal', 'A5', '4x6'],
    sidesLabels: ['One-sided', 'Two-sided (Long)', 'Two-sided (Short)'],
    colorLabels: ['Auto', 'Color', 'Monochrome'],
    qualityLabels: ['Normal', 'Draft', 'High'],

    tab: 'overview',
    busy: false,
    scanning: false,
    scanDone: false,
    error: '',

    host: '',
    port: '631',
    protocolIdx: 0,
    pathOrQueue: '/ipp/print',
    username: '',
    password: '',
    community: 'public',
    xaddr: '',
    epr: '',
    locationUrl: '',

    printer: null,
    stateLabel: '',
    formatsSummary: '',
    savedRecordId: '',

    jobs: [],
    jobFilter: 'not-completed',
    discovered: [],

    jobTitle: 'OpenIoTHub Document',
    printText: '',
    formatIdx: 0,
    mediaIdx: 0,
    copies: '1',
    sidesIdx: 0,
    colorIdx: 0,
    qualityIdx: 0,
    pjlMessage: '',
  },

  onLoad(query) {
    oih.ready(query).then(() => {
      const locale = oih.locale || 'en';
      const t = localizeMap(locale);
      const isZh = locale.toLowerCase().startsWith('zh');
      this.setData({
        style: oih.themeStyle(),
        t,
        formatLabels: isZh
          ? ['自动', 'PDF', '纯文本', 'PostScript', 'ESC/POS 小票', 'ZPL 标签', '原始数据']
          : ['Auto', 'PDF', 'Plain Text', 'PostScript', 'ESC/POS', 'ZPL', 'Raw'],
        sidesLabels: isZh
          ? ['单面', '双面（长边翻转）', '双面（短边翻转）']
          : ['One-sided', 'Two-sided (Long)', 'Two-sided (Short)'],
        colorLabels: isZh ? ['自动', '彩色', '黑白'] : ['Auto', 'Color', 'Monochrome'],
        qualityLabels: isZh ? ['标准', '草稿', '高质量'] : ['Normal', 'Draft', 'High'],
      });
      this.link = linkClient.of(oih.context);
      this.net = net.create(this.link);
      return this.bootstrap();
    }).catch((err) => {
      this.setData({ error: err.message || String(err) });
    });
  },

  onUnload() {
    if (this.net) this.net.close();
  },

  bootstrap() {
    const isSetup = oih.context && oih.context.match === 'setup';
    const inferred = printerClient.inferFromEndpoint(oih.endpoint);
    return records
      .find(this.link, inferred.host ? { host: inferred.host } : {}, [['host']])
      .catch(() => null)
      .then((record) => {
        if (record) {
          this.record = record;
          this.setData({ savedRecordId: record.id });
          return Promise.all([
            this.link.config.device(record.id).get(CONNECTION_KEY).catch(() => null),
            this.link.config.device(record.id).get(CRED_KEY).catch(() => null),
          ]).then(([saved, creds]) => ({ saved, creds, record }));
        }
        return { saved: null, creds: null, record: null };
      })
      .then(({ saved, creds }) => {
        const merged = Object.assign({}, inferred, saved || {}, creds || {});
        if (merged.host) {
          const pIdx = Math.max(0, PROTO_VALUES.indexOf(merged.protocol || 'auto'));
          this.setData({
            host: merged.host,
            port: String(merged.port || 631),
            protocolIdx: pIdx,
            pathOrQueue: merged.protocol === 'lpd' ? (merged.queue || 'lp') : (merged.path || '/ipp/print'),
            username: merged.username || '',
            password: merged.password || '',
            community: merged.community || 'public',
            xaddr: merged.xaddr || '',
            epr: merged.epr || '',
            locationUrl: merged.location || merged.locationUrl || '',
            tab: 'overview',
          });
          return this.refreshPrinter();
        }
        // Setup launch without target host: open Discover tab and start scanning automatically
        this.setData({ tab: 'discover' });
        if (isSetup || !merged.host) return this.onScanPrinters();
        return null;
      });
  },

  currentTarget() {
    const proto = PROTO_VALUES[this.data.protocolIdx] || 'auto';
    const pVal = parseInt(this.data.port, 10);
    const activePrinter = this.data.printer;
    return {
      host: String(this.data.host || '').trim(),
      port: isNaN(pVal) || pVal <= 0 ? 631 : pVal,
      protocol: proto,
      path: proto === 'lpd' ? '/ipp/print' : (this.data.pathOrQueue || '/ipp/print'),
      queue: proto === 'lpd' ? (this.data.pathOrQueue || 'lp') : ((activePrinter && activePrinter.queue) || 'lp'),
      username: this.data.username || '',
      password: this.data.password || '',
      community: this.data.community || 'public',
      xaddr: this.data.xaddr || (activePrinter && activePrinter.xaddr) || '',
      epr: this.data.epr || (activePrinter && activePrinter.epr) || '',
      location: this.data.locationUrl || (activePrinter && activePrinter.locationUrl) || '',
      formats: (activePrinter && activePrinter.formats) || [],
      pjlSupported: activePrinter ? activePrinter.pjlSupported : undefined,
      name: (activePrinter && activePrinter.name) || '',
      makeAndModel: (activePrinter && activePrinter.makeAndModel) || '',
    };
  },

  refreshPrinter() {
    const target = this.currentTarget();
    if (!target.host) {
      this.setData({ error: this.data.t.errNoHost });
      return Promise.resolve();
    }
    this.setData({ busy: true, error: '' });
    return printerClient
      .getStatus(this.link, this.net, target)
      .then((snap) => {
        const pIdx = Math.max(0, PROTO_VALUES.indexOf(snap.protocol));
        this.setData({
          printer: snap,
          stateLabel: stateLabelOf(snap.state, this.data.t),
          formatsSummary: (snap.formats || []).slice(0, 6).join(', '),
          port: String(snap.port),
          protocolIdx: pIdx,
          pathOrQueue: snap.protocol === 'lpd' ? snap.queue : snap.path,
          xaddr: snap.xaddr || this.data.xaddr,
          locationUrl: snap.locationUrl || this.data.locationUrl,
          busy: false,
        });
        oih.ui.setTitle(snap.name).catch(() => null);
        return this.refreshJobs();
      })
      .catch((err) => {
        this.setData({ busy: false, error: err.message || String(err) });
      });
  },

  refreshJobs() {
    const p = this.data.printer;
    if (!p) return Promise.resolve();
    const target = Object.assign(this.currentTarget(), {
      protocol: p.protocol,
      port: p.port,
      path: p.path,
      queue: p.queue,
      tls: p.tls,
      xaddr: p.xaddr,
    });
    return printerClient
      .listJobs(this.net, target, this.data.jobFilter)
      .then((jobs) => this.setData({ jobs }))
      .catch(() => this.setData({ jobs: [] }));
  },

  onSelectTab(e) {
    const tab = e.currentTarget.dataset.tab;
    this.setData({ tab, error: '' });
    if (tab === 'jobs' && this.data.printer) this.refreshJobs();
  },

  onInput(e) {
    this.setData({ [e.currentTarget.dataset.field]: e.detail.value });
  },

  onProtocolChange(e) {
    const idx = Number(e.detail.value) || 0;
    const proto = PROTO_VALUES[idx];
    const portMap = { ipp: '631', ipps: '631', raw9100: '9100', lpd: '515', wsd: '3911', upnp: '80', snmp: '161' };
    const patch = { protocolIdx: idx };
    if (portMap[proto]) patch.port = portMap[proto];
    if (proto === 'lpd' && this.data.pathOrQueue === '/ipp/print') patch.pathOrQueue = 'lp';
    else if ((proto === 'ipp' || proto === 'ipps') && this.data.pathOrQueue === 'lp') patch.pathOrQueue = '/ipp/print';
    this.setData(patch);
  },

  onFormatChange(e) { this.setData({ formatIdx: Number(e.detail.value) || 0 }); },
  onMediaChange(e) { this.setData({ mediaIdx: Number(e.detail.value) || 0 }); },
  onSidesChange(e) { this.setData({ sidesIdx: Number(e.detail.value) || 0 }); },
  onColorChange(e) { this.setData({ colorIdx: Number(e.detail.value) || 0 }); },
  onQualityChange(e) { this.setData({ qualityIdx: Number(e.detail.value) || 0 }); },

  onRefresh() { this.refreshPrinter(); },
  onRefreshJobs() { this.refreshJobs(); },

  onSwitchProtocol(e) {
    const proto = e.currentTarget.dataset.protocol;
    const idx = PROTO_VALUES.indexOf(proto);
    if (idx < 0) return;
    const portMap = { ipp: '631', ipps: '631', raw9100: '9100', lpd: '515', wsd: '3911', upnp: '80', snmp: '161' };
    this.setData({ protocolIdx: idx, port: portMap[proto] || this.data.port });
    this.refreshPrinter();
  },

  onSelectCupsQueue(e) {
    const path = e.currentTarget.dataset.path;
    if (!path) return;
    this.setData({ pathOrQueue: path });
    this.refreshPrinter();
  },

  onManualConnect() {
    this.setData({ tab: 'overview' });
    this.refreshPrinter();
  },

  onScanPrinters() {
    this.setData({ scanning: true, scanDone: false, error: '' });
    return discover
      .discoverAll(this.link, this.net, { timeout: 2600, community: this.data.community || 'public' })
      .then((list) => {
        const formatted = list.map((item) => Object.assign({}, item, {
          sourcesText: (item.sources || []).join(', '),
        }));
        this.setData({ discovered: formatted, scanning: false, scanDone: true });
      })
      .catch((err) => {
        this.setData({ scanning: false, scanDone: true, error: err.message || String(err) });
      });
  },

  onPickDiscovered(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const item = this.data.discovered[idx];
    if (!item) return;
    const pIdx = Math.max(0, PROTO_VALUES.indexOf(item.primaryProtocol || 'ipp'));
    const wsdEp = (item.endpoints && item.endpoints.wsd) || {};
    const upnpEp = (item.endpoints && item.endpoints.upnp) || {};
    this.setData({
      host: item.host,
      port: String(item.port || 631),
      protocolIdx: pIdx,
      pathOrQueue: item.primaryProtocol === 'lpd' ? (item.queue || 'lp') : (item.path || '/ipp/print'),
      xaddr: wsdEp.xaddr || '',
      epr: wsdEp.epr || '',
      locationUrl: upnpEp.location || '',
      tab: 'overview',
    });
    this.refreshPrinter();
  },

  onSaveDevice() {
    const p = this.data.printer;
    if (!p || !this.link || !this.link.available) return;
    this.setData({ busy: true, error: '' });
    const hints = {
      host: p.host,
      port: p.port,
      protocol: p.protocol,
      path: p.path,
      queue: p.queue,
    };
    const savedConn = {
      host: p.host,
      port: p.port,
      protocol: p.protocol,
      path: p.path,
      queue: p.queue,
      xaddr: p.xaddr || '',
      epr: p.epr || '',
      location: p.locationUrl || '',
      community: this.data.community || 'public',
    };
    records
      .remember(this.link, { name: p.name.slice(0, 60), hints, keys: [['host', 'port'], ['host']] })
      .then((res) => {
        this.record = res.record;
        this.setData({ savedRecordId: res.record.id });
        const devCfg = this.link.config.device(res.record.id);
        const tasks = [devCfg.set(CONNECTION_KEY, savedConn)];
        if (this.data.username || this.data.password) {
          tasks.push(devCfg.set(CRED_KEY, { username: this.data.username, password: this.data.password }));
        }
        return Promise.all(tasks);
      })
      .then(() => {
        this.setData({ busy: false });
        oih.ui.toast(this.data.t.toastSaved).catch(() => null);
      })
      .catch((err) => {
        this.setData({ busy: false, error: err.message || String(err) });
      });
  },

  onOpenAdmin() {
    const url = this.data.printer && this.data.printer.adminUrl;
    if (!url) return;
    oih.ui.openExternal(url).catch((err) => {
      this.setData({ error: err.message || String(err) });
    });
  },

  runControl(action, value) {
    const p = this.data.printer;
    if (!p) return;
    this.setData({ busy: true, error: '' });
    const target = Object.assign(this.currentTarget(), {
      protocol: p.protocol,
      port: p.port,
      path: p.path,
      queue: p.queue,
      tls: p.tls,
    });
    printerClient
      .controlPrinter(this.net, target, action, value)
      .then(() => {
        this.setData({ busy: false });
        oih.ui.toast(this.data.t.toastUpdated).catch(() => null);
        return this.refreshPrinter();
      })
      .catch((err) => this.setData({ busy: false, error: err.message || String(err) }));
  },

  onIdentify() { this.runControl('identify'); },
  onPause() { this.runControl('pause'); },
  onResume() { this.runControl('resume'); },
  onPurgeJobs() { this.runControl('purge_jobs'); },
  onSetPjlDisplay() { this.runControl('set_display', this.data.pjlMessage || 'Ready'); },

  onPrintTestPage() {
    const target = this.currentTarget();
    if (!target.host) return this.setData({ error: this.data.t.errNoHost });
    this.setData({ busy: true, error: '' });
    const fmt = FORMAT_VALUES[this.data.formatIdx] || 'auto';
    const media = MEDIA_VALUES[this.data.mediaIdx] || 'iso_a4_210x297mm';
    const doc = printerClient.prepareDocument(
      'test',
      '',
      {
        format: fmt,
        media,
        name: target.name || target.host,
        printerName: target.name || target.host,
        makeAndModel: target.makeAndModel || '',
        host: target.host,
        port: target.port,
        protocol: target.protocol,
      },
      target.formats,
    );
    printerClient
      .sendDocument(this.net, target, doc, { title: 'OpenIoTHub Test Page', format: fmt, media })
      .then(() => {
        this.setData({ busy: false });
        oih.ui.toast(this.data.t.toastSent).catch(() => null);
        this.refreshJobs();
      })
      .catch((err) => this.setData({ busy: false, error: err.message || String(err) }));
  },

  onPrintText() {
    const target = this.currentTarget();
    if (!target.host) return this.setData({ error: this.data.t.errNoHost });
    if (!String(this.data.printText || '').trim()) {
      return this.setData({ error: this.data.t.errEmptyText });
    }
    this.setData({ busy: true, error: '' });
    const fmt = FORMAT_VALUES[this.data.formatIdx] || 'auto';
    const media = MEDIA_VALUES[this.data.mediaIdx] || 'iso_a4_210x297mm';
    const copies = Math.min(99, Math.max(1, parseInt(this.data.copies, 10) || 1));
    const sides = SIDES_VALUES[this.data.sidesIdx] || 'one-sided';
    const colorMode = COLOR_VALUES[this.data.colorIdx] || 'auto';
    const quality = QUALITY_VALUES[this.data.qualityIdx] || 'normal';
    const doc = printerClient.prepareDocument(
      'text',
      this.data.printText,
      {
        title: this.data.jobTitle || 'OpenIoTHub Document',
        format: fmt,
        media,
        host: target.host,
        printerName: target.name,
      },
      target.formats,
    );
    printerClient
      .sendDocument(this.net, target, doc, {
        title: this.data.jobTitle || 'OpenIoTHub Document',
        format: fmt,
        copies,
        media,
        sides,
        colorMode,
        quality,
      })
      .then(() => {
        this.setData({ busy: false });
        oih.ui.toast(this.data.t.toastSent).catch(() => null);
        this.refreshJobs();
      })
      .catch((err) => this.setData({ busy: false, error: err.message || String(err) }));
  },

  onChooseImagePrint() {
    const target = this.currentTarget();
    if (!target.host) return this.setData({ error: this.data.t.errNoHost });
    if (typeof wx === 'undefined' || typeof wx.chooseImage !== 'function' || typeof wx.getFileSystemManager !== 'function') {
      return this.setData({ error: this.data.t.errNoImageApi });
    }
    const self = this;
    wx.chooseImage({
      count: 1,
      sizeType: ['original', 'compressed'],
      sourceType: ['album', 'camera'],
      success(res) {
        const filePath = res.tempFilePaths && res.tempFilePaths[0];
        if (!filePath) return;
        self.setData({ busy: true, error: '' });
        const fs = wx.getFileSystemManager();
        fs.readFile({
          filePath,
          encoding: 'base64',
          success(readRes) {
            try {
              const rawBytes = base64ToUint8Array(readRes.data);
              const isJpeg = rawBytes.length > 2 && rawBytes[0] === 0xff && rawBytes[1] === 0xd8;
              const isPdf = rawBytes.length > 4 && rawBytes[0] === 0x25 && rawBytes[1] === 0x50;
              const media = MEDIA_VALUES[self.data.mediaIdx] || 'iso_a4_210x297mm';
              const doc = isJpeg
                ? printerClient.prepareDocument('jpeg', rawBytes, { media }, target.formats)
                : printerClient.prepareDocument('raw', rawBytes, { mime: isPdf ? 'application/pdf' : 'image/png' }, target.formats);
              printerClient
                .sendDocument(self.net, target, doc, { title: 'OpenIoTHub Photo', media })
                .then(() => {
                  self.setData({ busy: false });
                  oih.ui.toast(self.data.t.toastSent).catch(() => null);
                  self.refreshJobs();
                })
                .catch((err) => self.setData({ busy: false, error: err.message || String(err) }));
            } catch (e) {
              self.setData({ busy: false, error: e.message || String(e) });
            }
          },
          fail(err) {
            self.setData({ busy: false, error: (err && err.errMsg) || 'Failed to read image' });
          },
        });
      },
    });
  },

  onJobFilter(e) {
    this.setData({ jobFilter: e.currentTarget.dataset.filter });
    this.refreshJobs();
  },

  onJobAction(e) {
    const id = Number(e.currentTarget.dataset.id);
    const action = e.currentTarget.dataset.action;
    const p = this.data.printer;
    if (!p || !id || !action) return;
    this.setData({ busy: true, error: '' });
    const target = Object.assign(this.currentTarget(), {
      protocol: p.protocol,
      port: p.port,
      path: p.path,
      queue: p.queue,
      tls: p.tls,
      xaddr: p.xaddr,
    });
    printerClient
      .manageJob(this.net, target, action, id)
      .then(() => {
        this.setData({ busy: false });
        oih.ui.toast(this.data.t.toastUpdated).catch(() => null);
        return this.refreshJobs();
      })
      .catch((err) => this.setData({ busy: false, error: err.message || String(err) }));
  },
});
