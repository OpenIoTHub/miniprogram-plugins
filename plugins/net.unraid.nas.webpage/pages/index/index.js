const oih = require('../../utils/oih.js');
const parse = require('../../utils/parse.js');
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
    oih
      .ready(query)
      .then(() => {
        oih.ui.setTitle(t('title')).catch(() => {});
        this.setData({
          style: oih.themeStyle(),
          usernameLabel: t('username'),
          passwordLabel: t('password'),
          signInLabel: t('signIn'),
          browserLabel: t('browser'),
        });
      })
      .catch((error) => this.setData({ error: error.message }));
  },

  onUsername(event) {
    this.setData({ username: event.detail.value });
  },

  onPassword(event) {
    this.setData({ password: event.detail.value });
  },

  onBrowser() {
    oih.ui.openExternal(oih.device.url('/')).catch((error) => {
      oih.ui.toast(error.message, { error: true });
    });
  },

  onLogin() {
    const username = this.data.username.trim();
    const password = this.data.password;
    if (!username || !password) {
      oih.ui.toast(t('loginFailed'), { error: true });
      return;
    }
    this.setData({ busy: true, error: '' });
    oih.device
      .request('/login', {
        method: 'POST',
        header: { 'content-type': 'application/x-www-form-urlencoded' },
        data: 'username=' + encodeURIComponent(username) + '&password=' + encodeURIComponent(password),
      })
      .then((result) => {
        if (result.statusCode >= 400) throw new Error('HTTP ' + result.statusCode);
        const cookie = parse.cookieHeader(result.header);
        if (!cookie) throw new Error(t('loginFailed'));
        return oih.device
          .request('/Main', { header: { cookie: cookie } })
          .then((page) => {
            const token = parse.csrfToken(typeof page.data === 'string' ? page.data : '');
            if (!token) throw new Error('csrf token missing');
            const app = getApp();
            app.globalData.cookie = cookie;
            app.globalData.csrf = token;
            wx.navigateTo({ url: '/pages/containers/containers' });
          });
      })
      .catch((error) => this.setData({ error: error.message || t('loginFailed') }))
      .then(() => this.setData({ busy: false }));
  },
});
