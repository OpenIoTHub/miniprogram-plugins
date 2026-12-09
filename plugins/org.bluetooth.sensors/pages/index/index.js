const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const records = require('../../utils/libs/records/records.js');
const scan = require('../../utils/scan.js');

const BINDKEY = 'bindkey';
const PASSWORD = 'password';
const KEYS = [['ble']];

const texts = {
  scanning: { en: 'Listening for sensors…', zh: '正在听传感器…' },
  key: { en: 'BTHome key', zh: 'BTHome 密钥' },
  save: { en: 'Save key', zh: '保存密钥' },
  saved: { en: 'Key saved', zh: '密钥已保存' },
  password: { en: 'SwitchBot password', zh: 'SwitchBot 口令' },
  savePassword: { en: 'Save password', zh: '保存口令' },
  heard: { en: 'Sensors heard', zh: '听到的传感器' },
  remember: { en: 'Add to my devices', zh: '添加到我的设备' },
  remembered: { en: 'In my devices', zh: '已在我的设备中' },
  added: { en: 'Added to my devices', zh: '已加入我的设备' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

const lower = (address) => String(address || '').trim().toLowerCase();

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', address: '', bindkey: '', password: '', groups: [], sensors: [], canRemember: false },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf(), status: tOf().scanning });
      this.link = linkClient.of(oih.context);
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      this.hub = new scan.Hub(this.link, this.store);
      this.hub.onSensor = (sensor) => this.heard(sensor);
      return Promise.all([this.link.config.get('bindkeys'), this.link.config.get('passwords'), this.loadRecords()]);
    }).then(([keys, passwords]) => {
      this.account = { bindkeys: keys || {}, passwords: passwords || {} };
      return this.loadSecrets();
    }).then(() => {
      const opened = this.records.find((record) => record.id === this.link.device);
      if (opened) {
        this.hub.only(opened.hints.ble);
        this.setData({ address: lower(opened.hints.ble) });
        oih.ui.setTitle(opened.name).catch(() => null);
      }
      return this.hub.start();
    }).catch((error) => this.setData({ error: error.message, status: '' }));
  },
  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },
  /** The records of sensors on this route (their hints name the Bluetooth address). */
  loadRecords() {
    this.records = [];
    return this.link.devices.list().then(
      (list) => {
        this.records = list.filter((record) => records.sameRoute(this.link, record) && record.hints && record.hints.ble);
        this.setData({ canRemember: true });
      },
      () => null,
    );
  },
  recordFor(address) {
    return this.records.find((record) => lower(record.hints.ble) === address) || null;
  },
  /** The keys and passwords for the hub: those of the account, with the values kept per record over them. */
  loadSecrets() {
    this.secrets = { bindkeys: Object.assign({}, this.account.bindkeys), passwords: Object.assign({}, this.account.passwords) };
    return Promise.all(
      this.records.map((record) => {
        const config = this.link.config.device(record.id);
        const address = lower(record.hints.ble);
        return Promise.all([config.get(BINDKEY), config.get(PASSWORD)]).then(
          ([key, password]) => {
            if (key) this.secrets.bindkeys[address] = key;
            if (password) this.secrets.passwords[address] = password;
          },
          () => null,
        );
      }),
    ).then(() => {
      this.hub.setKeys(this.secrets.bindkeys);
      this.hub.setPasswords(this.secrets.passwords);
    });
  },
  heard(sensor) {
    if (this.data.sensors.some((item) => item.address === sensor.address)) return;
    this.setData({ sensors: this.data.sensors.concat([{ address: sensor.address, name: sensor.name, saved: !!this.recordFor(sensor.address) }]) });
  },
  onInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
  },
  onPick(event) {
    this.setData({ address: event.currentTarget.dataset.address });
  },
  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => this.setData({ error: error.message }));
  },
  onRemember(event) {
    const address = event.currentTarget.dataset.address;
    const sensor = this.data.sensors.find((item) => item.address === address);
    if (!sensor) return;
    records
      .remember(this.link, { name: sensor.name, hints: { ble: address }, keys: KEYS })
      .then(({ record }) => {
        if (!this.recordFor(address)) this.records.push(record);
        const config = this.link.config.device(record.id);
        const key = this.secrets.bindkeys[address];
        const password = this.secrets.passwords[address];
        return Promise.all([key ? config.set(BINDKEY, key) : null, password ? config.set(PASSWORD, password) : null]);
      })
      .then(() => {
        this.setData({ sensors: this.data.sensors.map((item) => (item.address === address ? Object.assign({}, item, { saved: true }) : item)) });
        return oih.ui.toast(this.data.t.added);
      })
      .catch((error) => oih.ui.toast(error.message, { error: true }));
  },
  /** Keeps a secret with the sensor's record when it has one, else for the whole account as before. */
  keepSecret(kind, name, address, value) {
    this.secrets[kind][address] = value;
    if (kind === 'bindkeys') this.hub.setKeys(this.secrets.bindkeys);
    else this.hub.setPasswords(this.secrets.passwords);
    const record = this.recordFor(address);
    if (record) return this.link.config.device(record.id).set(name, value);
    this.account[kind][address] = value;
    return this.link.config.set(kind, this.account[kind]);
  },
  onSaveKey() {
    const address = lower(this.data.address);
    if (!address) return;
    this.keepSecret('bindkeys', BINDKEY, address, this.data.bindkey.trim())
      .then(() => this.setData({ status: this.data.t.saved }))
      .catch((error) => this.setData({ error: error.message }));
  },
  onSavePassword() {
    const address = lower(this.data.address);
    if (!address) return;
    this.keepSecret('passwords', PASSWORD, address, this.data.password.trim())
      .then(() => this.setData({ status: this.data.t.saved }))
      .catch((error) => this.setData({ error: error.message }));
  },
});
