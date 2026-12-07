'use strict';

// HTTP and TCP helpers for the official OpenIoTHub device mini programs.
//
// Copy this file to utils/device.js unchanged. It builds the same query
// strings as the app's former device pages and parses the same status JSON.
// It does not talk to wx itself except downloadFirmware, which the firmware
// update dialog calls; tests drive the rest with a fake oih.device.request.

const DEFAULT_TIMEOUT_MS = 2000;
const TC1_TIMEOUT_MS = 6000;
const POLL_MS = 3000;
const TC1_POLL_MS = 5000;
const TC1_SLOTS = 6;
const OTA_DOWNLOAD_MS = 120000;
const OTA_UPLOAD_MS = 180000;

const DC1_SWITCHES = ['logLed', 'wifiLed', 'plugin7', 'plugin6', 'plugin5', 'plugin4'];
const DC1_READINGS = [
  'Voltage',
  'Current',
  'ActivePower',
  'ApparentPower',
  'ReactivePower',
  'PowerFactor',
  'Energy',
];

// WS2812FX effect names, in the firmware's order. The `m` parameter is the index.
const EFFECTS = [
  'Static',
  'Blink',
  'Breath',
  'Color Wipe',
  'Color Wipe Inverse',
  'Color Wipe Reverse',
  'Color Wipe Reverse Inverse',
  'Color Wipe Random',
  'Random Color',
  'Single Dynamic',
  'Multi Dynamic',
  'Rainbow',
  'Rainbow Cycle',
  'Scan',
  'Dual Scan',
  'Fade',
  'Theater Chase',
  'Theater Chase Rainbow',
  'Running Lights',
  'Twinkle',
  'Twinkle Random',
  'Twinkle Fade',
  'Twinkle Fade Random',
  'Sparkle',
  'Flash Sparkle',
  'Hyper Sparkle',
  'Strobe',
  'Strobe Rainbow',
  'Multi Strobe',
  'Blink Rainbow',
  'Chase White',
  'Chase Color',
  'Chase Random',
  'Chase Rainbow',
  'Chase Flash',
  'Chase Flash Random',
  'Chase Rainbow White',
  'Chase Blackout',
  'Chase Blackout Rainbow',
  'Color Sweep Random',
  'Running Color',
  'Running Red Blue',
  'Running Random',
  'Larson Scanner',
  'Comet',
  'Fireworks',
  'Fireworks Random',
  'Merry Christmas',
  'Fire Flicker',
  'Fire Flicker (soft)',
  'Fire Flicker (intense)',
  'Circus Combustus',
  'Halloween',
  'Bicolor Chase',
  'Tricolor Chase',
  'ICU',
  'Custom 0',
  'Custom 1',
  'Custom 2',
  'Custom 3',
];

const TEXTS = {
  loading: { en: 'Loading…', zh: '正在读取…' },
  unreachable: { en: 'The device did not respond', zh: '设备没有响应' },
  retry: { en: 'Retry', zh: '重试' },
  rename: { en: 'Setting name', zh: '设置名称' },
  renameEmpty: { en: 'Please enter a new name', zh: '请输入新名称' },
  ota: { en: 'Upgrade firmware', zh: '升级固件' },
  firmwareUrl: { en: 'Firmware url', zh: '固件地址' },
  startOta: { en: 'Start OTA', zh: '开始升级' },
  otaDownloading: { en: 'Downloading firmware', zh: '正在下载固件' },
  otaUploading: { en: 'Uploading to the device', zh: '正在写入设备' },
  otaSuccess: { en: 'Firmware submitted. The device will restart.', zh: '固件已提交，设备将重启。' },
  otaFailed: { en: 'Firmware update failed', zh: '固件升级失败' },
  otaInvalid: { en: 'The firmware URL is invalid', zh: '固件地址无效' },
  cancel: { en: 'Cancel', zh: '取消' },
  close: { en: 'Close', zh: '关闭' },
  on: { en: 'On', zh: '开' },
  off: { en: 'Off', zh: '关' },
  details: { en: 'Device details', zh: '设备详情' },
};

function clampByte(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  if (number < 0) return 0;
  if (number > 255) return 255;
  return Math.round(number);
}

function formEncode(value) {
  // The previous device client used Dart's queryParameters, which encodes a space as "+".
  return encodeURIComponent(String(value)).replace(/%20/g, '+');
}

function withQuery(path, query) {
  const base = String(path || '/');
  const text = base.charAt(0) === '/' ? base : `/${base}`;
  if (!query) return text;
  const keys = Object.keys(query);
  if (keys.length === 0) return text;
  const parts = keys.map((key) => `${formEncode(key)}=${formEncode(query[key])}`);
  return `${text}?${parts.join('&')}`;
}

function isOnValue(value) {
  return Number(value) === 1;
}

function oneKeyOn(status) {
  return Boolean(status) && status.led === 'on';
}

function oneKeyCommand(on) {
  return { path: '/led', query: { status: on ? 'on' : 'off' } };
}

function dc1Switches(status) {
  const on = {};
  for (const key of DC1_SWITCHES) on[key] = isOnValue(status && status[key]);
  return on;
}

function dc1Readings(status) {
  const values = {};
  for (const key of DC1_READINGS) values[key] = status ? status[key] : undefined;
  return values;
}

function dc1Command(name, on) {
  if (!DC1_SWITCHES.includes(name)) throw new Error(`unknown DC1 switch ${name}`);
  return { path: '/switch', query: { [on ? 'on' : 'off']: name } };
}

function tc1Slots(status) {
  const slots = [];
  for (let i = 0; i < TC1_SLOTS; i += 1) slots.push(isOnValue(status && status[`slot${i}`]));
  return slots;
}

function tc1Power(status) {
  return status ? status.power : undefined;
}

function tc1Command(slots) {
  if (!Array.isArray(slots) || slots.length !== TC1_SLOTS) {
    throw new Error('TC1 writes all 6 sockets at once');
  }
  const query = {};
  for (let i = 0; i < TC1_SLOTS; i += 1) query[`slot${i}`] = slots[i] ? '1' : '0';
  return { path: '/switch', query };
}

function rfCommand(button) {
  if (button !== 'up' && button !== 'down') throw new Error('button must be up or down');
  // The path keeps the spelling of the firmware.
  return { path: '/botton', query: { status: button } };
}

function colorParam(red, green, blue) {
  const value = (clampByte(red) << 16) | (clampByte(green) << 8) | clampByte(blue);
  return value.toString(16);
}

function rgbaColorQuery(red, green, blue, brightness) {
  const query = { c: colorParam(red, green, blue) };
  if (brightness !== undefined && brightness !== null) query.b = String(clampByte(brightness));
  return { path: '/set', query };
}

function rgbaPowerQuery(on) {
  return { path: '/set', query: { b: on ? '255' : '0' } };
}

function rgbaEffectQuery(index) {
  if (!Number.isInteger(index) || index < 0 || index >= EFFECTS.length) {
    throw new Error('unknown effect');
  }
  return { path: '/set', query: { m: String(index) } };
}

function rgbaSpeedQuery(direction) {
  if (direction !== 'faster' && direction !== 'slower' && direction !== '+' && direction !== '-') {
    throw new Error('direction must be faster or slower');
  }
  const faster = direction === 'faster' || direction === '+';
  return { path: '/set', query: { s: faster ? '+' : '-' } };
}

function enqueueColor(state, color) {
  const snap = {
    red: clampByte(color.red),
    green: clampByte(color.green),
    blue: clampByte(color.blue),
    brightness: clampByte(color.brightness),
  };
  if (state.inflight) {
    state.queued = snap;
    return null;
  }
  state.inflight = true;
  state.queued = null;
  return snap;
}

function finishColor(state) {
  if (state.queued) {
    const next = state.queued;
    state.queued = null;
    state.inflight = true;
    return next;
  }
  state.inflight = false;
  return null;
}

function formatReading(value, fractionDigits) {
  const digits = fractionDigits === undefined ? 1 : fractionDigits;
  if (value === null || value === undefined) return '—';
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value)) return String(value);
    const rounded = value.toFixed(digits);
    return rounded.endsWith('.0') ? rounded.slice(0, -2) : rounded;
  }
  return String(value);
}

function firmwareUrlOk(text) {
  let url;
  try {
    url = new URL(String(text || '').trim());
  } catch (error) {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
}

function multipartUpdate(bytes, boundary) {
  const edge = boundary || 'oihfirmwareboundary';
  const head = `--${edge}\r\nContent-Disposition: form-data; name="update"; filename="ota.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const tail = `\r\n--${edge}--\r\n`;
  const headBytes = encodeUtf8(head);
  const tailBytes = encodeUtf8(tail);
  const body = new Uint8Array(headBytes.length + bytes.length + tailBytes.length);
  body.set(headBytes, 0);
  body.set(bytes, headBytes.length);
  body.set(tailBytes, headBytes.length + bytes.length);
  return { contentType: `multipart/form-data; boundary=${edge}`, body };
}

function encodeUtf8(text) {
  const bytes = [];
  const source = String(text);
  for (let i = 0; i < source.length; i += 1) {
    const code = source.codePointAt(i);
    if (code > 0xffff) i += 1;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function decodeUtf8(bytes) {
  let out = '';
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let i = 0;
  while (i < input.length) {
    const byte = input[i];
    if (byte < 0x80) {
      out += String.fromCharCode(byte);
      i += 1;
      continue;
    }
    let need = 0;
    let code = 0;
    if (byte >= 0xc0 && byte < 0xe0) {
      need = 1;
      code = byte & 0x1f;
    } else if (byte >= 0xe0 && byte < 0xf0) {
      need = 2;
      code = byte & 0x0f;
    } else if (byte >= 0xf0 && byte < 0xf8) {
      need = 3;
      code = byte & 0x07;
    } else {
      out += '\ufffd';
      i += 1;
      continue;
    }
    if (i + need >= input.length) {
      out += '\ufffd';
      break;
    }
    let broken = false;
    for (let j = 1; j <= need; j += 1) {
      const next = input[i + j];
      if ((next & 0xc0) !== 0x80) {
        broken = true;
        break;
      }
      code = (code << 6) | (next & 0x3f);
    }
    if (broken) {
      out += '\ufffd';
      i += 1;
      continue;
    }
    out += String.fromCodePoint(code);
    i += need + 1;
  }
  return out;
}

function requestDevice(oih, path, query, timeout) {
  return oih.device
    .request(withQuery(path, query), {
      method: 'GET',
      timeout: timeout || DEFAULT_TIMEOUT_MS,
      dataType: 'text',
    })
    .then((result) => {
      const code = result && result.statusCode;
      if (typeof code !== 'number' || code < 200 || code > 299) {
        const error = new Error(`HTTP ${code} (${path})`);
        error.statusCode = code;
        throw error;
      }
      return result;
    });
}

function readJson(oih, path, timeout) {
  return requestDevice(oih, path, null, timeout).then((result) => {
    let data = result.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (error) {
        throw new Error('device did not return JSON');
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('device did not return a JSON object');
    }
    return data;
  });
}

function renameDevice(oih, name) {
  const trimmed = String(name == null ? '' : name).trim();
  if (!trimmed) return Promise.reject(new Error('name is empty'));
  return requestDevice(oih, '/rename', { name: trimmed }, DEFAULT_TIMEOUT_MS).then(() =>
    oih.device.rename(trimmed).then(
      (stored) => (stored == null ? trimmed : stored),
      () => trimmed,
    ),
  );
}

function uploadFirmware(oih, bytes) {
  const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (payload.length === 0) return Promise.reject(new Error('empty firmware file'));
  const built = multipartUpdate(payload);
  const body = built.body.buffer.slice(built.body.byteOffset, built.body.byteOffset + built.body.byteLength);
  return oih.device
    .request('/update', {
      method: 'POST',
      header: { 'content-type': built.contentType },
      data: body,
      timeout: OTA_UPLOAD_MS,
      dataType: 'text',
      responseType: 'text',
    })
    .then((result) => {
      if (!result || result.statusCode !== 200) {
        throw new Error(`HTTP ${result && result.statusCode} (/update)`);
      }
      const text = typeof result.data === 'string' ? result.data : '';
      if (!text) return;
      try {
        const decoded = JSON.parse(text);
        if (decoded && typeof decoded.code === 'number' && decoded.code !== 0) {
          throw new Error(`HTTP ${result.statusCode} (/update)`);
        }
      } catch (error) {
        if (String(error.message).includes('/update')) throw error;
      }
    });
}

function downloadFirmware(url) {
  const target = String(url || '').trim();
  if (!firmwareUrlOk(target)) return Promise.reject(new Error('invalid firmware url'));
  const api = typeof wx === 'undefined' ? null : wx;
  if (!api || typeof api.request !== 'function') {
    return Promise.reject(new Error('wx.request is not available'));
  }
  return new Promise((resolve, reject) => {
    api.request({
      url: target,
      method: 'GET',
      responseType: 'arraybuffer',
      timeout: OTA_DOWNLOAD_MS,
      success(result) {
        if (!result || result.statusCode !== 200) {
          reject(new Error(`HTTP ${result && result.statusCode}`));
          return;
        }
        const bytes = new Uint8Array(result.data || []);
        if (bytes.length === 0) {
          reject(new Error('empty firmware file'));
          return;
        }
        resolve(bytes);
      },
      fail(result) {
        reject(new Error((result && result.errMsg) || 'download failed'));
      },
    });
  });
}

function localize(oih, table) {
  const out = {};
  const keys = Object.keys(table);
  for (const key of keys) out[key] = oih.localize(table[key]);
  return out;
}

function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, (_, key) => (values[key] == null ? '' : String(values[key])));
}

function startPoll(host) {
  const spec = host._spec;
  if (spec.pollMs == null) {
    host.setData({ loaded: true, unreachable: false });
    return;
  }
  const tick = () => refreshPoll(host);
  tick();
  host._pollTimer = setInterval(tick, spec.pollMs);
}

function stopPoll(host) {
  host._pollStopped = true;
  if (host._pollTimer) clearInterval(host._pollTimer);
  host._pollTimer = null;
}

function refreshPoll(host) {
  if (!host._spec || host._pollStopped || host._refreshing || host._spec.pollMs == null) {
    return Promise.resolve();
  }
  host._refreshing = true;
  return host._spec
    .load(host._oih)
    .then((status) => {
      if (host._pollStopped) return;
      const patch = host._spec.view(status, host) || {};
      patch.loaded = true;
      patch.unreachable = false;
      host.setData(patch);
    })
    .catch(() => {
      if (host._pollStopped) return;
      if (host.data.loaded) host.setData({ unreachable: true });
      else host.setData({ error: 'unreachable', loaded: false });
    })
    .then(() => {
      host._refreshing = false;
    });
}

function sendCommand(host, path, query) {
  const spec = host._spec;
  return requestDevice(host._oih, path, query, spec.timeout).then(() => {
    if (spec.pollMs != null) return refreshPoll(host);
    return true;
  });
}

function httpPage(oih, spec) {
  const methods = spec.methods || {};
  const page = {
    data: Object.assign(
      {
        ready: false,
        loaded: false,
        error: '',
        unreachable: false,
        style: '',
        name: '',
        showOta: false,
        otaUrl: '',
        otaPhase: '',
        otaMessage: '',
        showRename: spec.rename !== false,
        showOtaButton: spec.ota === true,
        t: {},
      },
      spec.initial || {},
    ),

    onLoad(query) {
      this._oih = oih;
      this._spec = spec;
      this._pollStopped = false;
      this._refreshing = false;
      this._colorq = { inflight: false, queued: null };
      oih.ready(query).then(
        () => {
          const texts = Object.assign(localize(oih, TEXTS), spec.texts ? spec.texts(oih) : {});
          this.setData({
            ready: true,
            style: oih.themeStyle(),
            name: oih.endpoint.name,
            t: texts,
          });
          if (texts.title) oih.ui.setTitle(texts.title).catch(() => {});
          startPoll(this);
        },
        (error) => this.setData({ error: error.message || String(error) }),
      );
    },

    onUnload() {
      stopPoll(this);
    },

    onRetry() {
      if (this.data.error === 'unreachable') this.setData({ error: '', loaded: false });
      refreshPoll(this);
    },

    onName(event) {
      this.setData({ name: event.detail.value });
    },

    onRename() {
      const name = String(this.data.name || '').trim();
      if (!name) {
        oih.ui.toast(this.data.t.renameEmpty, { error: true });
        return;
      }
      renameDevice(oih, name).then(
        (stored) => this.setData({ name: stored }),
        (error) => oih.ui.toast(error.message, { error: true }),
      );
    },

    onDetails() {
      oih.ui.showDeviceInfo().catch((error) => oih.ui.toast(error.message, { error: true }));
    },

    onOtaOpen() {
      this.setData({ showOta: true, otaPhase: '', otaMessage: '' });
    },

    onOtaUrl(event) {
      this.setData({ otaUrl: event.detail.value });
    },

    onOtaClose() {
      if (this.data.otaPhase === 'uploading') return;
      this.setData({ showOta: false });
    },

    onOtaStart() {
      if (this.data.otaPhase === 'downloading' || this.data.otaPhase === 'uploading') return;
      const url = String(this.data.otaUrl || '').trim();
      if (!firmwareUrlOk(url)) {
        this.setData({ otaPhase: 'failed', otaMessage: this.data.t.otaInvalid });
        return;
      }
      this.setData({ otaPhase: 'downloading', otaMessage: this.data.t.otaDownloading });
      downloadFirmware(url)
        .then((bytes) => {
          this.setData({ otaPhase: 'uploading', otaMessage: this.data.t.otaUploading });
          return uploadFirmware(oih, bytes);
        })
        .then(() => this.setData({ otaPhase: 'done', otaMessage: this.data.t.otaSuccess }))
        .catch((error) => {
          this.setData({
            otaPhase: 'failed',
            otaMessage: `${this.data.t.otaFailed}: ${error.message}`,
          });
        });
    },
  };

  for (const name of Object.keys(methods)) page[name] = methods[name];
  page.send = function send(path, query) {
    return sendCommand(this, path, query);
  };
  return page;
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  TC1_TIMEOUT_MS,
  POLL_MS,
  TC1_POLL_MS,
  TC1_SLOTS,
  DC1_SWITCHES,
  DC1_READINGS,
  EFFECTS,
  TEXTS,
  withQuery,
  oneKeyOn,
  oneKeyCommand,
  dc1Switches,
  dc1Readings,
  dc1Command,
  tc1Slots,
  tc1Power,
  tc1Command,
  rfCommand,
  colorParam,
  rgbaColorQuery,
  rgbaPowerQuery,
  rgbaEffectQuery,
  rgbaSpeedQuery,
  enqueueColor,
  finishColor,
  formatReading,
  firmwareUrlOk,
  multipartUpdate,
  encodeUtf8,
  decodeUtf8,
  requestDevice,
  readJson,
  renameDevice,
  uploadFirmware,
  downloadFirmware,
  localize,
  fill,
  refreshPoll,
  httpPage,
};
