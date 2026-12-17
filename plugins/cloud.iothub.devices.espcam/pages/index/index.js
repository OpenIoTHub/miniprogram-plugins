const oih = require('../../utils/oih.js');
const cam = require('../../utils/cam.js');
const text = require('../../utils/text.js');

function buildTexts() {
  const out = {};
  const keys = Object.keys(text.texts);
  for (let i = 0; i < keys.length; i += 1) {
    out[keys[i]] = oih.localize(text.texts[keys[i]]);
  }
  return out;
}

function localizedLabels(list) {
  return list.map((item) => oih.localize({ en: item.en, zh: item.zh }));
}

function errorMessage(error, t) {
  const msg = error && error.message ? String(error.message) : '';
  if (!msg || msg === 'unreachable') return t.unreachable;
  return msg;
}

Page({
  data: {
    style: '',
    t: {},
    error: '',
    loaded: false,

    playing: true,
    frameSrc: '',
    sensorName: '',
    resLabel: '',
    frameSizeText: '',
    fpsText: '',

    intervalLabels: [],
    intervalIndex: 1, // default 500ms for smooth balanced remote + LAN preview

    hasLed: false,
    ledIntensity: 0,

    frameSizeLabels: cam.FRAME_SIZES.map((f) => f.label),
    frameSizeIndex: 11,
    quality: 12,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    effectLabels: [],
    effectIndex: 0,
    wbLabels: [],
    wbIndex: 0,
    hmirror: false,
    vflip: false,
    awb: true,
    aec: true,
    agc: true,
    lenc: true,
    colorbar: false,
  },

  onLoad(query) {
    this._ready = false;
    this._visible = true;
    this._stopped = false;
    this._capturing = false;
    this._timer = null;
    this._lastFrameAt = 0;
    this._lastFrameBytes = null;

    oih
      .ready(query)
      .then(() => {
        if (this._stopped) return;
        this._ready = true;
        const t = buildTexts();
        this._t = t;
        const title = (oih.endpoint && oih.endpoint.name) || t.title;
        oih.ui.setTitle(title).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          t,
          intervalLabels: localizedLabels(cam.INTERVAL_OPTIONS),
          effectLabels: localizedLabels(cam.SPECIAL_EFFECTS),
          wbLabels: localizedLabels(cam.WB_MODES),
        });
        return this.refreshStatus();
      })
      .then(() => {
        if (this._stopped || !this._ready) return;
        this._captureNext();
      })
      .catch((error) => {
        const t = buildTexts();
        this._t = t;
        this.setData({ t, error: errorMessage(error, t), loaded: true });
      });
  },

  onShow() {
    this._visible = true;
    if (this._ready && !this._stopped && this.data.playing) {
      this._scheduleNext(100);
    }
  },

  onHide() {
    this._visible = false;
    this._clearTimer();
  },

  onUnload() {
    this._stopped = true;
    this._visible = false;
    this._clearTimer();
  },

  onPullDownRefresh() {
    const work = this._ready
      ? this.refreshStatus().then(() => this._captureOnce())
      : Promise.resolve();
    work.then(
      () => wx.stopPullDownRefresh(),
      () => wx.stopPullDownRefresh(),
    );
  },

  _clearTimer() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  },

  _scheduleNext(delayMs) {
    this._clearTimer();
    if (this._stopped || !this._visible || !this.data.playing) return;
    const opt = cam.INTERVAL_OPTIONS[this.data.intervalIndex] || cam.INTERVAL_OPTIONS[1];
    const wait = delayMs != null ? delayMs : opt.ms;
    this._timer = setTimeout(() => {
      this._timer = null;
      this._captureNext();
    }, wait);
  },

  refreshStatus() {
    return oih.device
      .json('/status', { timeout: 8000 })
      .then((s) => {
        if (this._stopped || !s || typeof s !== 'object') return;
        this._applyStatus(s);
      })
      .catch((error) => {
        if (this._stopped) return;
        this.setData({ error: errorMessage(error, this._t), loaded: true });
      });
  },

  _applyStatus(s) {
    const fsIdx = cam.frameSizeIndex(s.framesize);
    this.setData({
      error: '',
      loaded: true,
      sensorName: s.sensor_name || '',
      resLabel: cam.frameSizeLabel(s.framesize),
      hasLed: Boolean(s.has_led),
      ledIntensity: Number(s.led_intensity) || 0,
      frameSizeIndex: fsIdx,
      quality: s.quality != null ? Number(s.quality) : 12,
      brightness: Number(s.brightness) || 0,
      contrast: Number(s.contrast) || 0,
      saturation: Number(s.saturation) || 0,
      effectIndex: Math.max(0, Math.min(cam.SPECIAL_EFFECTS.length - 1, Number(s.special_effect) || 0)),
      wbIndex: Math.max(0, Math.min(cam.WB_MODES.length - 1, Number(s.wb_mode) || 0)),
      hmirror: Boolean(s.hmirror),
      vflip: Boolean(s.vflip),
      awb: s.awb != null ? Boolean(s.awb) : true,
      aec: s.aec != null ? Boolean(s.aec) : true,
      agc: s.agc != null ? Boolean(s.agc) : true,
      lenc: s.lenc != null ? Boolean(s.lenc) : true,
      colorbar: Boolean(s.colorbar),
    });
  },

  _captureOnce() {
    if (this._stopped || this._capturing) return Promise.resolve();
    this._capturing = true;
    return oih.device
      .request('/capture', {
        method: 'GET',
        responseType: 'arraybuffer',
        timeout: 12000,
      })
      .then((res) => {
        this._capturing = false;
        if (this._stopped) return;
        if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
          this.setData({ error: this._t.unreachable });
          return;
        }
        const bytes = cam.toUint8Array(res.data);
        const url = cam.jpegDataUrl(bytes);
        if (!url) return;
        this._lastFrameBytes = bytes;
        const now = Date.now();
        let fpsText = this.data.fpsText;
        if (this._lastFrameAt > 0 && now > this._lastFrameAt) {
          const fps = 1000 / (now - this._lastFrameAt);
          fpsText = fps >= 10 ? Math.round(fps) + ' fps' : fps.toFixed(1) + ' fps';
        }
        this._lastFrameAt = now;
        this.setData({
          error: '',
          frameSrc: url,
          frameSizeText: cam.formatKb(bytes.length),
          fpsText,
        });
      })
      .catch((error) => {
        this._capturing = false;
        if (this._stopped) return;
        this.setData({ error: errorMessage(error, this._t) });
      });
  },

  _captureNext() {
    if (this._stopped || !this._visible || !this.data.playing) return;
    this._captureOnce().then(() => {
      this._scheduleNext();
    });
  },

  onTogglePlay() {
    const next = !this.data.playing;
    this.setData({ playing: next });
    if (next) {
      this._lastFrameAt = 0;
      this._captureNext();
    } else {
      this._clearTimer();
      this.setData({ fpsText: '' });
    }
  },

  onSnapshot() {
    this._captureOnce();
  },

  onSavePhoto() {
    const bytes = this._lastFrameBytes;
    const fsMgr = typeof wx.getFileSystemManager === 'function' ? wx.getFileSystemManager() : null;
    const saveAlbum = wx.saveImageToPhotosAlbum;
    const userDir = wx.env && wx.env.USER_DATA_PATH;
    if (!bytes || !fsMgr || typeof fsMgr.writeFile !== 'function' || typeof saveAlbum !== 'function' || !userDir) {
      oih.ui.toast(this._t.saveUnsupported, { error: true });
      return;
    }
    const filePath = `${userDir}/espcam_${Date.now()}.jpg`;
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    fsMgr.writeFile({
      filePath,
      data: buf,
      success: () => {
        saveAlbum({
          filePath,
          success: () => oih.ui.toast(this._t.saved),
          fail: (err) => oih.ui.toast((err && err.errMsg) || this._t.saveUnsupported, { error: true }),
        });
      },
      fail: (err) => oih.ui.toast((err && err.errMsg) || this._t.saveUnsupported, { error: true }),
    });
  },

  onIntervalChange(event) {
    const idx = Number(event.detail.value) || 0;
    this.setData({ intervalIndex: idx });
    if (this.data.playing) this._scheduleNext(80);
  },

  // ---------------- Camera Controls ----------------

  _sendControl(name, val) {
    return oih.device
      .json('/control', {
        method: 'POST',
        header: { 'content-type': 'application/json' },
        data: { var: name, val: Number(val) },
        timeout: 8000,
      })
      .then((s) => {
        if (this._stopped) return;
        if (s && typeof s === 'object') this._applyStatus(s);
        if (!this.data.playing) this._captureOnce();
      })
      .catch((error) => {
        if (this._stopped) return;
        oih.ui.toast(errorMessage(error, this._t), { error: true });
      });
  },

  onLedSlider(event) {
    const val = Number(event.detail.value) || 0;
    this.setData({ ledIntensity: val });
    this._sendControl('led_intensity', val);
  },

  onLedQuick(event) {
    const val = Number(event.currentTarget.dataset.val) || 0;
    this.setData({ ledIntensity: val });
    this._sendControl('led_intensity', val);
  },

  onFrameSizeChange(event) {
    const idx = Number(event.detail.value) || 0;
    const item = cam.FRAME_SIZES[idx];
    if (!item) return;
    this.setData({ frameSizeIndex: idx, resLabel: item.label });
    this._sendControl('framesize', item.val);
  },

  onSliderControl(event) {
    const name = event.currentTarget.dataset.var;
    const val = Number(event.detail.value);
    if (!name || !Number.isFinite(val)) return;
    const patch = {};
    patch[name] = val;
    this.setData(patch);
    this._sendControl(name, val);
  },

  onEffectChange(event) {
    const idx = Number(event.detail.value) || 0;
    this.setData({ effectIndex: idx });
    this._sendControl('special_effect', cam.SPECIAL_EFFECTS[idx].val);
  },

  onWbChange(event) {
    const idx = Number(event.detail.value) || 0;
    this.setData({ wbIndex: idx });
    this._sendControl('wb_mode', cam.WB_MODES[idx].val);
  },

  onSwitchControl(event) {
    const name = event.currentTarget.dataset.var;
    const checked = Boolean(event.detail.value);
    if (!name) return;
    const patch = {};
    patch[name] = checked;
    this.setData(patch);
    this._sendControl(name, checked ? 1 : 0);
  },
});
