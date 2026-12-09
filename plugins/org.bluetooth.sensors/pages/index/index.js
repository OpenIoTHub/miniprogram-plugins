const oih = require('../../utils/oih.js');
const linkClient = require('../../utils/link.js');
const entities = require('../../utils/libs/entities/index.js');
const scan = require('../../utils/scan.js');

const texts = {
  scanning: { en: 'Listening for sensors…', zh: '正在听传感器…' },
  key: { en: 'BTHome key', zh: 'BTHome 密钥' },
  save: { en: 'Save key', zh: '保存密钥' },
  saved: { en: 'Key saved', zh: '密钥已保存' },
  password: { en: 'SwitchBot password', zh: 'SwitchBot 口令' },
  savePassword: { en: 'Save password', zh: '保存口令' },
};
const tOf = () => Object.fromEntries(Object.entries(texts).map(([key, value]) => [key, oih.localize(value)]));

Page({
  data: { style: '', locale: 'en', t: {}, status: '', error: '', address: '', bindkey: '', password: '', groups: [] },
  onLoad(query) {
    oih.ready(query).then(() => {
      this.setData({ style: oih.themeStyle(), locale: oih.locale || 'en', t: tOf(), status: tOf().scanning });
      this.link = linkClient.of(oih.context);
      this.store = entities.createStore();
      this.view = entities.attach(this, this.store, { locale: oih.locale || 'en' });
      this.hub = new scan.Hub(this.link, this.store);
      return this.link.config.get('bindkeys');
    }).then((keys) => {
      this.keys = keys || {};
      this.hub.setKeys(this.keys);
      return this.link.config.get('passwords');
    }).then((passwords) => {
      this.passwords = passwords || {};
      this.hub.setPasswords(this.passwords);
      return this.hub.start();
    }).catch((error) => this.setData({ error: error.message, status: '' }));
  },
  onUnload() {
    if (this.view) this.view.detach();
    if (this.hub) this.hub.close();
  },
  onInput(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value });
  },
  onEntityCall(event) {
    entities.handleCall(this.store, event).catch((error) => this.setData({ error: error.message }));
  },
  onSaveKey() {
    const address = this.data.address.trim().toLowerCase();
    this.keys[address] = this.data.bindkey.trim();
    this.hub.setKeys(this.keys);
    this.link.config.set('bindkeys', this.keys).then(() => {
      this.setData({ status: this.data.t.saved });
    }).catch((error) => this.setData({ error: error.message }));
  },
  onSavePassword() {
    const address = this.data.address.trim().toLowerCase();
    if (!address) return;
    this.passwords = this.passwords || {};
    this.passwords[address] = this.data.password.trim();
    this.hub.setPasswords(this.passwords);
    this.link.config.set('passwords', this.passwords).then(() => {
      this.setData({ status: this.data.t.saved });
    }).catch((error) => this.setData({ error: error.message }));
  },
});
