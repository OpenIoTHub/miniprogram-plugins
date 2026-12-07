const oih = require('../../utils/oih.js');
const api = require('../../utils/api.js');
const client = require('../../utils/client.js');
const text = require('../../utils/text.js');

function t(key) {
  return oih.localize(text.texts[key]);
}

Page({
  data: {
    style: '',
    error: '',
    username: '',
    password: '',
    busy: false,
    usernameLabel: '',
    passwordLabel: '',
    signInLabel: '',
    browserLabel: '',
  },
  onLoad(query) {
    oih.ready(query).then(() => {
      oih.ui.setTitle(api.variant === 'zimaos' ? 'ZimaOS' : 'CasaOS').catch(() => {});
      this.setData({
        style: oih.themeStyle(),
        usernameLabel: t('username'),
        passwordLabel: t('password'),
        signInLabel: t('signIn'),
        browserLabel: t('browser'),
      });
    }).catch((error) => this.setData({ error: error.message }));
  },
  onUsername(event) { this.setData({ username: event.detail.value }); },
  onPassword(event) { this.setData({ password: event.detail.value }); },
  onBrowser() {
    oih.ui.openExternal(oih.device.url('/')).catch((error) => oih.ui.toast(error.message, { error: true }));
  },
  onLogin() {
    const username = this.data.username.trim();
    if (!username || !this.data.password) {
      this.setData({ error: t('loginFailed') });
      return;
    }
    this.setData({ busy: true, error: '' });
    client.login(username, this.data.password).then(() => {
      wx.navigateTo({ url: '/pages/home/home' });
    }).catch((error) => {
      this.setData({ error: error.message || t('loginFailed') });
    }).then(() => this.setData({ busy: false }));
  },
});
