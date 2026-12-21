const oih = require('../../utils/oih.js');
const gw = require('../../utils/gateway.js');
const text = require('../../utils/text.js');

const POLL_MS = 5000;
const PASS_KEY = 'admin_password';
const CAM_PIN_KEYS = [
  'pwdn', 'reset', 'xclk', 'siod', 'sioc',
  'd7', 'd6', 'd5', 'd4', 'd3', 'd2', 'd1', 'd0',
  'vsync', 'href', 'pclk', 'led',
];
const NAS_PIN_KEYS = ['mosi', 'miso', 'sclk', 'cs', 'clk', 'cmd', 'd0', 'd1', 'd2', 'd3', 'vbus'];
const NAS_BACKEND_LABELS = {
  sd_spi: 'TFCard (SPI)',
  sd_mmc_1bit: 'TFCard (SDMMC 1-bit)',
  sd_mmc_4bit: 'TFCard (SDMMC 4-bit)',
  usb_msc: 'USB Flash Drive (OTG)',
};
const ZB_PIN_KEYS = ['tx', 'rx', 'rts', 'cts', 'rst', 'bsl'];
const ZB_BAUD_OPTIONS = ['38400', '57600', '115200', '230400', '460800', '921600'];
const ZB_FLOW_IDS = ['none', 'rts_cts'];
const ZB_FLOW_LABELS = ['None', 'RTS / CTS'];
const ZB_BACKEND_LABELS = {
  native_rcp: 'Native 802.15.4 RCP (On-chip)',
  uart_bridge: 'External UART Bridge (SLZB / H2)',
};
const ZB_PROTO_LABELS = {
  zigbee: 'ZigBee',
  thread: 'Thread',
  multipan: 'MultiPAN (ZigBee + Thread)',
};
const ZB_RADIO_LABELS = {
  spinel: 'Spinel RCP (Thread / MultiPAN)',
  znp: 'TI Z-Stack (ZNP)',
  ezsp: 'Silicon Labs (EZSP)',
  deconz: 'deCONZ (ConBee)',
};

function buildTexts() {
  const out = {};
  const keys = Object.keys(text.texts);
  for (let i = 0; i < keys.length; i += 1) {
    out[keys[i]] = oih.localize(text.texts[keys[i]]);
  }
  return out;
}

function isZhLocale() {
  return String(oih.locale || '').toLowerCase().startsWith('zh');
}

function errorMessage(error, t) {
  const msg = error && error.message ? String(error.message) : '';
  if (!msg || msg === 'unreachable') return t.unreachable;
  return gw.translateServerMessage(msg, oih.locale);
}

Page({
  data: {
    style: '',
    t: {},
    headerTitle: 'ESP32 Gateway',
    headerSub: '',
    error: '',
    loaded: false,
    tab: 'overview',
    tabs: [],

    // Status & servers
    status: {},
    maskedUuid: '',
    servers: [],
    configs: [],
    tokenInput: '',
    tokenBusy: false,
    tokenMsg: '',
    cloudBusy: false,
    cfgMsg: '',

    // Network
    isWifi: false,
    netLinkLabel: '',
    netPrimaryText: '',
    netChannelText: '',
    provMethodsText: '',
    scanning: false,
    wifiList: [],
    wifiSsid: '',
    wifiPass: '',
    netMsg: '',

    // System
    uptimeText: '',
    heapText: '',
    internalHeapText: '',
    psramText: '',
    featuresText: '',
    threadsText: '',
    memGateText: '',
    adminPass: '',
    sysMsg: '',

    // Firmware / OTA
    otaSupported: true,
    fwChecking: false,
    fwUpdateAvailable: false,
    fwSummary: '',
    otaBusy: false,
    otaVisible: false,
    otaShowBar: false,
    otaPct: 0,
    otaStatusText: '',
    otaSubText: '',
    otaShowWarn: false,
    otaShowBack: false,
    otaShowSkip: false,
    otaError: '',

    // Access Log
    logs: [],
    logsLoading: false,

    // Supported built-in service types (discovered via /api/services/supported)
    servicesProbed: false,
    supportedServices: [],
    hasAnyService: false,
    hasCamService: false,
    hasNasService: false,
    hasZbService: false,

    // Built-in Services (ESPCAM)
    camLoaded: false,
    camSupported: false,
    camRunning: false,
    camSensor: '',
    camModel: 'cloud.iothub.devices.espcam',
    camEnabled: false,
    camName: '',
    camPort: '8081',
    camXclk: '20000000',
    camPresetIds: [],
    camPresetLabels: [],
    camPresetIndex: 0,
    camPinsExpanded: false,
    camPinItems: [],
    camSaving: false,
    camError: '',
    camMsg: '',

    // Built-in Services (Mini NAS)
    nasLoaded: false,
    nasSupported: false,
    nasRunning: false,
    nasMountText: '',
    nasModel: 'cloud.iothub.services.mini-nas',
    nasEnabled: false,
    nasReadOnly: false,
    nasName: '',
    nasPort: '8082',
    nasFreq: '20000',
    nasPresetIds: [],
    nasPresetLabels: [],
    nasPresetIndex: 0,
    nasBackendIds: [],
    nasBackendLabels: [],
    nasBackendIndex: 0,
    nasPinsExpanded: false,
    nasPinItems: [],
    nasSaving: false,
    nasError: '',
    nasMsg: '',

    // Built-in Services (ZigBee / Thread Gateway)
    zbLoaded: false,
    zbSupported: false,
    zbRunning: false,
    zbEui64: '',
    zbConnectUri: '',
    zbClientText: '',
    zbTrafficText: '',
    zbEnabled: false,
    zbName: '',
    zbPort: '6638',
    zbPresetIds: [],
    zbPresetLabels: [],
    zbPresetIndex: 0,
    zbBackendIds: [],
    zbBackendLabels: [],
    zbBackendIndex: 0,
    zbIsNative: false,
    zbProtoIds: [],
    zbProtoLabels: [],
    zbProtoIndex: 0,
    zbRadioIds: [],
    zbRadioLabels: [],
    zbRadioIndex: 0,
    zbChannel: '15',
    zbTxPower: '20',
    zbPanId: '0x1A62',
    zbBaudOptions: ZB_BAUD_OPTIONS,
    zbBaudIndex: 2,
    zbFlowLabels: ZB_FLOW_LABELS,
    zbFlowIndex: 0,
    zbPinsExpanded: false,
    zbPinItems: [],
    zbScanning: false,
    zbScanChannels: [],
    zbScanBest: 0,
    zbScanBestRssi: 0,
    zbSaving: false,
    zbError: '',
    zbMsg: '',
  },

  onLoad(query) {
    this._ready = false;
    this._visible = true;
    this._stopped = false;
    this._pollTimer = null;
    this._otaTimer = null;
    this._otaGen = 0;
    this._fwCheckTimer = null;
    this._fwCheckGen = 0;
    this._fwMeta = null;
    this._qrCache = {};
    this._qrOpen = {};
    this._fwInfo = null;
    this._otaHold = null; // null | 'uploading' | 'reconnecting' | 'waitonline' | 'back'
    this._otaPhase = null;
    this._otaOnlineReady = false;
    this._otaMisses = 0;

    oih
      .ready(query)
      .then(() => {
        if (this._stopped) return;
        this._ready = true;
        const t = buildTexts();
        this._t = t;
        const endpointName = (oih.endpoint && oih.endpoint.name) || t.title;
        oih.ui.setTitle(endpointName).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          t,
          headerTitle: endpointName,
          tabs: this._buildTabs('overview', t),
        });
        return oih.storage.device.get(PASS_KEY).catch(() => null);
      })
      .then((savedPass) => {
        if (this._stopped || !this._ready) return;
        if (typeof savedPass === 'string' && savedPass) {
          this.setData({ adminPass: savedPass });
        }
        this.refreshStatus();
        this.refreshServices().finally(() => {
          if (this._stopped) return;
          if (this.data.otaSupported) {
            this.checkFirmware();
            this.resumeOta();
          }
        });
        this._armPoll();
      })
      .catch((error) => {
        const t = buildTexts();
        this._t = t;
        this.setData({ t, error: errorMessage(error, t), loaded: true });
      });
  },

  onShow() {
    this._visible = true;
    if (this._ready && !this._stopped) {
      this._armPoll();
      this.resumeOta();
    }
  },

  onHide() {
    this._visible = false;
    this._disarmPoll();
  },

  onUnload() {
    this._stopped = true;
    this._visible = false;
    this._disarmPoll();
    this._clearOtaTimer();
    this._clearFwCheckTimer();
    this._otaGen += 1;
    this._fwCheckGen += 1;
  },

  onPullDownRefresh() {
    const work = this._ready
      ? Promise.all([
          this.refreshStatus(),
          this.data.tab === 'logs' ? this.refreshLogs() : Promise.resolve(),
        ])
      : Promise.resolve();
    work.then(
      () => wx.stopPullDownRefresh(),
      () => wx.stopPullDownRefresh(),
    );
  },

  _buildTabs(active, t, hasAnyService) {
    const labels = t || this._t || buildTexts();
    const showServices = typeof hasAnyService === 'boolean' ? hasAnyService : Boolean(this.data.hasAnyService);
    const tabs = [{ id: 'overview', label: labels.tabOverview, selected: active === 'overview' }];
    if (showServices) {
      tabs.push({ id: 'services', label: labels.tabServices, selected: active === 'services' });
    }
    tabs.push(
      { id: 'network', label: labels.tabNetwork, selected: active === 'network' },
      { id: 'system', label: labels.tabSystem, selected: active === 'system' },
      { id: 'logs', label: labels.tabLogs, selected: active === 'logs' },
    );
    return tabs;
  },

  _applySupportedServices(parsed) {
    if (!parsed) return;
    const nextTab = !parsed.hasAny && this.data.tab === 'services' ? 'overview' : this.data.tab;
    const patch = {
      servicesProbed: true,
      supportedServices: parsed.services,
      hasAnyService: parsed.hasAny,
      hasCamService: parsed.hasCam,
      hasNasService: parsed.hasNas,
      hasZbService: parsed.hasZb,
      tab: nextTab,
      tabs: this._buildTabs(nextTab, this._t, parsed.hasAny),
    };
    if (typeof parsed.ota === 'boolean') {
      patch.otaSupported = parsed.ota;
    }
    this._mergeFwMeta(parsed);
    this.setData(patch);
  },

  _mergeFwMeta(src) {
    if (!src || typeof src !== 'object') return;
    const target = src.target || (this._fwMeta && this._fwMeta.target) || '';
    const version =
      typeof src.fw_version === 'string'
        ? src.fw_version
        : typeof src.fwVersion === 'string'
          ? src.fwVersion
          : (this._fwMeta && this._fwMeta.version) || '';
    const flash = src.flash || (this._fwMeta && this._fwMeta.flash) || '4mb';
    const indexUrl =
      typeof src.fw_index_url === 'string'
        ? src.fw_index_url
        : typeof src.fwIndexUrl === 'string'
          ? src.fwIndexUrl
          : (this._fwMeta && this._fwMeta.indexUrl) || '';
    const hasMeta =
      Boolean(this._fwMeta && this._fwMeta.hasMeta) ||
      typeof src.fw_version === 'string' ||
      typeof src.fwVersion === 'string' ||
      typeof src.fw_index_url === 'string' ||
      typeof src.fwIndexUrl === 'string';
    if (target || version || indexUrl || hasMeta) {
      this._fwMeta = { target, version, flash, indexUrl, hasMeta };
    }
  },

  _armPoll() {
    this._disarmPoll();
    if (!this._visible || this._stopped || !this._ready) return;
    this._pollTimer = setTimeout(() => {
      this._pollTimer = null;
      if (!this._visible || this._stopped) return;
      if (!this.data.otaBusy) {
        this.refreshStatus().finally(() => this._armPoll());
      } else {
        this._armPoll();
      }
    }, POLL_MS);
  },

  _disarmPoll() {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
  },

  _clearOtaTimer() {
    if (this._otaTimer) {
      clearTimeout(this._otaTimer);
      this._otaTimer = null;
    }
  },

  _clearFwCheckTimer() {
    if (this._fwCheckTimer) {
      clearTimeout(this._fwCheckTimer);
      this._fwCheckTimer = null;
    }
  },

  _authHeaders(extra) {
    const h = Object.assign({}, extra || {});
    const auth = gw.basicAuthHeader(this.data.adminPass);
    if (auth) h.Authorization = auth;
    return h;
  },

  _postText(path, body, timeout) {
    return oih.device
      .request(path, {
        method: 'POST',
        data: body,
        dataType: 'text',
        timeout: timeout || 15000,
        header: this._authHeaders({ 'content-type': 'text/plain; charset=utf-8' }),
      })
      .then((res) => {
        const status = res.statusCode || 0;
        const textBody = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || '');
        if (status === 401) {
          oih.ui.toast(this._t.authRequired, { error: true });
          return { ok: false, status, text: this._t.authRequired };
        }
        return {
          ok: status >= 200 && status < 300,
          status,
          text: gw.translateServerMessage(textBody, oih.locale),
        };
      });
  },

  // ---------------- Tabs & Refresh ----------------

  onTab(event) {
    const tab = event.currentTarget.dataset.tab;
    if (!tab || tab === this.data.tab) return;
    this.setData({ tab, tabs: this._buildTabs(tab) });
    if (tab === 'services') this.refreshServices();
    if (tab === 'logs') this.refreshLogs();
    if (tab === 'system' && !this._fwInfo && !this.data.fwChecking) this.checkFirmware();
  },

  onRefresh() {
    if (!this._ready) return;
    this.refreshStatus();
    if (this.data.tab === 'services') this.refreshServices();
    if (this.data.tab === 'logs') this.refreshLogs();
    if (this.data.tab === 'system') this.checkFirmware();
  },

  refreshStatus() {
    return oih.device
      .json('/status', { timeout: 8000 })
      .then((s) => {
        if (this._stopped || !s || typeof s !== 'object') return;
        this._applyStatus(s);
        this._loadOpenQrs(Array.isArray(s.servers) ? s.servers : []);
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ error: errorMessage(error, this._t), loaded: true });
      });
  },

  _applyStatus(s) {
    const t = this._t;
    const zh = isZhLocale();
    const servers = (Array.isArray(s.servers) ? s.servers : []).map((v) => {
      const cached = this._qrCache[v.run_id];
      return {
        run_id: v.run_id || '',
        masked_run_id: gw.maskId(v.run_id || ''),
        host: v.host || '',
        tcp_port: v.tcp_port || 0,
        online: Boolean(v.online),
        persistent: Boolean(v.persistent),
        shareUrl: gw.gatewayShareUrl(v.run_id, v.host),
        qrOpen: Boolean(this._qrOpen[v.run_id]),
        qrLoading: cached === 'loading',
        qrSrc: cached && cached !== 'loading' ? cached : '',
      };
    });
    const configs = (Array.isArray(s.configs) ? s.configs : []).map((c) => ({
      run_id: c.run_id || '',
      masked_run_id: gw.maskId(c.run_id || ''),
      host: c.host || '',
      tcp_port: c.tcp_port || 0,
      active: Boolean(c.active),
      online: Boolean(c.online),
    }));

    const isWifi = s.link === 'wifi';
    const band = gw.bandOfChannel(s.channel);
    let netLinkLabel = t.linkNone;
    let netPrimaryText = t.linkNone;
    let netChannelText = '';
    if (isWifi) {
      netLinkLabel = t.linkWifi;
      netPrimaryText = s.ssid ? `${s.ssid} · ${s.rssi} dBm` : t.wifiDown;
      if (s.channel) {
        netChannelText = band ? `CH ${s.channel} (${band})` : `CH ${s.channel}`;
      }
    } else if (s.link === 'eth') {
      netLinkLabel = t.linkEth;
      netPrimaryText = t.linkEth;
    }

    const caps = [];
    if (s.tls) caps.push('TLS');
    if (s.p2p) caps.push('P2P');

    const headerSubParts = [];
    if (s.target) headerSubParts.push(String(s.target).toUpperCase());
    if (s.version) headerSubParts.push('v' + s.version);
    if (s.ip) headerSubParts.push(s.ip);

    let threadsText = '';
    if (s.threads && typeof s.threads === 'object') {
      threadsText = `${s.threads.alive || 0} / ${s.threads.peak || 0}`;
      if (s.threads.create_failed) {
        threadsText += ` (failed: ${s.threads.create_failed})`;
      }
    }

    let memGateText = '';
    if (s.mem_gate && typeof s.mem_gate === 'object') {
      const g = s.mem_gate;
      memGateText = `wait ${g.waiting || 0} · delay ${g.delayed || 0} · refuse ${g.refused || 0}`;
    }

    this.setData({
      error: '',
      loaded: true,
      status: s,
      maskedUuid: gw.maskId(s.uuid || ''),
      headerSub: headerSubParts.join(' · '),
      servers,
      configs,
      isWifi,
      netLinkLabel,
      netPrimaryText,
      netChannelText,
      provMethodsText: Array.isArray(s.methods) && s.methods.length ? s.methods.join(', ') : '',
      uptimeText: gw.formatUptime(s.uptime, zh),
      heapText: `${gw.formatBytes(s.heap_free)} / ${gw.formatBytes(s.heap_min)}`,
      internalHeapText: s.heap_internal_free ? gw.formatBytes(s.heap_internal_free) : '',
      psramText: s.psram ? `${gw.formatBytes(s.psram_free)} / ${gw.formatBytes(s.psram)}` : '',
      featuresText: caps.length ? caps.join(', ') : '-',
      threadsText,
      memGateText,
    });
    if (typeof s.ota === 'boolean' && s.ota !== this.data.otaSupported) {
      this.setData({ otaSupported: s.ota });
    }
    this._mergeFwMeta(s);
    if (!this.data.servicesProbed && Array.isArray(s.supported_services)) {
      this._applySupportedServices(gw.parseSupportedServices(s));
    }
  },

  _loadOpenQrs(servers) {
    for (let i = 0; i < servers.length; i += 1) {
      const runId = servers[i] && servers[i].run_id;
      if (runId && this._qrOpen[runId]) this._loadQr(runId);
    }
  },

  _loadQr(runId) {
    if (!runId || this._qrCache[runId]) return;
    this._qrCache[runId] = 'loading';
    this._syncServerQr(runId, '', true);
    oih.device
      .request('/DisplayQrHandler?id=' + encodeURIComponent(runId), {
        method: 'GET',
        dataType: 'text',
        timeout: 8000,
      })
      .then((res) => {
        if (this._stopped) return;
        const png = gw.svgQrToPngDataUrl(typeof res.data === 'string' ? res.data : '');
        if (png) {
          this._qrCache[runId] = png;
          this._syncServerQr(runId, png, false);
        } else {
          delete this._qrCache[runId];
          this._syncServerQr(runId, '', false);
        }
      })
      .catch(() => {
        delete this._qrCache[runId];
        if (!this._stopped) this._syncServerQr(runId, '', false);
      });
  },

  _syncServerQr(runId, qrSrc, qrLoading) {
    const next = this.data.servers.map((item) =>
      item.run_id === runId
        ? Object.assign({}, item, {
            qrOpen: Boolean(this._qrOpen[runId]),
            qrSrc: qrSrc || (this._qrCache[runId] && this._qrCache[runId] !== 'loading' ? this._qrCache[runId] : ''),
            qrLoading: Boolean(qrLoading),
          })
        : item,
    );
    this.setData({ servers: next });
  },

  // ---------------- Gateway Config & Token Actions ----------------

  onToggleQr(event) {
    const runId = event.currentTarget.dataset.id;
    if (!runId) return;
    const open = !this._qrOpen[runId];
    this._qrOpen[runId] = open;
    const cached = this._qrCache[runId];
    this._syncServerQr(runId, cached && cached !== 'loading' ? cached : '', cached === 'loading');
    if (open && !cached) this._loadQr(runId);
  },

  onCopyLink(event) {
    const url = event.currentTarget.dataset.url;
    if (!url) return;
    oih.ui.copy(url).then(() => oih.ui.toast(this._t.copied)).catch(() => {});
  },

  onCopyRunId(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    oih.ui.copy(id).then(() => oih.ui.toast(this._t.copied)).catch(() => {});
  },

  onCopyUuid() {
    const uuid = this.data.status && this.data.status.uuid;
    if (!uuid) return;
    oih.ui.copy(uuid).then(() => oih.ui.toast(this._t.copied)).catch(() => {});
  },

  onTokenInput(event) {
    this.setData({ tokenInput: event.detail.value });
  },

  onAddToken() {
    const token = String(this.data.tokenInput || '').trim();
    if (!token) {
      oih.ui.toast(this._t.tokEmpty, { error: true });
      return;
    }
    this.setData({ tokenBusy: true, tokenMsg: '' });
    this._postText('/token', token)
      .then((res) => {
        if (this._stopped) return;
        this.setData({
          tokenBusy: false,
          tokenMsg: res.text,
          tokenInput: res.ok ? '' : this.data.tokenInput,
        });
        if (res.ok) this.refreshStatus();
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ tokenBusy: false, tokenMsg: errorMessage(error, this._t) });
      });
  },

  onCloudLogin() {
    if (this.data.cloudBusy) return;
    this.setData({ cloudBusy: true, cfgMsg: this._t.cfgClouding });
    this._postText('/cloud_login', '1', 30000)
      .then((res) => {
        if (this._stopped) return;
        this.setData({ cloudBusy: false, cfgMsg: res.text });
        if (res.ok) this.refreshStatus();
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ cloudBusy: false, cfgMsg: errorMessage(error, this._t) });
      });
  },

  onUseConfig(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    wx.showModal({
      title: this._t.confirmUseTitle,
      content: this._t.confirmUse,
      success: (choice) => {
        if (!choice.confirm) return;
        this._postText('/config_use', id)
          .then((res) => {
            if (this._stopped) return;
            this.setData({ cfgMsg: res.text });
            if (res.ok) this.refreshStatus();
          })
          .catch((error) => {
            if (this._stopped) return;
            this.setData({ cfgMsg: errorMessage(error, this._t) });
          });
      },
    });
  },

  onDeleteConfig(event) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    wx.showModal({
      title: this._t.confirmDelTitle,
      content: this._t.confirmDel,
      success: (choice) => {
        if (!choice.confirm) return;
        this._postText('/token_delete', id)
          .then((res) => {
            if (this._stopped) return;
            oih.ui.toast(res.text || this._t.deleteBtn, { error: !res.ok });
            this.refreshStatus();
          })
          .catch((error) => {
            if (this._stopped) return;
            oih.ui.toast(errorMessage(error, this._t), { error: true });
          });
      },
    });
  },

  // ---------------- Network / Wi-Fi ----------------

  onScanWifi() {
    if (this.data.scanning) return;
    this.setData({ scanning: true, netMsg: this._t.scanning });
    oih.device
      .json('/scan', { timeout: 20000 })
      .then((list) => {
        if (this._stopped) return;
        const arr = Array.isArray(list) ? list : [];
        const mapped = arr.map((a) => ({
          ssid: a.ssid || '',
          rssi: a.rssi != null ? a.rssi : 0,
          band: a.band || gw.bandOfChannel(a.ch),
          open: !a.auth,
        }));
        this.setData({
          scanning: false,
          wifiList: mapped,
          netMsg: mapped.length ? '' : this._t.scanNone,
        });
      })
      .catch(() => {
        if (this._stopped) return;
        this.setData({ scanning: false, netMsg: this._t.scanFail });
      });
  },

  onPickWifi(event) {
    const ssid = event.currentTarget.dataset.ssid;
    if (ssid) this.setData({ wifiSsid: ssid });
  },

  onWifiSsidInput(event) {
    this.setData({ wifiSsid: event.detail.value });
  },

  onWifiPassInput(event) {
    this.setData({ wifiPass: event.detail.value });
  },

  onSaveWifi() {
    const ssid = String(this.data.wifiSsid || '').trim();
    if (!ssid) {
      oih.ui.toast(this._t.needSsid, { error: true });
      return;
    }
    const payload = JSON.stringify({ ssid, pass: this.data.wifiPass || '' });
    oih.device
      .request('/wifi', {
        method: 'POST',
        data: payload,
        dataType: 'text',
        timeout: 15000,
        header: this._authHeaders({ 'content-type': 'application/json' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        if (status === 401) {
          oih.ui.toast(this._t.authRequired, { error: true });
          this.setData({ netMsg: this._t.authRequired });
          return;
        }
        const msg = gw.translateServerMessage(typeof res.data === 'string' ? res.data : '', oih.locale);
        this.setData({ netMsg: msg });
        oih.ui.toast(msg || this._t.wifiSave, { error: status < 200 || status >= 300 });
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ netMsg: errorMessage(error, this._t) });
      });
  },

  onReprovision() {
    wx.showModal({
      title: this._t.confirmForgetTitle,
      content: this._t.confirmForget,
      success: (choice) => {
        if (!choice.confirm) return;
        this._postText('/reprovision', '1')
          .then((res) => {
            if (this._stopped) return;
            this.setData({ netMsg: res.text });
            oih.ui.toast(res.text || this._t.wifiForget, { error: !res.ok });
          })
          .catch((error) => {
            if (this._stopped) return;
            this.setData({ netMsg: errorMessage(error, this._t) });
          });
      },
    });
  },

  // ---------------- System: Auth, Reboot, Factory Reset ----------------

  onAdminPassInput(event) {
    this.setData({ adminPass: event.detail.value });
  },

  onSaveAdminPass() {
    oih.storage.device
      .set(PASS_KEY, this.data.adminPass || '')
      .then(() => oih.ui.toast(this._t.authSaved))
      .catch(() => {});
  },

  onClearAdminPass() {
    this.setData({ adminPass: '' });
    oih.storage.device
      .remove(PASS_KEY)
      .then(() => oih.ui.toast(this._t.authCleared))
      .catch(() => {});
  },

  onReboot() {
    wx.showModal({
      title: this._t.confirmRebootTitle,
      content: this._t.confirmReboot,
      success: (choice) => {
        if (!choice.confirm) return;
        this._postText('/reboot', '1')
          .then((res) => {
            if (this._stopped) return;
            this.setData({ sysMsg: res.text });
            oih.ui.toast(res.text || this._t.rebootBtn, { error: !res.ok });
          })
          .catch((error) => {
            if (this._stopped) return;
            this.setData({ sysMsg: errorMessage(error, this._t) });
          });
      },
    });
  },

  onFactoryReset() {
    wx.showModal({
      title: this._t.confirmRstTitle,
      content: this._t.confirmRst,
      success: (choice) => {
        if (!choice.confirm) return;
        this._postText('/factory_reset', 'yes')
          .then((res) => {
            if (this._stopped) return;
            this.setData({ sysMsg: res.text });
            oih.ui.toast(res.text || this._t.rstBtn, { error: !res.ok });
          })
          .catch((error) => {
            if (this._stopped) return;
            this.setData({ sysMsg: errorMessage(error, this._t) });
          });
      },
    });
  },

  // ---------------- Firmware & OTA ----------------

  onCheckFirmware() {
    this.checkFirmware();
  },

  _fetchExternalJson(url, timeoutMs) {
    if (typeof wx === 'undefined' || !wx || typeof wx.request !== 'function') {
      return Promise.reject(new Error('wx.request unavailable'));
    }
    return new Promise((resolve, reject) => {
      wx.request({
        url,
        method: 'GET',
        header: { 'Cache-Control': 'no-cache' },
        timeout: timeoutMs || 15000,
        dataType: 'json',
        success: (res) => {
          const status = (res && res.statusCode) || 0;
          if (status < 200 || status >= 300) {
            reject(new Error('http_' + status));
            return;
          }
          let data = res.data;
          if (typeof data === 'string') {
            try {
              data = JSON.parse(data);
            } catch (_) {
              reject(new Error('invalid_json'));
              return;
            }
          }
          resolve(data);
        },
        fail: (err) => {
          reject(new Error((err && err.errMsg) || 'request_failed'));
        },
      });
    });
  },

  _queryGatewayFirmware(gen, tries) {
    if (this._stopped || gen !== this._fwCheckGen || !this.data.otaSupported || this.data.otaBusy) return;
    oih.device
      .json('/api/firmware', { timeout: 20000 })
      .then((info) => {
        if (this._stopped || gen !== this._fwCheckGen || this.data.otaBusy) return;
        const f = info || {};
        const pending = Boolean(f.checking) && tries < 20;
        if (pending) {
          this._fwCheckTimer = setTimeout(() => {
            this._fwCheckTimer = null;
            this._queryGatewayFirmware(gen, tries + 1);
          }, 3000);
          return;
        }
        if (f.checking && !f.latest && !f.error) f.failed = true;
        this._fwInfo = f;
        this._paintFirmwareInfo();
      })
      .catch(() => {
        if (this._stopped || gen !== this._fwCheckGen) return;
        this._fwInfo = { failed: true, update: false };
        this._paintFirmwareInfo();
      });
  },

  checkFirmware() {
    if (!this.data.otaSupported || this.data.otaBusy || this.data.fwChecking) return;
    this._clearFwCheckTimer();
    const gen = ++this._fwCheckGen;
    this.setData({ fwChecking: true });
    const meta = this._fwMeta;
    if (meta && meta.indexUrl && meta.target) {
      this._fetchExternalJson(meta.indexUrl, 15000)
        .then((data) => {
          if (this._stopped || gen !== this._fwCheckGen || this.data.otaBusy) return;
          const offer = gw.evalFirmwareIndex(data, meta);
          if (offer && offer.ok && offer.update) {
            this._queryGatewayFirmware(gen, 0);
            return;
          }
          this._fwInfo =
            offer && offer.ok
              ? offer
              : offer && offer.error
                ? { error: offer.error, update: false }
                : { failed: true, update: false };
          this._paintFirmwareInfo();
        })
        .catch(() => {
          if (this._stopped || gen !== this._fwCheckGen) return;
          this._fwInfo = { failed: true, update: false };
          this._paintFirmwareInfo();
        });
      return;
    }
    if (meta && meta.hasMeta) {
      this._fwInfo = { failed: true, update: false };
      this._paintFirmwareInfo();
      return;
    }
    this._queryGatewayFirmware(gen, 0);
  },

  _paintFirmwareInfo() {
    const t = this._t;
    const f = this._fwInfo;
    if (!f) {
      this.setData({ fwChecking: false, fwUpdateAvailable: false, fwSummary: '' });
      return;
    }
    let summary = '';
    if (f.update) {
      summary = `${f.current || this.data.status.version || '?'} → ${f.latest || '?'}`;
    } else if (f.failed) {
      summary = t.fwCheckFail;
    } else if (f.error) {
      summary = gw.translateServerMessage(f.error, oih.locale);
    } else {
      const ver = f.latest || f.current || this.data.status.version || '';
      summary = ver ? `${t.fwLatest} (${ver})` : t.fwLatest;
    }
    this.setData({
      fwChecking: false,
      fwUpdateAvailable: Boolean(f.update),
      fwSummary: summary,
    });
  },

  _phaseText(phaseObj) {
    const t = this._t;
    if (!phaseObj || phaseObj.phase === 'check') return t.fwChecking;
    if (phaseObj.phase === 'download') {
      const pct = phaseObj.pct != null ? phaseObj.pct : 0;
      return `${t.fwDownloading} ${pct}%`;
    }
    if (phaseObj.phase === 'downloaded') return t.fwDownloaded;
    if (phaseObj.phase === 'write') return t.fwWriting;
    if (phaseObj.phase === 'done') return t.fwDone;
    if (phaseObj.phase === 'error') return gw.translateServerMessage(phaseObj.msg || '', oih.locale);
    return t.fwDownloading;
  },

  _paintOtaOverlay() {
    const t = this._t;
    const busy = this.data.otaBusy;
    if (!busy) {
      this.setData({
        otaVisible: false,
        otaShowBar: false,
        otaShowWarn: false,
        otaShowBack: false,
        otaShowSkip: false,
        otaSubText: '',
      });
      return;
    }
    const hold = this._otaHold;
    const phase = this._otaPhase;
    const waiting = hold === 'waitonline';
    const arrived = hold === 'back' && this._otaOnlineReady;

    let statusText = '';
    if (waiting || arrived) statusText = t.fwSuccess;
    else if (hold === 'back') statusText = t.fwSuccess;
    else if (hold === 'reconnecting') statusText = phase && phase.phase === 'done' ? t.fwDone : t.fwReconnecting;
    else if (hold === 'uploading') statusText = t.fwUploading;
    else statusText = this._phaseText(phase);

    let subText = '';
    if (waiting) subText = t.fwWaitOnline;
    else if (arrived) subText = t.fwNowOnline;

    let pct = null;
    if (waiting || arrived) {
      pct = null;
    } else if (hold === 'uploading' || hold === 'reconnecting' || hold === 'back') {
      pct = 100;
    } else if (phase && phase.phase === 'download') {
      pct = Math.max(0, Math.min(100, Number(phase.pct) || 0));
    } else if (phase && (phase.phase === 'downloaded' || phase.phase === 'write' || phase.phase === 'done')) {
      pct = 100;
    }

    this.setData({
      otaVisible: true,
      otaShowBar: pct !== null,
      otaPct: pct === null ? 0 : pct,
      otaStatusText: statusText,
      otaSubText: subText,
      otaShowWarn: hold !== 'back' && !waiting,
      otaShowBack: hold === 'back',
      otaShowSkip: waiting,
    });
  },

  resumeOta() {
    if (!this.data.otaSupported || this.data.otaBusy || this._stopped) return;
    oih.device
      .json('/ota/progress', { timeout: 6000 })
      .then((o) => {
        if (this._stopped || this.data.otaBusy) return;
        if (!o || !o.busy || !gw.isRunningOtaPhase(o.phase)) return;
        this._otaHold = null;
        this._otaOnlineReady = false;
        this._otaPhase = { phase: o.phase, pct: o.pct, msg: o.msg };
        this.setData({ otaBusy: true, otaError: '' });
        this._paintOtaOverlay();
        this._watchOtaProgress();
      })
      .catch(() => {});
  },

  onFwUpdate() {
    if (this.data.otaBusy) return;
    wx.showModal({
      title: this._t.fwConfirmTitle,
      content: this._t.fwConfirm,
      success: (choice) => {
        if (!choice.confirm) return;
        this._startOnlineOta();
      },
    });
  },

  _startOnlineOta() {
    this._otaHold = null;
    this._otaOnlineReady = false;
    this._otaPhase = { phase: 'check' };
    this.setData({ otaBusy: true, otaError: '' });
    this._paintOtaOverlay();

    // Poll /ota/progress concurrently so the UI updates live while POST /ota/fetch streams.
    this._watchOtaProgress();

    oih.device
      .request('/ota/fetch', {
        method: 'POST',
        data: '1',
        dataType: 'text',
        timeout: 600000,
        header: this._authHeaders({ 'content-type': 'text/plain; charset=utf-8' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        const raw = typeof res.data === 'string' ? res.data : '';
        if (status === 401) {
          this._failOta(this._t.authRequired);
          return;
        }
        if (status < 200 || status >= 300) {
          this._failOta(gw.translateServerMessage(raw, oih.locale) || this._t.fwCheckFail);
          return;
        }
        const events = gw.parseNdjsonLines(raw);
        const last = events.length ? events[events.length - 1] : null;
        if (last && last.phase === 'error') {
          this._failOta(gw.translateServerMessage(last.msg || '', oih.locale));
          return;
        }
        this._otaPhase = { phase: 'done' };
        this._beginOtaReconnect();
      })
      .catch(() => {
        if (this._stopped || !this.data.otaBusy) return;
        // Connection drop during/after flashing normally means the ESP32 is rebooting.
        if (this._otaPhase && (this._otaPhase.phase === 'write' || this._otaPhase.phase === 'done')) {
          this._beginOtaReconnect();
        }
      });
  },

  onUploadFirmware() {
    if (this.data.otaBusy) return;
    const choose = wx.chooseMessageFile;
    const fsMgr = typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    if (typeof choose !== 'function' || !fsMgr || typeof fsMgr.readFile !== 'function') {
      oih.ui.toast(this._t.fwUploadUnsupported, { error: true });
      return;
    }
    choose({
      count: 1,
      type: 'file',
      extension: ['bin'],
      success: (picked) => {
        const file = picked && picked.tempFiles && picked.tempFiles[0];
        if (!file || !file.path) return;
        fsMgr.readFile({
          filePath: file.path,
          success: (readRes) => {
            this._uploadFirmwareBytes(readRes.data);
          },
          fail: (err) => {
            oih.ui.toast((err && err.errMsg) || this._t.fwCheckFail, { error: true });
          },
        });
      },
    });
  },

  _uploadFirmwareBytes(buffer) {
    this._otaHold = 'uploading';
    this._otaOnlineReady = false;
    this._otaPhase = null;
    this.setData({ otaBusy: true, otaError: '' });
    this._paintOtaOverlay();

    oih.device
      .request('/ota', {
        method: 'POST',
        data: buffer,
        dataType: 'text',
        timeout: 300000,
        header: this._authHeaders({ 'content-type': 'application/octet-stream' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        const raw = typeof res.data === 'string' ? res.data : '';
        if (status === 401) {
          this._failOta(this._t.authRequired);
          return;
        }
        if (status >= 200 && status < 300) {
          this._otaPhase = { phase: 'done' };
          this._beginOtaReconnect();
        } else {
          this._failOta(gw.translateServerMessage(raw, oih.locale) || this._t.fwCheckFail);
        }
      })
      .catch(() => {
        if (this._stopped || !this.data.otaBusy) return;
        this._beginOtaReconnect();
      });
  },

  _failOta(message) {
    this._clearOtaTimer();
    this._otaGen += 1;
    this._otaHold = null;
    this._otaPhase = null;
    this.setData({ otaBusy: false, otaError: message || '' });
    this._paintOtaOverlay();
    if (message) oih.ui.toast(message, { error: true });
  },

  _watchOtaProgress() {
    this._clearOtaTimer();
    const gen = ++this._otaGen;
    this._otaMisses = 0;

    const tick = () => {
      if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold) return;
      oih.device
        .json('/ota/progress', { timeout: 6000 })
        .then((o) => {
          if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold) return;
          this._otaMisses = 0;
          if (!o || !o.busy) {
            if (o && o.phase === 'done') {
              this._beginOtaReconnect();
              return;
            }
            if (o && o.phase === 'error') {
              this._failOta(gw.translateServerMessage(o.msg || '', oih.locale));
              return;
            }
            // Progress may still be starting on the first poll right after POST /ota/fetch
            this._otaTimer = setTimeout(tick, 1200);
            return;
          }
          if (o.phase === 'done') {
            this._otaPhase = { phase: 'done' };
            this._beginOtaReconnect();
            return;
          }
          if (o.phase === 'error') {
            this._failOta(gw.translateServerMessage(o.msg || '', oih.locale));
            return;
          }
          this._otaPhase = { phase: o.phase, pct: o.pct, msg: o.msg };
          this._paintOtaOverlay();
          this._otaTimer = setTimeout(tick, 1200);
        })
        .catch(() => {
          if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold) return;
          this._otaMisses += 1;
          if (this._otaMisses >= 3) {
            this._beginOtaReconnect();
            return;
          }
          this._otaTimer = setTimeout(tick, 1500);
        });
    };
    this._otaTimer = setTimeout(tick, 1000);
  },

  _beginOtaReconnect() {
    if (!this.data.otaBusy || this._otaHold === 'reconnecting' || this._otaHold === 'waitonline' || this._otaHold === 'back') {
      return;
    }
    this._clearOtaTimer();
    this._otaOnlineReady = false;
    this._otaHold = 'reconnecting';
    this._paintOtaOverlay();

    const gen = ++this._otaGen;
    const waitBack = () => {
      if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold !== 'reconnecting') return;
      oih.device
        .json('/status', { timeout: 5000 })
        .then((s) => {
          if (this._stopped || gen !== this._otaGen || !this.data.otaBusy) return;
          if (gw.expectsLogin(s) && !gw.isAnyOnline(s)) {
            this._otaOnlineReady = false;
            this._otaHold = 'waitonline';
            this._paintOtaOverlay();
            this._waitOtaOnline();
          } else {
            this._otaOnlineReady = gw.isAnyOnline(s);
            this._otaHold = 'back';
            this._paintOtaOverlay();
            this._applyStatus(s);
          }
        })
        .catch(() => {
          if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold !== 'reconnecting') return;
          this._otaTimer = setTimeout(waitBack, 2000);
        });
    };
    this._otaTimer = setTimeout(waitBack, 2000);
  },

  _waitOtaOnline() {
    this._clearOtaTimer();
    const gen = ++this._otaGen;
    const poll = () => {
      if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold !== 'waitonline') return;
      oih.device
        .json('/status', { timeout: 5000 })
        .then((s) => {
          if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold !== 'waitonline') return;
          if (gw.isAnyOnline(s) || !gw.expectsLogin(s)) {
            this._otaOnlineReady = gw.isAnyOnline(s);
            this._otaHold = 'back';
            this._paintOtaOverlay();
            this._applyStatus(s);
            return;
          }
          this._otaTimer = setTimeout(poll, 2000);
        })
        .catch(() => {
          if (this._stopped || gen !== this._otaGen || !this.data.otaBusy || this._otaHold !== 'waitonline') return;
          this._otaTimer = setTimeout(poll, 2000);
        });
    };
    this._otaTimer = setTimeout(poll, 1500);
  },

  onOtaDismiss() {
    if (this._otaHold !== 'back' && this._otaHold !== 'waitonline') return;
    this._clearOtaTimer();
    this._otaGen += 1;
    this._otaHold = null;
    this._otaPhase = null;
    this._otaOnlineReady = false;
    this.setData({ otaBusy: false });
    this._paintOtaOverlay();
    this.refreshStatus();
    this.checkFirmware();
  },

  // ---------------- Built-in Services (ESPCAM) ----------------

  _pinItemsFromObj(pins, keys) {
    const src = pins && typeof pins === 'object' ? pins : {};
    const list = keys || CAM_PIN_KEYS;
    return list.map((key) => ({
      key,
      label: key.toUpperCase(),
      value: src[key] != null ? String(src[key]) : '-1',
    }));
  },

  refreshServices() {
    const probe = this.data.servicesProbed
      ? Promise.resolve({
          services: this.data.supportedServices,
          hasCam: this.data.hasCamService,
          hasNas: this.data.hasNasService,
          hasZb: this.data.hasZbService,
          hasAny: this.data.hasAnyService,
          ota: this.data.otaSupported,
        })
      : oih.device
          .json('/api/services/supported', { timeout: 6000 })
          .then((info) => {
            const parsed = gw.parseSupportedServices(info);
            if (!this._stopped) this._applySupportedServices(parsed);
            return parsed;
          })
          .catch(() => {
            // Legacy firmware without /api/services/supported: fall back to probing all services.
            const fallback = gw.parseSupportedServices(null);
            if (!this._stopped) this._applySupportedServices(fallback);
            return fallback;
          });

    return probe.then((cap) => {
      if (this._stopped || !cap) return;
      const tasks = [];
      if (cap.hasCam) {
        tasks.push(
          oih.device
            .json('/api/services/espcam', { timeout: 8000 })
            .then((s) => {
              if (this._stopped || !s || typeof s !== 'object') return;
              this._applyCamState(s, true);
            })
            .catch(() => {
              if (this._stopped) return;
              if (!this.data.camLoaded) {
                this.setData({ camLoaded: true, camSupported: false });
              }
            }),
        );
      }
      if (cap.hasNas) {
        tasks.push(
          oih.device
            .json('/api/services/nas', { timeout: 8000 })
            .then((s) => {
              if (this._stopped || !s || typeof s !== 'object') return;
              this._applyNasState(s, true);
            })
            .catch(() => {
              if (this._stopped) return;
              if (!this.data.nasLoaded) {
                this.setData({ nasLoaded: true, nasSupported: false });
              }
            }),
        );
      }
      if (cap.hasZb) {
        tasks.push(
          oih.device
            .json('/api/services/zbthread', { timeout: 8000 })
            .then((s) => {
              if (this._stopped || !s || typeof s !== 'object') return;
              this._applyZbState(s, true);
            })
            .catch(() => {
              if (this._stopped) return;
              if (!this.data.zbLoaded) {
                this.setData({ zbLoaded: true, zbSupported: false });
              }
            }),
        );
      }
      return Promise.all(tasks);
    });
  },

  _applyCamState(s, syncForm) {
    if (Array.isArray(s.presets)) {
      this._camPresets = s.presets;
    }
    const presets = Array.isArray(this._camPresets) ? this._camPresets : [];
    const ids = presets.map((p) => p.id).concat(['custom']);
    const labels = presets.map((p) => p.label).concat([this._t.camCustom]);
    const patch = {
      camLoaded: true,
      camSupported: Boolean(s.supported),
      camRunning: Boolean(s.running),
      camSensor: s.sensor || '',
      camModel: s.model || 'cloud.iothub.devices.espcam',
      camPresetIds: ids,
      camPresetLabels: labels,
      camError: s.error ? gw.translateServerMessage(s.error, oih.locale) : '',
    };
    if (syncForm && s.config && typeof s.config === 'object') {
      const cfg = s.config;
      const idx = ids.indexOf(cfg.preset || 'custom');
      patch.camEnabled = Boolean(cfg.enabled);
      patch.camName = cfg.name || '';
      patch.camPort = String(cfg.port || 8081);
      patch.camXclk = String(cfg.xclk_hz || 20000000);
      patch.camPresetIndex = idx >= 0 ? idx : ids.length - 1;
      patch.camPinItems = this._pinItemsFromObj(cfg.pins);
    }
    this.setData(patch);
  },

  onCamEnabledChange(event) {
    this.setData({ camEnabled: Boolean(event.detail.value) });
  },

  onCamNameInput(event) {
    this.setData({ camName: event.detail.value });
  },

  onCamPortInput(event) {
    this.setData({ camPort: event.detail.value });
  },

  onCamXclkInput(event) {
    this.setData({ camXclk: event.detail.value });
  },

  onCamPresetChange(event) {
    const idx = Number(event.detail.value) || 0;
    const id = this.data.camPresetIds[idx] || 'custom';
    const presets = Array.isArray(this._camPresets) ? this._camPresets : [];
    const found = presets.find((p) => p.id === id);
    const patch = { camPresetIndex: idx };
    if (found && found.pins) {
      patch.camPinItems = this._pinItemsFromObj(found.pins);
    }
    this.setData(patch);
  },

  onToggleCamPins() {
    this.setData({ camPinsExpanded: !this.data.camPinsExpanded });
  },

  onCamPinInput(event) {
    const key = event.currentTarget.dataset.key;
    const val = event.detail.value;
    const next = this.data.camPinItems.map((item) =>
      item.key === key ? Object.assign({}, item, { value: val }) : item,
    );
    const customIdx = this.data.camPresetIds.indexOf('custom');
    const patch = { camPinItems: next };
    if (customIdx >= 0) patch.camPresetIndex = customIdx;
    this.setData(patch);
  },

  onSaveCam() {
    if (this.data.camSaving) return;
    const pins = {};
    for (let i = 0; i < this.data.camPinItems.length; i += 1) {
      const it = this.data.camPinItems[i];
      const n = parseInt(String(it.value).trim(), 10);
      pins[it.key] = Number.isFinite(n) ? n : -1;
    }
    const preset = this.data.camPresetIds[this.data.camPresetIndex] || 'custom';
    const payload = JSON.stringify({
      enabled: Boolean(this.data.camEnabled),
      name: String(this.data.camName || '').trim(),
      port: parseInt(String(this.data.camPort || '8081'), 10),
      preset,
      xclk_hz: parseInt(String(this.data.camXclk || '20000000'), 10),
      pins,
    });
    this.setData({ camSaving: true, camMsg: '', camError: '' });
    oih.device
      .request('/api/services/espcam', {
        method: 'POST',
        data: payload,
        dataType: 'text',
        timeout: 20000,
        header: this._authHeaders({ 'content-type': 'application/json' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        const raw = typeof res.data === 'string' ? res.data : '';
        if (status === 401) {
          oih.ui.toast(this._t.authRequired, { error: true });
          this.setData({ camSaving: false, camError: this._t.authRequired });
          return;
        }
        if (status < 200 || status >= 300) {
          const msg = gw.translateServerMessage(raw, oih.locale) || this._t.unreachable;
          this.setData({ camSaving: false, camError: msg });
          oih.ui.toast(msg, { error: true });
          return;
        }
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) {}
        this.setData({ camSaving: false, camMsg: parsed && parsed.error ? '' : this._t.camSaved });
        if (parsed) this._applyCamState(parsed, true);
        if (!parsed || !parsed.error) oih.ui.toast(this._t.camSaved);
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ camSaving: false, camError: errorMessage(error, this._t) });
      });
  },

  // ---------------- Built-in Services (Mini NAS) ----------------

  _applyNasState(s, syncForm) {
    if (Array.isArray(s.presets)) this._nasPresets = s.presets;
    if (Array.isArray(s.backends)) this._nasBackends = s.backends;
    const presets = Array.isArray(this._nasPresets) ? this._nasPresets : [];
    const backends = Array.isArray(this._nasBackends) && this._nasBackends.length
      ? this._nasBackends
      : ['sd_spi'];
    const pIds = presets.map((p) => p.id).concat(['custom']);
    const pLabels = presets.map((p) => p.label).concat([this._t.camCustom]);
    const bLabels = backends.map((b) => NAS_BACKEND_LABELS[b] || b);

    let mountText = this._t.nasUnmounted;
    if (s.mounted) {
      const cap = s.total_bytes ? ` (${gw.formatBytes(s.used_bytes || 0)} / ${gw.formatBytes(s.total_bytes)})` : '';
      mountText = (s.label ? `${this._t.nasMounted} · ${s.label}` : this._t.nasMounted) + cap;
    } else if (s.waiting_usb) {
      mountText = this._t.nasWaitingUsb;
    }

    const patch = {
      nasLoaded: true,
      nasSupported: Boolean(s.supported),
      nasRunning: Boolean(s.running),
      nasMountText: mountText,
      nasModel: s.model || 'cloud.iothub.services.mini-nas',
      nasPresetIds: pIds,
      nasPresetLabels: pLabels,
      nasBackendIds: backends,
      nasBackendLabels: bLabels,
      nasError: s.error ? gw.translateServerMessage(s.error, oih.locale) : '',
    };
    if (syncForm && s.config && typeof s.config === 'object') {
      const cfg = s.config;
      const pIdx = pIds.indexOf(cfg.preset || 'custom');
      const bIdx = backends.indexOf(cfg.backend || 'sd_spi');
      patch.nasEnabled = Boolean(cfg.enabled);
      patch.nasReadOnly = Boolean(cfg.read_only);
      patch.nasName = cfg.name || '';
      patch.nasPort = String(cfg.port || 8082);
      patch.nasFreq = String(cfg.max_freq_khz || 20000);
      patch.nasPresetIndex = pIdx >= 0 ? pIdx : pIds.length - 1;
      patch.nasBackendIndex = bIdx >= 0 ? bIdx : 0;
      patch.nasPinItems = this._pinItemsFromObj(cfg.pins, NAS_PIN_KEYS);
    }
    this.setData(patch);
  },

  onNasEnabledChange(event) {
    this.setData({ nasEnabled: Boolean(event.detail.value) });
  },

  onNasReadOnlyChange(event) {
    this.setData({ nasReadOnly: Boolean(event.detail.value) });
  },

  onNasNameInput(event) {
    this.setData({ nasName: event.detail.value });
  },

  onNasPortInput(event) {
    this.setData({ nasPort: event.detail.value });
  },

  onNasFreqInput(event) {
    this.setData({ nasFreq: event.detail.value });
  },

  onNasPresetChange(event) {
    const idx = Number(event.detail.value) || 0;
    const id = this.data.nasPresetIds[idx] || 'custom';
    const presets = Array.isArray(this._nasPresets) ? this._nasPresets : [];
    const found = presets.find((p) => p.id === id);
    const patch = { nasPresetIndex: idx };
    if (found) {
      const bIdx = this.data.nasBackendIds.indexOf(found.backend);
      if (bIdx >= 0) patch.nasBackendIndex = bIdx;
      if (found.pins) patch.nasPinItems = this._pinItemsFromObj(found.pins, NAS_PIN_KEYS);
    }
    this.setData(patch);
  },

  onNasBackendChange(event) {
    const idx = Number(event.detail.value) || 0;
    const customIdx = this.data.nasPresetIds.indexOf('custom');
    const patch = { nasBackendIndex: idx };
    if (customIdx >= 0) patch.nasPresetIndex = customIdx;
    this.setData(patch);
  },

  onToggleNasPins() {
    this.setData({ nasPinsExpanded: !this.data.nasPinsExpanded });
  },

  onNasPinInput(event) {
    const key = event.currentTarget.dataset.key;
    const val = event.detail.value;
    const next = this.data.nasPinItems.map((item) =>
      item.key === key ? Object.assign({}, item, { value: val }) : item,
    );
    const customIdx = this.data.nasPresetIds.indexOf('custom');
    const patch = { nasPinItems: next };
    if (customIdx >= 0) patch.nasPresetIndex = customIdx;
    this.setData(patch);
  },

  onSaveNas() {
    if (this.data.nasSaving) return;
    const pins = {};
    for (let i = 0; i < this.data.nasPinItems.length; i += 1) {
      const it = this.data.nasPinItems[i];
      const n = parseInt(String(it.value).trim(), 10);
      pins[it.key] = Number.isFinite(n) ? n : -1;
    }
    const preset = this.data.nasPresetIds[this.data.nasPresetIndex] || 'custom';
    const backend = this.data.nasBackendIds[this.data.nasBackendIndex] || 'sd_spi';
    const payload = JSON.stringify({
      enabled: Boolean(this.data.nasEnabled),
      read_only: Boolean(this.data.nasReadOnly),
      name: String(this.data.nasName || '').trim(),
      port: parseInt(String(this.data.nasPort || '8082'), 10),
      preset,
      backend,
      max_freq_khz: parseInt(String(this.data.nasFreq || '20000'), 10),
      pins,
    });
    this.setData({ nasSaving: true, nasMsg: '', nasError: '' });
    oih.device
      .request('/api/services/nas', {
        method: 'POST',
        data: payload,
        dataType: 'text',
        timeout: 20000,
        header: this._authHeaders({ 'content-type': 'application/json' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        const raw = typeof res.data === 'string' ? res.data : '';
        if (status === 401) {
          oih.ui.toast(this._t.authRequired, { error: true });
          this.setData({ nasSaving: false, nasError: this._t.authRequired });
          return;
        }
        if (status < 200 || status >= 300) {
          const msg = gw.translateServerMessage(raw, oih.locale) || this._t.unreachable;
          this.setData({ nasSaving: false, nasError: msg });
          oih.ui.toast(msg, { error: true });
          return;
        }
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) {}
        this.setData({ nasSaving: false, nasMsg: parsed && parsed.error ? '' : this._t.camSaved });
        if (parsed) this._applyNasState(parsed, true);
        if (!parsed || !parsed.error) oih.ui.toast(this._t.camSaved);
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ nasSaving: false, nasError: errorMessage(error, this._t) });
      });
  },

  // ---------------- Built-in Services (ZigBee / Thread Gateway) ----------------

  _applyZbState(s, syncForm) {
    if (Array.isArray(s.presets)) this._zbPresets = s.presets;
    if (Array.isArray(s.backends)) this._zbBackends = s.backends;
    if (Array.isArray(s.protocols)) this._zbProtos = s.protocols;
    if (Array.isArray(s.radio_types)) this._zbRadios = s.radio_types;

    const presets = Array.isArray(this._zbPresets) ? this._zbPresets : [];
    const backends = Array.isArray(this._zbBackends) && this._zbBackends.length
      ? this._zbBackends
      : ['uart_bridge'];
    const protos = Array.isArray(this._zbProtos) && this._zbProtos.length
      ? this._zbProtos
      : ['zigbee', 'thread', 'multipan'];
    const radios = Array.isArray(this._zbRadios) && this._zbRadios.length
      ? this._zbRadios
      : ['spinel', 'znp', 'ezsp', 'deconz'];

    const pIds = presets.map((p) => p.id).concat(['custom']);
    const pLabels = presets.map((p) => p.label).concat([this._t.camCustom]);
    const bLabels = backends.map((b) => ZB_BACKEND_LABELS[b] || b);
    const prLabels = protos.map((p) => ZB_PROTO_LABELS[p] || p);
    const rLabels = radios.map((r) => ZB_RADIO_LABELS[r] || r);

    const clientText = s.client_connected
      ? (s.client_ip || this._t.online)
      : this._t.zbNoClient;
    let trafficText = `TX ${gw.formatBytes(s.tx_bytes || 0)} · RX ${gw.formatBytes(s.rx_bytes || 0)}`;
    if (s.native_154) {
      trafficText += ` (${s.tx_frames || 0}/${s.rx_frames || 0} f)`;
    }

    const patch = {
      zbLoaded: true,
      zbSupported: Boolean(s.supported),
      zbRunning: Boolean(s.running),
      zbEui64: s.eui64 || '',
      zbConnectUri: s.connect_uri || '',
      zbClientText: clientText,
      zbTrafficText: trafficText,
      zbPresetIds: pIds,
      zbPresetLabels: pLabels,
      zbBackendIds: backends,
      zbBackendLabels: bLabels,
      zbProtoIds: protos,
      zbProtoLabels: prLabels,
      zbRadioIds: radios,
      zbRadioLabels: rLabels,
      zbError: s.error ? gw.translateServerMessage(s.error, oih.locale) : '',
    };

    if (syncForm && s.config && typeof s.config === 'object') {
      const cfg = s.config;
      const pIdx = pIds.indexOf(cfg.preset || 'custom');
      const bIdx = backends.indexOf(cfg.backend || 'uart_bridge');
      const prIdx = protos.indexOf(cfg.protocol || 'zigbee');
      const rIdx = radios.indexOf(cfg.radio_type || 'znp');
      const baudIdx = ZB_BAUD_OPTIONS.indexOf(String(cfg.baud_rate || 115200));
      const flowIdx = ZB_FLOW_IDS.indexOf(cfg.flow_ctrl || 'none');
      const chosenBackend = backends[bIdx >= 0 ? bIdx : 0];
      patch.zbEnabled = Boolean(cfg.enabled);
      patch.zbName = cfg.name || '';
      patch.zbPort = String(cfg.port || 6638);
      patch.zbPresetIndex = pIdx >= 0 ? pIdx : pIds.length - 1;
      patch.zbBackendIndex = bIdx >= 0 ? bIdx : 0;
      patch.zbIsNative = chosenBackend === 'native_rcp';
      patch.zbProtoIndex = prIdx >= 0 ? prIdx : 0;
      patch.zbRadioIndex = rIdx >= 0 ? rIdx : 0;
      patch.zbChannel = String(cfg.channel != null ? cfg.channel : 15);
      patch.zbTxPower = String(cfg.tx_power != null ? cfg.tx_power : 20);
      patch.zbPanId = cfg.pan_id || '0x1A62';
      patch.zbBaudIndex = baudIdx >= 0 ? baudIdx : 2;
      patch.zbFlowIndex = flowIdx >= 0 ? flowIdx : 0;
      patch.zbPinItems = this._pinItemsFromObj(cfg.pins, ZB_PIN_KEYS);
    }
    this.setData(patch);
  },

  onCopyZbUri() {
    if (!this.data.zbConnectUri) return;
    oih.ui.copy(this.data.zbConnectUri).then(() => oih.ui.toast(this._t.copied)).catch(() => {});
  },

  onZbEnabledChange(event) {
    this.setData({ zbEnabled: Boolean(event.detail.value) });
  },

  onZbNameInput(event) {
    this.setData({ zbName: event.detail.value });
  },

  onZbPortInput(event) {
    this.setData({ zbPort: event.detail.value });
  },

  onZbChannelInput(event) {
    this.setData({ zbChannel: event.detail.value });
  },

  onZbTxPowerInput(event) {
    this.setData({ zbTxPower: event.detail.value });
  },

  onZbPanIdInput(event) {
    this.setData({ zbPanId: event.detail.value });
  },

  onZbPresetChange(event) {
    const idx = Number(event.detail.value) || 0;
    const id = this.data.zbPresetIds[idx] || 'custom';
    const presets = Array.isArray(this._zbPresets) ? this._zbPresets : [];
    const found = presets.find((p) => p.id === id);
    const patch = { zbPresetIndex: idx };
    if (found) {
      const bIdx = this.data.zbBackendIds.indexOf(found.backend);
      if (bIdx >= 0) {
        patch.zbBackendIndex = bIdx;
        patch.zbIsNative = found.backend === 'native_rcp';
      }
      const prIdx = this.data.zbProtoIds.indexOf(found.protocol);
      if (prIdx >= 0) patch.zbProtoIndex = prIdx;
      const rIdx = this.data.zbRadioIds.indexOf(found.radio_type);
      if (rIdx >= 0) patch.zbRadioIndex = rIdx;
      const baudIdx = ZB_BAUD_OPTIONS.indexOf(String(found.baud_rate || 115200));
      if (baudIdx >= 0) patch.zbBaudIndex = baudIdx;
      const flowIdx = ZB_FLOW_IDS.indexOf(found.flow_ctrl || 'none');
      if (flowIdx >= 0) patch.zbFlowIndex = flowIdx;
      if (found.pins) patch.zbPinItems = this._pinItemsFromObj(found.pins, ZB_PIN_KEYS);
    }
    this.setData(patch);
  },

  onZbBackendChange(event) {
    const idx = Number(event.detail.value) || 0;
    const backend = this.data.zbBackendIds[idx] || 'uart_bridge';
    const customIdx = this.data.zbPresetIds.indexOf('custom');
    const patch = { zbBackendIndex: idx, zbIsNative: backend === 'native_rcp' };
    if (customIdx >= 0) patch.zbPresetIndex = customIdx;
    this.setData(patch);
  },

  onZbProtoChange(event) {
    this.setData({ zbProtoIndex: Number(event.detail.value) || 0 });
  },

  onZbRadioChange(event) {
    this.setData({ zbRadioIndex: Number(event.detail.value) || 0 });
  },

  onZbBaudChange(event) {
    this.setData({ zbBaudIndex: Number(event.detail.value) || 0 });
  },

  onZbFlowChange(event) {
    this.setData({ zbFlowIndex: Number(event.detail.value) || 0 });
  },

  onToggleZbPins() {
    this.setData({ zbPinsExpanded: !this.data.zbPinsExpanded });
  },

  onZbPinInput(event) {
    const key = event.currentTarget.dataset.key;
    const val = event.detail.value;
    const next = this.data.zbPinItems.map((item) =>
      item.key === key ? Object.assign({}, item, { value: val }) : item,
    );
    const customIdx = this.data.zbPresetIds.indexOf('custom');
    const patch = { zbPinItems: next };
    if (customIdx >= 0) patch.zbPresetIndex = customIdx;
    this.setData(patch);
  },

  onPickZbChan(event) {
    const ch = event.currentTarget.dataset.ch;
    if (ch != null) this.setData({ zbChannel: String(ch) });
  },

  onScanZbChannels() {
    if (this.data.zbScanning) return;
    this.setData({ zbScanning: true, zbError: '' });
    oih.device
      .json('/api/services/zbthread/scan', { timeout: 15000 })
      .then((d) => {
        if (this._stopped) return;
        const best = Number(d && d.recommended) || 15;
        const list = (Array.isArray(d && d.channels) ? d.channels : []).map((c) => ({
          channel: c.channel,
          rssi: c.rssi,
          best: c.channel === best,
        }));
        this.setData({
          zbScanning: false,
          zbScanChannels: list,
          zbScanBest: best,
          zbScanBestRssi: d && d.best_rssi != null ? d.best_rssi : -100,
        });
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ zbScanning: false, zbError: errorMessage(error, this._t) });
      });
  },

  onResetZb() {
    this.setData({ zbMsg: '', zbError: '' });
    oih.device
      .request('/api/services/zbthread/reset', {
        method: 'POST',
        data: '{}',
        dataType: 'text',
        timeout: 10000,
        header: this._authHeaders({ 'content-type': 'application/json' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        const raw = typeof res.data === 'string' ? res.data : '';
        if (status === 401) {
          oih.ui.toast(this._t.authRequired, { error: true });
          this.setData({ zbError: this._t.authRequired });
          return;
        }
        const msg = gw.translateServerMessage(raw, oih.locale);
        if (status >= 200 && status < 300) {
          this.setData({ zbMsg: msg || this._t.zbReset });
          oih.ui.toast(msg || this._t.zbReset);
        } else {
          this.setData({ zbError: msg || this._t.unreachable });
          oih.ui.toast(msg || this._t.unreachable, { error: true });
        }
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ zbError: errorMessage(error, this._t) });
      });
  },

  onSaveZb() {
    if (this.data.zbSaving) return;
    const pins = {};
    for (let i = 0; i < this.data.zbPinItems.length; i += 1) {
      const it = this.data.zbPinItems[i];
      const n = parseInt(String(it.value).trim(), 10);
      pins[it.key] = Number.isFinite(n) ? n : -1;
    }
    const preset = this.data.zbPresetIds[this.data.zbPresetIndex] || 'custom';
    const backend = this.data.zbBackendIds[this.data.zbBackendIndex] || 'uart_bridge';
    const protocol = this.data.zbProtoIds[this.data.zbProtoIndex] || 'zigbee';
    const radioType = this.data.zbRadioIds[this.data.zbRadioIndex] || 'znp';
    const baudRate = parseInt(ZB_BAUD_OPTIONS[this.data.zbBaudIndex] || '115200', 10);
    const flowCtrl = ZB_FLOW_IDS[this.data.zbFlowIndex] || 'none';
    const payload = JSON.stringify({
      enabled: Boolean(this.data.zbEnabled),
      name: String(this.data.zbName || '').trim(),
      port: parseInt(String(this.data.zbPort || '6638'), 10),
      preset,
      backend,
      protocol,
      radio_type: radioType,
      channel: parseInt(String(this.data.zbChannel || '15'), 10),
      tx_power: parseInt(String(this.data.zbTxPower || '20'), 10),
      pan_id: String(this.data.zbPanId || '0x1A62').trim(),
      baud_rate: baudRate,
      flow_ctrl: flowCtrl,
      pins,
    });
    this.setData({ zbSaving: true, zbMsg: '', zbError: '' });
    oih.device
      .request('/api/services/zbthread', {
        method: 'POST',
        data: payload,
        dataType: 'text',
        timeout: 20000,
        header: this._authHeaders({ 'content-type': 'application/json' }),
      })
      .then((res) => {
        if (this._stopped) return;
        const status = res.statusCode || 0;
        const raw = typeof res.data === 'string' ? res.data : '';
        if (status === 401) {
          oih.ui.toast(this._t.authRequired, { error: true });
          this.setData({ zbSaving: false, zbError: this._t.authRequired });
          return;
        }
        if (status < 200 || status >= 300) {
          const msg = gw.translateServerMessage(raw, oih.locale) || this._t.unreachable;
          this.setData({ zbSaving: false, zbError: msg });
          oih.ui.toast(msg, { error: true });
          return;
        }
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch (_) {}
        this.setData({ zbSaving: false, zbMsg: parsed && parsed.error ? '' : this._t.camSaved });
        if (parsed) this._applyZbState(parsed, true);
        if (!parsed || !parsed.error) oih.ui.toast(this._t.camSaved);
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ zbSaving: false, zbError: errorMessage(error, this._t) });
      });
  },

  // ---------------- Access Logs ----------------

  onRefreshLogs() {
    this.refreshLogs();
  },

  refreshLogs() {
    this.setData({ logsLoading: true });
    return oih.device
      .json('/api/access-log?limit=50', { timeout: 8000 })
      .then((res) => {
        if (this._stopped) return;
        const raw = res && Array.isArray(res.entries) ? res.entries : [];
        const logs = raw.map((e, idx) => ({
          idx,
          type: e.type || '',
          target: e.target || '',
          ok: Boolean(e.ok),
          error: e.error || '',
          count: e.count || 1,
          timeText: gw.formatTimestamp(e.time),
        }));
        this.setData({ logs, logsLoading: false });
      })
      .catch(() => {
        if (this._stopped) return;
        this.setData({ logsLoading: false });
      });
  },
});
