const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const session = require('../../utils/session.js');
const { t, messageOf } = require('../../utils/texts.js');

const MAX_IDENTIFIERS = 4;

function hintsOf(broker, device) {
  return {
    broker: broker.id,
    host: broker.host,
    port: Number(broker.port),
    source: device.source,
    deviceId: device.deviceId,
    identifiers: (device.identifiers || []).slice(0, MAX_IDENTIFIERS),
    model: device.model || undefined,
  };
}

Page({
  data: {
    error: '',
    style: '',
    labels: {},
    found: [],
    records: [],
  },

  onLoad(query) {
    oih
      .ready(query)
      .then(() => this.start())
      .catch((error) => this.setData({ error: messageOf(error) }));
  },

  onUnload() {
    if (this.unsubscribe) this.unsubscribe();
  },

  start() {
    this.link = linkClient.of(oih.context);
    const labels = {};
    ['found', 'records', 'addHint', 'added', 'add', 'none', 'remove', 'offline'].forEach((key) => {
      labels[key] = t(key);
    });
    this.setData({ style: oih.themeStyle(), labels });
    oih.ui.setTitle(t('devices')).catch(() => null);
    this.session = session.current();
    if (!this.link.available || !this.session) {
      this.setData({ error: t(this.link.available ? 'idle' : 'noLink') });
      return null;
    }
    this.unsubscribe = this.session.subscribe(() => this.render());
    return this.load();
  },

  load() {
    return this.link.devices
      .list()
      .then((records) => {
        this.records = records;
        this.render();
      })
      .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  recordOf(device) {
    return (this.records || []).find((record) => record.hints && record.hints.deviceId === device.deviceId);
  },

  render() {
    const s = this.session;
    this.devices = s.devices();
    this.setData({
      found: this.devices.map((device, index) => ({
        index,
        name: device.name || device.deviceId,
        subtitle: [device.manufacturer, device.model, device.source === 'tasmota' ? 'Tasmota' : 'MQTT']
          .filter(Boolean)
          .join(' · '),
        count: (device.entities || []).length,
        added: !!this.recordOf(device),
        offline: device.online === false,
      })),
      records: (this.records || []).map((record) => ({
        id: record.id,
        name: record.name,
        subtitle: (record.hints && record.hints.deviceId) || '',
      })),
    });
  },

  onAdd(event) {
    const device = (this.devices || [])[event.currentTarget.dataset.index];
    if (!device || this.recordOf(device)) return;
    const broker = this.session.broker;
    this.link.devices
      .add({
        name: String(device.name || device.deviceId).slice(0, 64),
        room: typeof device.suggested_area === 'string' && device.suggested_area ? device.suggested_area : undefined,
        hints: hintsOf(broker, device),
      })
      .then((record) => {
        this.records = (this.records || []).concat([record]);
        this.render();
      })
      .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
  },

  onRemove(event) {
    const record = (this.records || []).find((item) => item.id === event.currentTarget.dataset.id);
    if (!record) return;
    wx.showModal({
      content: t('removeRecord', { name: record.name }),
      success: (answer) => {
        if (!answer.confirm) return;
        this.link.devices
          .remove(record.id)
          .then(() => {
            this.records = this.records.filter((item) => item.id !== record.id);
            this.render();
          })
          .catch((error) => oih.ui.toast(messageOf(error), { error: true }));
      },
    });
  },
});
