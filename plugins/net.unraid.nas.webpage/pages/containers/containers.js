const oih = require('../../utils/oih.js');
const parse = require('../../utils/parse.js');
const text = require('../../utils/text.js');

const POLL_MS = 5000;

function t(key) {
  return oih.localize(text.texts[key]);
}

function session() {
  const app = getApp();
  return {
    cookie: app.globalData.cookie || '',
    csrf: app.globalData.csrf || '',
  };
}

Page({
  data: {
    style: '',
    error: '',
    loaded: false,
    items: [],
    empty: '',
    startLabel: '',
    pauseLabel: '',
    resumeLabel: '',
    stopLabel: '',
    restartLabel: '',
    removeLabel: '',
    openLabel: '',
  },

  onLoad() {
    oih.ui.setTitle(t('containers')).catch(() => {});
    this.setData({
      style: oih.themeStyle(),
      empty: t('empty'),
      startLabel: t('start'),
      pauseLabel: t('pause'),
      resumeLabel: t('resume'),
      stopLabel: t('stop'),
      restartLabel: t('restart'),
      removeLabel: t('remove'),
      openLabel: t('open'),
    });
    this.refresh();
  },

  onShow() {
    this._visible = true;
    this._arm();
  },

  onHide() {
    this._visible = false;
    this._disarm();
  },

  onUnload() {
    this._visible = false;
    this._disarm();
  },

  onPullDownRefresh() {
    this.refresh().then(
      () => wx.stopPullDownRefresh(),
      () => wx.stopPullDownRefresh(),
    );
  },

  refresh() {
    const auth = session();
    if (!auth.cookie) {
      this.setData({ error: t('loginFailed'), loaded: true });
      return Promise.resolve();
    }
    return oih.device
      .request('/plugins/dynamix.docker.manager/include/DockerContainers.php', {
        header: { cookie: auth.cookie },
      })
      .then((result) => {
        if (result.statusCode < 200 || result.statusCode >= 300) {
          throw new Error('HTTP ' + result.statusCode);
        }
        const body = typeof result.data === 'string' ? result.data : '';
        this.setData({ items: parse.parseContainers(body), error: '', loaded: true });
      })
      .catch((error) => {
        if (!this.data.loaded) this.setData({ error: error.message || t('unreachable'), loaded: true });
      });
  },

  onOpen(event) {
    const port = Number(event.currentTarget.dataset.port);
    if (!port) return;
    oih.device
      .reach(port)
      .then((address) => {
        const host = address.host.indexOf(':') >= 0 ? '[' + address.host + ']' : address.host;
        return oih.ui.openExternal('http://' + host + ':' + address.port + '/');
      })
      .catch((error) => oih.ui.toast(error.message || t('unreachable'), { error: true }));
  },

  onAction(event) {
    const action = event.currentTarget.dataset.action;
    const id = event.currentTarget.dataset.id;
    const name = event.currentTarget.dataset.name;
    if (action === 'remove') {
      wx.showModal({
        title: t('removeTitle'),
        content: name,
        success: (result) => {
          if (result.confirm) this._post(action, id, name);
        },
      });
      return;
    }
    this._post(action, id, name);
  },

  _post(action, id, name) {
    const auth = session();
    const fields = {
      action: action === 'remove' ? 'remove_container' : action,
      container: id,
      csrfToken: auth.csrf,
    };
    if (action === 'remove') fields.name = name;
    const body = Object.keys(fields)
      .map((key) => key + '=' + encodeURIComponent(fields[key]))
      .join('&');
    oih.device
      .request('/plugins/dynamix.docker.manager/include/Events.php', {
        method: 'POST',
        header: {
          cookie: auth.cookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        data: body,
      })
      .then((result) => {
        if (result.statusCode < 200 || result.statusCode >= 300) {
          throw new Error('HTTP ' + result.statusCode);
        }
        oih.ui.toast(t('done'));
        return this.refresh();
      })
      .catch((error) => oih.ui.toast(error.message || t('unreachable'), { error: true }));
  },

  _arm() {
    if (!this._visible || this._timer) return;
    this._timer = setInterval(() => this.refresh(), POLL_MS);
  },

  _disarm() {
    if (!this._timer) return;
    clearInterval(this._timer);
    this._timer = null;
  },
});
