const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const mqtt = require('../../utils/libs/protocols/mqtt/index.js');
const brokers = require('../../utils/brokers.js');
const session = require('../../utils/session.js');
const { t, messageOf } = require('../../utils/texts.js');

const FIELDS = ['name', 'host', 'port', 'path', 'username', 'password', 'clientId', 'haPrefix', 'tasmotaPrefix'];
const SWITCHES = ['verify', 'ha', 'tasmota'];

Page({
  data: {
    error: '',
    style: '',
    labels: {},
    form: brokers.defaults(),
    transports: [],
    tlsOk: true,
    note: '',
    problem: '',
    busy: false,
    status: '',
    known: false,
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start(query || {}))
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  start(query) {
    this.link = linkClient.of(oih.context);
    const labels = {};
    [
      'name', 'host', 'port', 'transport', 'path', 'verify', 'verifyHint', 'username', 'password', 'clientId',
      'ha', 'haPrefix', 'tasmota', 'tasmotaPrefix', 'save', 'cancel', 'remove', 'tlsUnavailable',
    ].forEach((key) => {
      labels[key] = t(key);
    });
    const tlsOk = mqtt.linkHasTls(this.link);
    this.setData({
      style: oih.themeStyle(),
      labels,
      tlsOk,
      transports: brokers.TRANSPORTS.map((kind) => ({ kind, label: t(kind), disabled: kind === 'tls' && !tlsOk })),
    });
    if (!this.link.available) {
      this.setData({ error: t('noLink') });
      return null;
    }
    return brokers.list(this.link).then((list) => {
      const known = query.id ? list.find((item) => item.id === query.id) : null;
      let form;
      if (known) {
        form = Object.assign({}, known);
      } else {
        form = brokers.defaults({
          host: query.host ? decodeURIComponent(query.host) : '',
          name: query.name ? decodeURIComponent(query.name) : '',
          transport: query.transport || 'tcp',
        });
        form.port = Number(query.port) || mqtt.DEFAULT_PORTS[form.transport];
      }
      oih.ui.setTitle(known ? form.name || form.host : t('addBroker')).catch(() => null);
      this.setData({ form, known: !!known });
      this.check();
    });
  },

  /** Says what a setting means in this app before connecting (a secure WebSocket without TLS on the link). */
  check() {
    const form = this.data.form;
    const note = form.transport === 'wss' && !this.data.tlsOk ? t('wssDirect') : '';
    const result = mqtt.check(this.link, brokers.clientOptions(form));
    this.setData({ note, problem: result.ok ? '' : messageOf(result) });
  },

  onInput(event) {
    const field = event.currentTarget.dataset.field;
    if (FIELDS.indexOf(field) < 0) return;
    const patch = {};
    patch['form.' + field] = event.detail.value;
    this.setData(patch);
  },

  onSwitch(event) {
    const field = event.currentTarget.dataset.field;
    if (SWITCHES.indexOf(field) < 0) return;
    const patch = {};
    patch['form.' + field] = !!event.detail.value;
    this.setData(patch);
  },

  onTransport(event) {
    const transport = event.currentTarget.dataset.kind;
    const previous = this.data.form.transport;
    if (brokers.TRANSPORTS.indexOf(transport) < 0 || transport === previous) return;
    if (transport === 'tls' && !this.data.tlsOk) {
      oih.ui.toast(t('tlsUnavailable'));
      return;
    }
    const patch = { 'form.transport': transport };
    if (Number(this.data.form.port) === mqtt.DEFAULT_PORTS[previous] || !this.data.form.port) {
      patch['form.port'] = mqtt.DEFAULT_PORTS[transport];
    }
    this.setData(patch);
    this.check();
  },

  /** The form as a broker, or a message saying what is wrong. */
  validated() {
    const form = Object.assign({}, this.data.form);
    form.host = String(form.host || '').trim();
    form.name = String(form.name || '').trim() || form.host;
    form.port = Number(form.port);
    form.username = String(form.username || '').trim();
    form.clientId = String(form.clientId || '').trim();
    form.haPrefix = String(form.haPrefix || '').trim() || 'homeassistant';
    form.tasmotaPrefix = String(form.tasmotaPrefix || '').trim() || 'tasmota/discovery';
    if (!form.host || /[\s/]/.test(form.host)) return { message: t('needHost') };
    if (!(form.port >= 1 && form.port <= 65535) || form.port % 1 !== 0) return { message: t('badPort') };
    if (form.password && !form.username) return { message: t('passwordNeedsUser') };
    return { broker: brokers.defaults(form) };
  },

  onSave() {
    if (this.data.busy) return;
    const result = this.validated();
    if (!result.broker) {
      this.setData({ problem: result.message });
      return;
    }
    this.setData({ busy: true, problem: '', status: t('testing') });
    session
      .probe(this.link, result.broker)
      .then(() => brokers.save(this.link, result.broker))
      .then((saved) => brokers.setCurrent(this.link, saved.broker.id))
      .then(() => {
        this.setData({ busy: false, status: '' });
        oih.ui.toast(t('saved'));
        wx.navigateBack();
      })
      .catch((error) => this.setData({ busy: false, status: '', problem: messageOf(error) }));
  },

  onCancel() {
    wx.navigateBack();
  },

  onRemove() {
    const form = this.data.form;
    wx.showModal({
      content: t('removeBroker', { name: form.name || form.host }),
      success: (answer) => {
        if (!answer.confirm) return;
        const open = session.current();
        if (open && open.broker.id === form.id) session.close();
        brokers
          .remove(this.link, form.id)
          .then(() => wx.navigateBack())
          .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
      },
    });
  },
});
