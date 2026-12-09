const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const records = require('../../utils/libs/records/records.js');
const androidtv = require('../../utils/libs/protocols/androidtv/protocol.js');

const REMOTE = 'remote';
const KEYS = [['mac'], ['host']];

const texts = {
  needHost: { en: 'Open this from a discovered Android TV.', zh: '请从发现到的 Android TV 打开。' },
  creating: { en: 'Creating a certificate…', zh: '正在生成证书…' },
  pair: { en: 'Show the code on the TV', zh: '让电视显示配对码' },
  pairing: { en: 'Waiting for the TV…', zh: '正在等待电视…' },
  code: { en: 'Enter the 6-digit code shown on the TV.', zh: '输入电视上的 6 位配对码。' },
  finish: { en: 'Pair', zh: '配对' },
  placeholder: { en: 'A1B2C3', zh: 'A1B2C3' },
  connecting: { en: 'Connecting…', zh: '正在连接…' },
  live: { en: 'Remote', zh: '遥控' },
  send: { en: 'Send text', zh: '发送文字' },
  text: { en: 'Text for the focused field', zh: '当前输入框的文字' },
  open: { en: 'Open link', zh: '打开链接' },
  link: { en: 'https://…', zh: 'https://…' },
  power: { en: 'Power', zh: '电源' },
  up: { en: 'Up', zh: '上' },
  down: { en: 'Down', zh: '下' },
  left: { en: 'Left', zh: '左' },
  right: { en: 'Right', zh: '右' },
  ok: { en: 'OK', zh: '确定' },
  back: { en: 'Back', zh: '返回' },
  home: { en: 'Home', zh: '主页' },
  play: { en: 'Play', zh: '播放' },
  upVol: { en: 'Vol +', zh: '音量+' },
  downVol: { en: 'Vol −', zh: '音量−' },
  added: { en: 'The TV is in my devices now', zh: '这台电视已加入我的设备' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

function tvHost() {
  const endpoint = oih.endpoint || {};
  const txt = endpoint.txt || {};
  const host = txt['ha.host'] || endpoint.remoteHost || '';
  if (host) return host;
  return endpoint.host && endpoint.host !== '127.0.0.1' ? endpoint.host : '';
}

/** The TV's port the way the app saves it: the far end of a tunnel, the LAN address, else the discovery fields. */
function tvPort() {
  const endpoint = oih.endpoint || {};
  if (endpoint.origin === 'tunnel' && endpoint.remotePort) return endpoint.remotePort;
  if (endpoint.origin === 'lan' && endpoint.port) return endpoint.port;
  return Number((endpoint.txt || {})['ha.port']) || 6466;
}

function hintsOf(host) {
  const txt = (oih.endpoint && oih.endpoint.txt) || {};
  return {
    mdnsType: '_androidtvremote2._tcp',
    instance: txt['ha.name'] || txt.instance || '',
    host,
    port: tvPort(),
    mac: String(txt.bt || '').toLowerCase(),
  };
}

function identityOf(saved) {
  const pub = androidtv.rsaPublicFromCert(saved.cert);
  return { cert: saved.cert, key: saved.key, n: pub.n, e: pub.e };
}

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', ready: false, busy: false, prompted: false, code: '', text: '', link: '' },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf() });
      this.link = linkClient.of(oih.context);
      this.host = tvHost();
      if (!this.host) {
        this.setData({ status: this.data.t.needHost });
        return null;
      }
      return this.loadRemote();
    }).then((saved) => {
      if (!this.host) return null;
      if (saved && saved.cert && saved.key) return saved;
      this.setData({ status: this.data.t.creating });
      return androidtv.createIdentity({ name: 'OpenIoTHub', link: this.link }).then((created) => ({
        host: this.host,
        cert: created.cert,
        key: created.key,
        paired: false,
      }));
    }).then((saved) => {
      if (!saved) return;
      this.saved = saved;
      this.identity = identityOf(saved);
      this.hub = androidtv.createHub({ link: this.link, host: this.host, identity: this.identity });
      if (saved.paired) {
        this.setData({ status: this.data.t.connecting });
        this.openRemote();
        return;
      }
      this.setData({ status: this.data.t.pair });
    }).catch((error) => this.setData({ error: error.message }));
  },
  onUnload() {
    if (this.hub) this.hub.close();
  },
  onCode(event) {
    this.setData({ code: event.detail.value });
  },
  onPair() {
    this.setData({ busy: true, error: '', status: this.data.t.pairing });
    this.hub.pair().then(() => this.setData({ busy: false, prompted: true, status: this.data.t.code })).catch((error) => {
      this.setData({ busy: false, error: error.message, status: this.data.t.pair });
    });
  },
  /**
   * The certificate this TV knows: kept with its device record, or (older
   * versions) for the whole account. One that never finished pairing is
   * used again but not saved.
   */
  loadRemote() {
    const hints = hintsOf(this.host);
    const sameHost = (old) => !!old && old.host === this.host;
    return records
      .find(this.link, hints, KEYS)
      .catch(() => null)
      .then((record) => {
        if (record) {
          this.record = record;
          records.refresh(this.link, record, hints).catch(() => null);
          return records.deviceValue(this.link, record, REMOTE, { key: REMOTE, matches: (old) => sameHost(old) && old.paired === true });
        }
        return this.link.config.get(REMOTE).then((old) => {
          if (!sameHost(old)) return null;
          if (!old.paired) return old;
          return this.keep(old).catch(() => null).then(() => old);
        });
      });
  },
  /** Saves the TV as a device record and the paired certificate with it. */
  keep(remote) {
    const name = (oih.endpoint && oih.endpoint.name) || 'Android TV';
    return records.remember(this.link, { name, hints: hintsOf(this.host), keys: KEYS }).then((saved) => {
      this.record = saved.record;
      return this.link.config
        .device(saved.record.id)
        .set(REMOTE, remote)
        .then(() => saved.added);
    });
  },
  onFinish() {
    this.setData({ busy: true, error: '' });
    this.hub.finish(this.data.code).then(() => {
      this.saved = Object.assign({}, this.saved, { host: this.host, paired: true });
      return this.keep(this.saved);
    }).then((added) => {
      this.setData({ busy: false, prompted: false, status: this.data.t.connecting });
      if (added) oih.ui.toast(this.data.t.added).catch(() => null);
      this.openRemote();
    }).catch((error) => this.setData({ busy: false, error: error.message, status: this.data.t.code }));
  },
  openRemote() {
    this.hub.start().then(() => this.setData({ ready: true, status: this.data.t.live })).catch((error) => {
      this.setData({ ready: false, error: error.message, status: this.data.t.pair });
    });
  },
  onKey(event) {
    try {
      this.hub.press(event.currentTarget.dataset.key);
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
  onText(event) {
    this.setData({ text: event.detail.value });
  },
  onSend() {
    try {
      this.hub.text(this.data.text);
      this.setData({ error: '' });
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
  onLink(event) {
    this.setData({ link: event.detail.value });
  },
  onOpen() {
    try {
      this.hub.openLink(this.data.link);
      this.setData({ error: '' });
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
});
